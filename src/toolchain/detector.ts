/**
 * 工具链检测（模块 02，总计划 §4.2）。
 * 纯 TS 内核：进程探测 + 版本解析 + 缓存；不阻塞调用方（全部异步）。
 * VS Code 适配器在 extension 侧调用；M1 的 Problems 集成也基于本模块的缓存结果。
 */
import { execFile } from "node:child_process";
import { vibeError } from "../core/errors";
import { newCorrelationId } from "../core/correlation";

export interface ToolchainEntry {
  tool: ToolName;
  /** 可执行名（可能在 PATH 上）。 */
  binary: string;
  /** 完整路径（解析到时），否则 undefined。 */
  path?: string;
  /** 版本字符串原文。 */
  version?: string;
  /** 解析出的语义版本（可选）。 */
  semver?: string;
  /** 探测耗时（ms）。 */
  detectedInMs?: number;
}

export type ToolName =
  | "arm-none-eabi-gcc"
  | "arm-none-eabi-gdb"
  | "cmake"
  | "ninja"
  | "make"
  | "openocd"
  | "stm32cubeprog"
  | "armcc"     // Keil AC5
  | "armclang"; // Keil AC6

/** 检测目标列表：核心四件 + 可选件。可选件缺失不算失败。 */
export const REQUIRED: ToolName[] = [
  "arm-none-eabi-gcc",
  "arm-none-eabi-gdb",
  "cmake",
  "ninja",
];
export const OPTIONAL: ToolName[] = [
  "make",
  "openocd",
  "stm32cubeprog",
  "armcc", // Keil AC5（用户机器常见——诚实检测，兼容性提示见 UI）
  "armclang", // Keil AC6
];

export interface DetectOptions {
  /** 执行器注入（测试用；默认 execFile 走 PATH）。 */
  run?: (cmd: string, args: string[], opts: { timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** 单工具探测超时（ms）。 */
  timeoutMs?: number;
}

const VERSION_FLAGS: Partial<Record<ToolName, string[]>> = {
  "arm-none-eabi-gcc": ["--version"],
  "arm-none-eabi-gdb": ["--version"],
  cmake: ["--version"],
  ninja: ["--version"],
  make: ["--version"],
  openocd: ["--version"],
  stm32cubeprog: ["-c"],
};

/** 检测全部工具；返回 map（缺失的工具不出现在 map 中）。 */
export async function detectAll(opts: DetectOptions = {}): Promise<Map<ToolName, ToolchainEntry>> {
  const tools = [...REQUIRED, ...OPTIONAL];
  // 审计（探测耗时）：串行 × 5s 超时最坏 45s → 并行 allSettled，
  // 单工具失败不拖垮整体（顺序由结果 map 恢复，与串行语义一致）。
  const settled = await Promise.allSettled(tools.map((tool) => detectTool(tool, opts)));
  const found = new Map<ToolName, ToolchainEntry>();
  tools.forEach((tool, i) => {
    const r = settled[i]!;
    if (r.status === "fulfilled" && r.value) found.set(tool, r.value);
  });
  return found;
}

/** 检测单个工具；未找到返回 null。 */
export async function detectTool(
  tool: ToolName,
  opts: DetectOptions = {},
): Promise<ToolchainEntry | null> {
  const started = Date.now();
  const run = opts.run ?? defaultRun;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const flags = VERSION_FLAGS[tool] ?? ["--version"];

  // 逐个候选尝试（Windows .exe 兜底）；能执行即视为存在
  const candidates = [tool, `${tool}.exe`];
  for (const c of candidates) {
    try {
      const { stdout } = await run(c, flags, { timeoutMs });
      // 能跑起来即认为存在（--version 输出）
      const version = extractVersion(stdout, tool);
      return {
        tool,
        binary: c,
        path: c,
        version,
        semver: version ? semverOf(version) : undefined,
        detectedInMs: Date.now() - started,
      };
    } catch (e) {
      // ENOENT/超时/非零退出：继续尝试下一个候选
      continue;
    }
  }
  return null;
}

/** 汇总报告：核心工具缺失则整体判定失败（TOOL_MISSING）。 */
export interface ToolchainReport {
  tools: ToolchainEntry[];
  missingRequired: ToolName[];
  missingOptional: ToolName[];
  complete: boolean;
  correlationId: string;
}

// 探测缓存（60s TTL）：get_device_info / get_diagnostics / hardware_detect 复用，避免重复 spawn（体验优化）
/** 检测快照（缓存 even 缺失结果——缺失时不再重复 spawn）。 */
interface ToolchainSnapshot {
  tools: ToolchainEntry[];
  missingRequired: ToolName[];
  missingOptional: ToolName[];
}

const snapshotCache = { value: null as ToolchainSnapshot | null, expiresAt: 0 };

export async function evaluateToolchain(opts: DetectOptions = {}): Promise<ToolchainReport> {
  // 仅默认探测缓存（注入 run 的测试/本地路径不缓存，避免假数据被真实结果覆盖）
  const cacheable = opts.run === undefined;
  if (cacheable && snapshotCache.value && Date.now() < snapshotCache.expiresAt) {
    const snap = snapshotCache.value;
    if (snap.missingRequired.length > 0) {
      // 缓存命中：从快照重抛（不重复探测）
      throw vibeError(
        "TOOL_MISSING",
        `Required toolchain components missing: ${snap.missingRequired.join(", ")}`,
        "toolchain.evaluate",
        { missing: snap.missingRequired },
        newCorrelationId("toolchain"),
      );
    }
    return {
      tools: snap.tools,
      missingRequired: [],
      missingOptional: snap.missingOptional,
      complete: true,
      correlationId: newCorrelationId("toolchain"),
    };
  }
  const found = await detectAll(opts);
  const all = [...REQUIRED, ...OPTIONAL];
  const missingRequired = REQUIRED.filter((t) => !found.has(t));
  const missingOptional = OPTIONAL.filter((t) => !found.has(t));
  // 缓存可写（体验优化：缺失环境不再每次重复 spawn；注入路径跳过）
  if (cacheable) snapshotCache.value = {
    tools: all
      .map((t) => {
        const e = found.get(t);
        return e ? ({ tool: e.tool, binary: e.binary, version: e.version, semver: e.semver } as ToolchainEntry) : null;
      })
      .filter((x): x is ToolchainEntry => x !== null),
    missingRequired,
    missingOptional,
  };
  if (cacheable) {
    snapshotCache.expiresAt = Date.now() + 60_000;
  }
  // 返回值从 found 直接构建（不依赖缓存写入路径——注入路径缓存为空）
  const reportTools = all
    .map((t) => found.get(t)!)
    .filter((x): x is ToolchainEntry => x !== undefined);
  if (missingRequired.length > 0) {
    throw vibeError(
      "TOOL_MISSING",
      `Required toolchain components missing: ${missingRequired.join(", ")}`,
      "toolchain.evaluate",
      { missing: missingRequired },
      newCorrelationId("toolchain"),
    );
  }
  return {
    tools: reportTools,
    missingRequired: [],
    missingOptional,
    complete: true,
    correlationId: newCorrelationId("toolchain"),
  };
}

/* ---------- 内部 ---------- */

async function defaultRun(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, {
      env: process.env,
      timeout: opts.timeoutMs,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err && err.code !== "ENOENT") {
        // 超时/其他错误：非零退出视为"存在但失败"由调用方处理
        if (isTimeout(err)) {
          reject(err);
          return;
        }
        resolve({
          code: typeof err.code === "number" ? err.code : 1,
          stdout: String(stdout),
          stderr: String(stderr),
        });
        return;
      }
      if (err) {
        reject(err);
        return;
      }
      resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
    });
    // 子进程 stdout 采用默认管道；此处确保在宿主侧同步收集
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    if (child.stdout) child.stdout.resume();
    if (child.stderr) child.stderr.resume();
  });
}

function isTimeout(err: Error): boolean {
  // execFile 超时：child 被 killed（err.killed=true）或 message 含 timeout 标记；
  // 实测 Node 16/20/26 的 message 不稳定地含 ETIMEDOUT → 以 killed 为主判据
  const e = err as Error & { killed?: boolean; code?: unknown };
  return (
    e.killed === true ||
    e.code === "ETIMEDOUT" ||
    err.message.includes("ETIMEDOUT") ||
    err.message.includes("timed out")
  );
}

function extractVersion(stdout: string, tool: ToolName): string | undefined {
  const text = stdout.trim();
  if (!text) return undefined;
  // gcc: "Arm GNU Toolchain ... 14.2.Rel1 (Build arm-14.2-2024) ..." 或前导 "gcc ... (GCC) 13.2.1"
  const patterns: Partial<Record<ToolName, RegExp[]>> = {
    "arm-none-eabi-gcc": [
      /gcc\s+\(.*\)\s+([\d.]+)/,
      /Arm GNU Toolchain[^\n]*?\)\s+([\d.]+)/,
    ],
    "arm-none-eabi-gdb": [
      /GNU gdb \(.*?\)\s+([\d.]+)/,
      /GNU gdb \(.*?\)(?: \(.*?\))?\s+([\d.]+)/,
    ],
    cmake: [
      /cmake version ([\d.]+)/i,
    ],
    ninja: [
      /^([\d.]+)/,
    ],
    make: [
      /GNU Make ([\d.]+)/,
    ],
    openocd: [
      /Open On-Chip Debugger ([\d.]+)/,
      /Open On-Chip Debugger[\s\S]*?([\d.]+)/,
    ],
    stm32cubeprog: [
      /v(\d+\.\d+\.\d+)/i,
    ],
    armcc: [
      /ARM Compiler (\d+\.\d+)/i,
      /ArmClang/i, // 兼容旧输出
    ],
    armclang: [
      /ARM Compiler (\d+\.\d+)/i,
      /Arm Compiler (\d+\.\d+)/i,
    ],
  };
  for (const re of patterns[tool] ?? []) {
    const m = text.match(re);
    if (m) return m[1];
  }
  // 回退：取首行第一个 x.y.z 的 token
  const m = text.match(/(\d+\.\d+\.\d+)/);
  return m ? m[1] : undefined;
}

function semverOf(v: string): string | undefined {
  const m = v.match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : undefined;
}
