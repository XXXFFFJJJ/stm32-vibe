// Constructed test that catches the .bak- filename collision bug in
// src/security/patch.ts rollbackPatch (regex strips the FIRST ".bak-"
// suffix, so a target named "report.bak-2023.txt" rolls back to "report").
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { applyPatch, rollbackPatch } from "../../src/security/patch";

let ws: string;
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "rollback-bak-"));
});
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

describe("rollbackPatch with .bak- in target filename", () => {
  it("target named report.bak-2023.txt restores original content to the SAME path", async () => {
    const rel = "report.bak-2023.txt"; // common user filename containing ".bak-"
    const original = "ORIGINAL DATA v1";
    fs.writeFileSync(path.join(ws, rel), original, "utf8");

    const result = await applyPatch(ws, { filePath: rel, newContent: "BROKEN" }, "corr-1");
    expect(result.ok).toBe(true);
    expect(result.backupPath).toBe(`${path.join(ws, rel)}.bak-corr-1`);

    await rollbackPatch(ws, result.backupPath!, "corr-1");

    // THE ASSERTION THAT CATCHES THE BUG:
    expect(fs.readFileSync(path.join(ws, rel), "utf8")).toBe(original);
    expect(fs.existsSync(path.join(ws, rel))).toBe(true);
    // No stray file created at the truncated path:
    expect(fs.existsSync(path.join(ws, "report"))).toBe(false);
    expect(fs.existsSync(result.backupPath!)).toBe(false);
  });
});
