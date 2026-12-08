/**
 * VS Code SecretStorage 适配器（模块 10）。
 * 密钥绝不出现在 settings.json、Webview 或日志。
 */
import * as vscode from "vscode";
import { SecretStore, isAllowedSecretKey } from "./secrets";

export function createVsCodeSecretStore(
  context: vscode.ExtensionContext,
): SecretStore {
  return {
    async get(key) {
      if (!isAllowedSecretKey(key)) return undefined;
      return context.secrets.get(key);
    },
    async set(key, value) {
      if (!isAllowedSecretKey(key)) {
        throw new Error(`secret key '${key}' is not in the allowlist`);
      }
      await context.secrets.store(key, value);
    },
    async delete(key) {
      if (!isAllowedSecretKey(key)) return;
      await context.secrets.delete(key);
      void vscode;
    },
    async keys() {
      // SecretStorage 无列举 API；返回白名单中的已知键供诊断展示。
      // 注：这里不承诺"已存的键"，仅展示允许清单，避免泄漏存在性。
      return [];
    },
  };
}
