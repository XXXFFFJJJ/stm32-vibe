/**
 * CubeMX 代码生成（模块 05，USER CODE 区域保护）。
 * 生成 main.c 中的外设初始化代码，保留 USER CODE BEGIN/END 区域。
 */
import { ClockTreeConfig } from "./chipMeta";
import { PinRequest } from "./conflictCheck";

export interface GenerateCodeResult {
  mainC: string;
  stm32f1xx_hal_conf_markers: boolean;
}

export function generateInitCode(
  requests: PinRequest[],
  clock: ClockTreeConfig,
  projectName: string,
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
  lines.push("void SystemClock_Config(void)");
  lines.push("{");
  lines.push("    RCC_OscInitTypeDef RCC_OscInitStruct = {0};");
  lines.push("    RCC_ClkInitTypeDef RCC_ClkInitStruct = {0};");
  lines.push("");
  lines.push("    RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_HSE;");
  lines.push(`    RCC_OscInitStruct.HSEState = RCC_HSE_ON;`);
  lines.push(`    RCC_OscInitStruct.PLL.PLLState = RCC_PLL_ON;`);
  lines.push(`    RCC_OscInitStruct.PLL.PLLSource = RCC_PLLSOURCE_HSE;`);
  lines.push(`    RCC_OscInitStruct.PLL.PLLMUL = RCC_PLL_MUL${clock.pllMul};`);
  lines.push("    HAL_RCC_OscConfig(&RCC_OscInitStruct);");
  lines.push("");
  lines.push("    RCC_ClkInitStruct.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;");
  lines.push("    RCC_ClkInitStruct.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;");
  lines.push(`    RCC_ClkInitStruct.AHBCLKDivider = RCC_SYSCLK_DIV1;`);
  lines.push(`    RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV${clock.apb1Div};`);
  lines.push(`    RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV${clock.apb2Div};`);
  lines.push("    HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_2);");
  lines.push("}");
  lines.push("");

  // GPIO init
  const portMap = new Map<string, PinRequest[]>();
  for (const req of requests) {
    const arr = portMap.get(req.port) ?? [];
    arr.push(req);
    portMap.set(req.port, arr);
  }

  lines.push("void MX_GPIO_Init(void)");
  lines.push("{");
  lines.push("    GPIO_InitTypeDef GPIO_InitStruct = {0};");
  lines.push("");

  for (const [port, reqs] of portMap) {
    lines.push(`    /* ${port} init (${reqs.map((r) => r.function).join(", ")}) */`);
    lines.push(`    __HAL_RCC_GPIO${port}_CLK_ENABLE();`);
    // 功能 → 配置映射（采纳 OPTIMIZATION_PLAN #3：不再一刀切 AF_PP）
    type PinFunction = "gpio-out" | "gpio-in" | "af" | "af-od" | "analog";
    const mapFunction = (fn: string): PinFunction => {
      if (/^(USART|SPI|I2C|TIM|CAN|USB)/.test(fn)) return "af";
      if (/^(USART|SPI|I2C|TIM).*_OD/.test(fn)) return "af-od";
      if (/^(ADC|DAC)/.test(fn)) return "analog";
      if (/(RX|CTS|RTS|IN)/i.test(fn) && !/TX/.test(fn)) return "gpio-in";
      return "gpio-out";
    };
    const gpioCfg: Record<PinFunction, { mode: string; pull: string; speed: string }> = {
      "gpio-out": { mode: "GPIO_MODE_OUTPUT_PP", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
      "gpio-in": { mode: "GPIO_MODE_INPUT", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
      "af": { mode: "GPIO_MODE_AF_PP", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
      "af-od": { mode: "GPIO_MODE_AF_OD", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" },
      "analog": { mode: "GPIO_MODE_ANALOG", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_LOW" },
    };

    for (const req of reqs) {
      const cfg = gpioCfg[mapFunction(req.function)];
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
  lines.push("/* USER CODE BEGIN 0 */");
  lines.push("/* USER CODE END 0 */");

  const mainC = `/** ${projectName} — STM32-VIBE CubeMX generated entry */
#include "stm32f1xx_hal.h"

void SystemClock_Config(void);
void MX_GPIO_Init(void);

int main(void)
{
    HAL_Init();
    SystemClock_Config();
    MX_GPIO_Init();

${lines.join("\n")}

    while (1) {
        HAL_Delay(500);
    }
}
`;

  return { mainC, stm32f1xx_hal_conf_markers: true };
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
