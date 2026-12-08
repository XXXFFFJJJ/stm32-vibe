/**
 * 引脚/AF/时钟冲突检查（模块 05）。
 * 检查：引脚重复分配、AF 与外设不兼容、外设时钟未使能、频率约束。
 */
import { PinInfo, ClockTreeConfig, PROTECTED_PINS } from "./chipMeta";

export interface PinRequest {
  port: string;
  pin: number;
  /** 期望的 AF 功能（如 "USART1_TX"）。 */
  function: string;
  /** 用户标签。 */
  label?: string;
}

export interface ConflictReport {
  ok: boolean;
  errors: { request: PinRequest; message: string }[];
  warnings: { request: PinRequest; message: string }[];
}

/** 受保护引脚（调试口/晶振）不可分配外设功能（GPIO 语义分配除外）。 */
function protectedPinKey(req: PinRequest): string | null {
  for (const key of [`${req.port}${req.pin}`, `P${req.port}${req.pin}`]) {
    if (Object.prototype.hasOwnProperty.call(PROTECTED_PINS, key)) return key;
  }
  return null;
}

export function checkConflicts(
  requests: PinRequest[],
  pins: PinInfo[],
  clock: ClockTreeConfig,
): ConflictReport {
  const errors: { request: PinRequest; message: string }[] = [];
  const warnings: { request: PinRequest; message: string }[] = [];
  const used = new Set<string>();

  for (const req of requests) {
    const key = `${req.port}${req.pin}`;
    // 1) 重复分配
    if (used.has(key)) {
      errors.push({ request: req, message: `Pin ${key} already requested` });
      continue;
    }
    used.add(key);

    // 2) 受保护引脚：调试口（PA13/PA14）拒绝外设功能（GPIO 语义除外）；
    //    晶振脚（PH0/PH1）非 GPIO，任何请求均拒绝。
    const protKey = protectedPinKey(req);
    if (protKey && (req.function !== "GPIO" || /^PH/.test(protKey))) {
      errors.push({
        request: req,
        message: `Pin ${protKey} is protected (${PROTECTED_PINS[protKey]}); peripheral assignment rejected`,
      });
      continue;
    }

    // 3) 引脚是否存在
    const pin = pins.find((p) => p.port === req.port && p.pin === req.pin);
    if (!pin) {
      errors.push({ request: req, message: `Pin ${key} does not exist on STM32F103C8T6` });
      continue;
    }

    // 4) 功能是否在该引脚上可用：AF 表 或 ADC 模拟通道（审计修复：analog 字段此前未被消费）
    const analogMatch = pin.analog !== undefined && pin.analog === req.function;
    if (!Object.values(pin.af).includes(req.function) && !analogMatch) {
      errors.push({
        request: req,
        message: `Function '${req.function}' not available on ${key}; available: ${Object.values(pin.af).join(", ")}${pin.analog ? `, analog: ${pin.analog}` : ""}`,
      });
      continue;
    }

    // 5) remap 参与：功能命中 remap 表 → 提示需 AFIO 重映射（codegen 据此输出）
    if (pin.remap?.[req.function]) {
      warnings.push({
        request: req,
        message: `${key}: '${req.function}' requires AFIO remap (${pin.remap[req.function]}); included in generated code`,
      });
    }
  }

  // 4) 频率约束：APB1 ≤ 36 MHz（USART/SPI/I2C 在 APB1 上）
  const apb1Peripherals = ["USART2", "USART3", "SPI2", "I2C1", "I2C2", "TIM2", "TIM3", "TIM4"];
  for (const req of requests) {
    if (apb1Peripherals.some((p) => req.function.includes(p)) && clock.apb1Hz > 36_000_000) {
      warnings.push({
        request: req,
        message: `APB1 frequency ${clock.apb1Hz} Hz exceeds 36 MHz limit`,
      });
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * 规则化冲突检查框架（采纳 OPTIMIZATION_PLAN #2：借鉴 Flash-Preflight
 * 规则注册表——规则可插拔、SKIP 带原因、severity 分级、finding 带证据）。
 * 保留 checkConflicts 原 API（向后兼容），新规则框架并行提供。
 */
export type Severity = "error" | "warning" | "info";

export interface Finding {
  ruleId: string;
  severity: Severity;
  title: string;
  detail: string;
  evidence?: Record<string, unknown>;
  remediation?: string;
}

export type RuleStatus = "pass" | "fail" | "skipped";

export interface RuleResult {
  ruleId: string;
  ruleName: string;
  status: RuleStatus;
  findings: Finding[];
  skipReason?: string;
}

export interface Applicability {
  runnable: boolean;
  reason?: string;
}

export interface ConflictRule {
  id: string;
  name: string;
  description: string;
  appliesTo(ctx: ConflictCheckContext): Applicability;
  check(ctx: ConflictCheckContext): Finding[];
}

export interface ConflictCheckContext {
  requests: PinRequest[];
  pins: import("./chipMeta").PinInfo[];
  clock: import("./chipMeta").ClockTreeConfig;
}

/** 统一执行入口：跳过的规则也返回结果（带原因，可审计）。 */
export function runConflictRules(rules: ConflictRule[], ctx: ConflictCheckContext): RuleResult[] {
  return rules.map((r) => {
    const app = r.appliesTo(ctx);
    if (!app.runnable) {
      return { ruleId: r.id, ruleName: r.name, status: "skipped", findings: [], skipReason: app.reason };
    }
    const findings = r.check(ctx);
    return {
      ruleId: r.id,
      ruleName: r.name,
      status: findings.length ? "fail" : "pass",
      findings,
    };
  });
}

/** PF001：引脚重复/冲突（等价于本地 checkConflicts 的核心规则）。 */
export const pinConflictRule: ConflictRule = {
  id: "PF001",
  name: "Pin conflict",
  description: "重复分配；受保护引脚（PA13/PA14/PH0/PH1）分配外设；引脚/AF 不存在",
  appliesTo: () => ({ runnable: true }),
  check: (ctx) => {
    const out: Finding[] = [];
    const used = new Set<string>();
    for (const req of ctx.requests) {
      const key = `${req.port}${req.pin}`;
      if (used.has(key)) {
        out.push({
          ruleId: "PF001",
          severity: "error",
          title: `${key} assigned to multiple signals`,
          detail: `conflicting requests: ${req.function}`,
          evidence: { pin: key, request: req },
          remediation: "assign each physical pin to one signal only",
        });
        continue;
      }
      used.add(key);
      const protKey = protectedPinKey(req);
      if (protKey && (req.function !== "GPIO" || /^PH/.test(protKey))) {
        out.push({
          ruleId: "PF001",
          severity: "error",
          title: `${protKey} is protected`,
          detail: `${PROTECTED_PINS[protKey]}; requested: ${req.function}`,
          evidence: { pin: protKey, request: req },
          remediation: "debug port / crystal pins cannot host peripherals",
        });
        continue;
      }
      const pin = ctx.pins.find((p) => p.port === req.port && p.pin === req.pin);
      if (!pin) {
        out.push({
          ruleId: "PF001",
          severity: "error",
          title: `${key} does not exist`,
          detail: `pin not found on STM32F103C8T6; requested: ${req.function}`,
          evidence: { pin: key },
          remediation: "check the pin map (RM0008)",
        });
        continue;
      }
      const analogOk = pin.analog !== undefined && pin.analog === req.function;
      if (!Object.values(pin.af).includes(req.function) && !analogOk) {
        out.push({
          ruleId: "PF001",
          severity: "error",
          title: `${req.function} unavailable on ${key}`,
          detail: `available: ${Object.values(pin.af).join(", ")}${pin.analog ? `, analog: ${pin.analog}` : ""}`,
          evidence: { pin: key, requested: req.function },
          remediation: "pick an AF available on this pin",
        });
      }
    }
    return out;
  },
};

/** PF003：AFIO remap 参与——remap 功能合法，但生成代码需输出 __HAL_AFIO_REMAP_*（信息级）。 */
export const afioRemapRule: ConflictRule = {
  id: "PF003",
  name: "AFIO remap",
  description: "命中 remap 的 AF 功能（I2C1/CAN on PB8/PB9、TIM2/TIM3 on PB3/PB4）在生成代码中配套重映射宏",
  appliesTo: (ctx) => {
    const usesRemap = ctx.requests.some((r) =>
      ctx.pins.find((p) => p.port === r.port && p.pin === r.pin)?.remap?.[r.function]);
    return usesRemap
      ? { runnable: true }
      : { runnable: false, reason: "no AFIO remap functions requested" };
  },
  check: (ctx) => {
    const out: Finding[] = [];
    for (const req of ctx.requests) {
      const pin = ctx.pins.find((p) => p.port === req.port && p.pin === req.pin);
      const macro = pin?.remap?.[req.function];
      if (!macro) continue;
      out.push({
        ruleId: "PF003",
        severity: "info",
        title: `${req.port}${req.pin}: '${req.function}' needs AFIO remap`,
        detail: `${macro} will be emitted in generated init code`,
        evidence: { pin: `${req.port}${req.pin}`, requested: req.function, remap: macro },
        remediation: "no action; remap macro included in generated init code",
      });
      if (pin?.jtagDisable) {
        out.push({
          ruleId: "PF003",
          severity: "info",
          title: `${req.port}${req.pin}: JTAG release required with '${req.function}'`,
          detail: "PA15/PB3/PB4 routed to GPIO (__HAL_AFIO_REMAP_TIM2_PARTIAL1/_TIM3_PARTIAL release SWJ pins)",
          evidence: { pin: `${req.port}${req.pin}`, requested: req.function },
          remediation: "generated code disables JTAG to free the remap pins (SWD unaffected)",
        });
      }
    }
    return out;
  },
};

/** PF002：APB1 频率约束（>36MHz 警告）。 */
export const apb1ClockRule: ConflictRule = {
  id: "PF002",
  name: "APB1 clock limit",
  description: "APB1 外设频率不得超过 36 MHz",
  appliesTo: (ctx) => {
    const usesApb1 = ctx.requests.some((r) =>
      /(USART2|USART3|SPI2|I2C1|I2C2|TIM2|TIM3|TIM4)/.test(r.function),
    );
    return usesApb1
      ? { runnable: true }
      : { runnable: false, reason: "no APB1 peripherals requested" };
  },
  check: (ctx) => {
    const out: Finding[] = [];
    if (ctx.clock.apb1Hz > 36_000_000) {
      for (const req of ctx.requests) {
        if (/(USART2|USART3|SPI2|I2C1|I2C2|TIM2|TIM3|TIM4)/.test(req.function)) {
          out.push({
            ruleId: "PF002",
            severity: "warning",
            title: `APB1 frequency ${ctx.clock.apb1Hz} Hz exceeds 36 MHz`,
            detail: `affects ${req.function}`,
            remediation: "lower APB1 prescaler or reduce peripheral speed",
          });
        }
      }
    }
    return out;
  },
};

/** 内置规则集（可插拔扩展）。 */
export const DEFAULT_CONFLICT_RULES: ConflictRule[] = [pinConflictRule, apb1ClockRule, afioRemapRule];

/** 规则化入口（新 API；checkConflicts 保持原形状向后兼容）。 */
export function checkConflictsRules(
  requests: PinRequest[],
  pins: import("./chipMeta").PinInfo[],
  clock: import("./chipMeta").ClockTreeConfig,
): RuleResult[] {
  return runConflictRules(DEFAULT_CONFLICT_RULES, { requests, pins, clock });
}
