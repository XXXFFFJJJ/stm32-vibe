/**
 * Mini-CubeMX MCP 工具（模块 05）。
 * check_conflicts：引脚/AF/时钟冲突检查（只读）。
 * generate_init_code：生成初始化代码（工作区内写文件，经 applyPatch 安全闭环）。
 */
import { ToolContext } from "./registry";
import { checkConflictsRules, generateInitCode } from "../../../src/cubemx";
import { F103C8T6_PINS, DEFAULT_CLOCK_TREE } from "../../../src/cubemx";
import { vibeError } from "../../../src/core/errors";

export async function checkConflictsTool(
  args: Record<string, unknown>,
  _ctx: ToolContext,
): Promise<unknown> {
  const requests = (args.requests as Array<{ port: string; pin: number; function: string }>) ?? [];
  if (requests.length === 0) {
    throw vibeError("INVALID_ARGUMENT", "requests array is required", "cubemx.check");
  }
  return checkConflictsRules(requests, F103C8T6_PINS, DEFAULT_CLOCK_TREE);
}

export async function generateInitCodeTool(
  args: Record<string, unknown>,
  _ctx: ToolContext,
): Promise<unknown> {
  const requests = (args.requests as Array<{ port: string; pin: number; function: string }>) ?? [];
  const projectName = (args.projectName as string) ?? "generated";
  if (requests.length === 0) {
    throw vibeError("INVALID_ARGUMENT", "requests array is required", "cubemx.generate");
  }
  // 生成 main.c 内容（返回给 AI，文件写入由 file.applyPatch 完成）
  const code = generateInitCode(requests, DEFAULT_CLOCK_TREE, projectName);
  return {
    mainC: code.mainC,
    note: "write via file.applyPatch after user confirmation",
  };
}
