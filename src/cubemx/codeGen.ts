/**
 * CubeMX 代码生成（模块 05，USER CODE 区域保护）。
 * 生成 main.c 中的外设初始化代码，保留 USER CODE BEGIN/END 区域。
 *
 * 布局约定（审计修复 P1-5）：函数定义一律在 main() 之外（文件作用域），
 * main() 只调用它们——定义塞入 main() 体内会导致重复符号/未定义引用。
 */
import { ClockTreeConfig, F103C8T6_PINS } from "./chipMeta";
import { PinRequest } from "./conflictCheck";
import { extractUserCodeRegions } from "./userCode";

export interface GenerateCodeResult {
  mainC: string;
  stm32f1xx_hal_conf_markers: boolean;
}

/** 从功能名解析外设实例（"TIM2_CH1" → "TIM2"；"I2C_SCL_OD" → "I2C1"）。 */
function parsePeripheral(functionName: string): string | null {
  const m = functionName.match(/^((?:USART|UART|SPI|I2C|TIM|CAN)\d?)/i);
  if (!m) return null;
  let base = m[1]!.toUpperCase();
  if (!/\d$/.test(base)) base += "1";
  return base;
}

/** 外设句柄类型名（UART 统一映射到 stm32f1xx_hal_uart.h 的 UART_HandleTypeDef）。 */
function peripheralHandleType(periph: string): string {
  return periph === "USART" || periph === "UART" ? "UART" : periph;
}

/** 功能 → GPIO 模式映射（OPTIMIZATION_PLAN #3：不再一刀切 AF_PP）。 */
type PinFunction = "gpio-out" | "gpio-in" | "af" | "af-od" | "analog";
function mapFunction(fn: string): PinFunction {
  // I2C 必须开漏（AF_OD）——审计修复：此前 /^(USART|SPI|I2C|TIM|CAN|USB)/ 先命中，
  // 把 af-od 分支吞掉，I2C 落回 AF_PP
  if (/^I2C/i.test(fn)) return "af-od";
  // 审计修复：输入方向 AF（RX/CTS/MISO）应为浮空输入 GPIO_MODE_INPUT，
  // 而非 AF_PP（F103 RX/CTS 脚由 AFIO 输出数据寄存器直连，不推挽）。
  // 须先于 AF 分支命中（否则 USART1_RX 落回 AF_PP）。
  if (/(?:USART|UART|SPI|TIM|CAN)/.test(fn) && /_RX$|_CTS$|_MISO$|_IN$/.test(fn)) {
    return "gpio-in";
  }
  if (/^(USART|SPI|TIM|CAN|USB)/.test(fn)) return "af";
  if (/^(USART|SPI|TIM).*_OD/.test(fn)) return "af-od";
  if (/^(ADC|DAC)/.test(fn)) return "analog";
  if (/(RX|CTS|RTS|IN)/i.test(fn) && !/TX/.test(fn)) return "gpio-in";
  return "gpio-out";
}

const GPIO_CFG: Record<PinFunction, { mode: string; pull: string; speed: string }> = {
  "gpio-out": { mode: "GPIO_MODE_OUTPUT_PP", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
  "gpio-in": { mode: "GPIO_MODE_INPUT", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
  "af": { mode: "GPIO_MODE_AF_PP", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
  "af-od": { mode: "GPIO_MODE_AF_OD", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
  "analog": { mode: "GPIO_MODE_ANALOG", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_LOW" },
};

/** 外设初始化函数体：时钟使能 + HAL_xxx_Init（句柄已在文件作用域声明）。 */
function peripheralInit(periph: string, handle: string, instance: string): string[] {
  const type = peripheralHandleType(periph);
  const lines = [
    `    __HAL_RCC_${instance}_CLK_ENABLE();`,
  ];
  if (periph === "USART" || periph === "UART") {
    lines.push(
      `    ${handle}.Instance = ${instance};`,
      `    ${handle}.Init.BaudRate = 115200;`,
      `    ${handle}.Init.WordLength = UART_WORDLENGTH_8B;`,
      `    ${handle}.Init.StopBits = UART_STOPBITS_1;`,
      `    ${handle}.Init.Parity = UART_PARITY_NONE;`,
      `    ${handle}.Init.Mode = UART_MODE_TX_RX;`,
      `    ${handle}.Init.HwFlowCtl = UART_HWCONTROL_NONE;`,
      `    ${handle}.Init.OverSampling = UART_OVERSAMPLING_16;`,
    );
  } else if (periph === "SPI") {
    lines.push(
      `    ${handle}.Instance = ${instance};`,
      `    ${handle}.Init.Mode = SPI_MODE_MASTER;`,
      `    ${handle}.Init.Direction = SPI_DIRECTION_2LINES;`,
      `    ${handle}.Init.DataSize = SPI_DATASIZE_8BIT;`,
      `    ${handle}.Init.CLKPolarity = SPI_POLARITY_LOW;`,
      `    ${handle}.Init.CLKPhase = SPI_PHASE_1EDGE;`,
      `    ${handle}.Init.NSS = SPI_NSS_SOFT;`,
      `    ${handle}.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_16;`,
      `    ${handle}.Init.FirstBit = SPI_FIRSTBIT_MSB;`,
    );
  } else if (periph === "I2C") {
    lines.push(
      `    ${handle}.Instance = ${instance};`,
      `    ${handle}.Init.ClockSpeed = 100000;`,
      `    ${handle}.Init.DutyCycle = I2C_DUTYCYCLE_2;`,
      `    ${handle}.Init.OwnAddress1 = 0;`,
      `    ${handle}.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;`,
      `    ${handle}.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;`,
      `    ${handle}.Init.OwnAddress2 = 0;`,
      `    ${handle}.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;`,
      `    ${handle}.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;`,
    );
  } else if (periph === "TIM") {
    lines.push(
      `    ${handle}.Instance = ${instance};`,
      `    ${handle}.Init.Prescaler = 7199;`,
      `    ${handle}.Init.CounterMode = TIM_COUNTERMODE_UP;`,
      `    ${handle}.Init.Period = 65535;`,
    );
  } else if (periph === "CAN") {
    lines.push(
      `    ${handle}.Instance = ${instance};`,
      `    ${handle}.Init.Prescaler = 16;`,
      `    ${handle}.Init.Mode = CAN_MODE_NORMAL;`,
      `    ${handle}.Init.SJW = CAN_SJW_1TQ;`,
      `    ${handle}.Init.BS1 = CAN_BS1_6tq;`,
      `    ${handle}.Init.BS2 = CAN_BS2_8tq;`,
      `    ${handle}.Init.TTCM = DISABLE;`,
      `    ${handle}.Init.ABOM = DISABLE;`,
      `    ${handle}.Init.AWUM = DISABLE;`,
      `    ${handle}.Init.NART = DISABLE;`,
      `    ${handle}.Init.RFLM = DISABLE;`,
      `    ${handle}.Init.TXFP = DISABLE;`,
    );
  }
  lines.push(`    HAL_${type}_Init(&${handle});`);
  return lines;
}

export function generateInitCode(
  requests: PinRequest[],
  clock: ClockTreeConfig,
  projectName: string,
  existingMainC?: string,
): GenerateCodeResult {
  // 安全审计 🔴：生成前校验每个请求（防 C 源码注入——即使 schema 已白名单）
  for (const req of requests) validatePinRequest(req);
  if (!/^[A-Za-z0-9_-]+$/.test(projectName)) {
    throw new Error(`Invalid project name '${projectName}'`);
  }

  const lines: string[] = [];

  lines.push(`/* STM32-VIBE Mini-CubeMX generated init code`);
  lines.push(` * Project: ${projectName}`);
  lines.push(` * Clock: HSE ${clock.hseHz} × PLL ${clock.pllMul} = ${clock.sysclkHz}`);
  lines.push(` * APB1: ${clock.apb1Hz}  APB2: ${clock.apb2Hz}`);
  lines.push(` * Source: RM0008 Rev 10`);
  lines.push(` */`);
  lines.push("");
  lines.push(`#include "stm32f1xx_hal.h"`);
  lines.push("");

  // ---- 配置外设的 HAL_xxx_Init（文件作用域定义，审计修复：此前缺失）----
  const instances: string[] = [];
  const handleOf = new Map<string, string>();
  for (const req of requests) {
    const inst = parsePeripheral(req.function);
    if (inst && !handleOf.has(inst)) {
      const base = inst.replace(/\d$/, "");
      const handleBase = base === "USART" || base === "UART" ? "uart" : base.toLowerCase();
      handleOf.set(inst, `h${handleBase}${inst.slice(base.length)}`);
      instances.push(inst);
    }
  }

  // ---- 外设句柄：文件作用域 static 全局（审计修复：此前函数内局部，return 即失效）----
  for (const inst of instances) {
    const handle = handleOf.get(inst)!;
    const type = peripheralHandleType(inst.replace(/\d$/, ""));
    lines.push(`static ${type}_HandleTypeDef ${handle};`);
  }
  if (instances.length > 0) lines.push("");

  // ---- SystemClock_Config（文件作用域定义，main() 只调用）----
  lines.push("void SystemClock_Config(void)");
  lines.push("{");
  lines.push("    RCC_OscInitTypeDef RCC_OscInitStruct = {0};");
  lines.push("    RCC_ClkInitTypeDef RCC_ClkInitStruct = {0};");
  lines.push("");
  lines.push("    RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_HSE;");
  lines.push("    RCC_OscInitStruct.HSEState = RCC_HSE_ON;");
  lines.push("    RCC_OscInitStruct.PLL.PLLState = RCC_PLL_ON;");
  lines.push("    RCC_OscInitStruct.PLL.PLLSource = RCC_PLLSOURCE_HSE;");
  lines.push(`    RCC_OscInitStruct.PLL.PLLMUL = RCC_PLL_MUL${clock.pllMul};`);
  lines.push("    HAL_RCC_OscConfig(&RCC_OscInitStruct);");
  lines.push("");
  lines.push("    RCC_ClkInitStruct.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;");
  lines.push("    RCC_ClkInitStruct.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;");
  lines.push("    RCC_ClkInitStruct.AHBCLKDivider = RCC_SYSCLK_DIV1;");
  lines.push(`    RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV${clock.apb1Div};`);
  lines.push(`    RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV${clock.apb2Div};`);
  lines.push("    HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_2);");
  lines.push("}");
  lines.push("");

  // ---- GPIO init（文件作用域定义）----
  const portMap = new Map<string, PinRequest[]>();
  for (const req of requests) {
    const arr = portMap.get(req.port) ?? [];
    arr.push(req);
    portMap.set(req.port, arr);
  }

  const afUsed = requests.some((r) => {
    const f = mapFunction(r.function);
    return f === "af" || f === "af-od";
  });

  // ---- AFIO remap（审计修复：PB8/PB9 I2C1/CAN、PB3/PB4 TIM 此前只放行不输出）----
  // 去重宏列表（同一 remap 可能来自多个请求）。
  const remapMacros = new Set<string>();
  let jtagRelease = false;
  for (const req of requests) {
    const pin = F103C8T6_PINS.find((p) => p.port === req.port && p.pin === req.pin);
    const macro = pin?.remap?.[req.function];
    if (macro) remapMacros.add(macro);
    if (pin?.jtagDisable) jtagRelease = true;
  }

  lines.push("void MX_GPIO_Init(void)");
  lines.push("{");
  lines.push("    GPIO_InitTypeDef GPIO_InitStruct = {0};");
  lines.push("");
  if (afUsed || remapMacros.size > 0) {
    // AF 重映射需要 AFIO 时钟（审计修复：此前缺失）
    lines.push("    __HAL_RCC_AFIO_CLK_ENABLE();");
  }
  if (jtagRelease) {
    // JTAG 释放：PB3/PB4 经 remap 用作 TIM 时 NJTRST/JTDO 需释放（SWD 不受影响）。
    // GPIO_PinAFConfig(…, GPIO_AF_OUTPUT_PP) 写 AFIO->MAPR SWJ_CFG（stm32f1xx_hal_gpio_ex.h）；
    // 若 TIM2_CH2 亦被请求，__HAL_AFIO_REMAP_TIM2_PARTIAL1 在下方 remap 宏区输出。
    lines.push(
      "    // Release JTAG pins (PA15/PB3/PB4) for remap; SWD (PA13/PA14) is unaffected",
    );
    lines.push("    GPIO_PinAFConfig(GPIOA, GPIO_PIN_SOURCE15, GPIO_AF_OUTPUT_PP);");
    lines.push("    GPIO_PinAFConfig(GPIOB, GPIO_PIN_SOURCE3, GPIO_AF_OUTPUT_PP);");
    lines.push("    GPIO_PinAFConfig(GPIOB, GPIO_PIN_SOURCE4, GPIO_AF_OUTPUT_PP);");
  }
  if (remapMacros.size > 0) {
    for (const macro of remapMacros) {
      lines.push(`    ${macro};`);
    }
  }

  for (const [port, reqs] of portMap) {
    lines.push(`    /* ${port} init (${reqs.map((r) => r.function).join(", ")}) */`);
    lines.push(`    __HAL_RCC_GPIO${port}_CLK_ENABLE();`);
    for (const req of reqs) {
      const cfg = GPIO_CFG[mapFunction(req.function)];
      lines.push(`    GPIO_InitStruct.Pin = GPIO_PIN_${req.pin};`);
      lines.push(`    GPIO_InitStruct.Mode = ${cfg.mode};`);
      lines.push(`    GPIO_InitStruct.Pull = ${cfg.pull};`);
      lines.push(`    GPIO_InitStruct.Speed = ${cfg.speed};`);
      lines.push(`    HAL_GPIO_Init(GPIO${port}, &GPIO_InitStruct);`);
    }
    lines.push("");
  }
  lines.push("}");
  lines.push("");

  // ---- 配置外设的 HAL_xxx_Init（文件作用域定义）----
  for (const inst of instances) {
    const handle = handleOf.get(inst)!;
    lines.push(`void MX_${inst}_Init(void)`);
    lines.push("{");
    lines.push(...peripheralInit(inst.replace(/\d$/, ""), handle, inst));
    lines.push("}");
    lines.push("");
  }

  // ---- main()：只调用，不定义 ----
  const dialect = [
    "void SystemClock_Config(void);",
    ...instances.map((i) => `void MX_${i}_Init(void);`),
    "void MX_GPIO_Init(void);",
  ].join("\n");

  const calls = [
    "    HAL_Init();",
    "    SystemClock_Config();",
    ...instances.map((i) => `    MX_${i}_Init();`),
    "    MX_GPIO_Init();",
    "",
    "    /* USER CODE BEGIN 0 */",
    "    /* USER CODE END 0 */",
    "",
    "    while (1) {",
    "        HAL_Delay(500);",
    "    }",
  ].join("\n");

  const mainC = `${lines.join("\n")}

${dialect}

int main(void)
{
${calls}
}
`;

  // ---- USER CODE 区保护：重复生成时保留已有区域（审计修复）----
  let finalC = mainC;
  if (existingMainC) {
    const regions = extractUserCodeRegions(existingMainC);
    if (regions.length > 0) {
      const primary = regions.find((r) => r.id === "0");
      const extras = regions.filter((r) => r.id !== "0");
      if (primary) {
        // 审计修复：函数式替换——用户内容含 $&/$'/$$ 不会被展开成替换模式
        // （字符串替换会把这些序列解释为特殊捕获，导致 main.c 内容损坏）。
        finalC = finalC.replace(
          /\/\* USER CODE BEGIN 0 \*\/[\s\S]*?\/\* USER CODE END 0 \*\//,
          () => primary.content,
        );
      }
      if (extras.length > 0) {
        const block = extras.map((r) => r.content).join("\n");
        finalC = finalC.replace(/(\n    while \(1\) \{)/, (_match, whileLine: string) => `\n${block}\n${whileLine}`);
      }
    }
  }

  return { mainC: finalC, stm32f1xx_hal_conf_markers: true };
}

/**
 * 输入防御（安全审计 🔴）：port 白名单 A-G；function 字符白名单。
 * 即使 schema 已约束，生成器内部再验一层（防直接 API 调用绕过 schema）。
 */
export function validatePinRequest(req: { port: string; pin: number; function: string }): void {
  if (!/^[A-G]$/i.test(req.port)) {
    throw new Error(`Invalid port '${req.port}': must be A-G`);
  }
  if (!/^[A-Za-z0-9_ ()-]+$/.test(req.function)) {
    throw new Error(`Invalid function '${req.function}': unexpected characters`);
  }
  if (!Number.isInteger(req.pin) || req.pin < 0 || req.pin > 15) {
    throw new Error(`Invalid pin ${req.pin}: must be 0-15`);
  }
}
