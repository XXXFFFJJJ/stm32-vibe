import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  previewPatch,
  applyPatch,
  rollbackPatch,
  PatchOperation,
} from "../../src/security/patch";

let ws: string;
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-patch-"));
  fs.writeFileSync(path.join(ws, "main.c"), "int main(void) {\n  return 0;\n}\n");
});
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

const op: PatchOperation = {
  filePath: "main.c",
  newContent: "int main(void) {\n  return 1;\n}\n",
};

describe("previewPatch", () => {
  it("生成 diff 预览含统计与 SHA-256", async () => {
    const p = await previewPatch(ws, op);
    expect(p.filePath).toBe("main.c");
    expect(p.oldContent).toContain("return 0");
    expect(p.newContent).toContain("return 1");
    expect(p.stats.added).toBeGreaterThan(0);
    expect(p.stats.removed).toBeGreaterThan(0);
    expect(p.oldSha256).toHaveLength(64);
  });

  it("路径穿越被拒（realpath 边界，审查 #2）", async () => {
    await expect(
      previewPatch(ws, { filePath: "../escape.c", newContent: "x" }),
    ).rejects.toThrow(/outside workspace boundary/);
  });
});

describe("applyPatch", () => {
  it("确认后写入；验证 SHA 一致；备份存在", async () => {
    const result = await applyPatch(ws, op, "corr-1");
    expect(result.ok).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.backupPath).toContain("main.c.bak-corr-1");
    expect(fs.existsSync(path.join(ws, "main.c.bak-corr-1"))).toBe(true);
    const written = fs.readFileSync(path.join(ws, "main.c"), "utf8");
    expect(written).toBe(op.newContent);
    // 临时文件已清理
    expect(fs.existsSync(path.join(ws, "main.c.tmp-corr-1"))).toBe(false);
  });

  it("新文件（无旧内容）不创建备份", async () => {
    const newOp: PatchOperation = { filePath: "new.c", newContent: "int x;\n" };
    const result = await applyPatch(ws, newOp, "corr-2");
    expect(result.ok).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(fs.existsSync(path.join(ws, "new.c"))).toBe(true);
  });

  it("工作区外路径被拒", async () => {
    await expect(
      applyPatch(ws, { filePath: "../evil.c", newContent: "x" }, "corr-3"),
    ).rejects.toThrow(/outside workspace boundary/);
  });
});

describe("rollbackPatch", () => {
  it("从备份恢复原内容；备份删除", async () => {
    await applyPatch(ws, op, "corr-4");
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toContain("return 1");
    const result = await rollbackPatch(ws, path.join(ws, "main.c.bak-corr-4"), "corr-4");
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toContain("return 0");
    expect(fs.existsSync(path.join(ws, "main.c.bak-corr-4"))).toBe(false);
  });

  it("备份不存在 → 结构化错误", async () => {
    await expect(
      rollbackPatch(ws, path.join(ws, "missing.bak-x"), "corr-5"),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});
