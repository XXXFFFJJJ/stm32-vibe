/**
 * 只读工具实现：get_workspace_info / get_build_logs / get_diagnostics。
 * 全部读取工作区内已有产物；不触发副作用。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { ToolContext } from "./registry";
import { vibeError } from "../../../src/core/errors";

/** get_workspace_info：工程结构 + 模板版本（stm32-vibe.meta.json 可选）。 */
export async function getWorkspaceInfo(
  _args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const root = ctx.workspace;
  if (!fs.existsSync(root)) {
    throw vibeError("INVALID_ARGUMENT", `Workspace '${root}' does not exist`, "workspace.info");
  }
  const entries = await fs.promises
    .readdir(root, { withFileTypes: true })
    .catch(() => []);
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

  const project: Record<string, unknown> | null = await detectProject(root);

  return {
    root,
    directories: dirs,
    files,
    project,
    correlationId: `mcp-ws-${Date.now().toString(36)}`,
  };
}

async function detectProject(root: string): Promise<Record<string, unknown> | null> {
  if (!fs.existsSync(path.join(root, "CMakeLists.txt"))) return null;
  const metaPath = path.join(root, "stm32-vibe.meta.json");
  let meta: Record<string, unknown> | null = null;
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(await fs.promises.readFile(metaPath, "utf8"));
    } catch {
      meta = null;
    }
  }
  return {
    buildSystem: "cmake",
    meta: meta ?? { note: "no stm32-vibe.meta.json (workspace created outside STM32-VIBE)" },
  };
}

/** get_build_logs：读取已存在的构建产物与最近日志；不存在则明确报空。 */
export async function getBuildLogs(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const root = ctx.workspace;
  const maxLines = (args.maxLines as number) ?? 500;

  const buildDir = path.join(root, "build");
  const evidence: string[] = [];

  if (fs.existsSync(path.join(root, "CMakeLists.txt"))) {
    if (fs.existsSync(buildDir)) {
      const cache = path.join(buildDir, "CMakeCache.txt");
      if (fs.existsSync(cache)) {
        evidence.push("build/CMakeCache.txt present (configured)");
      }
      const cc = path.join(buildDir, "compile_commands.json");
      if (fs.existsSync(cc)) {
        evidence.push("build/compile_commands.json present");
      }
    } else {
      evidence.push("build directory absent (not configured)");
    }
  } else {
    evidence.push("no CMakeLists.txt in workspace root");
  }

  const logs: string[] = [];
  const seen = new Set<string>();
  // 扫描工作区内 .log 文件（构建日志约定；跨文件累计上限严格——审查 #10）
  const scanLogs = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2 || logs.length >= maxLines) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? 1 : -1))) {
      if (logs.length >= maxLines) return;
      if (e.isFile() && e.name.endsWith(".log")) {
        const full = path.join(dir, e.name);
        if (seen.has(full)) continue;
        seen.add(full);
        try {
          const content = await fs.promises.readFile(full, "utf8");
          const lines = content.split(/\r?\n/).slice(0, Math.max(0, maxLines - logs.length));
          logs.push(`--- ${path.relative(root, full)} (${lines.length} lines) ---`);
          logs.push(...lines.slice(-Math.min(lines.length, maxLines - logs.length)));
        } catch {
          // 跳过不可读日志
        }
      } else if (e.isDirectory() && e.name !== "node_modules") {
        await scanLogs(path.join(dir, e.name), depth + 1);
      }
    }
  };
  await scanLogs(root, 0);

  return {
    evidence,
    logs: logs.length ? logs : ["(no .log files found in workspace)"],
    note: "read-only inspection; building is via build_project",
  };
}

/** get_diagnostics：结构化证据（工具链 + 门控状态 + 最近问题 + 工程上下文）。 */
export async function getDiagnostics(ctx: ToolContext): Promise<unknown> {
  const { evaluateToolchain } = await import("../../../src/toolchain/detector");
  const { collectContext } = await import("../../../src/context");

  let toolchain: unknown;
  try {
    toolchain = await evaluateToolchain();
  } catch (e) {
    // vibeError 是普通对象（非 Error 实例）——结构化提取（体验实测 [object Object] bug）
    toolchain =
      e && typeof e === "object" && "message" in e
        ? { ok: false, error: String((e as { message: unknown }).message) }
        : { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const wsCtx = await collectContext(ctx.workspace, ["logs", "build"]);

  return {
    timestamp: new Date().toISOString(),
    toolchain,
    gates: {
      sideEffects: "gated at server start (STM32_VIBE_ALLOW_SIDE_EFFECTS)",
      fileWrites: "Diff-preview + confirm required (not exposed via MCP)",
      shell: "no arbitrary shell tool",
    },
    workspaceEvidence: {
      buildState: wsCtx.functions?.buildContext?.state ?? "unknown",
      recentLogs: wsCtx.functions?.logContext?.entries.slice(-10) ?? [],
    },
    mockNote: "device/flash paths unverified until hardware available",
  };
}
