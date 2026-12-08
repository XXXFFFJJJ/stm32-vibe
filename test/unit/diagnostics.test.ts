import { describe, it, expect } from "vitest";
import { redact, redactJson } from "../../src/core/redaction";
import { Logger } from "../../src/core/logger";
import {
  buildDiagnosticPack,
  previewDiagnosticPack,
  packToJson,
  DiagnosticPack,
} from "../../src/diagnostics/diagnosticPack";

describe("redaction", () => {
  it("模型 API Key / JWT / token 前缀被脱敏", () => {
    expect(redact("authorization: Bearer sk-abcdefghijklmnopqrstuvwx123456")).toBe(
      "authorization: Bearer [REDACTED-TOKEN]",
    );
    expect(redact("key=AKIAIOSFODNN7EXAMPLE")).toBe("key=[REDACTED-TOKEN]");
    expect(redact("token: ghp_" + "a".repeat(40))).toBe("token: [REDACTED]");
    expect(redact("x = eyJhbGciOi.JhbGciOiOiJIUzI1.NiIsInR5cCI6IkpXVCJ9")).toBe(
      "x = [REDACTED-TOKEN]",
    );
  });

  it("密码与 api_key 赋值脱敏", () => {
    expect(redact("password=hunter2")).toBe("password=[REDACTED]");
    expect(redact("api_key: abcdef123456")).toBe("api_key: [REDACTED]");
    expect(redact("secret = somethinglongvalue123")).toBe("secret = [REDACTED]");
  });

  it("私钥块整段脱敏", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc...\n-----END RSA PRIVATE KEY-----";
    const out = redact(pem);
    expect(out).toBe("[REDACTED-PRIVATE-KEY]");
  });

  it("SHA-256 等合法内容不被误脱敏", () => {
    const sha = "ab".repeat(32);
    expect(redact(`sha256=${sha}`)).toBe(`sha256=${sha}`);
  });

  it("redactJson 递归脱敏并保持结构", () => {
    const out = redactJson({ a: "sk-abcdefghijklmnop", b: 42, c: { d: "x" } }) as {
      a: string;
      b: number;
    };
    expect(out.a).toBe("[REDACTED-TOKEN]");
    expect(out.b).toBe(42);
  });
});

describe("logger", () => {
  it("日志进入缓冲且经过脱敏；审计进入 MCP 通道记录", () => {
    const sinkEntries: any[] = [];
    const log = new Logger({ write: (e) => sinkEntries.push(e) });
    log.info("Build", "compiled ok");
    log.error("Serial", "password=leak attempted");
    log.audit("flash_firmware", `{image: "x.elf", token: "sk-abcdefghijklmnop"}`, "ok", 12, "corr-1");
    const logs = log.recentLogs(10);
    expect(logs[0]!.message).toBe("compiled ok");
    expect(logs[1]!.message).toContain("[REDACTED]");
    const audits = log.recentAudits(10);
    expect(audits[0]!.operation).toBe("flash_firmware");
    expect(audits[0]!.paramsSummary).toContain("[REDACTED]");
    // 审计同时推送到 MCP 通道
    expect(sinkEntries.some((e) => e.channel === "MCP")).toBe(true);
  });

  it("缓冲上限环形淘汰", () => {
    const log = new Logger({ write: () => {} }, 3);
    for (let i = 0; i < 5; i++) log.info("Build", `line${i}`);
    expect(log.recentLogs(10)).toHaveLength(3);
    expect(log.recentLogs(10)[0]!.message).toBe("line2");
  });
});

describe("diagnostic pack", () => {
  const baseInput = {
    pluginVersion: "0.1.0",
    platform: "win32",
    toolchains: [
      { tool: "arm-none-eabi-gcc", version: "14.2.1" },
      { tool: "openocd" },
    ],
    ports: ["COM3 (ST-Link)"],
    logs: [
      { channel: "Build", level: "info" as const, message: "build ok", timestamp: "t1" },
      { channel: "Serial", level: "error" as const, message: "token=sk-abcdefghijklmnop", timestamp: "t2" },
    ],
    errors: [{ code: "TOOL_MISSING", message: "gcc not installed", operation: "build" }],
    audit: [
      {
        operation: "flash_firmware",
        level: "info" as const,
        paramsSummary: "port=COM3",
        outcome: "ok" as const,
        durationMs: 8,
        correlationId: "c1",
        timestamp: "t3",
      },
    ],
    generatedAt: "2026-12-06T00:00:00Z",
  };

  it("构建：版本/平台/工具链/端口/日志/审计结构完整", () => {
    const pack = buildDiagnosticPack(baseInput);
    expect(pack.packVersion).toBe(1);
    expect(pack.pluginVersion).toBe("0.1.0");
    expect(pack.toolchains).toHaveLength(2);
    expect(pack.toolchains[1]!.version).toBeUndefined();
    expect(pack.logs).toHaveLength(2);
    expect(pack.audit).toHaveLength(1);
  });

  it("双层脱敏：输入即便带密钥，导出后仍无泄漏", () => {
    const evil = {
      ...baseInput,
      logs: [{ channel: "MCP" as const, level: "error" as const, message: "sk-abcdefghijklmnop in log", timestamp: "t" }],
      errors: [{ code: "X", message: "secret = xyz12345678901", operation: "o" }],
    };
    const pack = buildDiagnosticPack(evil);
    const json = packToJson(pack);
    expect(json).not.toContain("sk-abcdefghijklmnop");
    expect(json).not.toContain("xyz12345678");
    expect(previewDiagnosticPack(pack)).not.toContain("sk-abcdefghijklmnop");
  });

  it("预览含工具链与审计摘要，且声明排除源码/串口全文/密钥", () => {
    const pack = buildDiagnosticPack(baseInput);
    const preview = previewDiagnosticPack(pack);
    expect(preview).toContain("arm-none-eabi-gcc@14.2.1");
    expect(preview).toContain("flash_firmware");
    expect(preview).toContain("exclude source code");
  });
});
