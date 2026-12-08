/**
 * 工程模板注册表（模块 02/04，总计划 §5、§4.2）。
 * 首批只承诺实际编译验证过的芯片/框架组合；系列列表只是路线图。
 * templateId / templateVersion 用于迁移（模块 15）。
 */
export type TemplateId = "stm32-hal" | "stm32-ll";

export interface TemplateInfo {
  id: TemplateId;
  version: string;
  chip: string;
  description: string;
}

export const TEMPLATES: Record<TemplateId, TemplateInfo> = {
  "stm32-hal": {
    id: "stm32-hal",
    version: "1.0.0",
    chip: "STM32F103C8T6",
    description: "CubeMX-style HAL工程中筛：CMake + CMSIS + HAL库",
  },
  "stm32-ll": {
    id: "stm32-ll",
    version: "1.0.0",
    chip: "STM32F103C8T6",
    description: "LL 库极简模板：启动文件 + 系统时钟 + GPIO 打印",
  },
};

/** 支持的芯片（路线图；每个型号进入支持列表前必须真实构建验证）。 */
export const TEMPLATE_CHIPS = [
  { chip: "STM32F103C8T6", family: "F1", flashKb: 64, ramKb: 20, verifiedBuild: false },
] as const;

/** 模板生成所需的目标参数。 */
export interface ProjectScaffold {
  projectName: string;
  chip: string;
  framework: "hal" | "ll";
  /** 输出根目录（必须在工作区内）。 */
  outDir: string;
}
