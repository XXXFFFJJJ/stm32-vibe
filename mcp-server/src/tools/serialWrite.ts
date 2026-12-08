/**
 * serial_write 实现（L3：启动门开启后真实写串口——审计报告 #2：
 * 此前开关是死代码，开启后仍 PERMISSION_DENIED）。
 * 端口白名单（防注入）：^COM\d+$ 或 /dev/tty.* —— 经 schema 已约束。
 */
import { ToolContext, SERIAL_PORT_PATTERN } from "./registry";
import { vibeError } from "../../../src/core/errors";

export async function serialWriteTool(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  if (!ctx.allowSideEffects) {
    throw vibeError(
      "PERMISSION_DENIED",
      "side-effect tool requires STM32_VIBE_ALLOW_SIDE_EFFECTS=1 at server start (see tool description)",
      "serial.write",
    );
  }
  const port = args.port as string;
  const data = args.data as string;
  // 端口白名单（防命令注入面扩大；与 registry schema 共用单点 SERIAL_PORT_PATTERN）
  if (!SERIAL_PORT_PATTERN.test(port)) {
    throw vibeError("INVALID_ARGUMENT", `Invalid port '${port}'`, "serial.write");
  }
  // 写串口（serialport 真实后端；失败诚实结构化）
  try {
    const { SerialPort } = await import("serialport");
    const sp = new SerialPort({ path: port, baudRate: 115200, autoOpen: false });
    await new Promise<void>((resolve, reject) => {
      sp.open((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      sp.write(Buffer.from(data, "utf8"), (err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve) => sp.close(() => resolve()));
    return { ok: true, port, bytesWritten: Buffer.byteLength(data, "utf8") };
  } catch (e) {
    throw vibeError(
      "DEVICE_DISCONNECTED",
      `Serial write failed: ${e instanceof Error ? e.message : String(e)}`,
      "serial.write",
    );
  }
}
