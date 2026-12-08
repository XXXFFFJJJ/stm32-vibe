/**
 * 诊断包（模块 11，总计划 §8.2，威胁 T7）。
 * 内容：插件版本、平台、工具链版本、端口列表（脱敏）、最近日志、错误摘要、审计。
 * 导出前必须预览确认；默认不含源码、完整串口数据或密钥。
 */
import { redact } from "../core/redaction";
import { LogEntry, AuditEntry } from "../core/logger";

export const DIAGNOSTIC_PACK_VERSION = 1;

export interface DiagnosticPackInput {
  pluginVersion: string;
  platform: string;
  toolchains: { tool: string; version?: string }[];
  /** 已脱敏展示名的端口。 */
  ports: string[];
  logs: LogEntry[];
  errors: { code: string; message: string; operation: string }[];
  audit: AuditEntry[];
  generatedAt: string;
}

export interface DiagnosticPack {
  packVersion: number;
  pluginVersion: string;
  platform: string;
  toolchains: { tool: string; version?: string }[];
  ports: string[];
  logs: LogEntry[];
  errors: { code: string; message: string; operation: string }[];
  audit: AuditEntry[];
  generatedAt: string;
}

/** 构建诊断包（inputs 已脱敏；导出前再过 sanitize 双层防御）。 */
export function buildDiagnosticPack(input: DiagnosticPackInput): DiagnosticPack {
  return {
    packVersion: DIAGNOSTIC_PACK_VERSION,
    pluginVersion: redact(input.pluginVersion),
    platform: redact(input.platform),
    toolchains: input.toolchains.map((t) => ({
      tool: t.tool,
      version: t.version === undefined ? undefined : redact(t.version),
    })),
    ports: input.ports.map((p) => redact(p)),
    logs: input.logs.map((l) => ({ ...l, message: redact(l.message) })),
    errors: input.errors.map((e) => ({
      code: e.code,
      message: redact(e.message),
      operation: e.operation,
    })),
    audit: input.audit.map((a) => ({ ...a, paramsSummary: redact(a.paramsSummary) })),
    generatedAt: input.generatedAt,
  };
}

/** 导出前预览（人类可读）；敏感内容已脱敏。 */
export function previewDiagnosticPack(pack: DiagnosticPack): string {
  const lines: string[] = [];
  lines.push(`STM32-VIBE diagnostic pack v${pack.packVersion}`);
  lines.push(`Plugin: ${pack.pluginVersion}  Platform: ${pack.platform}`);
  lines.push(`Generated: ${pack.generatedAt}`);
  lines.push("");
  lines.push("Toolchains:");
  for (const t of pack.toolchains) {
    lines.push(`  - ${t.tool}@${t.version ?? "?"}`);
  }
  lines.push("");
  lines.push(`Ports (redacted display names): ${pack.ports.join(", ") || "(none)"}`);
  lines.push("");
  lines.push(`Errors (${pack.errors.length}):`);
  for (const e of pack.errors) {
    lines.push(`  [${e.code}] ${e.operation}: ${e.message}`);
  }
  lines.push("");
  lines.push(`Recent logs (${pack.logs.length}, last 30):`);
  for (const l of pack.logs.slice(-30)) {
    lines.push(`  ${l.timestamp} [${l.channel}/${l.level}] ${l.message}`);
  }
  lines.push("");
  lines.push(`Audit (${pack.audit.length}, last 20):`);
  for (const a of pack.audit.slice(-20)) {
    lines.push(
      `  ${a.timestamp} ${a.operation} → ${a.outcome} (${a.durationMs ?? "—"}ms) ${a.paramsSummary}`,
    );
  }
  lines.push("");
  lines.push(
    "NOTE: diagnostics exclude source code, full serial payloads and secrets by default.",
  );
  return lines.join("\n");
}

/** JSON 序列化（导出文件内容）。 */
export function packToJson(pack: DiagnosticPack): string {
  return JSON.stringify(pack, null, 2);
}
