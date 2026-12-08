import { describe, it, expect } from "vitest";
import { parseHardFaultContext } from "../../src/debug/hardfault";

describe("hardfault parser", () => {
  it("EXC_RETURN bit[2]=1 → PSP；帧含 PC/LR/xPSR", () => {
    // EXC_RETURN = 0xFFFFFFFD（bit2=1 → PSP, bit0=1 → Thumb）
    const ctx = parseHardFaultContext(0xFFFFFFFD, [0x1, 0x2, 0x3, 0x4, 0x5, 0x20000001, 0x0800ABCD, 0x01000000]);
    expect(ctx.usingPSP).toBe(true);
    expect(ctx.valid).toBe(true);
    expect(ctx.frame.PC).toBe(0x0800ABCD);
    expect(ctx.frame.LR).toBe(0x20000001);
    expect(ctx.frame.xPSR).toBe(0x01000000);
    expect(ctx.hasFPU).toBe(false);
  });

  it("EXC_RETURN bit[2]=0 → MSP", () => {
    const ctx = parseHardFaultContext(0xFFFFFFE1, [1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ctx.usingPSP).toBe(false);
    expect(ctx.valid).toBe(true);
  });

  it("帧不足 8 字 → invalid", () => {
    const ctx = parseHardFaultContext(0xFFFFFFFD, [1, 2, 3]);
    expect(ctx.valid).toBe(false);
  });

  it("extractReturnAddress 返回 PC", () => {
    const ctx = parseHardFaultContext(0xFFFFFFFD, [0, 0, 0, 0, 0, 0, 0x08001234, 0x01000000]);
    expect(ctx.frame.PC).toBe(0x08001234);
  });
});
