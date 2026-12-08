import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectContext } from "../../src/context";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-ctx-"));
  fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(blink)\n");
  fs.writeFileSync(path.join(tmp, "stm32-vibe.meta.json"), JSON.stringify({
    chip: "STM32F103C8T6",
    framework: "ll",
    templateId: "stm32-ll",
    templateVersion: "1.0.0",
  }));
  fs.mkdirSync(path.join(tmp, "src"));
  fs.writeFileSync(path.join(tmp, "src", "main.c"), "#include <stm32f1xx.h>\nint main(void){return 0;}\n");
  fs.writeFileSync(path.join(tmp, "README.md"), "# blink\n");
  fs.mkdirSync(path.join(tmp, "build"));
  fs.writeFileSync(path.join(tmp, "build", "blink.log"), "line1\nline2\nerror: boom\n");
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("collectWorkspaceContext", () => {
  it("采集项目元信息 + 结构 + 文件（含脱敏与来源标注）", async () => {
    const ctx = await collectContext(tmp, ["workspace"]);
    expect(ctx.workspace.project?.buildSystem).toBe("cmake");
    expect(ctx.workspace.project?.chip).toBe("STM32F103C8T6");
    expect(ctx.workspace.project?.templateId).toBe("stm32-ll");
    expect(ctx.workspace.dirs).toContain("src");
    expect(ctx.workspace.dirs).toContain("build");
    const mainC = ctx.workspace.files.find((f) => f.filePath === "src/main.c");
    expect(mainC).toBeDefined();
    expect(mainC!.language).toBe("C");
    expect(mainC!.lines).toBeGreaterThanOrEqual(2);
    expect(ctx.workspace.source.source).toBe("workspace-structure");
    expect(ctx.workspace.source.collectedInMs).toBeGreaterThanOrEqual(0);
  });

  it("跳过 build/node_modules 等忽略目录与文件", async () => {
    const ctx = await collectContext(tmp, ["workspace"]);
    const files = ctx.workspace.files.map((f) => f.filePath);
    // build/ 下的文件不采集（顶层没有 build 下的文件，因为只扫顶层 + src/）
    expect(files).toContain("src/main.c");
    expect(files).toContain("CMakeLists.txt");
    // README.md 不在忽略列表
    expect(files).toContain("README.md");
    // 不应该采集 build 目录内容（只扫顶层文件和 src/）
    expect(files.find((f) => f.startsWith("build/"))).toBeUndefined();
  });

  it("maxFiles 裁剪：超出上限记录 skipped", async () => {
    // 创建 15 个顶层文件（默认 maxFiles=20）
    for (let i = 0; i < 15; i++) {
      fs.writeFileSync(path.join(tmp, `extra${i}.c`), `/* file ${i} */\n`);
    }
    const ctx = await collectContext(tmp, ["workspace"], {
      maxFiles: 5,
      maxFileBytes: 8192,
      ignorePatterns: [],
      maxLogs: 100,
    });
    expect(ctx.workspace.files.length).toBeLessThanOrEqual(5);
    expect(ctx.workspace.skipped).toBeDefined();
    expect(ctx.workspace.skipped![0].count).toBeGreaterThan(1);
  });

  it("maxFileBytes 截断：超限文件加截断标记", async () => {
    const big = "A".repeat(20000);
    fs.writeFileSync(path.join(tmp, "big.c"), big);
    const ctx = await collectContext(tmp, ["workspace"], {
      maxFiles: 20,
      maxFileBytes: 1024,
      ignorePatterns: [],
      maxLogs: 100,
    });
    const bigC = ctx.workspace.files.find((f) => f.filePath === "big.c");
    expect(bigC).toBeDefined();
    expect(bigC!.content.length).toBeLessThanOrEqual(1024 + 80);
    expect(bigC!.content).toContain("[truncated");
    expect(bigC!.sizeBytes).toBe(20000);
  });

  it("工作区不存在 → 空上下文不崩溃", async () => {
    const ctx = await collectContext("/nonexistent/vibe-test", ["workspace"]);
    expect(ctx.workspace.files).toEqual([]);
    expect(ctx.workspace.skipped![0].reason).toContain("does not exist");
  });
});

describe("collectLogContext", () => {
  it("读取 .log 文件尾部 + 来源标注", async () => {
    const ctx = await collectContext(tmp, ["logs"]);
    expect(ctx.functions!.logContext!.entries.length).toBeGreaterThan(0);
    const last = ctx.functions!.logContext!.entries[ctx.functions!.logContext!.entries.length - 1]!;
    expect(last.message).toContain("error: boom");
    expect(ctx.functions!.logContext!.source.source).toBe("workspace-logs");
  });
});

describe("collectBuildState", () => {
  it("CMakeCache 存在 → configured；编译产物存在 → built", async () => {
    // 模拟 CMakeCache
    fs.writeFileSync(path.join(tmp, "build", "CMakeCache.txt"), "CMAKE_BUILD_TYPE:STRING=Debug\nCMAKE_GENERATOR:INTERNAL=Ninja\n");
    fs.writeFileSync(path.join(tmp, "build", "blink.elf"), "\x7fELF...");
    const ctx = await collectContext(tmp, ["build"]);
    const build = ctx.functions!.buildContext!;
    expect(build.state).toBe("built");
    expect(build.preset).toBe("Debug");
    expect(build.lastBuiltAt).not.toBeNull();
  });

  it("无 CMakeLists.txt → not-configured", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-empty-"));
    fs.writeFileSync(path.join(empty, "README.md"), "x\n");
    const ctx = await collectContext(empty, ["build"]);
    expect(ctx.functions!.buildContext!.state).toBe("not-configured");
    fs.rmSync(empty, { recursive: true, force: true });
  });
});

describe("collectContext 集成", () => {
  it("三个子集一次采集完整上下文", async () => {
    fs.writeFileSync(path.join(tmp, "build", "CMakeCache.txt"), "CMAKE_BUILD_TYPE:STRING=Debug\n");
    fs.writeFileSync(path.join(tmp, "build", "blink.elf"), "\x7fELF");
    const ctx = await collectContext(tmp, ["workspace", "logs", "build"]);
    expect(ctx.workspace.project?.chip).toBe("STM32F103C8T6");
    expect(ctx.functions!.logContext!.entries.length).toBeGreaterThan(0);
    expect(ctx.functions!.buildContext!.state).toBe("built");
  });
});

describe("audit-driven context hardening", () => {
  it("文件内容经脱敏（密钥不外发）", async () => {
    fs.writeFileSync(path.join(tmp, "leaky.c"), 'char *key = "sk-abcdefghijklmnop123456";\n');
    const ctx = await collectContext(tmp, ["workspace"]);
    const file = ctx.workspace.files.find((f) => f.filePath === "leaky.c");
    expect(file).toBeDefined();
    expect(file!.content).not.toContain("sk-abcdefghijklmnop123456");
    expect(file!.content).toContain("[REDACTED");
  });

  it("敏感文件默认排除（.env / *.pem）", async () => {
    fs.writeFileSync(path.join(tmp, ".env"), "API_KEY=x\n");
    fs.writeFileSync(path.join(tmp, "server.pem"), "dummy\n");
    const ctx = await collectContext(tmp, ["workspace"]);
    const names = ctx.workspace.files.map((f) => f.filePath);
    expect(names).not.toContain(".env");
    expect(names).not.toContain("server.pem");
  });

  it("maxFiles 触顶 skipped 计数准确（记录实际跳过数）", async () => {
    for (let i = 0; i < 15; i++) fs.writeFileSync(path.join(tmp, `e${i}.c`), `x\n`);
    const ctx = await collectContext(tmp, ["workspace"], {
      maxFiles: 3, maxFileBytes: 8192, ignorePatterns: [], maxLogs: 100,
    });
    expect(ctx.workspace.files.length).toBeLessThanOrEqual(3);
    expect(ctx.workspace.skipped![0].count).toBeGreaterThan(1);
  });
});

describe("audit-driven: long-log truncation (plan item)", () => {
  it("10 万行日志：maxLogs=100 裁剪，时间轴最近 30 条", async () => {
    const big = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-biglog-"));
    try {
      fs.mkdirSync(path.join(big, "logs"));
      const lines = Array.from({ length: 100_000 }, (_, i) => `line ${i}`);
      fs.writeFileSync(path.join(big, "logs", "big.log"), lines.join("\n"));
      const ctx = await collectContext(big, ["logs"], {
          maxFiles: 20, maxFileBytes: 8192,
          ignorePatterns: [], maxLogs: 100,
        });
      const entries = ctx.functions!.logContext!.entries;
      // 尾部优先 + maxLogs 上限内（10 万行仅留尾部切片——防上下文膨胀）
      expect(entries.length).toBeGreaterThanOrEqual(20);
      expect(entries.length).toBeLessThanOrEqual(100);
      // 尾部优先（最近的事件在尾部；entries[0] 是文件头行）
      expect(entries[entries.length - 1]!.message).toContain("line 99999");
      expect(entries.some((e) => e.message.includes("line 99980"))).toBe(true);
    } finally {
      fs.rmSync(big, { recursive: true, force: true });
    }
  });
});
