import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runAgentLoop, PatchOperation } from "../../src/agent/loop";

let ws: string;
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-agent-"));
  fs.writeFileSync(path.join(ws, "main.c"), "int main(void){return 0;}\n");
});
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

describe("agent loop", () => {
  it("完整闭环：analyze → generate → diff → apply → build → diagnose", async () => {
    const patches: PatchOperation[] = [
      { filePath: "main.c", newContent: "int main(void){return 1;}\n" },
    ];
    let confirmedCount = 0;
    const result = await runAgentLoop(ws, patches, {
      confirm: async () => { confirmedCount++; return true; },
      build: async () => ({ ok: true, problems: [] }),
      diagnose: async () => ({ toolchain: "ok" }),
    });
    expect(result.ok).toBe(true);
    expect(result.steps[0]!.status).toBe("done"); // analyze
    expect(result.steps[1]!.status).toBe("done"); // generate
    expect(result.steps[2]!.status).toBe("done"); // diff/apply
    expect(result.steps[3]!.status).toBe("done"); // build
    expect(result.steps[4]!.status).toBe("done"); // diagnose
    expect(confirmedCount).toBe(1);
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toContain("return 1");
  });

  it("用户拒绝确认 → 闭环中止且不写盘", async () => {
    const patches: PatchOperation[] = [
      { filePath: "main.c", newContent: "/* overwritten */\n" },
    ];
    const result = await runAgentLoop(ws, patches, {
      confirm: async () => false,
    });
    expect(result.ok).toBe(false);
    expect(result.steps[2]!.status).toBe("skipped");
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).not.toContain("overwritten");
  });

  it("构建失败 → 闭环标记 failed", async () => {
    const patches: PatchOperation[] = [
      { filePath: "main.c", newContent: "int main(void){return 1;}\n" },
    ];
    const result = await runAgentLoop(ws, patches, {
      confirm: async () => true,
      build: async () => ({ ok: false, problems: [{ file: "main.c", line: 1 }] }),
    });
    expect(result.ok).toBe(false);
    expect(result.steps[3]!.status).toBe("failed");
  });

  it("无 build/diagnose 注入 → 跳过", async () => {
    const patches: PatchOperation[] = [
      { filePath: "main.c", newContent: "int main(void){return 1;}\n" },
    ];
    const result = await runAgentLoop(ws, patches, {
      confirm: async () => true,
    });
    expect(result.steps[3]!.status).toBe("skipped");
    expect(result.steps[4]!.status).toBe("skipped");
  });

  it("同一文件两个补丁：各自独立备份 + 确认文案含真实 diff（审查 P0-2/P0-3）", async () => {
    const patches: PatchOperation[] = [
      { filePath: "main.c", newContent: "int main(void){return 1;}\n" },
      { filePath: "main.c", newContent: "int main(void){return 2;}\n" },
    ];
    const confirmTexts: string[] = [];
    const result = await runAgentLoop(ws, patches, {
      confirm: async (previewText) => {
        confirmTexts.push(previewText);
        return true;
      },
    });
    expect(result.ok).toBe(true);
    expect(confirmTexts).toHaveLength(2);
    // 确认文案不再是仅文件名+行数：包含真实 -/+ diff 行
    for (const t of confirmTexts) {
      expect(t).toContain("--- main.c ---");
      expect(t).toContain("@@");
      expect(t).toMatch(/^[-+]/m);
    }
    // 最终内容 = 第二个补丁
    expect(fs.readFileSync(path.join(ws, "main.c"), "utf8")).toContain("return 2");
    // 两个补丁各自独立备份（互不覆盖，回滚链完整）
    const backups = fs.readdirSync(ws).filter((f) => f.startsWith("main.c.bak-"));
    expect(backups).toHaveLength(2);
    expect(new Set(backups).size).toBe(2);
  });
});
