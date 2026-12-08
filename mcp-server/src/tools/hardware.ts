/**
 * hardware_detect 工具实现（L0 只读）。
 * 探测本机真实硬件能力面：CubeProgrammer CLI（共享 extension 探测内核）
 * + 串口后端类型（serialport）。纯 Node ABI 进程可安全加载 serialport；
 * require 失败诚实返回 unavailable，不假装有连接。
 */
import { ToolContext } from "./registry";

export async function hardwareDetect(
  args: Record<string, unknown>,
  _ctx: ToolContext,
): Promise<unknown> {
  const verbose = args.verbose === true;

  // 1) CubeProgrammer CLI（复用 extension/src 零框架探测内核；真实 exec 探测，只读）
  const cubeProgrammer: Record<string, unknown> = { available: false, cliPath: null };
  try {
    const { detectCubeProgrammer } = await import("../../../src/hardware/cubeProgrammerDriver");
    const cli = await detectCubeProgrammer();
    cubeProgrammer.available = cli !== null;
    cubeProgrammer.cliPath = cli;
  } catch (e) {
    // 探测内核抛错（如执行环境不可用）时保留证据而非静默
    cubeProgrammer.probeError = e instanceof Error ? e.message : String(e);
  }

  // 2) 串口后端类型（与 extension hardware.cubeprog RPC 对齐）
  let serialBackend: string;
  let serialportNote: string | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sp = require("serialport") as
      | { list?: () => Promise<{ path: string }[]>; SerialPort?: { list: () => Promise<{ path: string }[]> } }
      | undefined;
    if (!sp || (typeof sp.list !== "function" && typeof sp.SerialPort?.list !== "function")) {
      serialBackend = "unavailable";
      serialportNote =
        "serialport module loaded but list() API shape not found; serial enumeration unavailable";
    } else {
      serialBackend = "serialport (real)";
    }
  } catch (e) {
    serialBackend = "unavailable";
    serialportNote = `serialport not loadable in MCP process (ABI?): ${
      e instanceof Error ? e.message : String(e)
    }`;
  }

  const result: Record<string, unknown> = {
    cubeProgrammer,
    serialBackend,
  };
  if (serialportNote) result.serialportNote = serialportNote;
  if (verbose) {
    result.probeMethod = "CubeProgrammer CLI -h probe (read-only); serialport static load check";
    result.note =
      "Honest probe: unavailable values mean the capability is not present on this machine, not absent from the tool surface.";
  }
  return result;
}
