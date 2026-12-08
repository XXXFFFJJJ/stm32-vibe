# STM32-VIBE 优化方案（从 GitHub 借鉴）
> 本地源码未改动。本文件为交付文档 + 可直接采用的改进代码。

---

## 1. 串口环形缓冲：配置真正生效、按字节淘汰
### 借鉴来源
- `supremeys/vscode-serial-terminal` `src/serialTerminal.ts`：极简核心，重连时遍历 `SerialPort.list()` 按 path 匹配再重开（设备重枚举不丢会话）。
- `littrick/vscode-serial-terminal` `src/serial/serialPort.ts`：`Configuration` 类型化（baud/parity/data/stop），`update()` 只在必要时重开，`reopen()` 异步返回错误。

### 为什么好
- 缓冲上限是**字节数**而非 chunk 数，且配置项真正被消费；淘汰按字节，不会因单个超大 chunk 绕过限制。
- 端口状态可观测（isOpen/opening），重连走"设备匹配"而非 COM 编号。

### 本地差距（`src/hardware/serialBackend.ts:40-52`）
- `RingBuffer` 用 chunk 数淘汰、按行注释却按 chunk 实现；`serialBufferLines` 从未传入；`size` 维护了却没用。

### 最优代码（替换 serialBackend.ts 的 RingBuffer）
```ts
export interface RingBufferOptions {
  maxLines?: number;
  maxBytes?: number;
}

/** 行缓冲（按字节上限淘汰旧数据），配置真正生效。 */
export class RingBuffer {
  private buf: Buffer[] = [];
  private size = 0;
  private readonly maxBytes: number;
  private readonly maxLines: number;

  constructor(opts: RingBufferOptions = {}) {
    // 字节上限为主（防单个超大 chunk 绕过）；行数上限为辅
    this.maxBytes = opts.maxBytes ?? 50_000;
    this.maxLines = opts.maxLines ?? 0; // 0 = 不限行数
  }

  push(data: Buffer): void {
    this.buf.push(Buffer.from(data));
    this.size += data.length;
    // 按字节淘汰（主），再按行数淘汰（辅）
    while (this.size > this.maxBytes || (this.maxLines > 0 && this.buf.length > this.maxLines)) {
      const old = this.buf.shift()!;
      this.size -= old.length;
    }
  }

  /** 取出并清空缓存（调用方独占语义）。 */
  drain(maxBytes: number): Buffer {
    let taken = 0;
    const parts: Buffer[] = [];
    while (this.buf.length > 0 && taken < maxBytes) {
      const chunk = this.buf[0]!;
      parts.push(chunk);
      taken += chunk.length;
      this.buf.shift();
      this.size -= chunk.length;
    }
    return parts.length ? Buffer.concat(parts) : Buffer.alloc(0);
  }

  get bufferedBytes(): number { return this.size; }
  get bufferedLines(): number { return this.buf.length; }
  clear(): void { this.buf = []; this.size = 0; }
}
```
接线（两处 `new RingBuffer()` 传入配置）：
```ts
// serialportBackend.ts / serialBackend.ts
this.ring = new RingBuffer({ maxBytes: settings.serialBufferLines * 16, maxLines: settings.serialBufferLines });
```

---

## 2. 冲突检查：规则表 + SKIP 语义
### 借鉴来源
- `Nourreddine1920/Flash-Preflight` `rules/base.py`、`registry.py`、`findings.py`：规则是类（id/name/description），`applies_to()` 返回 `Applicability(runnable, reason)`；`run()` 统一返回 `RuleResult(PASS/FAIL/SKIPPED)`，跳过的规则**也带原因返回**；插件坏掉只告警不拖垮内置。

### 为什么好
- 每条规则即使跳过也可见（可审计、可解释）；规则可插拔；severity 分级；finding 带 loc + evidence + remediation。

### 本地差距（`src/cubemx/conflictCheck.ts`）
- 只有"引脚占用"一种检查；无规则抽象；无 SKIP/原因；无 severity。

### 最优代码（新增规则框架）
```ts
export type Severity = "info" | "warning" | "error";

export interface Finding {
  ruleId: string;
  severity: Severity;
  title: string;
  detail: string;
  loc?: { file?: string; line?: number };
  evidence?: Record<string, unknown>;
  remediation?: string;
}

export type Status = "pass" | "fail" | "skipped";

export interface RuleResult {
  ruleId: string;
  ruleName: string;
  status: Status;
  findings: Finding[];
  skipReason?: string;
}

export interface Applicability { runnable: boolean; reason?: string }

export interface ConflictRule {
  id: string;
  name: string;
  description: string;
  appliesTo(ctx: unknown): Applicability;
  check(ctx: unknown): Finding[];
}

/** 统一执行入口：跳过也返回结果，带原因。 */
export function runRules(rules: ConflictRule[], ctx: unknown): RuleResult[] {
  return rules.map((r) => {
    const app = r.appliesTo(ctx);
    if (!app.runnable) return { ruleId: r.id, ruleName: r.name, status: "skipped", findings: [], skipReason: app.reason };
    const findings = r.check(ctx);
    return { ruleId: r.id, ruleName: r.name, status: findings.length ? "fail" : "pass", findings };
  });
}

// 规则示例：引脚/AF 冲突（等价于 Flash-Preflight PF001）
export const pinConflictRule: ConflictRule = {
  id: "PF001",
  name: "Pin conflict",
  description: "两个不同信号分配到同一物理引脚",
  appliesTo: () => ({ runnable: true }),
  check: (ctx: { pins: Array<{ port: string; pin: number; signal?: string; alt?: string }> }) => {
    const byKey = new Map<string, unknown[]>();
    for (const p of ctx.pins) {
      const k = `${p.port}${p.pin}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k)!.push(p);
    }
    const out: Finding[] = [];
    for (const [k, group] of byKey) {
      const values = new Set(group.map((p) => (p as any).signal ?? (p as any).alt));
      if (values.size > 1)
        out.push({ ruleId: "PF001", severity: "error", title: `${k} assigned to two signals`, detail: [...values].join(", "), evidence: { pin: k } });
    }
    return out;
  },
};
```

---

## 3. 引脚 GPIO 模式：按功能生成正确 Mode/Pull/Speed
### 借鉴来源
- Flash-Preflight `knowledge/` + `rules/pin_conflict.py`：功能 → 配置映射，数据驱动而非硬编码。

### 为什么好
- LED/普通 GPIO 用 `OUTPUT_PP`，AF 用 `AF_PP`，模拟用 `ANALOG`，输入用 `INPUT`；不再一刀切。

### 本地差距（`src/cubemx/codeGen.ts:64`）
- 硬编码 `GPIO_MODE_AF_PP`，`function` 被忽略。

### 最优代码（替换 codeGen 的引脚初始化段）
```ts
type PinFunction = "gpio-out" | "gpio-in" | "af" | "analog" | "af-od";

function gpioConfigFor(fn: PinFunction) {
  switch (fn) {
    case "gpio-out": return { mode: "GPIO_MODE_OUTPUT_PP", pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" };
    case "gpio-in":  return { mode: "GPIO_MODE_INPUT",      pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" };
    case "af":       return { mode: "GPIO_MODE_AF_PP",     pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" };
    case "af-od":    return { mode: "GPIO_MODE_AF_OD",     pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_HIGH" };
    case "analog":   return { mode: "GPIO_MODE_ANALOG",    pull: "GPIO_NOPULL", speed: "GPIO_SPEED_FREQ_LOW" };
  }
}

// 生成时：
for (const req of reqs) {
  const cfg = gpioConfigFor(mapFunction(req.function));
  lines.push(`    GPIO_InitStruct.Pin = GPIO_PIN_${req.pin};`);
  lines.push(`    GPIO_InitStruct.Mode = ${cfg.mode};`);
  lines.push(`    GPIO_InitStruct.Pull = ${cfg.pull};`);
  lines.push(`    GPIO_InitStruct.Speed = ${cfg.speed};`);
  lines.push(`    HAL_GPIO_Init(GPIO${port}, &GPIO_InitStruct);`);
}
```
（`mapFunction` 把 "LED"/"USART1_TX"/"ADC" 等映射到上面枚举。）

---

## 4. 寄存器校验：生成前确定性校验（借鉴 regforge `validate.py`）
### 为什么好
- 生成前用纯逻辑抓字段重叠/越界/复位值超宽/重复地址/重复名；`is_clean` 决定是否允许生成；`coverage_score` 衡量字段覆盖率。

### 本地差距（`src/datasheet/registerSchema.ts`）
- 仅查 offset/width 范围；无重叠、无复位值宽度、无重复地址、无 C 保留字、无覆盖率。

### 最优代码（新增 validateRegister 增强）
```ts
export interface ValidFinding { severity: "error" | "warning" | "info"; code: string; message: string; where: string }

const C_RESERVED = new Set(["auto","break","case","char","const","continue","default","do","double","else","enum","extern","float","for","goto","if","inline","int","long","register","restrict","return","short","signed","sizeof","static","struct","switch","typedef","union","unsigned","void","volatile","while","bool","true","false"]);

export function validateRegisterEnhanced(info: RegisterInfo, addrBits = 32): ValidFinding[] {
  const out: ValidFinding[] = [];
  const where = `register ${info.name}`;
  if (C_RESERVED.has(info.name.toLowerCase())) out.push({ severity: "warning", code: "C_RESERVED_WORD", message: `'${info.name}' collides with a C keyword`, where });
  if (info.address < 0 || info.address >= (1 << addrBits)) out.push({ severity: "error", code: "ADDRESS_OUT_OF_RANGE", message: `address 0x${info.address.toString(16)} out of ${addrBits} bits`, where });
  if (info.resetValue !== undefined && (info.resetValue < 0 || info.resetValue >= (1 << 32))) out.push({ severity: "error", code: "RESET_TOO_WIDE", message: `reset 0x${info.resetValue.toString(16)} does not fit`, where });

  const occupancy = new Map<number, string>();
  const seen = new Set<string>();
  for (const f of info.fields) {
    if (seen.has(f.name)) out.push({ severity: "error", code: "DUPLICATE_FIELD", message: `field '${f.name}' declared twice`, where });
    seen.add(f.name);
    for (let b = f.bitOffset; b < f.bitOffset + f.bitWidth; b++) {
      if (occupancy.has(b)) out.push({ severity: "error", code: "FIELD_OVERLAP", message: `bit ${b} overlaps ${occupancy.get(b)} and ${f.name}`, where });
      else occupancy.set(b, f.name);
    }
  }
  const covered = [...occupancy.keys()].length;
  if (covered < 32) out.push({ severity: "info", code: "UNDOCUMENTED_BITS", message: `${32 - covered} of 32 bits have no named field`, where });
  return out;
}

export function isCleanRegister(info: RegisterInfo): boolean {
  return !validateRegisterEnhanced(info).some((f) => f.severity === "error");
}
```
（`genHeader/genSource` 生成前调用 `isCleanRegister`，非 clean 拒绝生成。）

---

## 5. 路径边界：realpath 统一 + 拒绝 .git + 规则文件（借鉴 mcp-workspace `path_utils.py`）
### 为什么好
- 解析真实路径后再判断是否在项目内；拒绝 `.git` 及 gitignore 路径；支持 allowlist/只读规则文件；symlink 逃逸被捕获。

### 本地差距（`src/security/pathBoundary.ts` + `patch.ts`）
- `previewPatch` 不 realpath（symlink 泄露），`applyPatch` realpath，两者不一致。

### 最优代码（统一边界入口）
```ts
import * as fs from "node:fs";
import * as path from "node:path";

export function assertPathAllowed(p: string, root: string): void {
  const real = fs.realpathSync(p);
  const realRoot = fs.realpathSync(root);
  if (!real.startsWith(realRoot + path.sep) && real !== realRoot)
    throw new Error(`Security error: path '${p}' escapes workspace '${root}' (traversal/symlink not allowed)`);
  const rel = path.relative(realRoot, real);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
    throw new Error(`Security error: path '${p}' is outside the workspace`);
  const parts = rel.split(path.sep);
  if (parts.includes(".git")) throw new Error(`Security error: path '${p}' is inside a .git directory`);
}
```
（`previewPatch` 与 `applyPatch` 都调用它；可选读 `.mcp-file-access.json` 做 allowlist/readOnly。）

---

## 6. 脱敏：置信分级（借鉴 ferret-scan `confidence.go` + `engine.go`）
### 为什么好
- 发现带置信分 HIGH(>=90)/MED(>=60)/LOW(<60)，NaN 防御性归 LOW；脱敏结果不泄露命中值；可按文档类型加权。

### 本地差距（`src/core/redaction.ts`）
- 仅正则替换，无分级、无 payload-free 审计、无 NaN 防御。

### 最优代码（增强 redact 输出）
```ts
export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export function confidenceOf(score: number): Confidence {
  if (Number.isNaN(score)) return "LOW";
  if (score >= 90) return "HIGH";
  if (score >= 60) return "MEDIUM";
  return "LOW";
}
export interface RedactResult { text: string; matches: { rule: string; confidence: Confidence }[]; }
export function redactWithReport(text: string): RedactResult {
  let out = text;
  const matches: { rule: string; confidence: Confidence }[] = [];
  for (const re of REDACTION_PATTERNS) {
    out = out.replace(re, (m) => { matches.push({ rule: re.source, confidence: "HIGH" }); return mask(m); });
  }
  return { text: out, matches };
}
```
（日志/诊断包用 `redactWithReport`，只上报 `matches.length` 与分级，不上报命中值。）

---

## 附：抓回的源码位置
- `D:\stm32-vibe\_ref\` 下已存 supremeys/littrick 串口核心、Flash-Preflight 规则框架、regforge 校验/头生成、mcp-workspace 路径工具、ferret 置信分级源码。
