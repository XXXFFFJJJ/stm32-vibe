/**
 * Context Engine 聚合入口（模块 04，ADR-0002 复用：MCP/Extension 共享）。
 * 提供两种模式：
 *   collectContext()          → 一次采集全部可用上下文
 *   collectSubset(["workspace"]) → 只采集指定子集（按需裁剪）
 *
 * 安全：全部路径限定工作区内；不触发副作用；敏感内容随 redaction 自动脱敏。
 */
import { collectWorkspaceContext } from "./workspaceContext";
import { collectLogContext, collectBuildState } from "./logContext";
import {
  ContextResult,
  PruneConfig,
  DEFAULT_PRUNE,
} from "./contextTypes";

export type ContextSubset = "workspace" | "logs" | "build";

export async function collectContext(
  workspace: string,
  subsets: ContextSubset[] = ["workspace", "logs", "build"],
  prune: PruneConfig = DEFAULT_PRUNE,
): Promise<ContextResult> {
  const result: ContextResult = {
    workspace: await collectWorkspaceContext(workspace, prune),
  };

  const funcs: NonNullable<ContextResult["functions"]> = {};

  if (subsets.includes("logs")) {
    const logCtx = await collectLogContext(workspace, prune);
    funcs.logContext = logCtx;
  }

  if (subsets.includes("build")) {
    funcs.buildContext = await collectBuildState(workspace);
  }

  result.functions = funcs;
  return result;
}

export { collectWorkspaceContext, collectLogContext, collectBuildState };
