/**
 * VS Code 配置适配器：把 vscode.workspace 配置接到纯 schema 层。
 * 只读为主；写入由显式命令调用，且写入前校验。
 */
import * as vscode from "vscode";
import {
  validateSettings,
  DEFAULT_SETTINGS,
  VibeSettings,
} from "./schema";

export class VscodeConfig {
  /** 读取并校验当前工作区配置；非法值回退默认值并警告。 */
  static read(folder?: vscode.WorkspaceFolder): VibeSettings {
    const cfg = vscode.workspace.getConfiguration("stm32Vibe", folder?.uri);
    const raw: Record<string, unknown> = {};
    for (const name of [
      "toolchainTimeoutMs",
      "buildParallelism",
      "serialBufferLines",
      "serialFlushIntervalMs",
      "openocdConfigPath",
    ]) {
      const v = cfg.get(name);
      // schema 未声明时 VS Code 可能返回键名字符串（实测 bug）——类型防御
      raw[name] = typeof v === "number" || typeof v === "string" ? v : undefined;
    }
    const result = validateSettings(raw);
    if (!result.ok) {
      void vscode.window.showWarningMessage(
        `STM32-VIBE: invalid settings (${result.errors
          .map((e) => `${e.key}: ${e.message}`)
          .join("; ")}), falling back to defaults`,
      );
      return { ...DEFAULT_SETTINGS } as VibeSettings;
    }
    return { ...DEFAULT_SETTINGS, ...result.settings } as VibeSettings;
  }

  /** 写入（仅工作区作用域或全局，由 caller 决定 target）。写前校验。 */
  static async write(
    values: Partial<VibeSettings>,
    target: vscode.ConfigurationTarget,
  ): Promise<void> {
    const result = validateSettings(values);
    if (!result.ok) {
      throw new Error(
        `invalid settings: ${result.errors.map((e) => `${e.key}: ${e.message}`).join("; ")}`,
      );
    }
    const cfg = vscode.workspace.getConfiguration("stm32Vibe");
    for (const [key, value] of Object.entries(result.settings)) {
      await cfg.update(key, value, target);
    }
  }
}
