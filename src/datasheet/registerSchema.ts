/**
 * 寄存器结构化模型（模块 08，总计划 §4.7）。
 * 三阶段流水线：寄存器 JSON → .h/.c 驱动生成 → 编译/Mock 测试/字段一致性。
 * 每条数据保留来源页码；无法确认的字段标记为待核验，不得编造。
 */
export interface RegisterField {
  name: string;
  /** 位偏移（0-31）。 */
  bitOffset: number;
  /** 位宽。 */
  bitWidth: number;
  /** 复位值（十进制或 0x 形式）。 */
  resetValue?: number;
  /** 访问权限：r/w/rw/ronly/wonly。 */
  access: "r" | "w" | "rw" | "ronly" | "wonly";
  /** 描述。 */
  description?: string;
  /** 数据手册页码。 */
  page: number;
  /** 是否已核验。 */
  verified: boolean;
}

export interface RegisterInfo {
  /** 寄存器名（如 "GPIOA->CRH"）。 */
  name: string;
  /** 绝对地址。 */
  address: number;
  /** 所属外设。 */
  peripheral: string;
  /** 字段列表。 */
  fields: RegisterField[];
  /** 数据手册页码。 */
  page: number;
  /** 来源（数据手册/参考手册名称+版本）。 */
  source: string;
}

export interface PeripheralRegisters {
  peripheral: string;
  baseAddress: number;
  registers: RegisterInfo[];
}

/** 从 JSON 验证寄存器结构（不可确认的字段自动标记 verified=false）。 */
export function validateRegister(info: RegisterInfo): RegisterInfo {
  if (!info.name || !info.address || !info.peripheral || !info.fields || !info.page || !info.source) {
    throw new Error(`Invalid register '${info.name ?? "?"}': missing required fields`);
  }
  // 复制字段再补默认值（审查 #8：不修改入参，避免别名副作用）
  for (const f of info.fields) {
    if (f.bitOffset < 0 || f.bitOffset > 31) throw new Error(`Field ${f.name}: bitOffset out of range`);
    if (f.bitWidth < 1 || f.bitWidth > 32) throw new Error(`Field ${f.name}: bitWidth out of range`);
    if (f.bitOffset + f.bitWidth > 32) throw new Error(`Field ${f.name}: offset+width > 32`);
  }
  return {
    ...info,
    fields: info.fields.map((f) => ({ ...f, page: f.page ?? info.page, verified: f.verified ?? false })),
  };
}

/**
 * 增强校验（采纳 OPTIMIZATION_PLAN #4，借鉴 regforge validate.py）：
 * 字段重叠 / 重复名 / 复位值超宽 / C 保留字 / 未文档化位覆盖率。
 */
export interface ValidFinding {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  where: string;
}

const C_RESERVED = new Set([
  "auto","break","case","char","const","continue","default","do","double",
  "else","enum","extern","float","for","goto","if","inline","int","long",
  "register","restrict","return","short","signed","sizeof","static","struct",
  "switch","typedef","union","unsigned","void","volatile","while","bool","true","false",
]);

export function validateRegisterEnhanced(info: RegisterInfo, addrBits = 32): ValidFinding[] {
  const out: ValidFinding[] = [];
  const where = `register ${info.name}`;
  if (C_RESERVED.has(info.name.toLowerCase())) {
    out.push({ severity: "warning", code: "C_RESERVED_WORD", message: `'${info.name}' collides with a C keyword`, where });
  }
  // 注意：JS 位移 << 32 溢出为 1——必须用 2 ** n（QA 第 4 步实测发现的真实 bug）
  if (info.address < 0 || info.address >= 2 ** addrBits) {
    out.push({ severity: "error", code: "ADDRESS_OUT_OF_RANGE", message: `address 0x${info.address.toString(16)} out of ${addrBits} bits`, where });
  }
  for (const f of info.fields) {
    if (f.resetValue !== undefined && (f.resetValue < 0 || f.resetValue >= 2 ** 32)) {
      out.push({ severity: "error", code: "RESET_TOO_WIDE", message: `reset 0x${f.resetValue.toString(16)} does not fit 32 bits`, where });
    }
  }
  const occupancy = new Map<number, string>();
  const seen = new Set<string>();
  for (const f of info.fields) {
    if (seen.has(f.name)) {
      out.push({ severity: "error", code: "DUPLICATE_FIELD", message: `field '${f.name}' declared twice`, where });
    }
    seen.add(f.name);
    for (let b = f.bitOffset; b < f.bitOffset + f.bitWidth; b++) {
      if (occupancy.has(b)) {
        out.push({ severity: "error", code: "FIELD_OVERLAP", message: `bit ${b} overlaps ${occupancy.get(b)} and ${f.name}`, where });
      } else {
        occupancy.set(b, f.name);
      }
    }
  }
  const covered = [...occupancy.keys()].length;
  if (covered < 32) {
    out.push({ severity: "info", code: "UNDOCUMENTED_BITS", message: `${32 - covered} of 32 bits have no named field`, where });
  }
  return out;
}

/** 无 error 级 finding 才允许生成驱动（生成前确定性校验）。 */
export function isCleanRegister(info: RegisterInfo): boolean {
  return !validateRegisterEnhanced(info).some((f) => f.severity === "error");
}
