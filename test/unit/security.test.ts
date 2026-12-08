import { describe, it, expect } from "vitest";
import {
  isPathAllowed,
  isSyntaxAllowed,
} from "../../src/security/pathBoundary";
import {
  authorize,
  getRiskLevel,
  SessionAuthz,
  RiskLevel,
} from "../../src/security/authz";
import {
  validateSettings,
  DEFAULT_SETTINGS,
} from "../../src/config/schema";
import {
  createInMemorySecretStore,
  isAllowedSecretKey,
} from "../../src/config/secrets";

describe("pathBoundary", () => {
  it("语法级：工作区内路径通过，工作区外../穿越被拒", () => {
    expect(isSyntaxAllowed("D:/proj", "D:/proj/src/main.c")).toBe(true);
    expect(isSyntaxAllowed("D:/proj", "D:/proj")).toBe(true);
    expect(isSyntaxAllowed("D:/proj", "D:/other/x.c")).toBe(false);
    expect(isSyntaxAllowed("D:/proj", "D:/projX/../proj/y.c")).toBe(true);
    // 前缀但不完整的目录名：root=d:/proj，d:/proj-other 必须拒绝
    expect(isSyntaxAllowed("D:/proj", "D:/proj-other/x.c")).toBe(false);
  });

  it("大小写不敏感平台：D:/Proj 与 d:/proj/src 视为同一边界", () => {
    expect(isSyntaxAllowed("D:/Proj", "d:/proj/src/main.c", true)).toBe(true);
    expect(isSyntaxAllowed("D:/Proj", "d:/proj/src/main.c", false)).toBe(false);
  });

  it("realpath 注入：symlink 逃逸被拒；realpath 失败默认拒绝", async () => {
    // root=realDir；candidate 是 realDir/link ->逃逸到 /outside
    const realpath = async (p: string) => {
      if (p.endsWith("/link")) return "/outside/secret";
      return p;
    };
    expect(await isPathAllowed("/ws", "/ws/link", { realpath, caseInsensitive: false })).toBe(false);
    // 正常路径
    const simpleRealpath = async (p: string) => p;
    expect(await isPathAllowed("/ws", "/ws/sub/file.c", { realpath: simpleRealpath })).toBe(true);
    // realpath 抛错：不降级 → 拒绝
    const failing = async () => {
      throw new Error("ENOENT");
    };
    expect(await isPathAllowed("/ws", "/ws/file.c", { realpath: failing })).toBe(false);
    // realpath 抛错但允许降级 → 语法级回退
    expect(
      await isPathAllowed("/ws", "/ws/file.c", {
        realpath: failing,
        allowFallbackOnRealpathError: true,
      }),
    ).toBe(true);
  });
});

describe("authz", () => {
  it("MCP 第一批工具的级别注册正确", () => {
    expect(getRiskLevel("get_workspace_info")).toBe(RiskLevel.READ);
    expect(getRiskLevel("get_device_info")).toBe(RiskLevel.READ);
    expect(getRiskLevel("get_build_logs")).toBe(RiskLevel.READ);
    expect(getRiskLevel("get_diagnostics")).toBe(RiskLevel.READ);
    expect(getRiskLevel("build_project")).toBe(RiskLevel.BUILD);
    expect(getRiskLevel("serial_read")).toBe(RiskLevel.READ);
    expect(getRiskLevel("serial_write")).toBe(RiskLevel.SERIAL_WRITE);
    expect(getRiskLevel("flash_firmware")).toBe(RiskLevel.HW_CONTROL);
    expect(getRiskLevel("debug_control")).toBe(RiskLevel.HW_CONTROL);
    // webview 通道注册的方法必须在注册表（否则门级 check 一律拒绝）
    expect(getRiskLevel("build.run")).toBe(RiskLevel.BUILD);
    expect(getRiskLevel("file.applyPatch")).toBe(RiskLevel.FILE_WRITE);
  });

  it("未注册操作被拒绝（fail-closed）", () => {
    try {
      authorize("rm_rf_slash", [RiskLevel.HW_CONTROL]);
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("PERMISSION_DENIED");
      expect(e.message).toMatch(/not registered/);
    }
  });

  it("默认会话授权 L0/L1；L2+ 需要显式授予", () => {
    const s = new SessionAuthz();
    expect(() => s.check("get_workspace_info")).not.toThrow();
    expect(() => s.check("build_project")).not.toThrow();
    let caught: any;
    try {
      s.check("flash_firmware");
      expect.unreachable();
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("PERMISSION_DENIED");
    s.grant(RiskLevel.HW_CONTROL);
    expect(() => s.check("flash_firmware")).not.toThrow();
    s.revoke(RiskLevel.HW_CONTROL);
    try {
      s.check("flash_firmware");
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("PERMISSION_DENIED");
    }
  });

  it("授权错误携带级别与 granted 信息（结构化）", () => {
    try {
      authorize("flash_firmware", [RiskLevel.READ]);
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("PERMISSION_DENIED");
      expect(e.operation).toBe("security.authz");
      expect(e.details.required).toBe("L4-hw-control");
      expect(e.details.granted).toContain("L0-read");
    }
  });
});

describe("config schema", () => {
  it("合法设置通过", () => {
    const r = validateSettings({
      toolchainTimeoutMs: 120_000,
      buildParallelism: 2,
      serialBufferLines: 30_000,
      serialFlushIntervalMs: 32,
      openocdConfigPath: "flash/openocd.cfg",
    });
    expect(r.ok).toBe(true);
  });

  it("未知键与类型错误被拒", () => {
    const r1 = validateSettings({ modelApiKey: "sk-xxx" });
    expect(r1.ok).toBe(false);
    expect(r1.ok === false && r1.errors[0].key).toBe("modelApiKey");
    const r2 = validateSettings({ toolchainTimeoutMs: "fast" });
    expect(r2.ok).toBe(false);
    const r3 = validateSettings({ buildParallelism: -1 });
    expect(r3.ok === false && r3.errors[0].message).toMatch(/positive/);
    const r4 = validateSettings("not-an-object");
    expect(r4.ok).toBe(false);
  });

  it("默认值完整", () => {
    expect(DEFAULT_SETTINGS.toolchainTimeoutMs).toBe(60_000);
    expect(DEFAULT_SETTINGS.serialBufferLines).toBe(50_000);
  });
});

describe("secret store", () => {
  it("白名单外键写入被拒；白名单键可存取删", async () => {
    const s = createInMemorySecretStore();
    await expect(s.set("openai.apiKey", "sk-xxx")).rejects.toThrow(/allowlist/);
    expect(await s.get("openai.apiKey")).toBeUndefined();
    await s.set("stm32.jlink.serial", "SN123");
    expect(await s.get("stm32.jlink.serial")).toBe("SN123");
    expect(isAllowedSecretKey("stm32.jlink.serial")).toBe(true);
    await s.delete("stm32.jlink.serial");
    expect(await s.get("stm32.jlink.serial")).toBeUndefined();
  });
});

describe("path boundary — .git rejection (plan #5)", () => {
  it("工作区内 .git 路径被拒", async () => {
    const fsmod = await import("node:fs");
    const osmod = await import("node:os");
    const pathmod = await import("node:path");
    const root = fsmod.mkdtempSync(pathmod.join(osmod.tmpdir(), "vibe-git-"));
    try {
      expect(await isPathAllowed(root, pathmod.join(root, ".git", "config"))).toBe(false);
      expect(await isPathAllowed(root, pathmod.join(root, ".git", "hooks", "x"))).toBe(false);
      expect(await isPathAllowed(root, pathmod.join(root, "src", "main.c"))).toBe(true);
    } finally {
      fsmod.rmSync(root, { recursive: true, force: true });
    }
  });
});
