/** 国际化支持（模块 12，总计划 §4.8）。
 * 第一版：命令/视图标题本地化 + webview 状态文本本地化。 */
export type SupportedLocale = "en" | "zh-cn";

export interface LocalizedStrings {
  [key: string]: string;
}

const EN: LocalizedStrings = {
  "workbench.title": "Workbench",
  "workbench.config": "STM32-VIBE: Show Config",
  "workbench.toolchain.check": "STM32-VIBE: Check Toolchain",
  "workbench.project.create": "STM32-VIBE: Create Project",
  "workbench.diagnostics.export": "STM32-VIBE: Export Diagnostic Pack",
  "workbench.ready": "Workbench ready",
  "workbench.toolchain.checking": "Checking toolchain…",
  "workbench.toolchain.ok": "Toolchain OK",
  "workbench.toolchain.missing": "Toolchain incomplete",
};

const ZH: LocalizedStrings = {
  "workbench.title": "工作台",
  "workbench.config": "STM32-VIBE：显示配置",
  "workbench.toolchain.check": "STM32-VIBE：检查工具链",
  "workbench.project.create": "STM32-VIBE：创建工程",
  "workbench.diagnostics.export": "STM32-VIBE：导出诊断包",
  "workbench.ready": "工作台就绪",
  "workbench.toolchain.checking": "正在检查工具链…",
  "workbench.toolchain.ok": "工具链就绪",
  "workbench.toolchain.missing": "工具链不完整",
};

const LOCALES: Record<SupportedLocale, LocalizedStrings> = { en: EN, "zh-cn": ZH };

export function localize(key: string, locale: SupportedLocale = "en"): string {
  return LOCALES[locale]?.[key] ?? key;
}

export function detectLocale(): SupportedLocale {
  const lang = (typeof process !== "undefined" && process.env?.LANG?.toLowerCase()) || "en";
  return lang.startsWith("zh") ? "zh-cn" : "en";
}
