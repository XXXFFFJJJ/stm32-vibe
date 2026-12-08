import { describe, it, expect } from "vitest";
import { checkConflicts, generateInitCode, checkConflictsRules } from "../../src/cubemx";
import { F103C8T6_PINS, DEFAULT_CLOCK_TREE } from "../../src/cubemx";

describe("conflict check", () => {
  it("合法请求通过：PA3 USART1_TX + PC13 默认 IO", () => {
    const r = checkConflicts(
      [
        { port: "A", pin: 3, function: "USART1_TX" },
        { port: "C", pin: 13, function: "GPIO" },
      ],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
    expect(r.warnings).toHaveLength(0);
  });

  it("重复引脚分配被拒", () => {
    const r = checkConflicts(
      [
        { port: "A", pin: 3, function: "USART1_TX" },
        { port: "A", pin: 3, function: "USART1_RX" },
      ],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("already requested");
  });

  it("不存在的引脚被拒", () => {
    const r = checkConflicts(
      [{ port: "F", pin: 0, function: "GPIO" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("does not exist");
  });

  it("AF 功能不兼容被拒", () => {
    const r = checkConflicts(
      [{ port: "C", pin: 13, function: "USART1_TX" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("not available");
  });

  it("APB1 超频警告", () => {
    const r = checkConflicts(
      [{ port: "A", pin: 0, function: "TIM2_CH1" }],
      F103C8T6_PINS,
      { ...DEFAULT_CLOCK_TREE, apb1Hz: 40_000_000 },
    );
    expect(r.ok).toBe(true);
    expect(r.warnings.length).toBeGreaterThan(0);
    expect(r.warnings[0]!.message).toContain("APB1");
  });
});

describe("code generation", () => {
  it("生成的 main.c 包含时钟配置与 GPIO 初始化 + USER CODE 区域", () => {
    const code = generateInitCode(
      [
        { port: "A", pin: 3, function: "USART1_TX" },
        { port: "C", pin: 13, function: "GPIO" },
      ],
      DEFAULT_CLOCK_TREE,
      "blink",
    );
    expect(code.mainC).toContain("SystemClock_Config");
    expect(code.mainC).toContain("MX_GPIO_Init");
    expect(code.mainC).toContain("/* USER CODE BEGIN 0 */");
    expect(code.mainC).toContain("/* USER CODE END 0 */");
    expect(code.mainC).toContain("__HAL_RCC_GPIOA_CLK_ENABLE()");
    expect(code.mainC).toContain("__HAL_RCC_GPIOC_CLK_ENABLE()");
    expect(code.mainC).toContain("RCC_PLL_MUL9");
    expect(code.mainC).toContain("RCC_HCLK_DIV2");
  });
});

describe("audit-driven pin coverage", () => {
  it("48 脚封装全部引脚存在：PB1 / PC6 USART2_TX / PA15", () => {
    const r = checkConflicts(
      [
        { port: "B", pin: 1, function: "TIM3_CH4" },
        { port: "C", pin: 6, function: "USART2_TX" },
        { port: "A", pin: 15, function: "TIM1_CH3N" },
      ],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it("引脚总数覆盖 48 脚封装（每端口 16 脚）", () => {
    expect(F103C8T6_PINS.length).toBe(48);
    for (const port of ["A", "B", "C"]) {
      expect(F103C8T6_PINS.filter((p) => p.port === port).length).toBe(16);
    }
  });
});

describe("conflict rules framework (plan #2)", () => {
  it("规则化入口：PF001 fail 带证据与修复建议；PF002 跳过带原因", () => {
    const results = checkConflictsRules(
      [{ port: "A", pin: 3, function: "USART1_TX" }, { port: "A", pin: 3, function: "SPI1_MOSI" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    const pf001 = results.find((r) => r.ruleId === "PF001")!;
    expect(pf001.status).toBe("fail");
    expect(pf001.findings[0]!.severity).toBe("error");
    expect(pf001.findings[0]!.remediation).toBeTruthy();
    const pf002 = results.find((r) => r.ruleId === "PF002")!;
    expect(pf002.status).toBe("skipped");
    expect(pf002.skipReason).toMatch(/no APB1/);
  });
});
