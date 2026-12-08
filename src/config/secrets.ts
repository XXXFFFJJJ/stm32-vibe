/**
 * SecretStorage 封装（模块 10，威胁 T3）。
 * 接口为纯 TS；VS Code 适配器由 extension 装配注入。
 *
 * 凭据白名单：只允许插件自身确实需要的设备/服务凭据。
 * 不保存外部 AI 客户端的模型 API Key（架构决策 §2.3）。
 */
export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** 列出已存键名（不含值，供诊断包展示）。 */
  keys(): Promise<string[]>;
}

/** 允许的凭据键。白名单式：不在表内的一律拒绝写入。 */
export const ALLOWED_SECRET_KEYS = [
  "stm32.openocd.configPath",
  "stm32.jlink.serial",
  "stm32.serial.defaultPort",
] as const;

export type SecretKey = (typeof ALLOWED_SECRET_KEYS)[number];

export function isAllowedSecretKey(key: string): key is SecretKey {
  return (ALLOWED_SECRET_KEYS as readonly string[]).includes(key);
}

/** 纯接口实现：内存假 store（测试用）。 */
export function createInMemorySecretStore(
  seed: Record<string, string> = {},
): SecretStore {
  const map = new Map(Object.entries(seed));
  return {
    async get(key) {
      return map.get(key);
    },
    async set(key, value) {
      if (!isAllowedSecretKey(key)) {
        throw new Error(`secret key '${key}' is not in the allowlist`);
      }
      if (value.length === 0) map.delete(key);
      else map.set(key, value);
    },
    async delete(key) {
      map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
  };
}
