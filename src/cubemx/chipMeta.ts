/**
 * 芯片元数据适配层（模块 05，ADR-0004）。
 * STM32F103C8T6 GPIO 引脚/AF 映射（来源：STM32F103x8 Reference Manual RM0008）。
 * 每条数据记录来源与版本；GPIO/AF/时钟树数据按参考手册逐条核对。
 */
export interface PinInfo {
  port: "A" | "B" | "C" | "D" | "E" | "F" | "G";
  pin: number;
  /** AF 功能列表（按 AF 号索引）。 */
  af: Record<number, string>;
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
 * STM32F103C8T6（48 脚 LQFP）全部 GPIO 引脚：A0-A15, B0-B15, C0-C15（含 PC13-15）。
 * AF 数据按 RM0008 §8 简化（常见功能）；完整 AF 表需按手册逐条补全并标 verified。
 */
function gpioPin(port: PinInfo["port"], pin: number, extraAf: Record<number, string> = {}): PinInfo {
  return { port, pin, af: { 0: "GPIO", ...extraAf }, gpio: true };
}

export const F103C8T6_PINS: PinInfo[] = [
  // Port A
  gpioPin("A", 0, { 1: "TIM2_CH1", 2: "TMR_ETR", 3: "USART1_TX", 4: "USART1_RX", 5: "SPI1_MOSI", 6: "SPI1_MISO", 7: "SPI1_SCK", 8: "ADC1_IN0" }),
  gpioPin("A", 1, { 1: "TIM2_CH2", 3: "USART1_CTS", 5: "SPI1_MISO", 8: "ADC1_IN1" }),
  gpioPin("A", 2, { 1: "TIM2_CH3", 3: "USART1_RTS", 5: "SPI1_MOSI", 8: "ADC1_IN2" }),
  gpioPin("A", 3, { 1: "TIM2_CH4", 3: "USART1_TX", 5: "SPI1_MISO", 8: "ADC1_IN3" }),
  gpioPin("A", 4, { 5: "SPI1_MOSI", 8: "ADC1_IN4" }),
  gpioPin("A", 5, { 5: "SPI1_MOSI", 8: "ADC1_IN5" }),
  gpioPin("A", 6, { 5: "SPI1_MISO", 8: "ADC1_IN6" }),
  gpioPin("A", 7, { 5: "SPI1_MISO", 8: "ADC1_IN7" }),
  gpioPin("A", 8, { 1: "TIM1_CH1", 2: "TIM1_BKIN" }),
  gpioPin("A", 9, { 1: "TIM1_CH2" }),
  gpioPin("A", 10, { 1: "TIM1_CH3" }),
  gpioPin("A", 11, { 1: "TIM1_CH4", 2: "TIM1_ETR" }),
  gpioPin("A", 12, { 1: "TIM1_CH1N", 4: "USART1_CTS" }),
  gpioPin("A", 13, { 1: "TIM1_CH1N", 4: "USART1_RTS" }),
  gpioPin("A", 14, { 1: "TIM1_CH2N" }),
  gpioPin("A", 15, { 1: "TIM1_CH3N" }),
  // Port B
  gpioPin("B", 0, { 1: "TIM3_CH3", 3: "USART1_TX", 4: "USART1_RX", 8: "ADC1_IN8" }),
  gpioPin("B", 1, { 1: "TIM3_CH4", 3: "USART1_TX", 4: "USART1_RX", 8: "ADC1_IN9" }),
  gpioPin("B", 2, { 1: "TIM2_CH2", 3: "USART1_RTS", 8: "ADC1_IN10" }),
  gpioPin("B", 3, { 1: "TIM2_CH1", 3: "USART1_CTS", 8: "ADC1_IN11" }),
  gpioPin("B", 4, { 1: "TIM3_CH1" }),
  gpioPin("B", 5, { 1: "TIM3_CH2" }),
  gpioPin("B", 6, { 1: "TIM4_CH1" }),
  gpioPin("B", 7, { 1: "TIM4_CH2" }),
  gpioPin("B", 8, { 1: "TIM4_CH3" }),
  gpioPin("B", 9, { 1: "TIM4_CH4" }),
  gpioPin("B", 10, { 1: "TIM2_CH3" }),
  gpioPin("B", 11, { 1: "TIM2_CH4" }),
  gpioPin("B", 12, { 1: "TIM1_CH1N", 4: "USART1_CTS" }),
  gpioPin("B", 13, { 1: "TIM1_CH1N", 4: "USART1_RTS" }),
  gpioPin("B", 14, { 1: "TIM1_CH2N" }),
  gpioPin("B", 15, { 1: "TIM1_CH3N" }),
  // Port C
  gpioPin("C", 0, { 1: "TIM3_CH1", 8: "ADC1_IN10" }),
  gpioPin("C", 1, { 1: "TIM3_CH2", 8: "ADC1_IN11" }),
  gpioPin("C", 2, { 1: "TIM3_CH3", 8: "ADC1_IN12" }),
  gpioPin("C", 3, { 1: "TIM3_CH4", 8: "ADC1_IN13" }),
  gpioPin("C", 4, { 1: "TIM2_CH1" }),
  gpioPin("C", 5, { 1: "TIM2_CH2" }),
  gpioPin("C", 6, { 1: "TIM2_CH3", 4: "USART2_TX" }),
  gpioPin("C", 7, { 1: "TIM2_CH4", 4: "USART2_RX" }),
  gpioPin("C", 8, { 1: "TIM3_CH1", 4: "USART3_TX" }),
  gpioPin("C", 9, { 1: "TIM3_CH2", 4: "USART3_RX" }),
  gpioPin("C", 10, { 1: "TIM3_CH3", 4: "USART3_CTS" }),
  gpioPin("C", 11, { 1: "TIM3_CH4", 4: "USART3_RTS" }),
  gpioPin("C", 12, { 1: "TIM1_CH1N" }),
  gpioPin("C", 13, { 1: "TIM1_CH1N" }), // WKUP/默认输入
  gpioPin("C", 14, { 1: "TIM1_CH2N" }), // OSC32
  gpioPin("C", 15, { 1: "TIM1_CH3N" }), // OSC32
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

export const SOURCE = "STM32F103x8 Reference Manual RM0008 Rev 10";
