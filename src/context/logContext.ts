/**
 * 诊断日志 + 构建状态上下文采集（模块 04）。
 * 日志来源：工作区 .log 文件；构建状态：CMakeCache/build 目录探查。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PruneConfig, DEFAULT_PRUNE, SourceAnnotation } from "./contextTypes";
import { LogEntry } from "../core/logger";
import { redact } from "../core/redaction";
import { parseGccDiagnostics } from "../toolchain/problemMatcher";

export async function collectLogContext(
  workspace: string,
  prune: PruneConfig = DEFAULT_PRUNE,
): Promise<{ entries: LogEntry[]; source: SourceAnnotation }> {
  const started = Date.now();
  const entries: LogEntry[] = [];

  if (!fs.existsSync(workspace)) {
    return {
      entries: [],
      source: { source: "workspace-logs", timestamp: new Date().toISOString() },
    };
  }

  await scanLogs(workspace, 0, entries, prune.maxLogs);
  return {
    entries,
    source: {
      source: "workspace-logs",
      timestamp: new Date().toISOString(),
      collectedInMs: Date.now() - started,
    },
  };
}

async function scanLogs(
  dir: string,
  depth: number,
  out: LogEntry[],
  maxLogs: number,
): Promise<void> {
  if (depth > 2 || out.length >= maxLogs) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? 1 : -1))) {
    if (out.length >= maxLogs) return;
    if (entry.isFile() && entry.name.endsWith(".log")) {
      try {
        const content = await fs.promises.readFile(path.join(dir, entry.name), "utf8");
        const lines = content.split(/\r?\n/).filter((l) => l.trim());
        for (const line of lines.slice(-50)) {
          out.push({
            channel: "Build",
            level: "info" as const,
            // 脱敏（审计：日志外发路径此前跳过 redaction——.log 可能含密钥/token）
            message: redact(line),
            timestamp: new Date().toISOString(),
          });
          if (out.length >= maxLogs) return;
        }
      } catch {
        // 跳过不可读
      }
    } else if (entry.isDirectory() && !["node_modules", ".git"].includes(entry.name)) {
      await scanLogs(path.join(dir, entry.name), depth + 1, out, maxLogs);
    }
  }
}

export interface BuildStateResult {
  state: "not-configured" | "configured" | "built";
  preset: string | null;
  problems: ReturnType<typeof parseGccDiagnostics>;
  lastBuiltAt: string | null;
  source: SourceAnnotation;
}

/** 探测构建状态（不触发构建；只读目录结构）。 */
export async function collectBuildState(
  workspace: string,
): Promise<BuildStateResult> {
  if (!fs.existsSync(path.join(workspace, "CMakeLists.txt"))) {
    return {
      state: "not-configured",
      preset: null,
      problems: [],
      lastBuiltAt: null,
      source: { source: "build-state", timestamp: new Date().toISOString() },
    };
  }

  const buildDir = path.join(workspace, "build");
  let state: BuildStateResult["state"] = "not-configured";
  let preset: string | null = null;
  let lastBuiltAt: string | null = null;

  if (fs.existsSync(buildDir)) {
    const cachePath = path.join(buildDir, "CMakeCache.txt");
    if (fs.existsSync(cachePath)) {
      state = "configured";
      try {
        const cache = await fs.promises.readFile(cachePath, "utf8");
        const m = cache.match(/CMAKE_BUILD_TYPE:STRING=(\w+)/);
        if (m) preset = m[1];
      } catch { /* parse error */ }

      // 检查刚构建的产物
      const elf = fs.readdirSync(buildDir).find((f) => f.endsWith(".elf"));
      if (elf) {
        state = "built";
        try {
          const stat = await fs.promises.stat(path.join(buildDir, elf));
          lastBuiltAt = stat.mtime.toISOString();
        } catch { /* mtime 不可读 */ }
      }
    }
  }

  return {
    state,
    preset,
    problems: [],
    lastBuiltAt,
    source: { source: "build-state", timestamp: new Date().toISOString() },
  };
}
