/**
 * 结构化日志与脱敏（模块 11，总计划 §8.2，威胁 T7）。
 * 纯 TS 内核：LogEntry 模型、RedactionFilter（Token/密码/私钥/个人路径）、
 * 可注入 sink（VS Code OutputChannel 适配在 extension 侧）。
 * 自动脱敏后才进入缓冲与 sink；导出诊断包前再过一遍（双层防御）。
 */
import { redact, redactJson } from "./redaction";

export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  channel: LogChannel;
  level: LogLevel;
  message: string;
  data?: unknown;
  timestamp: string;
  correlationId?: string;
}

export type LogChannel = "Serial" | "Build" | "Flash" | "MCP" | "Debug" | "Audit";

export interface LogSink {
  write(entry: LogEntry): void;
}

export interface AuditEntry {
  operation: string;
  level: LogLevel;
  /** 已脱敏的参数摘要。 */
  paramsSummary: string;
  outcome: "ok" | "error" | "cancelled" | "denied";
  durationMs?: number;
  correlationId?: string;
  timestamp: string;
}

/** 环形日志缓冲 + 脱敏 Logger。 */
export class Logger {
  private readonly entries: LogEntry[] = [];
  private readonly audits: AuditEntry[] = [];
  private readonly maxEntries: number;

  constructor(
    private readonly sink: LogSink,
    maxEntries = 500,
  ) {
    this.maxEntries = maxEntries;
  }

  log(
    channel: LogChannel,
    level: LogLevel,
    message: string,
    data?: unknown,
    correlationId?: string,
  ): void {
    const entry: LogEntry = {
      channel,
      level,
      message: redact(String(message)),
      data: data === undefined ? undefined : redactJson(data),
      timestamp: new Date().toISOString(),
      correlationId,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.shift();
    this.sink.write(entry);
  }

  info(channel: LogChannel, message: string, data?: unknown, correlationId?: string): void {
    this.log(channel, "info", message, data, correlationId);
  }
  warn(channel: LogChannel, message: string, data?: unknown, correlationId?: string): void {
    this.log(channel, "warn", message, data, correlationId);
  }
  error(channel: LogChannel, message: string, data?: unknown, correlationId?: string): void {
    this.log(channel, "error", message, data, correlationId);
  }

  /** 审计条目：工具调用开始/结束、参数摘要、结果、耗时、授权结果。 */
  audit(
    operation: string,
    paramsSummary: string,
    outcome: AuditEntry["outcome"],
    durationMs?: number,
    correlationId?: string,
  ): void {
    const entry: AuditEntry = {
      operation,
      level: outcome === "error" ? "error" : outcome === "denied" ? "warn" : "info",
      paramsSummary: redact(paramsSummary),
      outcome,
      durationMs,
      correlationId,
      timestamp: new Date().toISOString(),
    };
    this.audits.push(entry);
    if (this.audits.length > 200) this.audits.shift();
    // 审计同时进入 MCP 通道（对外调用面最有价值）
    this.log(
      "MCP",
      entry.level,
      `audit ${operation} → ${outcome} (${durationMs ?? "—"}ms)`,
      { params: entry.paramsSummary },
      correlationId,
    );
  }

  recentLogs(n: number): LogEntry[] {
    return this.entries.slice(-Math.max(0, n));
  }
  recentAudits(n: number): AuditEntry[] {
    return this.audits.slice(-Math.max(0, n));
  }
}

/** 频道写入器（channel(name) 返回）。 */
export interface ChannelWriter {
  info(message: string, data?: unknown, correlationId?: string): void;
  warn(message: string, data?: unknown, correlationId?: string): void;
  error(message: string, data?: unknown, correlationId?: string): void;
}

/** 创建绑定频道的写入器。 */
export function channelWriter(
  logger: Logger,
  channel: LogChannel,
): ChannelWriter {
  return {
    info: (m, d, c) => logger.info(channel, m, d, c),
    warn: (m, d, c) => logger.warn(channel, m, d, c),
    error: (m, d, c) => logger.error(channel, m, d, c),
  };
}
