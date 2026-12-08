/**
 * serial_read 实现（模块 14，只读批）。
 * 串口后端为可选依赖：本进程（纯 Node ABI）可安全加载 serialport，
 * 但硬件验证未执行前以诚实结构化错误收尾，不假装有连接。
 */
import { ToolContext } from "./registry";
import { vibeError } from "../../../src/core/errors";

export async function serialRead(
  args: Record<string, unknown>,
  _ctx: ToolContext,
): Promise<unknown> {
  const maxBytes = (args.maxBytes as number) ?? 4096;

  // serialport v13：list 是 SerialPort 的静态方法（顶层导出已移除）
  let listFn: (() => Promise<{ path: string; manufacturer?: string }[]>) | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sp = require("serialport") as { SerialPort?: { list: () => Promise<{ path: string; manufacturer?: string }[]> } };
    listFn = sp.SerialPort?.list;
  } catch {
    listFn = undefined;
  }

  if (!listFn) {
    return {
      ok: false,
      ports: [],
      note: "serialport not loadable in MCP server context; serial read unavailable",
      maxBytes,
    };
  }

  let ports: { path: string; manufacturer?: string }[];
  try {
    ports = await listFn();
  } catch (e) {
    throw vibeError(
      "DEVICE_DISCONNECTED",
      `Port enumeration failed: ${e instanceof Error ? e.message : String(e)}`,
      "serial.list",
    );
  }

  if (ports.length === 0) {
    return {
      ok: false,
      ports: [],
      note: "no serial ports found",
      maxBytes,
    };
  }

  const target = (args.port as string) ?? ports[0]!.path;
  const match = ports.find((p) => p.path === target);
  if (!match) {
    throw vibeError(
      "DEVICE_DISCONNECTED",
      `Port '${target}' not found; available: ${ports.map((p) => p.path).join(", ")}`,
      "serial.read",
    );
  }

  // 读取需要打开端口（写权限风险）：MCP 进程无硬件验证 → 明确拒绝半开状态
  return {
    ok: false,
    port: target,
    ports: ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer })),
    note: "opening ports for read requires device verification (pending); use extension serial panel in the meantime",
    maxBytes,
  };
}
