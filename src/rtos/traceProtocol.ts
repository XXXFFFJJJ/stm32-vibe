/**
 * RTOS 追踪数据协议（模块 07，总计划 §4.6）。
 * UART 二进制帧格式：sync, event_type, task_id, timestamp, payload_len, payload, crc8。
 * 优先 SWO/ITM，其次 RTT，最后 UART。
 */
export interface TraceEvent {
  /** 事件类型。 */
  eventType: "task-switch" | "task-create" | "task-delete" | "tick" | "custom";
  /** 任务 ID（0-255）。 */
  taskId: number;
  /** 时间戳（ms 或 tick）。 */
  timestamp: number;
  /** 负载数据。 */
  data?: Uint8Array;
}

const SYNC_BYTE = 0xAA;
const EVENT_TYPES = new Set(["task-switch", "task-create", "task-delete", "tick", "custom"]);

/** UART 帧 payload 上限（单字节长度字段）。 */
export const MAX_PAYLOAD_BYTES = 255;

/** 编码事件为 UART 二进制帧；payload 超限时结构化拒绝（防静默截断）。 */
export function encodeEvent(ev: TraceEvent): Uint8Array {
  const payload = ev.data ?? new Uint8Array(0);
  if (payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error(
      `Trace payload ${payload.length} bytes exceeds frame limit ${MAX_PAYLOAD_BYTES}`,
    );
  }
  const frame = new Uint8Array(8 + payload.length);
  frame[0] = SYNC_BYTE;
  frame[1] = EVENT_TYPES.has(ev.eventType) ? eventTypeToCode(ev.eventType) : 0;
  frame[2] = ev.taskId & 0xff;
  frame[3] = (ev.timestamp >> 24) & 0xff;
  frame[4] = (ev.timestamp >> 16) & 0xff;
  frame[5] = (ev.timestamp >> 8) & 0xff;
  frame[6] = ev.timestamp & 0xff;
  frame[7] = payload.length;
  frame.set(payload, 8);
  // 尾部追加 CRC8
  const full = new Uint8Array(frame.length + 1);
  full.set(frame, 0);
  full[frame.length] = computeCrc8(frame);
  return full;
}

/** 解码 UART 帧 → 事件。 */
export function decodeEvent(raw: Uint8Array): TraceEvent | null {
  if (raw.length < 9 || raw[0] !== SYNC_BYTE) return null;
  const eventType = codeToEventType(raw[1]!);
  const taskId = raw[2]!;
  if (taskId > 255) return null; // 范围校验（复核 #2）
  const timestamp = ((raw[3]! << 24) | (raw[4]! << 16) | (raw[5]! << 8) | raw[6]!) >>> 0;
  const payloadLen = raw[7]!;
  if (payloadLen > MAX_PAYLOAD_BYTES) return null; // 单字节字段上限（复核 #2）
  if (raw.length !== 8 + payloadLen + 1) return null; // 校验 CRC 字节
  const expectedCrc = computeCrc8(raw.subarray(0, 8 + payloadLen));
  if (expectedCrc !== raw[8 + payloadLen]) return null;
  const payload = raw.slice(8, 8 + payloadLen);
  return { eventType, taskId, timestamp, data: payload };
}

function eventTypeToCode(t: string): number {
  switch (t) {
    case "task-switch": return 1;
    case "task-create": return 2;
    case "task-delete": return 3;
    case "tick": return 4;
    case "custom": return 0;
    default: return 0;
  }
}

function codeToEventType(c: number): TraceEvent["eventType"] {
  switch (c) {
    case 1: return "task-switch";
    case 2: return "task-create";
    case 3: return "task-delete";
    case 4: return "tick";
    default: return "custom";
  }
}

function computeCrc8(data: Uint8Array): number {
  let crc = 0;
  for (const b of data) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}
