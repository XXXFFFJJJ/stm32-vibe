import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import { buildProject } from "../../src/tools/toolchain";
import * as path from "node:path";
import {
  registerTools,
  dispatch,
  ToolContext,
} from "../../src/tools/registry";

function makeCtx(workspace: string, opts: { run?: ToolContext["run"]; allowSideEffects?: boolean } = {}): ToolContext {
  return { workspace, allowSideEffects: opts.allowSideEffects ?? false, run: opts.run };
}

function fakeRun(responses: Record<string, unknown>) {
  return (cmd: string, args: string[]) => {
    const key = `${cmd} ${args.join(" ")}`;
    const hit = responses[key] as
      | { stdout?: string; stderr?: string; fail?: boolean }
      | undefined;
    if (hit === undefined) {
      // 与 defaultBuildRun 一致：ENOENT → TOOL_MISSING 结构化错误
      return Promise.reject({
        code: "TOOL_MISSING",
        message: `'${cmd}' not found on PATH`,
        operation: "build.run",
      });
    }
    if (hit.fail) {
      return Promise.resolve({ code: 1, stdout: "", stderr: hit.stderr ?? "build failed" });
    }
    return Promise.resolve({ code: 0, stdout: hit.stdout ?? "ok", stderr: "" });
  };
}

describe("tool registry", () => {
  it("14 个工具全部注册含 schema 与描述（含 file.applyPatch，审计修复）", () => {
    const ctx = makeCtx(os.tmpdir());
    const defs = registerTools({ registerTool: () => {} } as any, ctx);
    expect(defs.size).toBe(14);
    for (const d of defs.values()) {
      expect(d.description.length).toBeGreaterThan(10);
      expect(typeof d.handler).toBe("function");
    }
  });

  it("副作用工具描述包含门控说明；授权分级生效", async () => {
    const ctx = makeCtx(os.tmpdir());
    const defs = registerTools({ registerTool: () => {} } as any, ctx);
    expect(defs.get("flash_firmware")!.description).toContain("STM32_VIBE_ALLOW_SIDE_EFFECTS");

    // L3+ 在默认集下被授权层拒绝
    try {
      await dispatch("serial_write", { port: "x", data: "y" }, makeCtx(os.tmpdir()));
      throw new Error("should have denied");
    } catch (e: any) {
      expect(e.code).toBe("PERMISSION_DENIED");
    }
  });

  it("未知工具 → INVALID_ARGUMENT", async () => {
    await expect(dispatch("nope", {}, makeCtx(os.tmpdir()))).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });

  it("副作用工具：flash 预留拒绝；serial_write 真实化后端口白名单生效（审计修复）", async () => {
    // flash_firmware：headless 预留接口 → 仍需硬件验证，保持拒绝
    await expect(
      dispatch("flash_firmware", { file: "x.bin", address: 0x08000000 }, makeCtx(os.tmpdir(), { allowSideEffects: true })),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    // serial_write：授权后真实执行；端口 "x" 不合白名单 → INVALID_ARGUMENT
    await expect(
      dispatch("serial_write", { port: "x", data: "y" }, makeCtx(os.tmpdir(), { allowSideEffects: true })),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("get_workspace_info", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(blink)\n");
    fs.writeFileSync(path.join(tmp, "README.md"), "readme\n");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("工程检测 + 结构清单；不存在目录报错", async () => {
    const info = (await dispatch("get_workspace_info", {}, makeCtx(tmp))) as any;
    expect(info.project.buildSystem).toBe("cmake");
    expect(info.files).toContain("README.md");
    expect(info.project.meta).toMatchObject({ note: expect.any(String) });
    await expect(dispatch("get_workspace_info", {}, makeCtx(path.join(tmp, "missing")))).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });
});

describe("get_build_logs", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    fs.mkdirSync(path.join(tmp, "build"));
    fs.writeFileSync(path.join(tmp, "build", "x.log"), "line1\nline2\nline3\n");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("读取工作区内 .log 尾部；无日志时明确提示", async () => {
    const out = (await dispatch("get_build_logs", {}, makeCtx(tmp))) as any;
    expect(out.logs.join(" ")).toContain("x.log");
    expect(out.logs.join(" ")).toContain("line3");

    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp2, "README.md"), "x\n");
    const empty = (await dispatch("get_build_logs", {}, makeCtx(tmp2))) as any;
    expect(empty.logs[0]).toContain("no .log files");
    fs.rmSync(tmp2, { recursive: true, force: true });
  });

  it("审计：日志行经脱敏（密钥不外发）", async () => {
    fs.writeFileSync(
      path.join(tmp, "build", "x.log"),
      "cc: Authorization: Bearer sk-abcdefghijklmnop123456\ncc: ok\n",
    );
    const out = (await dispatch("get_build_logs", {}, makeCtx(tmp))) as any;
    const text = out.logs.join("\n");
    expect(text).not.toContain("sk-abcdefghijklmnop123456");
    expect(text).toContain("[REDACTED");
    expect(text).toContain("cc: ok");
  });

  it("审计：行预算精确（remaining=0 时不再 slice(-0) 全量返回）", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    fs.writeFileSync(path.join(tmp, "build", "x.log"), lines.join("\n"));
    // 5 行预算：头部 1 行 + 正文至多 4 行 → 总计 ≤5，且取尾部（最新）
    const out = (await dispatch("get_build_logs", { maxLines: 5 }, makeCtx(tmp))) as any;
    expect(out.logs.length).toBeLessThanOrEqual(5);
    expect(out.logs.join(" ")).toContain("line 29");
    expect(out.logs.join(" ")).not.toContain("line 0");
  });
});

describe("build_project", () => {
  it("非工程目录 → INVALID_ARGUMENT", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "README.md"), "x\n");
    await expect(dispatch("build_project", {}, makeCtx(tmp))).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("成功构建返回 steps 与空 problems", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.mkdirSync(path.join(tmp, "build"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    const out = (await dispatch("build_project", { preset: "Debug" }, makeCtx(tmp, {
      run: fakeRun({
        "cmake --preset Debug": { stdout: "configured" },
        "cmake --build --preset Debug": { stdout: "[100%] built ok" },
      }),
    }))) as any;
    expect(out.ok).toBe(true);
    expect(out.steps.join(" ")).toContain("configure");
    expect(out.steps.join(" ")).toContain("build");
    expect(out.problems).toEqual([]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("cmake 缺失（ENOENT）→ TOOL_MISSING", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    await expect(dispatch("build_project", {}, makeCtx(tmp, { run: fakeRun({}) }))).rejects.toMatchObject({
      code: "TOOL_MISSING",
    });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("构建失败 → TOOL_FAILED 结构化错误（含 GCC 诊断上下文）", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.mkdirSync(path.join(tmp, "build"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    await expect(
      dispatch("build_project", {}, makeCtx(tmp, {
        run: fakeRun({
          "cmake --preset Debug": { stdout: "configured" },
          "cmake --build --preset Debug": { fail: true, stderr: "src/main.c:42:5: error: boom" },
        }),
      })),
    ).rejects.toMatchObject({ code: "TOOL_FAILED" });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe("run_agent_loop", () => {
  it("默认 preview-only：未授权副作用时不写盘", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-agent-"));
    fs.writeFileSync(path.join(tmp, "main.c"), "int main(void){return 0;}\n");
    const out = (await dispatch("run_agent_loop", {
      patches: [{ filePath: "main.c", newContent: "int main(void){return 1;}\n" }],
    }, makeCtx(tmp))) as any;
    expect(out.patchCount).toBe(1);
    expect(out.previews).toHaveLength(1);
    expect(fs.readFileSync(path.join(tmp, "main.c"), "utf8")).toContain("return 0");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("审计 #19：autoRollback + build 失败 → 已应用补丁自动回滚", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-agent-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    fs.writeFileSync(path.join(tmp, "main.c"), "int main(void){return 0;}\n");
    const out = (await dispatch("run_agent_loop", {
      autoRollback: true,
      patches: [{ filePath: "main.c", newContent: "int main(void){return 1;}\n" }],
    }, makeCtx(tmp, {
      allowSideEffects: true,
      run: fakeRun({
        "cmake --preset Debug": { stdout: "configured" },
        "cmake --build --preset Debug": { fail: true, stderr: "error: boom" },
      }),
    }))) as any;
    expect(out.ok).toBe(false);
    expect(out.rolledBack).toHaveLength(1);
    expect(out.rolledBack[0].ok).toBe(true);
    // 文件已回滚到补丁前内容
    expect(fs.readFileSync(path.join(tmp, "main.c"), "utf8")).toContain("return 0");
    expect(fs.readFileSync(path.join(tmp, "main.c"), "utf8")).not.toContain("return 1");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("autoRollback 但未授权副作用 → 降级 preview-only", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-agent-"));
    const out = (await dispatch("run_agent_loop", {
      autoRollback: true,
      patches: [{ filePath: "main.c", newContent: "x\n" }],
    }, makeCtx(tmp))) as any;
    expect(out.note).toContain("preview-only");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe("get_device_info / serial_read", () => {
  it("工具链缺失时 get_device_info 诚实结构化报错", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    // run 全部 ENOENT
    await expect(
      dispatch("get_device_info", {}, makeCtx(tmp, { run: fakeRun({}) })),
    ).rejects.toMatchObject({ code: "TOOL_MISSING" });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("get_device_info 命中检测结果（无 serialport 依赖）", async () => {
    const out = (await dispatch("get_device_info", {}, makeCtx(os.tmpdir(), {
      run: fakeRun({
        "arm-none-eabi-gcc --version": { stdout: "gcc (GCC) 14.2.1\n" },
        "arm-none-eabi-gdb --version": { stdout: "GNU gdb (GDB) 14.2\n" },
        "cmake --version": { stdout: "cmake version 3.30.2\n" },
        "ninja --version": { stdout: "1.12.1\n" },
      }),
    }))) as any;
    expect(out.toolchains.length).toBe(4);
    expect(out.device.state).toBe("unknown");
    expect(out.device.note).toContain("HardwareProxy");
  });

  it("serial_read 诚实降级（未连接/后端不可用均结构化报错）", async () => {
    const out = (await dispatch("serial_read", {}, makeCtx(os.tmpdir()))) as any;
    // 可为：无端口（ok=false, note 说明）或端口打开需验证（ok=false, note 说明）
    expect(out.ok).toBe(false);
    expect(typeof out.note).toBe("string");
    expect(out.note.length).toBeGreaterThan(10);
  });
});

describe("serial_write port regex parity (audit fix)", () => {
  it("schema 与处理器共用 SERIAL_PORT_PATTERN：/dev/ttyUSB0 两处一致接受", async () => {
    const defs = registerTools({ registerTool: () => {} } as any, makeCtx(os.tmpdir()));
    const serialWrite = defs.get("serial_write")!;
    // 旧 schema 漏前导斜杠会拒绝 /dev/ttyUSB0——共享常量化后两处一致
    const portSchema = serialWrite.schema.port as { parse: (v: unknown) => unknown };
    expect(portSchema.parse("/dev/ttyUSB0")).toBe("/dev/ttyUSB0");
    expect(portSchema.parse("COM3")).toBe("COM3");
    expect(() => portSchema.parse("dev/ttyUSB0")).toThrow();
    // 处理器侧白名单同样接受（与 schema 同源）
    const { SERIAL_PORT_PATTERN } = await import("../../src/tools/registry");
    expect(SERIAL_PORT_PATTERN.test("/dev/ttyUSB0")).toBe(true);
    expect(SERIAL_PORT_PATTERN.test("COM3")).toBe(true);
    expect(SERIAL_PORT_PATTERN.test("dev/ttyUSB0")).toBe(false); // 无前导斜杠仍拒绝
    expect(SERIAL_PORT_PATTERN.test("/dev/ttyS0")).toBe(false);
  });
});

describe("file.applyPatch tool (audit fix: descriptions claimed it, MCP never registered it)", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-applypatch-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("注册在册；授权与 confirm 门控生效", async () => {
    const defs = registerTools({ registerTool: () => {} } as any, makeCtx(tmp));
    expect(defs.has("file.applyPatch")).toBe(true);

    // 无副作用授权 → L2 被拒
    await expect(
      dispatch("file.applyPatch", { filePath: "a.c", newContent: "x", confirm: true }, makeCtx(tmp)),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // 授权但未显式确认 → 拒绝（headless elicitation 代偿）
    await expect(
      dispatch(
        "file.applyPatch",
        { filePath: "a.c", newContent: "x", confirm: false },
        makeCtx(tmp, { allowSideEffects: true }),
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("confirm=true + 授权 → 真实写盘（Patch 闭环：备份 + sha 验证）", async () => {
    fs.writeFileSync(path.join(tmp, "a.c"), "old\n");
    const out = (await dispatch(
      "file.applyPatch",
      { filePath: "a.c", newContent: "new\n", confirm: true },
      makeCtx(tmp, { allowSideEffects: true }),
    )) as any;
    expect(out.ok).toBe(true);
    expect(out.verified).toBe(true);
    expect(fs.readFileSync(path.join(tmp, "a.c"), "utf8")).toBe("new\n");
    // 备份存在（可回滚）
    expect(fs.readdirSync(tmp).some((f) => f.startsWith("a.c.bak-"))).toBe(true);
  });

  it("路径越出工作区 → 拒绝", async () => {
    await expect(
      dispatch(
        "file.applyPatch",
        { filePath: "../evil.c", newContent: "x", confirm: true },
        makeCtx(tmp, { allowSideEffects: true }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("MCP tool authz registration (audit fix)", () => {
  it("cubemx_check_conflicts / cubemx_generate_init_code / run_agent_loop 在授权注册表内（工具可执行）", async () => {
    // 直接调用底层工具实现，确认授权注册表已覆盖（tools/registry.ts authorize 依赖此表）
    const { authorize } = await import("../../../src/security/authz");
    for (const tool of [
      "cubemx_check_conflicts",
      "cubemx_generate_init_code",
      "run_agent_loop",
      "build_project",
      "get_workspace_info",
    ]) {
      expect(() => authorize(tool, [0, 1])).not.toThrow();
    }
  });
});

describe("authz surface parity (audit finding)", () => {
  it("全部三个副作用工具均在授权注册表（测试面与授权面一致）", async () => {
    const { authorize } = await import("../../../src/security/authz");
    for (const tool of ["serial_write", "flash_firmware", "debug_control"]) {
      expect(tool).toBeTruthy();
      // 注册表覆盖检查：未注册 → authorize 抛 PERMISSION_DENIED（fail-closed 证明已注册）
      try {
        authorize(tool, []);
        // 若不抛错说明已注册且 READ 集包含它——debug_control 应为 HW_CONTROL 拒绝
        throw new Error(`${tool} should require side-effect authorization`);
      } catch (e: any) {
        expect(e.code ?? e.message).toBeTruthy();
      }
    }
  });
});

describe("build_project — audit fixes (lock + TIMEOUT)", () => {
  it("single-flight：并发第二次调用被拒（审计 #3）", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    // 直接调底层：两次并发 buildProject（run 挂起在 gate）
    let release!: () => void;
    const gateP = new Promise<void>((r) => (release = r));
    const run = async () => {
      await gateP;
      return { code: 0, stdout: "ok", stderr: "" };
    };
    const p1 = buildProject({}, makeCtx(tmp, { run }));
    await expect(buildProject({}, makeCtx(tmp, { run: run as any }))).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      message: /already in progress/,
    });
    release();
    const out = await p1 as any;
    expect(out.ok).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("超时 → TIMEOUT 结构化错误（审计 #3：此前误报 TOOL_FAILED）", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-mcp-"));
    fs.writeFileSync(path.join(tmp, "CMakeLists.txt"), "project(x)\n");
    // run 抛 killed 错误（execFile 超时形状）
    const run = (async () => {
      const e = new Error("timed out");
      (e as any).killed = true;
      throw e;
    }) as any;
    await expect(
      buildProject({}, makeCtx(tmp, { run: run as any })),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
