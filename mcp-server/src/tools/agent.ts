/**
 * Agent 闭环 MCP 工具（模块 16/23）。
 * run_agent_loop：编排多文件修改 → Diff → 构建 → 诊断。
 * 所有文件写入经 file.applyPatch 安全闭环。
 */
import { ToolContext } from "./registry";
import { PatchOperation } from "../../../src/security/patch";
import { vibeError } from "../../../src/core/errors";

export async function runAgentLoopTool(
  args: Record<string, unknown>,
  _ctx: ToolContext,
): Promise<unknown> {
  const workspace = _ctx.workspace;
  const patches = (args.patches as PatchOperation[] | undefined) ?? [];
  if (patches.length === 0) {
    throw vibeError("INVALID_ARGUMENT", "patches array is required", "agent.run");
  }
  // headless 进程无法逐次确认 → 仅返回预览（M4 带 elicitation 后升级）
  const previews = patches.map((p, i) => {
    // 不实际写盘：返回补丁数量供 AI 审查
    return { index: i, filePath: p.filePath, note: "confirm via file.applyPatch before write" };
  });
  return {
    workspace,
    patchCount: patches.length,
    previews,
    note: "headless MCP: patches are preview-only; apply via file.applyPatch with user confirmation in UI",
    correlationId: `agent-mcp-${Date.now().toString(36)}`,
  };
}
