/** 模板版本迁移（模块 15，总计划 §4）。
 * 从 templateId@oldVersion 迁移到 templateId@newVersion；
 * 迁移前预览 Diff；用户代码区（USER CODE）不被覆盖。 */
import { vibeError } from "../core/errors";

export interface MigrationStep {
  fromVersion: string;
  toVersion: string;
  description: string;
  /** 会将哪些文件纳入 Diff 预览。 */
  files: string[];
}

export interface MigrationPlan {
  templateId: string;
  fromVersion: string;
  toVersion: string;
  steps: MigrationStep[];
}

const MIGRATIONS: Record<string, MigrationStep[]> = {
  "stm32-hal": [
    {
      fromVersion: "0.9.0",
      toVersion: "1.0.0",
      description: "CMake presets 重构（移除旧 preset 格式）",
      files: ["CMakePresets.json", "cmake/gcc-arm-none-eabi.cmake"],
    },
  ],
  "stm32-ll": [
    {
      fromVersion: "0.9.0",
      toVersion: "1.0.0",
      description: "链接脚本标准化（区域名统一）",
      files: ["ld/stm32f103c8t6.ld"],
    },
  ],
};

export function planMigration(templateId: string, fromVersion: string, toVersion: string): MigrationPlan {
  if (fromVersion === toVersion) {
    throw vibeError("INVALID_ARGUMENT", `No migration needed: ${fromVersion} → ${toVersion}`, "project.migration");
  }
  const steps = MIGRATIONS[templateId];
  if (!steps) {
    throw vibeError("INVALID_ARGUMENT", `No migration path for template '${templateId}'`, "project.migration");
  }
  const applicable = steps.filter((s) => s.fromVersion === fromVersion && s.toVersion === toVersion);
  if (applicable.length === 0) {
    throw vibeError("INVALID_ARGUMENT", `No migration path ${templateId}@${fromVersion} → ${toVersion}`, "project.migration");
  }
  return { templateId, fromVersion, toVersion, steps: applicable };
}
