/**
 * 插件配置 schema（模块 10）。
 * 纯 TS：定义允许键、类型与校验。未知键/类型错误一律拒绝（fail-closed）。
 * 密钥绝不走这里——只进 SecretStorage（见 secrets.ts 的白名单）。
 */
export interface VibeSettings {
  /** 默认工具链检测超时（ms）。 */
  toolchainTimeoutMs: number;
  /** 构建任务默认并行度。 */
  buildParallelism: number;
  /** 串口环形缓冲行数。 */
  serialBufferLines: number;
  /** 串口批量刷新间隔（ms）。 */
  serialFlushIntervalMs: number;
  /** OpenOCD 配置脚本（路径在工作区内）。 */
  openocdConfigPath?: string;
}

export const VIBE_SETTINGS_KEY = "stm32Vibe";
export const VIBE_SETTING_NAMES = [
  "toolchainTimeoutMs",
  "buildParallelism",
  "serialBufferLines",
  "serialFlushIntervalMs",
  "openocdConfigPath",
] as const;

export type SettingType =
  | "number"
  | "boolean"
  | "string"
  | "string[]";

export const SETTING_TYPES: Record<string, SettingType> = {
  toolchainTimeoutMs: "number",
  buildParallelism: "number",
  serialBufferLines: "number",
  serialFlushIntervalMs: "number",
  openocdConfigPath: "string",
};

export interface ValidationError {
  key: string;
  message: string;
}

/** 校验一段原始设置（来自 Global/Workspace settings 或 MCP 参数）。 */
export function validateSettings(raw: unknown): { ok: true; settings: Partial<VibeSettings> } | { ok: false; errors: ValidationError[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: [{ key: "(root)", message: "settings must be an object" }] };
  }
  const src = raw as Record<string, unknown>;
  const errors: ValidationError[] = [];
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(src)) {
    if (!(VIBE_SETTING_NAMES as readonly string[]).includes(key)) {
      errors.push({ key, message: `unknown setting '${key}'` });
      continue;
    }
    const expected = SETTING_TYPES[key];
    if (!checkType(value, expected)) {
      errors.push({ key, message: `'${key}' must be of type ${expected}` });
      continue;
    }
    if (expected === "number" && (typeof value === "number")) {
      if (!Number.isFinite(value) || value <= 0) {
        errors.push({ key, message: `'${key}' must be a positive finite number` });
        continue;
      }
    }
    out[key] = value;
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, settings: out as Partial<VibeSettings> };
}

/** 合并默认值。 */
export const DEFAULT_SETTINGS: Required<Omit<VibeSettings, "openocdConfigPath">> & { openocdConfigPath: string | undefined } = {
  toolchainTimeoutMs: 60_000,
  buildParallelism: 4,
  serialBufferLines: 50_000,
  serialFlushIntervalMs: 16,
  openocdConfigPath: undefined,
};

function checkType(value: unknown, expected: SettingType): boolean {
  if (expected === "number") return typeof value === "number";
  if (expected === "boolean") return typeof value === "boolean";
  if (expected === "string") return typeof value === "string";
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}
