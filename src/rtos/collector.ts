/** RTOS 事件采集与统计（模块 07）。 */
import { TraceEvent } from "./traceProtocol";

export interface TaskStats {
  taskId: number;
  switches: number;
  totalTimeMs: number;
  firstSeen: number;
  lastSeen: number;
}

export class TraceCollector {
  private events: TraceEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents = 10_000) {
    this.maxEvents = maxEvents;
  }

  push(ev: TraceEvent): void {
    this.events.push(ev);
    if (this.events.length > this.maxEvents) this.events.shift();
  }

  /** 任务切换频率统计。 */
  taskStats(): TaskStats[] {
    const map = new Map<number, TaskStats>();
    for (const ev of this.events) {
      let s = map.get(ev.taskId);
      if (!s) {
        s = { taskId: ev.taskId, switches: 0, totalTimeMs: 0, firstSeen: ev.timestamp, lastSeen: ev.timestamp };
        map.set(ev.taskId, s);
      }
      if (ev.eventType === "task-switch") s.switches++;
      s.lastSeen = ev.timestamp;
    }
    return [...map.values()].sort((a, b) => a.taskId - b.taskId);
  }

  /** 时间轴（最近 N 个事件）。 */
  timeline(n: number): TraceEvent[] {
    return this.events.slice(-Math.max(0, n));
  }

  get eventCount(): number {
    return this.events.length;
  }
}
