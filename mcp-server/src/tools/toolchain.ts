/**
 * build_project + get_device_info 工具实现。
 * build：工作区内 cmake --build（路径边界 + 超时 + Problem Matcher 复用）。
 * device：共享 detector 内核（只读探测）。
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ToolContext } from "./registry";
import { vibeError } from "../../../src/core/errors";
import { parseGccDiagnostics } from "../../../src/toolchain/problemMatcher";
import { evaluateToolchain } from "../../../src/toolchain/detector";

// single-flight 构建锁（审计报告 #3：声明的"并发 1"此前未实现，TOCTOU 可并发构建同目录）
let building = false;

/** get_device_info：工具链检测结果 + 硬件识别状态（诚实标注未验证部分）。 */
export async function getDeviceInfo(ctx: ToolContext): Promise<unknown> {
  const toolchain = await evaluateToolchain(ctx.run ? { run: ctx.run as any } : undefined);
  return {
    toolchains: toolchain.tools.map((t) => ({
      tool: t.tool,
      version: t.version,
      semver: t.semver,
    })),
    missingOptional: toolchain.missingOptional,
    device: {
      note: "JTAG/SWD device enumeration requires the extension's HardwareProxy (pending M1 hardware verification)",
      state: "unknown",
    },
  };
}

/** build_project：受限构建（工作区为唯一允许的工作目录）。 */
export async function buildProject(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const root = ctx.workspace;
  if (!fs.existsSync(path.join(root, "CMakeLists.txt"))) {
    throw vibeError(
      "INVALID_ARGUMENT",
      "No CMakeLists.txt in workspace root; not an STM32-VIBE managed project",
      "build.project",
      { workspace: root },
    );
  }
  if (building) {
    throw vibeError(
      "INVALID_ARGUMENT",
      "A build is already in progress (single-flight lock)",
      "build.project",
    );
  }
  building = true;
  try {
    return await doBuildProject(args, root, ctx);
  } catch (e) {
    // 超时（killed）统一映射 TIMEOUT——注入的 run 也可能抛超时形状（审计 #3）
    if (e && typeof e === "object" && (e as { killed?: boolean }).killed) {
      throw vibeError("TIMEOUT", "cmake build exceeded timeout", "build.project");
    }
    throw e;
  } finally {
    building = false;
  }
}

async function doBuildProject(
  args: Record<string, unknown>,
  root: string,
  ctx: ToolContext,
): Promise<unknown> {
  const buildDir = path.join(root, "build");
  const preset = (args.preset as string | undefined) ?? "Debug";
  const run = ctx.run ?? defaultBuildRun;

  // configure（幂等：build 目录已有 CMakeCache 时跳过）
  const needConfigure = !fs.existsSync(path.join(buildDir, "CMakeCache.txt"));
  const steps: string[] = [];

  if (needConfigure) {
    const cfg = await run("cmake", ["--preset", preset], { cwd: root, timeoutMs: 120_000 });
    steps.push(`configure: exit ${cfg.code}`);
    if (cfg.code !== 0) {
      throw buildFailed("cmake configure", cfg.stderr || cfg.stdout);
    }
  }

  const bld = await run("cmake", ["--build", "--preset", preset], { cwd: root, timeoutMs: 300_000 });
  steps.push(`build: exit ${bld.code}`);
  if (bld.code !== 0) {
    throw buildFailed("cmake build", bld.stderr || bld.stdout);
  }

  // 编译诊断 → Problems 结构（失败场景的复用）
  const problems = parseGccDiagnostics(bld.stdout + "\n" + bld.stderr);

  return {
    ok: true,
    preset,
    steps,
    outputTail: bld.stdout.slice(-2000),
    problems,
    correlationId: `mcp-build-${Date.now().toString(36)}`,
  };
}

async function defaultBuildRun(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
        reject(vibeError("TOOL_MISSING", `'${cmd}' not found on PATH`, "build.run"));
        return;
      }
      // 超时（killed）：结构化 TIMEOUT（审计报告 #3：此前误报 TOOL_FAILED 无输出）
      if (err && (err as { killed?: boolean }).killed) {
        reject(
          vibeError("TIMEOUT", `'${cmd} ${args.join(" ")}' exceeded ${opts.timeoutMs}ms`, "build.run"),
        );
        return;
      }
      resolve({
        code: err ? (err as { code?: number }).code ?? 1 : 0,
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
    if (child.stdout) child.stdout.setEncoding("utf8");
    if (child.stderr) child.stderr.setEncoding("utf8");
  });
}

function buildFailed(stage: string, output: string): Error & { code: string; operation: string } {
  const err = new Error(`cmake ${stage} failed:\n${output.slice(-1500)}`) as Error & {
    code: string;
    operation: string;
  };
  err.code = "TOOL_FAILED";
  err.operation = "build.project";
  return err;
}
