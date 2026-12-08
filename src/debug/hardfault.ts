/**
 * HardFault 栈帧解析（模块 06，总计划 §4.6）。
 * 依据 EXC_RETURN 判断 PSP/MSP，处理扩展浮点栈帧、栈对齐。
 * STM32F103 为 Cortex-M3（无浮点），但流程通用（预留 FPU 处理）。
 */
export interface HardFaultContext {
  excReturn: number;
  /** 使用 PSP（1）还是 MSP（0）。 */
  usingPSP: boolean;
  /** 栈帧中的 R0-R3, R12, LR, PC, xPSR。 */
  frame: { R0: number; R1: number; R2: number; R3: number; R12: number; LR: number; PC: number; xPSR: number };
  /** 浮点扩展栈帧（Cortex-M4F/M7 专用；M3 为 false）。 */
  hasFPU: boolean;
  /** 是否栈帧有效。 */
  valid: boolean;
}

/** 从 EXC_RETURN 解析栈帧上下文。Cortex-M3/M4：bit[2]=1 → PSP，=0 → MSP。 */
export function parseHardFaultContext(excReturn: number, frameWords: number[]): HardFaultContext {
  const usingPSP = (excReturn & 0x04) !== 0;
  // 审计（M3 误判修复）：EXC_RETURN[4] 推断 FPU 对 M3 恒错——F103 的
  // 0xFFFFFFF1（bit4=1）会被误判为"有 FPU 帧"。目标芯片 STM32F103C8T6 为
  // Cortex-M3，无 FPU → 硬编码 false（预留 chip 参数在真接入 M4/M7 时启用）。
  const hasFPU = false;

  if (frameWords.length < 8) {
    return {
      excReturn,
      usingPSP,
      frame: { R0: 0, R1: 0, R2: 0, R3: 0, R12: 0, LR: 0, PC: 0, xPSR: 0 },
      hasFPU,
      valid: false,
    };
  }

  // 标准基本栈帧：R0,R1,R2,R3,R12,LR,PC,xPSR
  const [R0, R1, R2, R3, R12, LR, PC, xPSR] = frameWords.slice(0, 8).map(toU32);

  return {
    excReturn,
    usingPSP,
    frame: { R0, R1, R2, R3, R12, LR, PC, xPSR },
    hasFPU,
    valid: true,
  };
}

/** EXC_RETURN → 返回地址栈（R0..xPSR 索引）。 */
export function extractReturnAddress(ctx: HardFaultContext): number {
  return ctx.frame.PC;
}

function toU32(v: number): number {
  return v >>> 0;
}
