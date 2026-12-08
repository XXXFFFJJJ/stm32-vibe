/**
 * 数据手册 PDF 解析（模块 08 尾巴，PDF.js 集成）。
 * 解析路径：PDF 文件 → 按页切块 → 人工校验 JSON（页码追溯）。
 * 当前为**可选依赖**：无样本/解析失败 → 结构化降级（不假装成功）。
 * 表3-6 类寄存器表格的版面识别为 P1 后续（总计划 §4.7：表格需版面识别 + 人工校验）。
 */
import { vibeError } from "../core/errors";

export interface ParsedSection {
  page: number;
  sectionTitle: string;
  content: string;
}

export interface ParseResult {
  ok: boolean;
  sections: ParsedSection[];
  note?: string;
}

/** 解析数据手册 PDF；失败结构化降级（不假装成功）。 */
export async function parseDatasheetPdf(filePath: string): Promise<ParseResult> {
  let fs: { promises: { readFile: (p: string) => Promise<Buffer> } };
  try {
    fs = await import("node:fs");
  } catch {
    return { ok: false, sections: [], note: "node fs unavailable" };
  }

  let data: Uint8Array;
  try {
    const buf = await fs.promises.readFile(filePath);
    data = new Uint8Array(buf);
  } catch (e) {
    throw vibeError("INVALID_ARGUMENT", `Cannot read datasheet '${filePath}': ${e instanceof Error ? e.message : String(e)}`, "datasheet.parse");
  }

  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
    const sections: ParsedSection[] = [];
    // 按页切块（每页一块；寄存器表格跨页合并留 P1）
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const text = (content.items as Array<{ str?: string }>).map((it) => it.str ?? "").join(" ");
      if (text.trim().length > 0) {
          sections.push({
            page: p,
            sectionTitle: `Page ${p}`,
            content: text.slice(0, 4000), // 单块上限（防上下文膨胀）
          });
        }
    }
    return { ok: true, sections };
  } catch (e) {
    return {
      ok: false,
      sections: [],
      note: `PDF parse failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
