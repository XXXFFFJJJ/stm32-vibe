import { describe, it, expect } from "vitest";
import { checkConflicts } from "../../src/cubemx";
import { F103C8T6_PINS, DEFAULT_CLOCK_TREE } from "../../src/cubemx";

// STM32F103C8T6 (RM0008, F103x8): PB1 is a real GPIO pin with AF1 = TIM3_CH4.
// This test reproduces the false "does not exist" error from the finding.
describe("chipMeta completeness — real F103 pins must not be reported missing", () => {
  it("PB1 exists on STM32F103C8T6 and supports TIM3_CH4 (smoke regression)", () => {
    const r = checkConflicts(
      [{ port: "B", pin: 1, function: "TIM3_CH4" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it("F103C8T6_PINS covers the full 48-pin GPIO map (PA0-15, PB0-15, PC13-15)", () => {
    const expected = new Set<string>();
    for (let i = 0; i <= 15; i++) expected.add(`A${i}`);
    for (let i = 0; i <= 15; i++) expected.add(`B${i}`);
    for (const pc of [13, 14, 15]) expected.add(`C${pc}`);
    const actual = new Set(F103C8T6_PINS.map((p) => `${p.port}${p.pin}`));
    const missing = [...expected].filter((k) => !actual.has(k));
    expect(missing, `missing real pins: ${missing.join(", ")}`).toEqual([]);
    expect(F103C8T6_PINS.length).toBeGreaterThanOrEqual(35); // 16 + 16 + 3
  });
});
