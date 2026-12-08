/**
 * 工程生成器（模块 04，总计划 §4.2 模板分层）。
 * 分层：CMSIS/启动文件/链接脚本、HAL/LL、板级配置与用户代码。
 * 本文件生成最小可编译骨架；HAL/LL 库源码以"源码需随 CubeMX 固件包带走"
 * 为前提——生成器产出引用清单，不内置大体积库源码（避免维护漂移）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { vibeError } from "../core/errors";
import { assertPathAllowed } from "../security/pathBoundary";
import { ProjectScaffold, TemplateId } from "./templates";

export interface GeneratedFile {
  relativePath: string;
  content: string;
  /** 是否由模板生成（迁移时不可覆盖已存在文件，除非用户确认）。 */
  generated: boolean;
}

export interface GenerateResult {
  projectName: string;
  chip: string;
  framework: "hal" | "ll";
  files: GeneratedFile[];
  correlationId: string;
}

/** 生成工程骨架（不写盘）；写盘由调用方安全应用（见 security/patch）。 */
export function generateProject(scaffold: ProjectScaffold): GenerateResult {
  validateScaffold(scaffold);
  const files = buildFiles(scaffold);
  return {
    projectName: scaffold.projectName,
    chip: scaffold.chip,
    framework: scaffold.framework,
    files,
    correlationId: `gen-${Date.now().toString(36)}`,
  };
}

/** 生成并把文件写盘（经路径边界校验；原子：先 staging 全部成功再落位）。 */
export async function generateProjectToDisk(
  workspaceRoot: string,
  scaffold: ProjectScaffold,
): Promise<GenerateResult> {
  const result = generateProject(scaffold);
  const resolved = path.resolve(workspaceRoot, scaffold.outDir);

  // 审计（原子性）：直接逐文件 writeFile 时中途失败会留下半个工程。
  // 改为 staging 落盘（临时目录在 resolved 内、随边界校验）→ 全部写成功后
  // 逐个 rename 落位；任一失败即清理 staging 且不动已落位之外的任何文件。
  const staging = path.join(resolved, `.staging-${result.correlationId}`);
  type Target = { staged: string; target: string };
  const targets: Target[] = [];

  // 边界校验先行（审计：此前 mkdir(resolved) 会在越界 outDir 下先建目录再被拒，
  // 留下 tmp/escape 空目录）——全部目标过边界后才动任何文件系统状态。
  for (const f of result.files) {
    await assertPathAllowed(workspaceRoot, path.join(resolved, f.relativePath));
  }

  try {
    await fs.promises.mkdir(staging, { recursive: true });
    for (const f of result.files) {
      const target = path.join(resolved, f.relativePath);
      const staged = path.join(staging, f.relativePath);
      await fs.promises.mkdir(path.dirname(staged), { recursive: true });
      await fs.promises.writeFile(staged, f.content, "utf8");
      targets.push({ staged, target });
    }

    // 预检（commit 前全量校验，rename 阶段不再有可失败的目录问题）：
    // 目标父目录全部建好；目标若是目录（rename 必失败）→ 先拒，避免半落位。
    for (const t of targets) {
      await fs.promises.mkdir(path.dirname(t.target), { recursive: true });
      let stats: fs.Stats | undefined;
      try {
        stats = await fs.promises.stat(t.target);
      } catch {
        stats = undefined;
      }
      if (stats && stats.isDirectory()) {
        throw vibeError(
          "INVALID_ARGUMENT",
          `Target '${t.target}' exists as a directory; refusing to overwrite (atomic commit aborted before any placement)`,
          "project.generate",
          { target: t.target },
        );
      }
    }

    // commit：逐文件 rename（覆盖前备份既有文件到 staging，失败可回滚）
    const placed: Target[] = [];
    try {
      for (const t of targets) {
        if (fs.existsSync(t.target)) {
          await fs.promises.copyFile(t.target, `${t.staged}.bak`);
        }
        await fs.promises.rename(t.staged, t.target);
        placed.push(t);
      }
      // commit 成功：staging（含备份）整体清理
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    } catch (e) {
      // 回滚：恢复已备份的既有文件，删除本次新建的文件，再清理 staging
      for (const t of placed) {
        const bak = `${t.staged}.bak`;
        if (fs.existsSync(bak)) {
          await fs.promises.rename(bak, t.target).catch(() => undefined);
        } else {
          await fs.promises.unlink(t.target).catch(() => undefined);
        }
      }
      throw e;
    }
  } catch (e) {
    // 失败清理：staging（含备份）整体移除，目标树保持调用前状态
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return result;
}

function validateScaffold(s: ProjectScaffold): void {
  if (!/^[A-Za-z0-9_-]+$/.test(s.projectName)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Invalid project name '${s.projectName}' (alphanumeric, '-', '_' only)`,
      "project.validate",
    );
  }
  if (!["hal", "ll"].includes(s.framework)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Unknown framework '${s.framework}'; must be 'hal' or 'll'`,
      "project.validate",
    );
  }
  if (s.chip !== "STM32F103C8T6") {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Chip '${s.chip}' is not in the verified first-chip scope (STM32F103C8T6 only in M1)`,
      "project.validate",
      { chip: s.chip },
    );
  }
}

/* ---------- 文件内容 ---------- */

function buildFiles(s: ProjectScaffold): GeneratedFile[] {
  return [
    {
      relativePath: "CMakeLists.txt",
      content: cmakeLists(s),
      generated: true,
    },
    {
      relativePath: "CMakePresets.json",
      content: presets(),
      generated: true,
    },
    {
      relativePath: `cmake/gcc-arm-none-eabi.cmake`,
      content: toolchainFile(),
      generated: true,
    },
    {
      relativePath: "src/main.c",
      content: mainC(s),
      generated: true,
    },
    {
      relativePath: "README.md",
      content: readme(s),
      generated: true,
    },
    {
      relativePath: ".gitignore",
      content: ["build/", "*.elf", "*.bin", "*.hex", ".cache/"].join("\n"),
      generated: true,
    },
    {
      // cortex-debug 启动配置（借鉴 bmd-studio/cortex-debug 模式：生成的工程开箱即用调试）
      relativePath: ".vscode/launch.json",
      content: launchJson(s),
      generated: true,
    },
    {
      relativePath: `ld/${s.chip.toLowerCase()}.ld`,
      content: linkerScript(s),
      generated: true,
    },
  ];
}

/** cortex-debug 启动配置（servertype=openocd；用户装 cortex-debug 扩展后即用）。 */
function launchJson(s: ProjectScaffold): string {
  return JSON.stringify(
    {
      version: "0.2.0",
      configurations: [
        {
          name: `STM32 Debug (${s.chip})`,
          type: "cortex-debug",
          request: "launch",
          servertype: "openocd",
          cmsisPack: { device: `${s.chip.split("STM32")[1] ?? "F103C8T6"}` },
          executable: "\${workspaceFolder}/build/\${workspaceFolderBasename}.elf",
          configFiles: ["interface/cmsis-dap.cfg", "target/stm32f1x.cfg"],
          symbolFiles: ["\${workspaceFolder}/build/\${workspaceFolderBasename}.elf"],
        },
      ],
    },
    null,
    2,
  );
}

/**
 * 链接脚本（区域来自 STM32F103Cx 数据手册：Flash 64KB @0x08000000、RAM 20KB @0x20000000）。
 * 属标准区域定义，非寄存器级编造数据。
 */
function linkerScript(s: ProjectScaffold): string {
  return `/* ${s.chip} linker script — STM32-VIBE generated */
MEMORY
{
  FLASH (rx)      : ORIGIN = 0x08000000, LENGTH = 64K
  RAM (rwx)       : ORIGIN = 0x20000000, LENGTH = 20K
}

ENTRY(Reset_Handler)

SECTIONS
{
  .text :
  {
    . = ALIGN(4);
    KEEP(*(.isr_vector))
    *(.text*)
    *(.rodata*)
    . = ALIGN(4);
    _etext = .;
  } >FLASH

  .data :
  {
    . = ALIGN(4);
    _sdata = .;
    *(.data*)
    . = ALIGN(4);
    _edata = .;
  } >RAM AT >FLASH

  .bss :
  {
    . = ALIGN(4);
    _sbss = .;
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
  } >RAM

  _estack = ORIGIN(RAM) + LENGTH(RAM);
  _sstack = _estack - 0x400;
  .stack (NOLOAD) :
  {
    *(.stack*)
  } >RAM
}
`;
}

function cmakeLists(s: ProjectScaffold): string {
  return `cmake_minimum_required(VERSION 3.22)
project(${s.projectName} C CXX ASM)

enable_language(C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

# MCU: ${s.chip}
set(MCU_FLAGS "-mcpu=cortex-m3 -mfloat-abi=soft -ffunction-sections -fdata-sections -fno-common -fmessage-length=0")
set(LINKER_SCRIPT "\${CMAKE_SOURCE_DIR}/ld/${s.chip.toLowerCase()}.ld")

# 工具链前缀
set(CROSS_COMPILE arm-none-eabi-)

# 源码
set(SOURCES
  src/main.c
)

# 启动文件与 CMSIS：由用户提供（STM32CubeF1 固件包）或模板占位
# HAL 库：${s.framework === "hal" ? "CubeMX 生成或 CubeMX 导出 + CMake 适配" : "无需 HAL，使用 LL 寄存器直写"}

add_executable(${s.projectName} \${SOURCES})
target_compile_options(${s.projectName} PRIVATE \${MCU_FLAGS})
target_link_options(${s.projectName} PRIVATE -T"\${LINKER_SCRIPT}" -Wl,--gc-sections -Wl,--mapfile=\${CMAKE_BINARY_DIR}/\${PROJECT_NAME}.map)
set_target_properties(${s.projectName} PROPERTIES SUFFIX ".elf")

# 依赖映射（compile_commands.json 供 IntelliSense）
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
`;
}

function presets(): string {
  return JSON.stringify(
    {
      version: 3,
      configurePresets: [
        {
          name: "default",
          hidden: true,
          generator: "Ninja",
          binaryDir: "${sourceDir}/build/${presetName}",
          toolchainFile: "${sourceDir}/cmake/gcc-arm-none-eabi.cmake",
          cacheVariables: { CMAKE_EXPORT_COMPILE_COMMANDS: "ON" },
        },
        {
          name: "Debug",
          inherits: "default",
          cacheVariables: { CMAKE_BUILD_TYPE: "Debug" },
        },
        {
          name: "Release",
          inherits: "default",
          cacheVariables: { CMAKE_BUILD_TYPE: "Release" },
        },
      ],
      buildPresets: [
        { name: "Debug", configurePreset: "Debug" },
        { name: "Release", configurePreset: "Release" },
      ],
    },
    null,
    2,
  );
}

function toolchainFile(): string {
  return `# STM32-VIBE generated cross toolchain file (gcc-arm-none-eabi)
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)
set(CMAKE_C_COMPILER arm-none-eabi-gcc)
set(CMAKE_CXX_COMPILER arm-none-eabi-g++)
set(CMAKE_ASM_COMPILER arm-none-eabi-as)
set(CMAKE_AR arm-none-eabi-ar)
set(CMAKE_RANLIB arm-none-eabi-ranlib)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
`;
}

function mainC(s: ProjectScaffold): string {
  if (s.framework === "hal") {
    return `/**
 * ${s.projectName} — ${s.chip} HAL 模板入口。
 * 需要 CubeMX 或 CubeF1 固件包提供 stm32f1xx_hal_conf.h 与 HAL 库源码。
 * Generated by STM32-VIBE (template stm32-hal@1.0.0)
 */
#include "stm32f1xx_hal.h"

int main(void)
{
    HAL_Init();
    SystemClock_Config();
    MX_GPIO_Init();

    while (1) {
        HAL_GPIO_TogglePin(GPIOC, GPIO_PIN_13);
        HAL_Delay(500);
    }
}
`;
  }
  return `/**
 * ${s.projectName} — ${s.chip} LL/bare-metal 模板入口。
 * Generated by STM32-VIBE (template stm32-ll@1.0.0)
 */
#include <stm32f1xx.h>

int main(void)
{
    /* 默认系统时钟 72MHz（GPIO 翻转示例） */
    RCC->APB2ENR |= RCC_APB2ENR_IOPCEN;

    GPIOC->BSRR = GPIO_BSRR_BS13;        /* PC13 ON (LED ON) */
    for (volatile int i = 0; i < 800000; i++) { }
    GPIOC->BSRR = GPIO_BSRR_BR13;        /* PC13 OFF (LED OFF) */
    for (volatile int i = 0; i < 800000; i++) { }

    return 0;
}
`;
}

function readme(s: ProjectScaffold): string {
  return `# ${s.projectName}

- Chip: ${s.chip}
- Framework: ${s.framework === "hal" ? "HAL (CubeMX / CubeF1 required)" : "LL/bare-metal"}
- Generated by STM32-VIBE (templateId: stm32-${s.framework}@1.0.0)

## Build

\`\`\`bash
cmake --preset Debug
cmake --build --preset Debug
\`\`\`

## Notes

- 模板分层：CMSIS/启动文件/链接脚本（用户从 CubeF1 提供）+ 板级配置。本次生成骨架不含 HAL/LL 库源码，需从 CubeMX 或 CubeF1 导出补齐，模板已给出引用说明。
- \`arm-none-eabi-gcc\`、\`cmake\`、\`ninja\` 必须在 PATH 上（STM32-VIBE 工具链检测命令会校验）。
- 链接脚本 \`ld/${s.chip.toLowerCase()}.ld\` 需从 CubeMX 生成或 CubeF1 包提供（模板不内置，避免许可证与版本漂移）。
`;
}

export function templateIdOf(s: ProjectScaffold): TemplateId {
  return s.framework === "hal" ? "stm32-hal" : "stm32-ll";
}
