import { describe, it, expect } from "vitest";
import { planMigration } from "../../src/project/migration";

describe("template migration", () => {
  it("同版本迁移被拒", () => {
    expect(() => planMigration("stm32-hal", "1.0.0", "1.0.0")).toThrow(/No migration needed/);
  });

  it("已知迁移路径存在（stm32-hal 0.9.0 → 1.0.0）", () => {
    const plan = planMigration("stm32-hal", "0.9.0", "1.0.0");
    expect(plan.templateId).toBe("stm32-hal");
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]!.files).toContain("CMakePresets.json");
  });

  it("未知迁移路径被拒", () => {
    expect(() => planMigration("stm32-hal", "0.1.0", "1.0.0")).toThrow(/No migration path/);
  });

  it("未知模板被拒", () => {
    expect(() => planMigration("unknown", "0.9.0", "1.0.0")).toThrow(/No migration path/);
  });

  it("stm32-ll 迁移路径存在", () => {
    const plan = planMigration("stm32-ll", "0.9.0", "1.0.0");
    expect(plan.steps[0]!.files).toContain("ld/stm32f103c8t6.ld");
  });
});

describe("i18n", () => {
  it("英文与中文本地化键", async () => {
    const { localize } = await import("../../src/config/i18n");
    expect(localize("workbench.title", "en")).toBe("Workbench");
    expect(localize("workbench.title", "zh-cn")).toBe("工作台");
    expect(localize("workbench.toolchain.check", "zh-cn")).toContain("检查工具链");
    expect(localize("unknown.key.here", "en")).toBe("unknown.key.here");
  });

  it("locale 检测", async () => {
    const { detectLocale } = await import("../../src/config/i18n");
    expect(["en", "zh-cn"]).toContain(detectLocale());
  });
});

describe("remote boundary", () => {
  it("操作归属判定", async () => {
    const { getOperationSide, REMOTE_OPERATIONS } = await import("../../src/hardware/remoteBoundary");
    expect(getOperationSide("serial.open")).toBe("local-machine");
    expect(getOperationSide("flash.program")).toBe("local-machine");
    expect(getOperationSide("build")).toBe("workspace-host");
    expect(getOperationSide("project.create")).toBe("workspace-host");
    expect(REMOTE_OPERATIONS.length).toBeGreaterThanOrEqual(7);
  });
});

describe("remoteAdapter (plan §4.9 tail)", () => {
  it("文本操作路由 workspace-host；硬件操作路由 hardware-proxy（重定向声明）", async () => {
    const { routeRemoteOperation } = await import("../../src/hardware/remoteAdapter");
    const build = routeRemoteOperation({ operation: "build", args: {} });
    expect(build.routedTo).toBe("workspace-host");
    const flash = routeRemoteOperation({ operation: "flash.program", args: {} });
    expect(flash.routedTo).toBe("local-machine");
    expect(flash.via).toBe("hardware-proxy");
    expect(flash.note).toBeTruthy();
  });

  it("Remote 健康检查：远端无工具链/本机无硬件 → 警告（诚实提示）", async () => {
    const { checkRemoteWorkspace } = await import("../../src/hardware/remoteAdapter");
    const ok = checkRemoteWorkspace(false, true);
    expect(ok.ok).toBe(false);
    expect(ok.warnings[0]).toMatch(/toolchain/);
    const ok2 = checkRemoteWorkspace(true, false);
    expect(ok2.warnings[0]).toMatch(/hardware/);
    const ok3 = checkRemoteWorkspace(true, true);
    expect(ok3.ok).toBe(true);
  });
});
