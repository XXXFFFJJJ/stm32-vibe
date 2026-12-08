import { describe, it, expect } from "vitest";
import { encodeEvent, decodeEvent } from "../../src/rtos/traceProtocol";
import { TraceCollector } from "../../src/rtos/collector";

describe("trace protocol", () => {
  it("编码→解码往返一致（task-switch 事件）", () => {
    const ev = { eventType: "task-switch" as const, taskId: 2, timestamp: 12345, data: new Uint8Array([1, 2, 3]) };
    const raw = encodeEvent(ev);
    const decoded = decodeEvent(raw);
    expect(decoded).not.toBeNull();
    expect(decoded!.eventType).toBe("task-switch");
    expect(decoded!.taskId).toBe(2);
    expect(decoded!.timestamp).toBe(12345);
    expect(Array.from(decoded!.data!)).toEqual([1, 2, 3]);
  });

  it("CRC 校验：损坏帧被拒", () => {
    const ev = { eventType: "tick" as const, taskId: 0, timestamp: 0 };
    const raw = encodeEvent(ev);
    raw[raw.length - 1] ^= 0xff; // 翻转 CRC 字节
    expect(decodeEvent(raw)).toBeNull();
  });

  it("短帧 / 错 sync 字节被拒", () => {
    expect(decodeEvent(new Uint8Array([0xBB]))).toBeNull();
    expect(decodeEvent(new Uint8Array([0xAA, 1, 2, 3, 4, 5, 6, 7, 0]))).toBeNull();
  });

  it("所有事件类型编码往返", () => {
    for (const t of ["task-switch", "task-create", "task-delete", "tick", "custom"] as const) {
      const raw = encodeEvent({ eventType: t, taskId: 1, timestamp: 99 });
      const d = decodeEvent(raw);
      expect(d!.eventType).toBe(t);
    }
  });
});

describe("trace collector", () => {
  it("统计任务切换数与时间范围", () => {
    const c = new TraceCollector();
    c.push({ eventType: "task-switch", taskId: 1, timestamp: 10 });
    c.push({ eventType: "task-switch", taskId: 1, timestamp: 20 });
    c.push({ eventType: "task-switch", taskId: 2, timestamp: 15 });
    const stats = c.taskStats();
    expect(stats[0]!.switches).toBe(2);
    expect(stats[1]!.switches).toBe(1);
    expect(stats[0]!.firstSeen).toBe(10);
    expect(stats[0]!.lastSeen).toBe(20);
  });

  it("时间轴返回最近 N", () => {
    const c = new TraceCollector();
    for (let i = 0; i < 100; i++) c.push({ eventType: "tick", taskId: 0, timestamp: i });
    const tl = c.timeline(10);
    expect(tl).toHaveLength(10);
    expect(tl[0]!.timestamp).toBe(90);
  });
});

describe("trace payload limit (audit fix)", () => {
  it("payload > 255 字节 → 结构化拒绝（不静默截断）", () => {
    expect(() =>
      encodeEvent({ eventType: "custom", taskId: 1, timestamp: 0, data: new Uint8Array(256) }),
    ).toThrow(/exceeds frame limit/);
    expect(() =>
      encodeEvent({ eventType: "custom", taskId: 1, timestamp: 0, data: new Uint8Array(255) }),
    ).not.toThrow();
  });
});
