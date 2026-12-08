import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  previewPatch,
  applyPatch,
  rollbackPatch,
  renderUnifiedDiff,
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

  it("端到端：备份 → 应用 → 回滚恢复内容（审查 P0-2 验收）", async () => {
    // 1) 预览捕获基线 sha
    const preview = await previewPatch(ws, op);
    expect(preview.oldSha256).toHaveLength(64);
    // 2) 应用（携带预览时的 sha）
    const result = await applyPatch(ws, op, "corr-e2e", preview.oldSha256);
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe(op.newContent);
    // 3) 回滚：correlation 从备份文件名解析（与 apply 同一身份）
    const rolled = await rollbackPatch(ws, result.backupPath!);
    expect(rolled.ok).toBe(true);
    expect(rolled.correlationId).toBe("corr-e2e");
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe(
      "int main(void) {\n  return 0;\n}\n",
    );
    expect(fs.existsSync(result.backupPath!)).toBe(false);
  });

  it("回滚不需要调用方传 correlation（缺省解析即与 apply 一致）", async () => {
    const result = await applyPatch(ws, op, "corr-noparam");
    await rollbackPatch(ws, result.backupPath!);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toContain("return 0");
  });

  it("显式 correlation 与备份文件名不一致 → 拒绝", async () => {
    const result = await applyPatch(ws, op, "corr-1");
    await expect(
      rollbackPatch(ws, result.backupPath!, "corr-2"),
    ).rejects.toThrow(/does not match correlation/);
  });
});

describe("applyPatch — sha256 一致性（审查 P0-2）", () => {
  it("预览后文件被外部修改 → apply 拒绝覆盖，磁盘保持修改后内容", async () => {
    const preview = await previewPatch(ws, op);
    // 用户在预览后编辑了文件
    const edited = "int main(void) {\n  return 42;\n}\n";
    fs.writeFileSync(path.join(ws, "main.c"), edited);
    await expect(
      applyPatch(ws, op, "corr-stale", preview.oldSha256),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      applyPatch(ws, op, "corr-stale", preview.oldSha256),
    ).rejects.toThrow(/changed since preview/);
    // 关键断言：用户的编辑没有被 clobber
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe(edited);
    // 未写入 → 无备份、无 tmp 残留
    expect(fs.existsSync(path.join(ws, "main.c.bak-corr-stale"))).toBe(false);
    expect(fs.existsSync(path.join(ws, "main.c.tmp-corr-stale"))).toBe(false);
  });

  it("expectedOldSha256 匹配当前内容 → 正常应用", async () => {
    const preview = await previewPatch(ws, op);
    const result = await applyPatch(ws, op, "corr-fresh", preview.oldSha256);
    expect(result.ok).toBe(true);
  });
});

describe("applyPatch — 每补丁独立备份（审查 P0-2）", () => {
  it("同一文件两个补丁各自独立回滚（互不覆盖备份）", async () => {
    const original = "v0";
    fs.writeFileSync(path.join(ws, "main.c"), original);
    const patchA: PatchOperation = { filePath: "main.c", newContent: "v1" };
    const patchB: PatchOperation = { filePath: "main.c", newContent: "v2" };

    // 两个补丁：各自在自己的前置状态下预览 + 独立 correlation
    //（第二个补丁必须先应用第一个，再预览——与 runAgentLoop 的顺序一致）
    const previewA = await previewPatch(ws, patchA);
    const resA = await applyPatch(ws, patchA, "corr-a", previewA.oldSha256);
    const previewB = await previewPatch(ws, patchB);
    const resB = await applyPatch(ws, patchB, "corr-b", previewB.oldSha256);
    expect(resA.backupPath).not.toBe(resB.backupPath);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe("v2");

    // 回滚补丁 B → 回到补丁 A 之后的状态（不是 v0）
    await rollbackPatch(ws, resB.backupPath!);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe("v1");
    // 回滚补丁 A → 回到最初内容
    await rollbackPatch(ws, resA.backupPath!);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toBe("v0");
  });
});

describe("renderUnifiedDiff — 确认文案含真实 diff 内容（审查 P0-3）", () => {
  it("输出含 -/+ 行与 hunk 头", () => {
    const d = renderUnifiedDiff("a\nb\n", "a\nc\n");
    expect(d).toContain("@@ -2,1 +2,1 @@");
    expect(d).toContain("-b");
    expect(d).toContain("+c");
    expect(d).not.toContain("-a"); // 未变化行（公共前缀）不出现在 diff 行中
  });

  it("内容相同 → (no changes)", () => {
    const d = renderUnifiedDiff("same\n", "same\n");
    expect(d).toContain("(no changes)");
    expect(d).not.toContain("-same");
    expect(d).not.toContain("+same");
  });
});
