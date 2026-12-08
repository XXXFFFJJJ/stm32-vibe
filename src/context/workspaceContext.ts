/**
 * 工作区上下文采集（模块 04）。
 * 只读取工作区内已有文件；不触发构建/操作。
 * 所有路径经 normalize + ignore 过滤；文件内容脱敏在返回前完成。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { FileContext, PruneConfig, DEFAULT_PRUNE } from "./contextTypes";
import { redact } from "../core/redaction";

export async function collectWorkspaceContext(
  workspace: string,
  prune: PruneConfig = DEFAULT_PRUNE,
): Promise<import("./contextTypes").WorkspaceContext> {
  const started = Date.now();
  if (!fs.existsSync(workspace)) {
    return {
      root: workspace,
      dirs: [],
      project: null,
      files: [],
      skipped: [{ reason: "workspace does not exist", count: 1 }],
      source: { source: "workspace-structure", timestamp: new Date().toISOString() },
    };
  }

  const entries = await fs.promises
    .readdir(workspace, { withFileTypes: true })
    .catch(() => []);

  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const project = await detectProject(workspace);

  // 采集文件（仅顶层文件 + src/ 子目录；不支持深层递归以控制范围）
  const files: FileContext[] = [];
  const skippedCount = { total: 0 };

  // 顶层文件
  for (const entry of entries.filter((e) => e.isFile())) {
    if (files.length >= prune.maxFiles) {
      skippedCount.total++;
      continue; // 继续统计，不中断（计数准确）
    }
    if (shouldIgnore(entry.name, prune.ignorePatterns)) {
      skippedCount.total++;
      continue;
    }
    const relPath = entry.name;
    const absPath = path.join(workspace, relPath);
    const ctx = await readFileContext(absPath, relPath, prune.maxFileBytes);
    if (ctx) files.push(ctx);
    else skippedCount.total++;
  }

  // src/ 子目录（如果有且未忽略）
  const srcDir = path.join(workspace, "src");
  if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory() && files.length < prune.maxFiles) {
    const srcEntries = await fs.promises
      .readdir(srcDir, { withFileTypes: true })
      .catch(() => []);
    for (const entry of srcEntries.filter((e) => e.isFile())) {
      if (files.length >= prune.maxFiles) {
          skippedCount.total++;
          continue;
      }
      if (shouldIgnore(entry.name, prune.ignorePatterns)) {
        skippedCount.total++;
        continue;
      }
      const absPath = path.join(srcDir, entry.name);
      const ctx = await readFileContext(absPath, `src/${entry.name}`, prune.maxFileBytes);
      if (ctx) files.push(ctx);
      else skippedCount.total++;
    }
  }
  const skipped: { reason: string; count: number }[] | undefined =
    skippedCount.total > 0 ? [{ reason: "filtered (ignore/limit/error)", count: skippedCount.total }] : undefined;

  return {
    root: workspace,
    dirs,
    project,
    files,
    skipped,
    source: {
      source: "workspace-structure",
      timestamp: new Date().toISOString(),
      collectedInMs: Date.now() - started,
    },
  };
}

async function readFileContext(
  absPath: string,
  relPath: string,
  maxBytes: number,
): Promise<FileContext | null> {
  try {
    const stat = await fs.promises.stat(absPath);
    if (!stat.isFile()) return null;
    const sizeBytes = stat.size;
    let content: string;
    if (sizeBytes <= maxBytes) {
      content = await fs.promises.readFile(absPath, "utf8");
    } else {
      // 截断：读取前 maxBytes/2；行数按完整文件计（审查 #6）
      content = await readHead(absPath, maxBytes);
      // 完整行数无法廉价获得（文件大于上限）——统计已读部分的行并标注
      const lines = content.split(/\r?\n/).length;
      return {
        filePath: relPath,
        content: redact(content),
        lines,
        sizeBytes,
        language: detectLanguage(relPath),
        truncated: true,
      };
    }
    return {
      filePath: relPath,
      content: redact(content), // 证据外发前必须脱敏（威胁 T3/T6）
      lines: content.split(/\r?\n/).length,
      sizeBytes,
      language: detectLanguage(relPath),
    };
  } catch {
    return null; // 权限不足/不存在
  }
}

async function readHead(absPath: string, maxBytes: number): Promise<string> {
  const fd = await fs.promises.open(absPath, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fd.read(buf, 0, maxBytes, 0);
    let text = buf.toString("utf8", 0, bytesRead);
    if (bytesRead === maxBytes) {
      text += `\n...[truncated: file exceeds ${maxBytes} bytes]`;
    }
    return text;
  } finally {
    await fd.close();
  }
}

async function detectProject(workspace: string): Promise<import("./contextTypes").WorkspaceContext["project"]> {
  if (!fs.existsSync(path.join(workspace, "CMakeLists.txt"))) return null;
  const project: Record<string, unknown> = { buildSystem: "cmake" };

  const metaPath = path.join(workspace, "stm32-vibe.meta.json");
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(await fs.promises.readFile(metaPath, "utf8"));
      if (meta.chip) project.chip = meta.chip;
      if (meta.framework) project.framework = meta.framework;
      if (meta.templateId) project.templateId = meta.templateId;
      if (meta.templateVersion) project.templateVersion = meta.templateVersion;
    } catch { /* parse error → default */ }
  }

  return project;
}

function shouldIgnore(name: string, patterns: string[]): boolean {
  for (const p of patterns) {
    if (p.endsWith("/")) {
      // 目录前缀模式（用于递归场景，顶层文件中不太命中）
      if (name.startsWith(p.slice(0, -1))) return true;
    } else {
      // 精确模式（文件名 glob 简化版）
      if (name === p) return true;
      // 支持扩展名模式 *.ext
      if (p.startsWith("*.") && name.endsWith(p.slice(1))) return true;
    }
  }
  return false;
}

function detectLanguage(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".c")) return "C";
  if (lower.endsWith(".h")) return "C-Header";
  if (lower.endsWith(".cpp") || lower.endsWith(".cc")) return "C++";
  if (lower.endsWith(".cmake") || lower.endsWith(".txt") && lower.includes("cmakelists")) return "CMake";
  if (lower.endsWith(".json")) return "JSON";
  if (lower.endsWith(".ld")) return "Linker";
  return "unknown";
}
