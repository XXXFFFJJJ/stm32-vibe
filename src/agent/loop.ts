/**
 * Agent 自动开发闭环（模块 23/16，总计划 §M4）。
 * 编排：需求分析 → 多文件生成 → Diff → 构建 → 诊断 → 修复 → 测试。
 * 所有文件变更经 Diff 确认；构建与测试结果真实；烧录另行确认。
 */
import { PatchOperation, applyPatch, previewPatch } from "../security/patch";
import { PatchResult } from "../security/patch";

export interface AgentStep {
  name: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  result?: unknown;
  error?: string;
}

export interface AgentLoopResult {
  steps: AgentStep[];
  ok: boolean;
  correlationId: string;
}

export interface AgentLoopOptions {
  /** 用户确认回调（每个写文件前调用）。 */
  confirm?: (preview: string) => Promise<boolean>;
  /** 构建执行器（注入测试）。 */
  build?: () => Promise<{ ok: boolean; problems: unknown[] }>;
  /** 诊断采集（注入测试）。 */
  diagnose?: () => Promise<unknown>;
}

/** 完整闭环编排（M4 骨架：步骤状态机 + 确认点）。 */
export async function runAgentLoop(
  workspaceRoot: string,
  patches: PatchOperation[],
  opts: AgentLoopOptions = {},
  correlationId: string = `agent-${Date.now().toString(36)}`,
): Promise<AgentLoopResult> {
  const steps: AgentStep[] = [
    { name: "analyze", status: "pending" },
    { name: "generate", status: "pending" },
    { name: "diff", status: "pending" },
    { name: "build", status: "pending" },
    { name: "diagnose", status: "pending" },
    { name: "fix", status: "pending" },
    { name: "test", status: "pending" },
  ];

  let ok = true;

  // analyze
  steps[0]!.status = "running";
  steps[0]!.result = { patches: patches.length, workspace: workspaceRoot };
  steps[0]!.status = "done";

  // generate + diff + apply（每个补丁经 Diff 确认）
  for (let i = 0; i < patches.length; i++) {
    steps[1]!.status = "running";
    steps[1]!.result = { patch: i + 1, of: patches.length };
    const preview = await previewPatch(workspaceRoot, patches[i]!);
    const previewText = `--- ${preview.filePath} ---\n+${preview.stats.added} -${preview.stats.removed}`;
    if (opts.confirm) {
      const confirmed = await opts.confirm(previewText);
      if (!confirmed) {
        steps[1]!.status = "skipped";
        steps[2]!.status = "skipped";
        ok = false;
        break;
      }
    }
    steps[1]!.status = "done";
    steps[2]!.status = "running";
    steps[2]!.result = { preview: preview.stats };
    const result: PatchResult = await applyPatch(workspaceRoot, patches[i]!, correlationId);
    steps[2]!.result = result;
    if (!result.ok) {
      steps[2]!.status = "failed";
      steps[2]!.error = `Patch failed for ${result.filePath}`;
      ok = false;
      break;
    }
    steps[2]!.status = "done";
  }

  if (!ok) {
    return { steps, ok, correlationId };
  }

  // build
  steps[3]!.status = "running";
  if (opts.build) {
    try {
      const buildResult = await opts.build();
      steps[3]!.result = buildResult;
      steps[3]!.status = buildResult.ok ? "done" : "failed";
      if (!buildResult.ok) ok = false;
    } catch (e) {
      steps[3]!.error = e instanceof Error ? e.message : String(e);
      steps[3]!.status = "failed";
      ok = false;
    }
  } else {
    steps[3]!.status = "skipped";
  }

  if (!ok) return { steps, ok, correlationId };

  // diagnose
  steps[4]!.status = "running";
  if (opts.diagnose) {
    try {
      const diag = await opts.diagnose();
      steps[4]!.result = diag;
      steps[4]!.status = "done";
    } catch (e) {
      steps[4]!.error = e instanceof Error ? e.message : String(e);
      steps[4]!.status = "failed";
      ok = false;
    }
  } else {
    steps[4]!.status = "skipped";
  }

  if (!ok) return { steps, ok, correlationId };

  // test（第二版：占位；M4 真实测试框架集成）
  steps[5]!.status = "skipped";
  steps[6]!.status = "skipped";
  steps[5]!.result = { note: "test framework integration pending M4" };

  return { steps, ok, correlationId };
}
