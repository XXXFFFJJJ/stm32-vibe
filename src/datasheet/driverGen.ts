/**
 * 寄存器 JSON → C 驱动代码生成（模块 08）。
 * 从已验证的寄存器结构生成 .h（地址常量 + 位掩码）和 .c（初始化函数）。
 * 生成的代码经 arm-none-eabi-gcc -fsyntax-only 验证（不在本模块内，由 build 侧调用）。
 */
import { PeripheralRegisters } from "./registerSchema";

export interface GeneratedDriver {
  header: string;
  source: string;
  /** 生成了多少个寄存器/字段。 */
  stats: { registers: number; fields: number; verified: number; unverified: number };
}

/** 为一组外设寄存器生成 C 头文件。 */
export function generateHeader(registers: PeripheralRegisters[]): string {
  const lines: string[] = [];
  lines.push("/* STM32-VIBE auto-generated driver header — DO NOT EDIT MANUALLY */");
  lines.push(`/* Source: ${registers.map((r) => r.registers[0]?.source).filter(Boolean).join(", ")} */`);
  lines.push("#ifndef STM32_VIBE_DRIVER_H");
  lines.push("#define STM32_VIBE_DRIVER_H");
  lines.push('#include <stdint.h>');
  lines.push("#include <stm32f1xx.h>");
  lines.push("");

  for (const periph of registers) {
    lines.push(`/* ${periph.peripheral} @ 0x${periph.baseAddress.toString(16)} */`);
    for (const reg of periph.registers) {
      const regName = reg.name.replace(/->/g, "_").replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
      lines.push(`#define ${regName}_ADDR   (*(__IO uint32_t *)0x${reg.address.toString(16)}u)`);
      for (const f of reg.fields) {
        // 审计修复：JS 移位在 width=32 时 (1<<32)===1 → 掩码归零；offset=31 时为负数
        // → 生成 0x-80000000u 非法字面量。用无符号 32 位安全计算。
        const fieldMask = f.bitWidth >= 32 ? 0xffffffff : (1 << f.bitWidth) - 1;
        const mask = (fieldMask << f.bitOffset) >>> 0;
        lines.push(
          `/* p${f.page}: ${f.name} [${f.access}] offset=${f.bitOffset} width=${f.bitWidth} mask=0x${mask.toString(16)} */`,
        );
        if (f.verified) {
          lines.push(`#define ${f.name.toUpperCase()}_MASK  0x${mask.toString(16)}u`);
          lines.push(`#define ${f.name.toUpperCase()}_SHIFT ${f.bitOffset}u`);
          if (f.resetValue !== undefined) {
            lines.push(`#define ${f.name.toUpperCase()}_RESET 0x${f.resetValue.toString(16)}u /* p${f.page} */`);
          }
        } else {
          lines.push(
            `/* TODO(p${f.page}): ${f.name} — UNVERIFIED, do not use in production */`,
          );
        }
      }
      lines.push("");
    }
  }
  lines.push("#endif /* STM32_VIBE_DRIVER_H */");
  return lines.join("\n") + "\n";
}

/** 生成 .c 源中的初始化函数。 */
export function generateSource(registers: PeripheralRegisters[]): string {
  const lines: string[] = [];
  lines.push("/* STM32-VIBE auto-generated driver source — DO NOT EDIT MANUALLY */");
  lines.push('#include "stm32_vibe_driver.h"');
  lines.push("");
  for (const periph of registers) {
    lines.push(`/* ${periph.peripheral} */`);
    for (const reg of periph.registers) {
      const verifiedFields = reg.fields.filter((f) => f.verified);
      if (verifiedFields.length === 0) {
        lines.push(`/* TODO: ${reg.name} has no verified fields */`);
        continue;
      }
      // 生成简单的 write 函数（仅 verified 字段）
      // 与生成的头文件一致：经 *_ADDR 宏（lvalue）写值，否则无法编译（复核 #2）
      const fname = reg.name.replace(/->/g, "_").replace(/[^A-Za-z0-9]/g, "_");
      const macro = `${fname.toUpperCase()}_ADDR`;
      lines.push(`void ${fname}_init(uint32_t value) {`);
      // 审计修复：宏 *_ADDR 已是解引用后的 lvalue，此处再 * 一次构成双重解引用，编译失败
      lines.push(`    ${macro} = value;`);
      lines.push(`}`);
      lines.push("");
    }
  }
  return lines.join("\n") + "\n";
}

/** 统计：寄存器/字段/已验证/未验证。 */
export function driverStats(registers: PeripheralRegisters[]): GeneratedDriver["stats"] {
  let fields = 0;
  let verified = 0;
  for (const periph of registers) {
    for (const reg of periph.registers) {
      fields += reg.fields.length;
      verified += reg.fields.filter((f) => f.verified).length;
    }
  }
  return {
    registers: registers.reduce((n, p) => n + p.registers.length, 0),
    fields,
    verified,
    unverified: fields - verified,
  };
}

/**
 * 数据手册分块与 Prompt 拼装（模块 08：非 PDF 部分）。
 * PDF.js 页面解析为 P1 后续；当前以结构化 JSON 为输入——按章节/表格边界切块
 *（不按固定 token 硬切——总计划 §4.7），拼装 System/Evidence Prompt 供 AI 分析。
 */
export interface DatasheetChunk {
  id: string;
  section: string;
  content: string;
  source?: string;
}

/** 按外设切块（每外设一块；寄存器表不跨外设切分）。 */
export function chunkDatasheet(registers: PeripheralRegisters[]): DatasheetChunk[] {
  return registers.map((p, i) => ({
    id: `periph-${i}`,
    section: p.peripheral,
    content: JSON.stringify(p, null, 2),
  }));
}

/** 拼装证据 Prompt（AI 分析用：页码追溯 + verified 分级 + 不编造原则）。 */
export function buildDatasheetPrompt(chunks: DatasheetChunk[]): string {
  const evidence = chunks
    .map((c) => `- ${c.section}（${c.content.split('"registers"').length > 1 ? "多寄存器" : "单寄存器"}，${c.content.length} 字符）`)
    .join("\n");
  return [
    "你是 STM32 寄存器分析助手。基于以下数据手册分块证据回答问题。",
    "规则：",
    "- 每个寄存器地址/位域必须引用来源 chunk（保留 data-manual 页码）",
    "- verified=false 的字段标注'待核验'，不得编造数值",
    "- 无法从证据确认的字段明确说'手册未记载'",
    "",
    "证据分块：",
    evidence || "(无分块——输入为空)",
  ].join("\n");
}
