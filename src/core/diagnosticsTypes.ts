/**
 * 诊断数据结构（问题 03/06 共用）。
 * Problem 用于 Problems 面板；Diagnostics 用于 AI 证据包。
 */

export interface Problem {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  message: string;
  source: string;
}

export interface DiagnosticsEntry {
  problem: Problem;
  /** 来源工具（如 "gcc"）。 */
  tool: string;
  /** ISO 时间戳。 */
  timestamp: string;
  /** correlationId（构建/请求链）。 */
  correlationId?: string;
}
