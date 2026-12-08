/**
 * STM32CubeProgrammer CLI 烧录驱动（真实硬件路径）。
 * 使用 STM32_Programmer_CLI.exe -c port=<swd|jtag> -otp/erase/-hardFp 等命令。
 * 在 M1 硬件验证前以"探测存在性"为主；真实烧录命令序列待板卡验证后开启。
 */
import { execFile } from "node:child_process";
import { vibeError } from "../core/errors";
import { FlashDriver } from "./flashController";

export interface CubeProgrammerOptions {
  /** CLI 路径；默认常见安装位置自动探测。 */
  cliPath?: string;
}

const DEFAULT_CANDIDATES = [
  "C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeProgrammer/bin/STM32_Programmer_CLI.exe",
  "STM32_Programmer_CLI.exe",
];

/** 探测 CubeProgrammer CLI 是否可用。 */
// 探测缓存（60s TTL）：避免每次调用重复 spawn CLI（体验优化）
const cliCache = { value: null as string | null, expiresAt: 0 };

export async function detectCubeProgrammer(opts: CubeProgrammerOptions = {}): Promise<string | null> {
  if (cliCache.value && Date.now() < cliCache.expiresAt) return cliCache.value;
  const candidates = opts.cliPath ? [opts.cliPath] : DEFAULT_CANDIDATES;
  for (const c of candidates) {
    try {
      const { stdout } = await runCli(c, ["-h"], 5000);
      if (stdout && !stdout.includes("not recognized")) {
        cliCache.value = c;
        cliCache.expiresAt = Date.now() + 60_000;
        return c;
      }
    } catch {
      continue;
    }
  }
  return null;
}

/** 组合驱动：CubeProgrammer（烧录）+ 磁盘核验（镜像元数据）。 */
export function createCubeProgrammerDriver(
  opts: CubeProgrammerOptions = {},
): FlashDriver & { cliPath: string | null } {
  let cli: string | null = null;
  return {
    get cliPath() {
      return cli;
    },
    async readIdcode() {
      cli = cli ?? (await detectCubeProgrammer(opts));
      if (!cli) {
        throw vibeError("TOOL_MISSING", "STM32CubeProgrammer CLI not found", "flash.probe");
      }
      // 读取芯片 ID（CLI: -c port=swd -rd
      try {
        const { stdout } = await runCli(cli, ["-c", "port=swd", "-rd", "IDCODE"], 10_000);
        const m = stdout.match(/IDCODE\s*[:=]?\s*0x([0-9a-fA-F]{8})/i);
        if (m) return parseInt(m[1]!, 16);
        return 0; // 解析失败返回 0 → identifyChip 会报 unknown（诚实失败）
      } catch {
        throw vibeError("DEVICE_DISCONNECTED", "Cannot read IDCODE (probe not connected?)", "flash.probe");
      }
    },
    async program(_meta) {
      // 真实烧录序列：erase → program → verify（板卡验证后启用完整流程）
      throw vibeError(
        "INVALID_ARGUMENT",
        "CubeProgrammer program flow requires hardware verification (M1); driver is detect-only until then",
        "flash.program",
      );
    },
    async verifyReadback() {
      throw vibeError(
        "INVALID_ARGUMENT",
        "CubeProgrammer verify requires hardware verification (M1)",
        "flash.verify",
      );
    },
  };
}

async function runCli(
  cmd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
        reject(vibeError("TOOL_MISSING", `'${cmd}' not found`, "flash.run"));
        return;
      }
      resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    if (child.stdout) child.stdout.setEncoding("utf8");
    if (child.stderr) child.stderr.setEncoding("utf8");
  });
}
