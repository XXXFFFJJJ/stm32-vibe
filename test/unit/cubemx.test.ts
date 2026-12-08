import { describe, it, expect } from "vitest";
import { checkConflicts, generateInitCode, checkConflictsRules } from "../../src/cubemx";
import { F103C8T6_PINS, DEFAULT_CLOCK_TREE } from "../../src/cubemx";

describe("conflict check", () => {
  it("合法请求通过：PA9 USART1_TX + PC13 默认 IO", () => {
    const r = checkConflicts(
      [
        { port: "A", pin: 9, function: "USART1_TX" },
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
        { port: "A", pin: 9, function: "USART1_TX" },
        { port: "A", pin: 9, function: "USART1_RX" },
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

  it("AF 功能不兼容被拒（PA5 上的 SPI1_MOSI：F1 默认是 SPI1_SCK）", () => {
    const r = checkConflicts(
      [{ port: "A", pin: 5, function: "SPI1_MOSI" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("not available");
    const ok = checkConflicts([{ port: "A", pin: 5, function: "SPI1_SCK" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(ok.ok).toBe(true);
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

describe("code generation layout (audit P1-5)", () => {
  it("函数定义位于 main() 之外（main 只调用）", () => {
    const code = generateInitCode(
      [{ port: "A", pin: 3, function: "USART1_TX" }],
      DEFAULT_CLOCK_TREE,
      "layout",
    );
    const mainIdx = code.mainC.indexOf("int main(void)");
    // 定义必须出现在 main 之前的文件作用域
    expect(code.mainC.indexOf("void SystemClock_Config(void)\n{")).toBeGreaterThanOrEqual(0);
    expect(code.mainC.indexOf("void SystemClock_Config(void)\n{")).toBeLessThan(mainIdx);
    expect(code.mainC.indexOf("void MX_GPIO_Init(void)\n{")).toBeLessThan(mainIdx);
    // main 体内不得再含函数定义（只在声明区出现一次 "void SystemClock_Config(void);"）
    const mainBody = code.mainC.slice(mainIdx);
    expect(mainBody.indexOf("void SystemClock_Config(void)")).toBe(-1);
    expect(mainBody.indexOf("void MX_GPIO_Init(void)")).toBe(-1);
    // main 调用初始化函数
    expect(mainBody).toContain("SystemClock_Config();");
    expect(mainBody).toContain("MX_GPIO_Init();");
  });

  it("I2C 引脚使用开漏（GPIO_MODE_AF_OD），不再被 AF_PP 吞掉", () => {
    const code = generateInitCode(
      [
        { port: "B", pin: 6, function: "I2C1_SCL_OD" },
        { port: "B", pin: 7, function: "I2C1_SDA_OD" },
      ],
      DEFAULT_CLOCK_TREE,
      "i2c",
    );
    expect(code.mainC).toContain("GPIO_MODE_AF_OD");
    expect(code.mainC).not.toContain("GPIO_MODE_AF_PP");
    expect(code.mainC).toContain("HAL_I2C_Init(&hi2c1)");
    expect(code.mainC).toContain("MX_I2C1_Init();");
  });

  it("AF 重映射需要 AFIO 时钟使能", () => {
    const code = generateInitCode(
      [{ port: "A", pin: 3, function: "USART1_TX" }],
      DEFAULT_CLOCK_TREE,
      "afio",
    );
    expect(code.mainC).toContain("__HAL_RCC_AFIO_CLK_ENABLE();");
    // 纯 GPIO 配置时不强制输出 AFIO
    const gpioOnly = generateInitCode(
      [{ port: "C", pin: 13, function: "GPIO" }],
      DEFAULT_CLOCK_TREE,
      "gpioonly",
    );
    expect(gpioOnly.mainC).not.toContain("__HAL_RCC_AFIO_CLK_ENABLE();");
  });

  it("配置外设的时钟使能与 HAL_xxx_Init 调用齐全", () => {
    const code = generateInitCode(
      [
        { port: "A", pin: 3, function: "USART1_TX" },
        { port: "A", pin: 5, function: "SPI1_MOSI" },
      ],
      DEFAULT_CLOCK_TREE,
      "periph",
    );
    expect(code.mainC).toContain("__HAL_RCC_USART1_CLK_ENABLE();");
    expect(code.mainC).toContain("__HAL_RCC_SPI1_CLK_ENABLE();");
    expect(code.mainC).toContain("HAL_UART_Init(&huart1)");
    expect(code.mainC).toContain("HAL_SPI_Init(&hspi1)");
    expect(code.mainC).toContain("void MX_USART1_Init(void)");
    expect(code.mainC).toContain("void MX_SPI1_Init(void)");
  });

  it("USER CODE 区域在重复生成后保留", () => {
    const first = generateInitCode(
      [{ port: "C", pin: 13, function: "GPIO" }],
      DEFAULT_CLOCK_TREE,
      "persist",
    );
    const withUserCode = first.mainC.replace(
      "/* USER CODE BEGIN 0 */\n    /* USER CODE END 0 */",
      "/* USER CODE BEGIN 0 */\n    my_led_init();\n    /* USER CODE END 0 */\n    /* USER CODE BEGIN WHILE_LOOP */\n    blink();\n    /* USER CODE END WHILE_LOOP */",
    );
    const second = generateInitCode(
      [{ port: "C", pin: 13, function: "GPIO" }],
      DEFAULT_CLOCK_TREE,
      "persist",
      withUserCode,
    );
    expect(second.mainC).toContain("my_led_init();");
    expect(second.mainC).toContain("blink();");
    expect(second.mainC).toContain("/* USER CODE BEGIN WHILE_LOOP */");
    expect(second.mainC).toContain("/* USER CODE END WHILE_LOOP */");
    // 两次生成的结构一致：定义仍位于 main 之外
    expect(second.mainC.indexOf("void MX_GPIO_Init(void)\n{")).toBeLessThan(
      second.mainC.indexOf("int main(void)"),
    );
  });
});

describe("audit-driven pin coverage (audit P1-4 corrected table)", () => {
  it("LQFP48 真实引脚存在：PB1 TIM3_CH4 / PA9 USART1_TX / PA15 EVENTOUT", () => {
    const r = checkConflicts(
      [
        { port: "B", pin: 1, function: "TIM3_CH4" },
        { port: "A", pin: 9, function: "USART1_TX" },
        { port: "A", pin: 15, function: "EVENTOUT" },
      ],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it("LQFP48 引脚总数：PA0-15 + PB0-15 + PC13-15 = 35 脚", () => {
    expect(F103C8T6_PINS.length).toBe(35);
    expect(F103C8T6_PINS.filter((p) => p.port === "A").length).toBe(16);
    expect(F103C8T6_PINS.filter((p) => p.port === "B").length).toBe(16);
    expect(F103C8T6_PINS.filter((p) => p.port === "C").length).toBe(3);
    // C 端口仅有 PC13/PC14/PC15
    for (const p of F103C8T6_PINS.filter((x) => x.port === "C")) {
      expect([13, 14, 15]).toContain(p.pin);
    }
  });
});

describe("audit P1-4 acceptance: corrected F103C8T6 pin table", () => {
  it("USART1_TX 在 PA9 有效（旧表误判不可用）", () => {
    const r = checkConflicts([{ port: "A", pin: 9, function: "USART1_TX" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
    // USART1_RX 同理在 PA10
    const rx = checkConflicts([{ port: "A", pin: 10, function: "USART1_RX" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(rx.ok).toBe(true);
  });

  it("PA3 上的 USART1_TX 被拒（F1 上 PA3 非 USART1_TX；旧表为 F4 风格映射）", () => {
    const r = checkConflicts([{ port: "A", pin: 3, function: "USART1_TX" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("not available");
  });

  it("PC5 在 C8T6 封装上不存在（旧表判为有效）", () => {
    const r = checkConflicts([{ port: "C", pin: 5, function: "GPIO" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("does not exist");
    // PC6/PC12 同样不存在
    for (const pin of [0, 6, 12]) {
      const rr = checkConflicts([{ port: "C", pin, function: "GPIO" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
      expect(rr.ok, `PC${pin} should not exist`).toBe(false);
    }
  });

  it("PA5 = SPI1_SCK（旧表误标 MOSI）", () => {
    const ok = checkConflicts([{ port: "A", pin: 5, function: "SPI1_SCK" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(ok.ok).toBe(true);
    const bad = checkConflicts([{ port: "A", pin: 5, function: "SPI1_MOSI" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(bad.ok).toBe(false);
  });

  it("PB6=I2C1_SCL、PB7=I2C1_SDA（旧表缺失）", () => {
    const ok = checkConflicts(
      [
        { port: "B", pin: 6, function: "I2C1_SCL" },
        { port: "B", pin: 7, function: "I2C1_SDA" },
      ],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(ok.ok).toBe(true);
  });

  it("PA13/PA14（SWD）拒绝外设分配", () => {
    for (const pin of [13, 14]) {
      const r = checkConflicts([{ port: "A", pin, function: "USART1_TX" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
      expect(r.ok, `PA${pin} must reject peripheral assignment`).toBe(false);
      expect(r.errors[0]!.message).toContain("protected");
    }
  });

  it("PH0/PH1（晶振）拒绝任何分配", () => {
    const ph0 = checkConflicts([{ port: "H", pin: 0, function: "GPIO" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(ph0.ok).toBe(false);
    expect(ph0.errors[0]!.message).toContain("protected");
    const ph1 = checkConflicts([{ port: "H", pin: 1, function: "GPIO" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(ph1.ok).toBe(false);
    expect(ph1.errors[0]!.message).toContain("protected");
  });

  it("受保护引脚经规则化入口 PF001 亦拒绝", () => {
    const results = checkConflictsRules(
      [{ port: "A", pin: 13, function: "USART1_TX" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    const pf001 = results.find((r) => r.ruleId === "PF001")!;
    expect(pf001.status).toBe("fail");
    expect(pf001.findings[0]!.title).toContain("protected");
  });
});

describe("audit-driven codeGen fixes ($& injection / RX input / static handles / remap)", () => {
  it("USER CODE 内容含 $& $' $$ 不再被展开成替换模式（函数式替换）", () => {
    const poisoned =
      "/* USER CODE BEGIN 0 */\n" +
      "    cost = price $& + '${prime}' + $$100;\n" +
      "    /* USER CODE END 0 */\n" +
      "    /* USER CODE BEGIN WHILE_LOOP */\n" +
      "    total = $& - $' ;\n" +
      "    /* USER CODE END WHILE_LOOP */";
    const second = generateInitCode(
      [{ port: "C", pin: 13, function: "GPIO" }],
      DEFAULT_CLOCK_TREE,
      "injection",
      poisoned,
    );
    // 原样保留：不被 $&（整个匹配）/$'（匹配后内容）/$$ 展开
    expect(second.mainC).toContain("cost = price $& + '${prime}' + $$100;");
    expect(second.mainC).toContain("total = $& - $' ;");
    // 模板其余部分仍完整（未被吞掉）
    expect(second.mainC).toContain("int main(void)");
    expect(second.mainC).toContain("while (1) {");
  });

  it("RX/CTS/MISO 输入方向映射 GPIO_MODE_INPUT（浮空输入），TX/SCK/MOSI 保持 AF_PP", () => {
    const code = generateInitCode(
      [
        { port: "A", pin: 10, function: "USART1_RX" },
        { port: "A", pin: 9, function: "USART1_TX" },
        { port: "A", pin: 6, function: "SPI1_MISO" },
        { port: "A", pin: 5, function: "SPI1_SCK" },
      ],
      DEFAULT_CLOCK_TREE,
      "rxmap",
    );
    const mainBody = code.mainC.slice(code.mainC.indexOf("void MX_GPIO_Init(void)\n{"));
    // RX/MISO 行 → INPUT；TX/SCK 行 → AF_PP（行级配对验证）
    const rxBlock = mainBody.match(/GPIO_PIN_10[\s\S]*?GPIO_PIN_9/)![0];
    expect(rxBlock).toContain("GPIO_MODE_INPUT");
    const txBlock = mainBody.match(/GPIO_PIN_9[\s\S]*?GPIO_PIN_6/)![0];
    expect(txBlock).toContain("GPIO_MODE_AF_PP");
    const misoBlock = mainBody.match(/GPIO_PIN_6[\s\S]*?GPIO_PIN_5/)![0];
    expect(misoBlock).toContain("GPIO_MODE_INPUT");
    const sckBlock = mainBody.match(/GPIO_PIN_5[\s\S]*?\}/)![0];
    expect(sckBlock).toContain("GPIO_MODE_AF_PP");
  });

  it("外设句柄为文件作用域 static 全局，不死在 MX_<PERIPH>_Init 内", () => {
    const code = generateInitCode(
      [
        { port: "A", pin: 9, function: "USART1_TX" },
        { port: "A", pin: 10, function: "USART1_RX" },
      ],
      DEFAULT_CLOCK_TREE,
      "handles",
    );
    const mainIdx = code.mainC.indexOf("int main(void)");
    // 声明位于 main 之前的文件作用域，且为 static
    const declIdx = code.mainC.indexOf("static UART_HandleTypeDef huart1;");
    expect(declIdx).toBeGreaterThanOrEqual(0);
    expect(declIdx).toBeLessThan(mainIdx);
    // 初始化函数体内不再重复局部声明
    const initBody = code.mainC.slice(
      code.mainC.indexOf("void MX_USART1_Init(void)\n{"),
      code.mainC.indexOf("int main(void)"),
    );
    expect(initBody).not.toContain("UART_HandleTypeDef huart1;");
    expect(initBody).toContain("HAL_UART_Init(&huart1);");
  });

  it("PB8/PB9 I2C1 与 CAN 请求生成 __HAL_AFIO_REMAP_*（去重）", () => {
    const code = generateInitCode(
      [
        { port: "B", pin: 8, function: "I2C1_SCL" },
        { port: "B", pin: 9, function: "I2C1_SDA" },
      ],
      DEFAULT_CLOCK_TREE,
      "i2cremap",
    );
    const remaps = code.mainC.match(/__HAL_AFIO_REMAP_\w+\(\)/g) ?? [];
    expect(remaps).toContain("__HAL_AFIO_REMAP_I2C1_ENABLE()");
    expect(remaps.filter((m) => m === "__HAL_AFIO_REMAP_I2C1_ENABLE()")).toHaveLength(1);
    // AFIO 时钟使能（remap 需要）
    expect(code.mainC).toContain("__HAL_RCC_AFIO_CLK_ENABLE();");
  });

  it("PB8/PB9 CAN 请求生成 __HAL_AFIO_REMAP_CAN_1()", () => {
    const code = generateInitCode(
      [
        { port: "B", pin: 8, function: "CAN_RX" },
        { port: "B", pin: 9, function: "CAN_TX" },
      ],
      DEFAULT_CLOCK_TREE,
      "canremap",
    );
    expect(code.mainC).toContain("__HAL_AFIO_REMAP_CAN_1();");
  });

  it("PB3 TIM2_CH2 / PB4 TIM3_CH1 请求生成 remap + JTAG 释放（SWD 不受影响）", () => {
    const code = generateInitCode(
      [
        { port: "B", pin: 3, function: "TIM2_CH2" },
        { port: "B", pin: 4, function: "TIM3_CH1" },
      ],
      DEFAULT_CLOCK_TREE,
      "jtag",
    );
    expect(code.mainC).toContain("__HAL_AFIO_REMAP_TIM2_PARTIAL1();");
    expect(code.mainC).toContain("__HAL_AFIO_REMAP_TIM3_PARTIAL();");
    expect(code.mainC).toContain("GPIO_PinAFConfig(GPIOB, GPIO_PIN_SOURCE3, GPIO_AF_OUTPUT_PP);");
    // SWD 调试口（PA13/PA14）不受影响
    expect(code.mainC).not.toMatch(/GPIO_PinAFConfig\(GPIOA, GPIO_PIN_SOURCE1[34]/);
  });
});

describe("audit-driven chipMeta fixes (PB2 / analog / remap participation)", () => {
  it("PB2 上的 TIM2_CH4 被拒（RM0008：PB2 无此 AF）", () => {
    const r = checkConflicts([{ port: "B", pin: 2, function: "TIM2_CH4" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain("not available");
  });

  it("PB7/PB5 不再误标 ADC 通道（IN7=PA7、IN13=PC3 不在 PB 脚上）", () => {
    const b7 = F103C8T6_PINS.find((p) => p.port === "B" && p.pin === 7)!;
    const b5 = F103C8T6_PINS.find((p) => p.port === "B" && p.pin === 5)!;
    expect(b7.analog).toBeUndefined();
    expect(b5.analog).toBeUndefined();
    // 真实 ADC 通道保留：PA0-7、PB0/PB1
    expect(F103C8T6_PINS.find((p) => p.port === "A" && p.pin === 0)!.analog).toBe("ADC12_IN0");
    expect(F103C8T6_PINS.find((p) => p.port === "B" && p.pin === 0)!.analog).toBe("ADC12_IN8");
  });

  it("analog 字段被冲突检查消费：ADC 通道请求可分配，错误通道被拒", () => {
    const ok = checkConflicts([{ port: "A", pin: 0, function: "ADC12_IN0" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(ok.ok).toBe(true);
    const bad = checkConflicts([{ port: "B", pin: 7, function: "ADC12_IN7" }], F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]!.message).toContain("not available");
  });

  it("remap 参与：PB8 I2C1 放行并提示 remap；PF003 规则输出信息级 finding", () => {
    const r = checkConflicts(
      [{ port: "B", pin: 8, function: "I2C1_SCL" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    expect(r.ok).toBe(true);
    expect(r.warnings.some((w) => w.message.includes("AFIO remap"))).toBe(true);

    const results = checkConflictsRules(
      [{ port: "B", pin: 8, function: "I2C1_SCL" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    const pf003 = results.find((x) => x.ruleId === "PF003")!;
    expect(pf003.status).toBe("fail");
    expect(pf003.findings[0]!.severity).toBe("info");
    expect(pf003.findings[0]!.detail).toContain("__HAL_AFIO_REMAP_I2C1_ENABLE()");
  });

  it("PB3 TIM2_CH2 remap：PF003 提示 JTAG 释放", () => {
    const results = checkConflictsRules(
      [{ port: "B", pin: 3, function: "TIM2_CH2" }],
      F103C8T6_PINS,
      DEFAULT_CLOCK_TREE,
    );
    const pf003 = results.find((x) => x.ruleId === "PF003")!;
    expect(pf003.findings.some((f) => f.title.includes("JTAG"))).toBe(true);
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
