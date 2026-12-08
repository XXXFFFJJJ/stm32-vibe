/**
 * 文件修改安全闭环（模块 13，威胁 T5，总计划 §8）。
 * 流程：Diff 预览 → 用户确认 → 备份原文件 → 原子写入 → 验证 → 可回滚。
 * 纯 TS 内核；VS Code 适配（showInformationMessage 确认）在 extension 侧。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { vibeError } from "../core/errors";
import { assertPathAllowed } from "./pathBoundary";

export interface PatchOperation {
  /** 目标文件相对工作区的路径。 */
  filePath: string;
  /** 新文件内容（完整替换语义；M1 不做行级 diff 合并）。 */
  newContent: string;
}

export interface PatchPreview {
  filePath: string;
  oldContent: string;
  newContent: string;
  /** 变更行统计。 */
  stats: { added: number; removed: number; unchanged: number };
  /** SHA-256（备份与回滚校验）。 */
  oldSha256: string;
}

export interface PatchResult {
  ok: boolean;
  filePath: string;
  backupPath?: string;
  verified: boolean;
  correlationId: string;
}

/** 生成补丁预览（未写盘；经 realpath 边界校验，防 symlink 泄露外部内容——审查 #2）。 */
export async function previewPatch(
  workspaceRoot: string,
  op: PatchOperation,
): Promise<PatchPreview> {
  const absPath = path.resolve(workspaceRoot, op.filePath);
  // 真实路径边界校验（与应用 applyPatch 一致：realpath + 祖先上溯）
  await assertPathAllowed(workspaceRoot, absPath);

  let oldContent: string;
  try {
    oldContent = fs.readFileSync(absPath, "utf8");
  } catch {
    // 新文件：oldContent 为空（assertPathAllowed 已处理"创建"语义）
    oldContent = "";
  }

  return {
    filePath: op.filePath,
    oldContent,
    newContent: op.newContent,
    stats: diffStats(oldContent, op.newContent),
    oldSha256: sha256(oldContent),
  };
}

/** 应用补丁（确认已由调用方完成；本函数只做安全写盘）。 */
export async function applyPatch(
  workspaceRoot: string,
  op: PatchOperation,
  correlationId: string,
): Promise<PatchResult> {
  const absPath = path.resolve(workspaceRoot, op.filePath);
  await assertPathAllowed(workspaceRoot, absPath);

  const preview = await previewPatch(workspaceRoot, op);
  const dir = path.dirname(absPath);

  // 备份原文件（同名 .bak-<correlationId>）
  let backupPath: string | undefined;
  if (preview.oldContent.length > 0) {
    backupPath = `${absPath}.bak-${correlationId}`;
    await fs.promises.copyFile(absPath, backupPath);
  }

  // 原子写入：写临时文件 → rename
  const tmpPath = `${absPath}.tmp-${correlationId}`;
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(tmpPath, op.newContent, "utf8");
  await fs.promises.rename(tmpPath, absPath);

  // 验证：读取回比对 SHA
  const written = await fs.promises.readFile(absPath, "utf8");
  const verified = sha256(written) === sha256(op.newContent);

  return {
    ok: verified,
    filePath: op.filePath,
    backupPath,
    verified,
    correlationId,
  };
}

/** 回滚：从备份恢复。 */
export async function rollbackPatch(
  workspaceRoot: string,
  backupPath: string,
  correlationId: string,
): Promise<PatchResult> {
  await assertPathAllowed(workspaceRoot, backupPath);
  if (!fs.existsSync(backupPath)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Backup '${backupPath}' not found`,
      "security.rollback",
    );
  }
  // 只剥离尾部由 applyPatch 写入的确切后缀 `.bak-<correlationId>`。
  // 不能用 /\.bak-.+$/（正则贪婪匹配到第一个 ".bak-"，目标文件名本身含
  // ".bak-" 时会截断到错误路径，如 report.bak-2023.txt → report）。
  const suffix = `.bak-${correlationId}`;
  if (!backupPath.endsWith(suffix)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Backup '${backupPath}' does not match correlation '${correlationId}'`,
      "security.rollback",
    );
  }
  const absPath = backupPath.slice(0, -suffix.length);
  if (!isInside(workspaceRoot, absPath)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Rollback target '${absPath}' resolves outside workspace`,
      "security.rollback",
    );
  }
  await fs.promises.copyFile(backupPath, absPath);
  await fs.promises.unlink(backupPath);

  return {
    ok: true,
    filePath: path.relative(workspaceRoot, absPath),
    verified: true,
    correlationId,
  };
}

function isInside(root: string, target: string): boolean {
  const norm = (p: string) => path.normalize(p).replace(/\\/g, "/").toLowerCase();
  const r = norm(root);
  const t = norm(target);
  return t === r || t.startsWith(r + "/");
}

function diffStats(oldStr: string, newStr: string): { added: number; removed: number; unchanged: number } {
  const oldLines = oldStr.split(/\r?\n/);
  const newLines = newStr.split(/\r?\n/);
  // 简化 diff：行集合差异（不做 Myers；M1 不承诺行级合并）
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  let added = 0;
  let removed = 0;
  for (const l of newLines) if (!oldSet.has(l)) added++;
  for (const l of oldLines) if (!newSet.has(l)) removed++;
  const unchanged = oldLines.filter((l) => newSet.has(l)).length;
  return { added, removed, unchanged };
}

function sha256(content: string): string {
  const { createHash } = require("node:crypto") as {
    createHash: (alg: string) => { update: (d: string) => { digest: (enc: string) => string } };
  };
  return createHash("sha256").update(content).digest("hex");
}
