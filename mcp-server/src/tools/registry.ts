/**
 * MCP 工具注册表（模块 14，总计划 §4.4，ADR-0001/0002）。
 *
 * 共享 extension/src 的零框架内核；本文件只做：
 * - JSON Schema（zod）声明
 * - 风险分级（复用 security/authz 单点判定）
 * - 副作用工具启动门（headless 进程无法逐次弹窗 → 启动时显式开关，
 *   每次启动即一次明确授权决策；逐次确认留给带 UI 的入口）
 *
 * 工具描述必须写明：副作用、数据范围、失败方式、是否需要确认（总计划 §4.4）。
 */
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { authorize, RiskLevel } from "../../../src/security/authz";
import { vibeError } from "../../../src/core/errors";

/**
 * 串口端口白名单正则（registry schema 与 serialWrite 处理器共用单点——
 * 审计修复：schema 曾漏前导斜杠，dev/ttyUSB0 被 schema 拒绝而处理器接受，两处漂移）。
 */
export const SERIAL_PORT_PATTERN = /^(COM\d+|\/dev\/tty(USB|ACM)\d+)$/i;

export interface ToolContext {
  workspace: string;
  allowSideEffects: boolean;
  /** 执行注入（测试用）：build 等进程级操作。 */
  run?: (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface ToolDef {
  name: string;
  risk: RiskLevel;
  /** 副作用/数据范围/失败方式/确认要求。 */
  description: string;
  schema: z.ZodRawShape;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

/** 注册全部工具到 McpServer；返回独立 dispatch（测试用）。 */
export function registerTools(server: McpServer, ctx: ToolContext): Map<string, ToolDef> {
  const defs: ToolDef[] = [
    ...readOnlyTools(),
    ...sideEffectTools(),
    buildProjectTool(),
    ...cubemxTools(),
    agentTool(),
    filePatchTool(),
  ];
  const map = new Map(defs.map((d) => [d.name, d]));

  // SDK registerTool 的泛型推断在 zod raw shape 上溢出（TS2589，SDK 已知限制）；
  // 转化为无泛型边界调用，schema 已在各 ToolDef 定义处经 zod 约束。
  const register = (
    server as unknown as {
      registerTool(
        name: string,
        config: unknown,
        handler: (args: Record<string, unknown>) => Promise<TextResult>,
      ): void;
    }
  ).registerTool.bind(server);

  for (const def of defs) {
    register(
      def.name,
      { description: def.description, inputSchema: def.schema },
      // SDK 要求 handler 返回 { content: [...] }；TextResult 结构兼容（索引签名）
      async (args): Promise<TextResult> => {
        try {
          // 风险分级单点判定（webview/extension/mcp 共享同一 registry）
          authorize(def.name, ctx.allowSideEffects ? ALL_LEVELS : DEFAULT_SAFE_LEVELS);
          const result = await def.handler(args ?? {}, ctx);
          return textResult(JSON.stringify(result, null, 2));
        } catch (e) {
          const err = toVibeError(e);
          return textResult(
            JSON.stringify({
              error: {
                code: err.code,
                message: err.message,
                operation: err.operation,
                retryable: err.retryable ?? false,
                details: err.details,
                correlationId: err.correlationId,
              },
            }, null, 2),
            /* isError */ true,
          );
        }
      },
    );
  }
  return map;
}

/* ---------- 工具定义 ---------- */

function readOnlyTools(): ToolDef[] {
  return [
    {
      name: "get_workspace_info",
      risk: RiskLevel.READ,
      description:
        "返回工作区根目录、工程结构、模板版本与芯片/框架信息。不泄露无关文件内容（只列结构）。只读，无副作用。",
      schema: {},
      handler: (_args, ctx) => import("./workspace").then((m) => m.getWorkspaceInfo({}, ctx)),
    },
    {
      name: "get_device_info",
      risk: RiskLevel.READ,
      description:
        "返回工具链检测结果与已连接调试器/芯片识别状态（未知值标 unknown，不编造）。只读，无副作用。",
      schema: {},
      handler: (_args, ctx) => import("./toolchain").then((m) => m.getDeviceInfo(ctx)),
    },
    {
      name: "get_build_logs",
      risk: RiskLevel.READ,
      description:
        "读取工作区内最近的构建日志与结构化编译问题。仅读取已存在的日志文件；不触发构建。",
      schema: {
        maxLines: z.number().int().min(1).max(5000).optional(),
      },
      handler: (args, ctx) => import("./workspace").then((m) => m.getBuildLogs(args, ctx)),
    },
    {
      name: "get_diagnostics",
      risk: RiskLevel.READ,
      description:
        "返回结构化诊断证据：工具链状态、门控动作结果、最近错误（带来源与时间戳）。供外部 AI 分析；不包含源码全文与密钥。",
      schema: {},
      handler: (_args, ctx) => import("./workspace").then((m) => m.getDiagnostics(ctx)),
    },
    {
      name: "serial_read",
      risk: RiskLevel.READ,
      description:
        "读取指定串口会话的有限长度数据（必须明确端口与上限）。只读；串口未连接/未授权访问时结构化报错。",
      schema: {
        port: z.string().optional(),
        maxBytes: z.number().int().min(1).max(65536).default(4096),
      },
      handler: (args, ctx) => import("./serial").then((m) => m.serialRead(args, ctx)),
    },
    {
      name: "hardware_detect",
      risk: RiskLevel.READ,
      description:
        "探测本机硬件能力：CubeProgrammer CLI 是否安装（真实 -h 探测）+ 串口后端类型（serialport 可加载性）。只读，零副作用；未安装/不可用时诚实返回 unavailable，不编造。",
      schema: {
        verbose: z.boolean().optional(),
      },
      handler: (args, ctx) => import("./hardware").then((m) => m.hardwareDetect(args, ctx)),
    },
  ];
}

function sideEffectTools(): ToolDef[] {
  const gate = "需启动时显式开启 STM32_VIBE_ALLOW_SIDE_EFFECTS=1；默认拒绝（结构化错误）。";
  return [
    {
      name: "serial_write",
      risk: RiskLevel.SERIAL_WRITE,
      description: `向串口发送数据（端口白名单 COM*/ttyUSB*；数据 ≤4KB）。需启动时 STM32_VIBE_ALLOW_SIDE_EFFECTS=1；串口未连接时结构化报错。`,
      schema: {
        port: z.string().regex(SERIAL_PORT_PATTERN),
        data: z.string().min(1).max(4096),
      },
      handler: (args, ctx) => import("./serialWrite").then((m) => m.serialWriteTool(args, ctx)),
    },
    {
      name: "flash_firmware",
      risk: RiskLevel.HW_CONTROL,
      description: `烧录固件（预留接口）：镜像校验+确认流在扩展侧实现；headless MCP 侧需硬件验证后开放。默认不可执行：${gate}`,
      schema: {
        file: z.string().min(1),
        address: z.number().int().min(0x08000000).max(0x0800ffff),
      },
      handler: async () => {
        throw vibeError("PERMISSION_DENIED", "side-effect tools gated at server start (see tool description)", "flash.program");
      },
    },
    {
      name: "debug_control",
      risk: RiskLevel.HW_CONTROL,
      description: `调试控制（预留接口）：headless 进程无调试会话挂接；需 elicitation 客户端 + 真机验证后开放。默认不可执行：${gate}`,
      schema: { action: z.string().min(1) },
      handler: async () => {
        throw vibeError("PERMISSION_DENIED", "side-effect tools gated at server start (see tool description)", "debug_control");
      },
    },
  ];
}

function filePatchTool(): ToolDef {
  return {
    name: "file.applyPatch",
    risk: RiskLevel.FILE_WRITE,
    description:
      "写入工作区内文件（Patch 安全闭环：路径边界 + 备份 .bak-<correlationId> + 原子写 + sha256 验证）。" +
      "headless 无 UI 弹窗：需启动时 STM32_VIBE_ALLOW_SIDE_EFFECTS=1（L2 文件写授权）且 args.confirm=true 显式确认，" +
      "可选 expectedOldSha256 防预览后文件被外部修改（sha 不匹配拒绝覆盖）。失败结构化报错。",
    schema: {
      filePath: z.string().min(1),
      newContent: z.string().min(1),
      confirm: z.boolean(),
      expectedOldSha256: z.string().optional(),
    },
    handler: async (args, ctx) => {
      const filePath = args.filePath as string;
      const newContent = args.newContent as string;
      const confirm = args.confirm as boolean;
      if (typeof filePath !== "string" || filePath.length === 0) {
        throw vibeError("INVALID_ARGUMENT", "filePath is required", "file.applyPatch");
      }
      if (typeof newContent !== "string" || newContent.length === 0) {
        throw vibeError("INVALID_ARGUMENT", "newContent is required", "file.applyPatch");
      }
      if (confirm !== true) {
        // headless elicitation：无 UI 弹窗的显式确认代偿（描述同步声明）
        throw vibeError(
          "PERMISSION_DENIED",
          "file.applyPatch requires explicit confirm=true (headless MCP has no UI prompt); see tool description",
          "file.applyPatch",
        );
      }
      const { applyPatch } = await import("../../../src/security/patch");
      const correlationId = `mcp-${Date.now().toString(36)}`;
      const result = await applyPatch(
        ctx.workspace,
        { filePath, newContent },
        correlationId,
        args.expectedOldSha256 as string | undefined,
      );
      return {
        ...result,
        note: "written via patch safety loop (backup + atomic write + sha256 verify)",
      };
    },
  };
}

function buildProjectTool(): ToolDef {
  return {
    name: "build_project",
    risk: RiskLevel.BUILD,
    description:
      "在工作区内执行已验证构建任务（CMake/Ninja preset）。受限：工作目录、参数白名单、并发 1。超时/失败返回结构化错误与 GCC 诊断。",
    schema: {
      preset: z.enum(["Debug", "Release"]).optional(),
    },
    handler: (args, ctx) => import("./toolchain").then((m) => m.buildProject(args, ctx)),
  };
}

function cubemxTools(): ToolDef[] {
  return [
    {
      name: "cubemx_check_conflicts",
      risk: RiskLevel.READ,
      description:
        "检查引脚/AF/时钟冲突（STM32F103C8T6）。返回错误与警告清单；只读无副作用。",
      schema: {
        requests: z.array(z.object({
          port: z.string().regex(/^[A-G]$/i),
          pin: z.number().int().min(0).max(15),
          function: z.string().min(1),
        })),
      },
      handler: (args, ctx) => import("./cubemx").then((m) => m.checkConflictsTool(args, ctx)),
    },
    {
      name: "cubemx_generate_init_code",
      risk: RiskLevel.READ,
      description:
        "生成外设初始化代码（main.c 内容）。需经 file.applyPatch 写入（Patch 安全闭环：Diff → 确认 → 备份 → 原子写）。",
      schema: {
        requests: z.array(z.object({
          port: z.string().regex(/^[A-G]$/i),
          pin: z.number().int().min(0).max(15),
          function: z.string().min(1),
        })),
        projectName: z.string().regex(/^[A-Za-z0-9_-]+$/).max(64),
      },
      handler: (args, ctx) => import("./cubemx").then((m) => m.generateInitCodeTool(args, ctx)),
    },
  ];
}

function agentTool(): ToolDef {
  return {
    name: "run_agent_loop",
    risk: RiskLevel.BUILD,
    description:
      "编排多文件修改闭环（headless 侧：仅 Diff 预览 + 补丁清单，写入经 file.applyPatch 由带 UI 入口确认后执行）。不执行真实构建。",
    schema: {
      patches: z.array(z.object({
        filePath: z.string().min(1),
        newContent: z.string().min(1),
      })),
      // 审计 #19：build 失败自动回滚已应用补丁（需启动门授权副作用）
      autoRollback: z.boolean().optional(),
    },
    handler: (args, ctx) => import("./agent").then((m) => m.runAgentLoopTool(args, ctx)),
  };
}

/* ---------- 辅助 ---------- */

const ALL_LEVELS: RiskLevel[] = [0, 1, 2, 3, 4];
const DEFAULT_SAFE_LEVELS: RiskLevel[] = [RiskLevel.READ, RiskLevel.BUILD];

export interface TextResult {
  [k: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export function textResult(text: string, isError = false): TextResult {
  return { content: [{ type: "text", text }], isError };
}

/** Error/普通对象 → VibeError 结构（供 MCP 输出）。 */
export interface VibeErrorLike {
  code: string; message: string; operation?: string;
  retryable?: boolean; details?: unknown; correlationId?: string;
}

export function toVibeError(e: unknown): VibeErrorLike {
  if (e && typeof e === "object" && "code" in e && "message" in e) {
    const v = e as VibeErrorLike;
    return {
      code: v.code,
      message: v.message,
      operation: v.operation ?? "mcp",
      retryable: v.retryable,
      details: v.details,
      correlationId: v.correlationId,
    };
  }
  if (e && typeof e === "object" && "message" in e) {
    const v = e as { message: unknown };
    return { code: "INTERNAL", message: String(v.message), operation: "mcp" };
  }
  return {
    code: "INTERNAL",
    message: e instanceof Error ? e.message : String(e),
    operation: "mcp",
  };
}

/** 独立 dispatch（测试/本地调用）：不走 MCP 传输。 */
export async function dispatch(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const defs = await collectDefs();
  const def = defs.find((d) => d.name === name);
  if (!def) throw vibeError("INVALID_ARGUMENT", `Unknown tool '${name}'`, "mcp.dispatch");
  authorize(def.name, ctx.allowSideEffects ? ALL_LEVELS : DEFAULT_SAFE_LEVELS);
  return def.handler(args, ctx);
}

let cachedDefs: ToolDef[] | undefined;
async function collectDefs(): Promise<ToolDef[]> {
  if (!cachedDefs) {
    cachedDefs = [...readOnlyTools(), ...sideEffectTools(), buildProjectTool(), ...cubemxTools(), agentTool(), filePatchTool()];
  }
  return cachedDefs;
}
