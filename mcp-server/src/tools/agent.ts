/**
 * Agent 闭环 MCP 工具（模块 16/23）。
 * run_agent_loop：编排多文件修改 → Diff → 构建 → 诊断。
 * 所有文件写入经 file.applyPatch 安全闭环。
 *
 * 审计 #19（autoRollback）：默认 headless 侧仅 Diff 预览（写入由带 UI 入口确认后执行）。
 * 当调用方显式传 autoRollback:true 且服务进程启动时已通过
 * STM32_VIBE_ALLOW_SIDE_EFFECTS=1 授权（启动门 = 一次明确授权决策），
 * 本工具执行真实闭环：apply → build → build 失败时自动回滚已应用补丁
 * （回滚基于 applyPatch 落盘的 .bak-<correlationId> 备份，与 patch 回滚同一路径）。
 */
import { ToolContext } from "./registry";
import { PatchOperation, PatchResult } from "../../../src/security/patch";
import { vibeError } from "../../../src/core/errors";

export async function runAgentLoopTool(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const workspace = ctx.workspace;
  const patches = (args.patches as PatchOperation[] | undefined) ?? [];
  if (patches.length === 0) {
    throw vibeError("INVALID_ARGUMENT", "patches array is required", "agent.run");
  }
  const autoRollback = args.autoRollback === true;

  // 预览模式（默认）：不写盘、不构建；自动回滚需启动门授权（写盘属副作用）
  if (!autoRollback || !ctx.allowSideEffects) {
    const previews = patches.map((p, i) => {
      // 不实际写盘：返回补丁数量供 AI 审查
      return { index: i, filePath: p.filePath, note: "confirm via file.applyPatch before write" };
    });
    return {
      workspace,
      patchCount: patches.length,
      previews,
      note: autoRollback
        ? "autoRollback requested but side effects are not enabled (STM32_VIBE_ALLOW_SIDE_EFFECTS=1); falling back to preview-only"
        : "headless MCP: patches are preview-only; apply via file.applyPatch with user confirmation in UI",
      correlationId: `agent-mcp-${Date.now().toString(36)}`,
    };
  }

  // autoRollback 闭环（启动门已授权）：真实 apply → build → 失败回滚
  const { runAgentLoop } = await import("../../../src/agent");
  const { buildProject } = await import("./toolchain");
  const { rollbackPatch } = await import("../../../src/security/patch");

  const loopResult = await runAgentLoop(
    workspace,
    patches,
    {
      // headless 无法弹窗确认：启动门（allowSideEffects）即本次授权决策
      confirm: async () => true,
      build: async () => {
        const r = (await buildProject({}, ctx)) as {
          ok?: boolean;
          problems?: unknown[];
        };
        return { ok: r.ok === true, problems: r.problems ?? [] };
      },
    },
    `agent-mcp-${Date.now().toString(36)}`,
  );

  // 审计 #19：build（或 apply）失败 → 自动回滚已应用补丁（fail-closed：
  // 回滚自身失败也如实上报，不静默吞掉）
  if (!loopResult.ok) {
    const applied = loopResult.steps
      .filter((s) => s.name === "diff" && s.result)
      .map((s) => s.result as PatchResult);
    const rolledBack: Array<{ filePath: string; ok: boolean; error?: string }> = [];
    for (const pr of applied) {
      if (!pr.backupPath) continue;
      try {
        await rollbackPatch(workspace, pr.backupPath, pr.correlationId);
        rolledBack.push({ filePath: pr.filePath, ok: true });
      } catch (e) {
        rolledBack.push({
          filePath: pr.filePath,
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return {
      ...loopResult,
      rolledBack,
      note: "build failed; applied patches auto-rolled-back (audit #19)",
    };
  }

  return {
    ...loopResult,
    note: "autoRollback loop completed; build passed; no rollback needed",
  };
}
