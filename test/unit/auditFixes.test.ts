/**
 * 审计修复验收测试（2026-12 审计批次）：
 * - 日志脱敏（logContext scanLogs）
 * - 烧录镜像路径边界（../ 逃逸拒绝）
 * - 工具链并行探测（allSettled，不再串行 45s）
 * - 工程生成原子写盘（staging → rename；半工程不残留）
 * - HardFault M3 无 FPU（硬编码 false）
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectContext } from "../../src/context";
import { createDiskImageVerifier } from "../../src/hardware/flashController";
import { detectAll } from "../../src/toolchain/detector";
import { generateProjectToDisk } from "../../src/project/generator";
import { parseHardFaultContext } from "../../src/debug/hardfault";
import { ProjectScaffold } from "../../src/project/templates";

const scaffold: ProjectScaffold = {
  projectName: "blink",
  chip: "STM32F103C8T6",
  framework: "ll",
  outDir: "blink",
};

describe("audit: log redaction (logContext scanLogs)", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-redact-"));
    fs.mkdirSync(path.join(tmp, "build"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "build", "x.log"),
      "cc: token=sk-abcdefghijklmnop123456\npassword=hunter2\ncc: done\n",
    );
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it(".log 中的密钥/密码行经 redact() 脱敏后外发", async () => {
    const ctx = await collectContext(tmp, ["logs"]);
    const entries = ctx.functions!.logContext!.entries;
    const text = entries.map((e) => e.message).join("\n");
    expect(text).not.toContain("sk-abcdefghijklmnop123456");
    expect(text).not.toContain("hunter2");
    expect(text).toContain("[REDACTED");
    expect(text).toContain("cc: done");
  });
});

describe("audit: flash image path boundary", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-flash-"));
    fs.mkdirSync(path.join(tmp, "build"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "build", "app.bin"), "ELFish");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("../../evil.bin（解析到工作区外）→ 拒绝", async () => {
    const verifier = createDiskImageVerifier(
      (p) => path.resolve(tmp, p),
      tmp,
    );
    await expect(verifier.verify("../../evil.bin")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });

  it("工作区内路径正常核验（size + sha256）", async () => {
    const verifier = createDiskImageVerifier(
      (p) => path.resolve(tmp, p),
      tmp,
    );
    const meta = await verifier.verify("build/app.bin");
    expect(meta.size).toBe("ELrish".length);
    expect(meta.sha256).toHaveLength(64);
  });
});

describe("audit: parallel toolchain detection", () => {
  it("9 工具并行探测（allSettled）：串行误判的并发 run 全部生效", async () => {
    const seen: string[] = [];
    let active = 0;
    let maxActive = 0;
    const run = async (cmd: string) => {
      active++;
      maxActive = Math.max(maxActive, active);
      seen.push(cmd);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return { code: 0, stdout: `${cmd} 1.0.0`, stderr: "" };
    };
    const found = await detectAll({ run: run as any });
    expect(found.size).toBe(9); // 9 工具全部命中
    expect(maxActive).toBeGreaterThan(1); // 并行证据：重叠探测发生
    expect(seen.length).toBe(9); // 每工具首个候选即成功
  });

  it("单工具失败不拖垮整体（allSettled 语义）", async () => {
    const run = async (cmd: string) =>
      cmd.startsWith("cmake")
        ? Promise.reject(new Error("boom"))
        : { code: 0, stdout: "ok", stderr: "" };
    const found = await detectAll({ run: run as any });
    expect(found.has("cmake" as any)).toBe(false);
    expect(found.size).toBe(8);
  });
});

describe("audit: atomic project generation", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-atomic-"));
    fs.mkdirSync(path.join(tmp, "ws"), { recursive: true });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("正常生成：全部文件就位，staging 已清理", async () => {
    const root = path.join(tmp, "ws");
    await generateProjectToDisk(root, scaffold);
    expect(fs.existsSync(path.join(root, "blink", "src", "main.c"))).toBe(true);
    expect(fs.readdirSync(path.join(root, "blink"))).not.toContain(
      expect.stringMatching(/^\.staging-/),
    );
    const stagingLeft = fs
      .readdirSync(path.join(root, "blink"))
      .filter((d) => d.startsWith(".staging-"));
    expect(stagingLeft).toEqual([]);
  });

  it("中途失败（目标路径是目录）→ 抛错且不残留半工程", async () => {
    const root = path.join(tmp, "ws");
    // src/main.c 预置为目录 → commit 预检拒绝，staging 清理，无文件落位
    fs.mkdirSync(path.join(root, "blink", "src", "main.c"), { recursive: true });
    await expect(
      generateProjectToDisk(root, { ...scaffold, outDir: "blink" }),
    ).rejects.toBeDefined();
    // CMakeLists.txt 等均未落位（半工程不残留）
    expect(fs.existsSync(path.join(root, "blink", "CMakeLists.txt"))).toBe(false);
    expect(fs.existsSync(path.join(root, "blink", "src", "main.c", "x"))).toBe(false);
    // staging 已清理
    const entries = fs.readdirSync(path.join(root, "blink"));
    expect(entries.filter((d) => d.startsWith(".staging-"))).toEqual([]);
  });
});

describe("audit: hardfault M3 hasFPU", () => {
  it("M3 EXC_RETURN 0xFFFFFFF1（bit4=1）→ hasFPU=false（不再误判 true）", () => {
    const ctx = parseHardFaultContext(0xfffffff1, [1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ctx.hasFPU).toBe(false);
    expect(ctx.valid).toBe(true);
  });
  it("基本帧 0xFFFFFFE1 → hasFPU=false", () => {
    expect(parseHardFaultContext(0xffffffe1, [1, 2, 3, 4, 5, 6, 7, 8]).hasFPU).toBe(false);
  });
});
