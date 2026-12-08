/**
 * Context Engine 类型定义（模块 04，总计划 §2.4）。
 * 源标注：所有条目必须来自明确的采集路径；脱敏后返回。
 */
import { LogEntry } from "../core/logger";

export interface SourceAnnotation {
  /** 采集来源标识（如 "workspace-structure"、"gcc-logs"）。 */
  source: string;
  /** ISO 时间戳。 */
  timestamp: string;
  /** 采集耗时（ms）。 */
  collectedInMs?: number;
}

export interface FileContext {
  filePath: string;
  content: string;
  lines: number;
  sizeBytes: number;
  /** 语言检测（C/H/CMake/unknown）。 */
  language: string;
  /** 内容因超过 maxFileBytes 被截断（审查 #6：如实标注）。 */
  truncated?: boolean;
}

export interface WorkspaceContext {
  root: string;
  /** 顶层目录名列表（脱敏后）。 */
  dirs: string[];
  /** CMake 工程元信息（chip/framework/templateId）。 */
  project: {
    buildSystem?: string;
    chip?: string;
    framework?: string;
    templateId?: string;
    templateVersion?: string;
  } | null;
  /** 已采集的源文件（受数量上限约束）。 */
  files: FileContext[];
  /** 采集统计：跳过原因。 */
  skipped?: { reason: string; count: number }[];
  source: SourceAnnotation;
}

export interface LogContext {
  /** 结构化日志（已脱敏）。 */
  entries: LogEntry[];
  source: SourceAnnotation;
}

export interface BuildContext {
  state: "not-configured" | "configured" | "built";
  preset: string | null;
  /** 最近一次构建的结构化问题。 */
  problems: { file: string; line: number; column: number; severity: string; message: string }[];
  lastBuiltAt: string | null;
  source: SourceAnnotation;
}

export interface ContextResult {
  workspace: WorkspaceContext;
  functions?: {
    logContext?: LogContext;
    buildContext?: BuildContext;
  };
}

/** 裁剪配置。 */
export interface PruneConfig {
  /** 最多采集文件数。 */
  maxFiles: number;
  /** 单文件最大字节数（超出截断）。 */
  maxFileBytes: number;
  /** 跳过路径模式（glob 风格前缀匹配）。 */
  ignorePatterns: string[];
  /** 最多返回日志条数。 */
  maxLogs: number;
}

export const DEFAULT_PRUNE: PruneConfig = {
  maxFiles: 20,
  maxFileBytes: 8192,
  ignorePatterns: [
    "build/",
    ".git/",
    "node_modules/",
    ".cache/",
    ".vscode/",
    // 凭据与敏感文件：默认不进上下文（威胁 T3/T6）
    "*.env",
    "*.pem",
    "*.key",
    "*.p12",
    "id_rsa*",
    "*.keystore",
    "*.elf",
    "*.bin",
    "*.hex",
    "*.o",
    "*.d",
  ],
  maxLogs: 100,
};
