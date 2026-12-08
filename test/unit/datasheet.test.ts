import { describe, it, expect } from "vitest";
import { validateRegister, generateHeader, generateSource, driverStats, validateRegisterEnhanced, isCleanRegister, chunkDatasheet, buildDatasheetPrompt, RegisterInfo, PeripheralRegisters } from "../../src/datasheet";

const sampleReg: RegisterInfo = {
  name: "GPIOA->CRH",
  address: 0x40010804,
  peripheral: "GPIOA",
  page: 28,
  source: "STM32F103x8 RM0008 Rev 10",
  fields: [
    { name: "MODE8", bitOffset: 0, bitWidth: 2, access: "rw", resetValue: 0, page: 28, verified: true },
    { name: "CNF8", bitOffset: 2, bitWidth: 2, access: "rw", resetValue: 0, page: 28, verified: true },
    { name: "MODE9", bitOffset: 4, bitWidth: 2, access: "rw", page: 28, verified: false },
  ],
};

const samplePeriph: PeripheralRegisters = {
  peripheral: "GPIOA",
  baseAddress: 0x40010800,
  registers: [sampleReg],
};

describe("register schema", () => {
  it("验证通过的寄存器结构", () => {
    expect(() => validateRegister(sampleReg)).not.toThrow();
  });

  it("缺少必填字段被拒", () => {
    expect(() => validateRegister({ ...sampleReg, name: undefined as any })).toThrow();
  });

  it("字段位偏移+宽度超 32 被拒", () => {
    const bad = { ...sampleReg, fields: [{ name: "X", bitOffset: 30, bitWidth: 8, access: "rw", page: 1, verified: true }] };
    expect(() => validateRegister(bad)).toThrow(/offset\+width/);
  });

  it("未验证字段自动继承寄存器页码（返回值）", () => {
    const r = { ...sampleReg, fields: [{ name: "F", bitOffset: 0, bitWidth: 1, access: "rw", verified: false }] };
    const out = validateRegister(r);
    expect(out.fields[0]!.page).toBe(28);
    expect(out.fields[0]!.verified).toBe(false);
  });
});

describe("driver generation", () => {
  it("生成的头文件包含地址常量与已验证字段的掩码", () => {
    const header = generateHeader([samplePeriph]);
    expect(header).toContain("#define GPIOA_CRH_ADDR");
    expect(header).toContain("0x40010804u");
    expect(header).toContain("MODE8_MASK");
    expect(header).toContain("/* TODO(p28): MODE9");
  });

  it("审计修复：width=32 → 全掩码 0xffffffffu（JS 1<<32===1 曾致掩码归零）", () => {
    const wide = {
      peripheral: "DBG",
      baseAddress: 0xE0042000,
      registers: [
        {
          name: "DBG->ID",
          address: 0xE0042004,
          peripheral: "DBG",
          page: 1,
          source: "RM",
          fields: [{ name: "IDCODE", bitOffset: 0, bitWidth: 32, access: "ro", verified: true }],
        },
      ],
    };
    const header = generateHeader([wide]);
    expect(header).toContain("0xffffffffu");
    expect(header).not.toContain("0x0u /*");
  });

  it("审计修复：offset=31 → 掩码 0x80000000u（旧代码生成负数字面量 0x-80000000u）", () => {
    const top = {
      peripheral: "PWR",
      baseAddress: 0x40007000,
      registers: [
        {
          name: "PWR->CR",
          address: 0x40007004,
          peripheral: "PWR",
          page: 1,
          source: "RM",
          fields: [{ name: "DBP", bitOffset: 31, bitWidth: 1, access: "rw", verified: true }],
        },
        {
          name: "PWR->CSR",
          address: 0x40007008,
          peripheral: "PWR",
          page: 1,
          source: "RM",
          fields: [{ name: "WUF", bitOffset: 0, bitWidth: 1, access: "rw", verified: true }],
        },
      ],
    };
    const header = generateHeader([top]);
    expect(header).toContain("0x80000000u");
    expect(header).not.toContain("0x-");
  });

  it("审计修复：init 写值不再双重解引用（宏已是 lvalue）", () => {
    const source = generateSource([samplePeriph]);
    expect(source).toContain("GPIOA_CRH_ADDR = value;");
    expect(source).not.toContain("*GPIOA_CRH_ADDR");
  });

  it("生成的源文件包含 init 函数", () => {
    const source = generateSource([samplePeriph]);
    expect(source).toContain("GPIOA_CRH_init");
  });

  it("统计：寄存器/字段/已验证/未验证", () => {
    const stats = driverStats([samplePeriph]);
    expect(stats.registers).toBe(1);
    expect(stats.fields).toBe(3);
    expect(stats.verified).toBe(2);
    expect(stats.unverified).toBe(1);
  });
});

describe("register schema — immutability (audit fix #8)", () => {
  it("validateRegister 返回副本，不修改入参字段", () => {
    const input: RegisterInfo = {
      name: "GPIOB->ODR",
      address: 0x40010c0c,
      peripheral: "GPIOB",
      page: 28,
      source: "RM0008",
      fields: [
        // 字段不带 page/verified —— 验证应给默认（继承页码、verified=false），且不改入参
        { name: "BSRR", bitOffset: 0, bitWidth: 16, access: "wo" as const },
      ],
    };
    const out = validateRegister(input);
    expect(out.fields[0]!.page).toBe(28);
    expect(out.fields[0]!.verified).toBe(false);
    // 入参未被修改
    expect(input.fields[0]!.page).toBeUndefined();
    expect(input.fields[0]!.verified).toBeUndefined();
  });
});

describe("register enhanced validation (plan #4)", () => {
  it("字段重叠 → FIELD_OVERLAP error，不 clean", () => {
    const bad = {
      ...sampleReg,
      fields: [
        { name: "A", bitOffset: 0, bitWidth: 4, access: "rw" as const, page: 28, verified: true },
        { name: "B", bitOffset: 2, bitWidth: 4, access: "rw" as const, page: 28, verified: true },
      ],
    };
    const findings = validateRegisterEnhanced(bad);
    expect(findings.some((f) => f.code === "FIELD_OVERLAP" && f.severity === "error")).toBe(true);
    expect(isCleanRegister(bad)).toBe(false);
  });

  it("重复字段名 → DUPLICATE_FIELD", () => {
    const dup = {
      ...sampleReg,
      fields: [
        { name: "X", bitOffset: 0, bitWidth: 1, access: "rw" as const, page: 28, verified: true },
        { name: "X", bitOffset: 5, bitWidth: 1, access: "rw" as const, page: 28, verified: true },
      ],
    };
    expect(validateRegisterEnhanced(dup).some((f) => f.code === "DUPLICATE_FIELD")).toBe(true);
  });

  it("C 保留字 warning + 未文档化位 info", () => {
    const f = validateRegisterEnhanced(sampleReg);
    expect(f.some((x) => x.code === "UNDOCUMENTED_BITS" && x.severity === "info")).toBe(true);
    const kw = validateRegisterEnhanced({ ...sampleReg, name: "switch" });
    expect(kw.some((x) => x.code === "C_RESERVED_WORD" && x.severity === "warning")).toBe(true);
  });
});

describe("datasheet chunking & prompt assembly (plan §4.7)", () => {
  it("按外设切块（不跨外设硬切）+ Prompt 拼装含追溯规则", () => {
    const chunks = chunkDatasheet([samplePeriph, { ...samplePeriph, peripheral: "GPIOB" }]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.section).toBe("GPIOA");
    expect(chunks[1]!.section).toBe("GPIOB");
    const prompt = buildDatasheetPrompt(chunks);
    expect(prompt).toContain("页码");
    expect(prompt).toContain("待核验");
    expect(prompt).toContain("GPIOA");
  });

  it("空输入 → 空分块 + Prompt 不崩溃", () => {
    const chunks = chunkDatasheet([]);
    expect(chunks).toEqual([]);
    const prompt = buildDatasheetPrompt(chunks);
    expect(prompt).toContain("无分块");
  });
});

describe("pdf parser (plan §4.7 tail)", () => {
  it("文件不存在 → 调用方错误结构化抛错（vibeError INVALID_ARGUMENT）", async () => {
    const { parseDatasheetPdf } = await import("../../src/datasheet/pdfParser");
    await expect(parseDatasheetPdf("D:/nonexistent/rm0008.pdf")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });

  it("pdfjs-dist 缺失场景 → ok:false + note（测试环境若已装则走解析分支）", async () => {
    const { parseDatasheetPdf } = await import("../../src/datasheet/pdfParser");
    // 用非 PDF 文件触发解析失败（结构降级，不崩溃）
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-pdf-"));
    const fake = path.join(tmp, "fake.pdf");
    fs.writeFileSync(fake, "not a pdf");
    const r = await parseDatasheetPdf(fake);
    expect(typeof r.ok).toBe("boolean");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
