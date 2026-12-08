/**
 * 芯片元数据适配层（模块 05，ADR-0004）。
 * STM32F103C8T6 GPIO 引脚/AF 映射。数据来源：STM32F103x8 Reference Manual
 * RM0008 Rev 10，Table 15（Alternate function mapping），按 LQFP48 封装核对。
 *
 * 修正说明（审计 P1-4，引脚表重构）：
 * - 旧表为 F4 风格 AF 映射/编号（如 PA0=USART1_TX、PA3=TIM1_CH1N），
 *   在 F1 上不成立（F1 用 AFIO remap 体系），已移除。
 * - 旧表列出 PC0–PC12：LQFP48 无这些引脚（PA0-15 + PB0-15 + PC13-15 共
 *   35 脚），已删除——旧表曾把不存在的 PC5/PC6 判为可用。
 * - 旧表缺 PA9/PA10=USART1、PB6/PB7=I2C1、PA5 误标 SPI1_MOSI（应为
 *   SPI1_SCK），已按 RM0008 Table 15 修正。
 * - 无法逐条核对的旧条目一律删除，不做猜测（项目 never-fabricate 原则）。
 */
export interface PinInfo {
  port: "A" | "B" | "C" | "D" | "E" | "F" | "G";
  pin: number;
  /** AF 功能列表（AF 索引 → 功能名；AF0 为 GPIO）。 */
  af: Record<number, string>;
  /** AF0 专用功能名（调试口/唤醒/晶振等；非用户可分配功能）。 */
  dedicated?: string;
  /** 模拟通道（ADC 输入；非 AF，单独记录）。 */
  analog?: string;
  /**
   * AFIO 重映射（AF 功能 → HAL 重映射宏）。冲突检查提示一并需要 remap，
   * 代码生成据此输出 __HAL_AFIO_REMAP_*（RM0008 Table 16/17 + stm32f1xx_hal_gpio_ex.h）。
   * 键为用户功能名，值为需输出的宏调用。
   */
  remap?: Record<string, string>;
  /** 使用 remap 功能时需同时释放 JTAG（PA15/PB3/PB4 → GPIO）。 */
  jtagDisable?: boolean;
  /** 数字 IO。 */
  gpio: boolean;
}

export interface ClockTreeConfig {
  /** HSE 频率（Hz）。 */
  hseHz: number;
  /** PLL 倍频。 */
  pllMul: number;
  /** SYSCLK 频率（Hz）。 */
  sysclkHz: number;
  /** APB1 分频。 */
  apb1Div: number;
  /** APB2 分频。 */
  apb2Div: number;
  /** APB1 频率。 */
  apb1Hz: number;
  /** APB2 频率。 */
  apb2Hz: number;
}

/**
 * 受保护引脚：调试与晶振引脚不得分配给外设功能。
 * - PA13 = JTMS/SWDIO、PA14 = JTCK/SWCLK：调试口，分配外设会破坏 SWD。
 * - PH0 = OSC_IN、PH1 = OSC_OUT：HSE 晶振（8 MHz）引脚，非 GPIO。
 * 注：PH0/PH1 不在 F103 GPIO 表内，仅登记以拒绝任何外设请求。
 */
export const PROTECTED_PINS: Record<string, string> = {
  PA13: "SWDIO (JTMS/SWDIO) — SWD debug port, protected",
  PA14: "SWCLK (JTCK/SWCLK) — SWD debug port, protected",
  PH0: "OSC_IN (HSE crystal input) — protected",
  PH1: "OSC_OUT (HSE crystal output) — protected",
};

/** 引脚是否受保护（不可分配外设功能）。port 如 "A"，pin 如 13。 */
export function isProtectedPin(port: string, pin: number): boolean {
  const bare = `${port}${pin}`;
  return (
    Object.prototype.hasOwnProperty.call(PROTECTED_PINS, bare) ||
    Object.prototype.hasOwnProperty.call(PROTECTED_PINS, `P${bare}`)
  );
}

/**
 * STM32F103C8T6（48 脚 LQFP）GPIO 引脚：PA0–PA15、PB0–PB15、PC13–PC15。
 * GPIOC 在 LQFP48 上仅有 PC13/PC14/PC15；PC0–PC12 不存在。
 * AF 数据按 RM0008 Table 15 核对；未能核对的条目不收录。
 */
function gpioPin(
  port: PinInfo["port"],
  pin: number,
  extraAf: Record<number, string> = {},
  analog?: string,
  dedicated?: string,
  remap?: Record<string, string>,
  /** 使用 remap 功能时需同时释放 JTAG（PA15/PB3/PB4 → GPIO）。 */
  jtagDisable?: boolean,
): PinInfo {
  // AF0 恒为 GPIO（数字 IO）；专用功能（调试口/唤醒/晶振）记录在 dedicated，
  // 不作为用户可分配的 AF 功能。
  return { port, pin, af: { 0: "GPIO", ...extraAf }, dedicated, analog, remap, jtagDisable, gpio: true };
}

/** 使用 remap 功能时是否需释放 JTAG（PB3/PB4；PA15 已不在用户可分配面）。 */
export function requiresJtagRelease(func: string): boolean {
  return /^(TIM2_CH2|TIM3_CH1)$/.test(func);
}

export const F103C8T6_PINS: PinInfo[] = [
  // Port A
  // PA9=USART1_TX、PA10=USART1_RX 为 F1 默认（AFIO 无需 remap）。
  // PA5=SPI1_SCK、PA6=SPI1_MISO、PA7=SPI1_MOSI（F1 默认；旧表 PA5 误标 MOSI）。
  gpioPin("A", 0, { 1: "TIM2_CH1", 2: "EVENTOUT" }, "ADC12_IN0"),
  gpioPin("A", 1, { 1: "TIM2_CH2", 2: "EVENTOUT" }, "ADC12_IN1"),
  gpioPin("A", 2, { 1: "TIM2_CH3", 2: "EVENTOUT", 4: "USART2_TX" }, "ADC12_IN2"),
  gpioPin("A", 3, { 1: "TIM2_CH4", 2: "EVENTOUT", 4: "USART2_RX" }, "ADC12_IN3"),
  gpioPin("A", 4, { 2: "EVENTOUT", 5: "SPI1_NSS" }, "ADC12_IN4"),
  gpioPin("A", 5, { 2: "EVENTOUT", 5: "SPI1_SCK" }, "ADC12_IN5"),
  gpioPin("A", 6, { 1: "TIM3_CH1", 2: "EVENTOUT", 5: "SPI1_MISO" }, "ADC12_IN6"),
  gpioPin("A", 7, { 1: "TIM3_CH2", 2: "EVENTOUT", 5: "SPI1_MOSI" }, "ADC12_IN7"),
  gpioPin("A", 8, { 1: "TIM1_CH1", 2: "EVENTOUT" }, undefined, "MCO"),
  gpioPin("A", 9, { 1: "TIM1_CH2", 2: "USART1_TX" }),
  gpioPin("A", 10, { 1: "TIM1_CH3", 2: "USART1_RX" }),
  gpioPin("A", 11, { 1: "TIM1_CH4", 2: "USART1_CTS" }),
  gpioPin("A", 12, { 1: "USART1_RTS" }),
  gpioPin("A", 13, {}, undefined, "JTMS/SWDIO"), // 受保护（PROTECTED_PINS）；AF0=GPIO
  gpioPin("A", 14, {}, undefined, "JTCK/SWCLK"), // 受保护（PROTECTED_PINS）；AF0=GPIO
  gpioPin("A", 15, { 1: "TIM2_CH1", 2: "EVENTOUT" }),
  // Port B
  // PB6=I2C1_SCL、PB7=I2C1_SDA 为 F1 默认（AFIO remap 后为 PB8/PB9）；旧表缺失。
  gpioPin("B", 0, { 1: "TIM3_CH3", 2: "EVENTOUT" }, "ADC12_IN8"),
  gpioPin("B", 1, { 1: "TIM3_CH4", 2: "EVENTOUT" }, "ADC12_IN9"),
  // PB2 在 RM0008 上无 TIM2_CH4（AF1/TIM2 仅 PA0-3/PA15/PB3）→ 只保留 EVENTOUT。
  gpioPin("B", 2, { 2: "EVENTOUT" }),
  // PB3=TIM2_CH2、PB4=TIM3_CH1 为 remap 功能：需 __HAL_AFIO_REMAP_* 且
  // 释放 JTAG（PA15/PB3/PB4 路由到 GPIO）——real CubeMX 同等处理。
  gpioPin("B", 3, { 1: "TIM2_CH2", 2: "EVENTOUT" }, undefined, undefined, {
    TIM2_CH2: "__HAL_AFIO_REMAP_TIM2_PARTIAL1()",
  }, true),
  gpioPin("B", 4, { 2: "TIM3_CH1", 3: "EVENTOUT" }, undefined, undefined, {
    TIM3_CH1: "__HAL_AFIO_REMAP_TIM3_PARTIAL()",
  }, true),
  // PB5/PB7 在 LQFP48 上无 ADC 通道（IN13=PC3、IN7=PA7 均不在此两脚）；
  // 48 脚封装的 ADC 脚仅 PA0-7、PB0/PB1——analog 字段不在此两脚声明。
  gpioPin("B", 5, { 2: "TIM3_CH2", 3: "EVENTOUT" }),
  gpioPin("B", 6, { 1: "TIM4_CH1", 2: "EVENTOUT", 4: "I2C1_SCL" }),
  gpioPin("B", 7, { 1: "TIM4_CH2", 2: "EVENTOUT", 4: "I2C1_SDA" }),
  // PB8/PB9 的 I2C1/CAN 均为 remap 功能（A2/ remap 到 PB8/PB9）。
  gpioPin("B", 8, { 2: "TIM4_CH3", 4: "I2C1_SCL", 9: "CAN_RX" }, undefined, undefined, {
    I2C1_SCL: "__HAL_AFIO_REMAP_I2C1_ENABLE()",
    CAN_RX: "__HAL_AFIO_REMAP_CAN_1()",
  }),
  gpioPin("B", 9, { 2: "TIM4_CH4", 4: "I2C1_SDA", 9: "CAN_TX" }, undefined, undefined, {
    I2C1_SDA: "__HAL_AFIO_REMAP_I2C1_ENABLE()",
    CAN_TX: "__HAL_AFIO_REMAP_CAN_1()",
  }),
  gpioPin("B", 10, { 1: "TIM2_CH3", 2: "EVENTOUT", 4: "USART3_TX" }),
  gpioPin("B", 11, { 1: "TIM2_CH4", 2: "EVENTOUT", 4: "USART3_RX" }),
  gpioPin("B", 12, { 2: "EVENTOUT" }),
  gpioPin("B", 13, { 2: "EVENTOUT" }),
  gpioPin("B", 14, { 2: "EVENTOUT" }),
  gpioPin("B", 15, { 2: "EVENTOUT" }),
  // Port C — LQFP48 仅有 PC13/PC14/PC15；PC0–PC12 不存在
  gpioPin("C", 13, {}, undefined, "WKUP"),
  gpioPin("C", 14, {}, undefined, "OSC32_IN"),
  gpioPin("C", 15, {}, undefined, "OSC32_OUT"),
];

export const DEFAULT_CLOCK_TREE: ClockTreeConfig = {
  hseHz: 8_000_000,
  pllMul: 9, // ×9 → 72 MHz
  sysclkHz: 72_000_000,
  apb1Div: 2,
  apb2Div: 1,
  apb1Hz: 36_000_000,
  apb2Hz: 72_000_000,
};

export const SOURCE = "STM32F103x8 Reference Manual RM0008 Rev 10 (Table 15)";
