import { describe, it, expect, vi } from "vitest";
import {
  detectTool,
  detectAll,
  evaluateToolchain,
} from "../../src/toolchain/detector";
import { parseGccDiagnostics } from "../../src/toolchain/problemMatcher";

describe("toolchain detector", () => {
  it("解析 gcc/arm-gdb/cmake/ninja 版本", async () => {
    const run = vi.fn(async (cmd: string) => {
      switch (cmd) {
        case "arm-none-eabi-gcc":
          return {
            code: 0,
            stdout:
              "arm-none-eabi-gcc.exe (Arm GNU Toolchain 14.2.Rel1 (Build arm-14.2-2024)) 14.2.1 20241015\n",
          };
        case "arm-none-eabi-gdb":
          return {
            code: 0,
            stdout: "GNU gdb (Arm GNU Toolchain 14.2.Rel1) 14.2\n",
          };
        case "cmake":
          return { code: 0, stdout: "cmake version 3.30.2\n" };
        case "ninja":
          return { code: 0, stdout: "1.12.1\n" };
        default:
          throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      }
    });
    const r = await detectAll({ run: run as any });
    expect(r.get("arm-none-eabi-gcc")?.version).toBe("14.2.1");
    expect(r.get("arm-none-eabi-gcc")?.semver).toBe("14.2.1");
    expect(r.get("arm-none-eabi-gdb")?.version).toBe("14.2");
    expect(r.get("cmake")?.semver).toBe("3.30.2");
    expect(r.get("ninja")?.semver).toBe("1.12.1");
    expect(r.get("stm32cubeprog")).toBeUndefined();
  });

  it("工具缺失时返回 null；必需件缺失则 evaluateToolchain 抛 TOOL_MISSING", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    });
    expect(await detectTool("arm-none-eabi-gcc", { run: run as any })).toBeNull();
    expect(await detectTool("make", { run: run as any })).toBeNull();
    await expect(evaluateToolchain({ run: run as any })).rejects.toMatchObject({
      code: "TOOL_MISSING",
      operation: "toolchain.evaluate",
    });
  });

  it("超时视为未找到", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" });
    });
    expect(await detectTool("openocd", { run: run as any, timeoutMs: 1000 })).toBeNull();
  });

  it("openocd 版本正则", async () => {
    const run = vi.fn(async () => ({
      code: 0,
      stdout: "Open On-Chip Debugger 0.12.0 (2024-10-15)\n",
    }));
    const r = await detectTool("openocd", { run: run as any });
    expect(r?.semver).toBe("0.12.0");
  });
});

describe("GCC problem matcher", () => {
  it("解析 error/warning/note 到结构化 Problem", () => {
    const out = [
      "src/main.c:42:5: error: 'x' undeclared (first use in this function)",
      "src/main.c:43:9: warning: implicit declaration of function 'foo'",
      "src/main.c:44:1: note: 'y' declared here",
      "",
    ].join("\n");
    const problems = parseGccDiagnostics(out);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatchObject({
      file: "src/main.c",
      line: 42,
      column: 5,
      severity: "error",
      message: "'x' undeclared (first use in this function)",
      source: "gcc",
    });
    expect(problems[1].severity).toBe("warning");
    expect(problems[2].severity).toBe("info");
  });

  it("非诊断行被忽略", () => {
    expect(parseGccDiagnostics(
      "[100%] Linking C executable main.elf\n-- Build finished\n",
    )).toHaveLength(0);
  });
});

describe("detector timeout (audit fix)", () => {
  it("execFile 超时（killed=true）→ 视为未找到", async () => {
    const run = vi.fn(async () => {
      const e = new Error("spawn arm-none-eabi-gcc");
      (e as any).killed = true;
      throw e;
    });
    expect(await detectTool("arm-none-eabi-gcc", { run: run as any })).toBeNull();
  });
});
