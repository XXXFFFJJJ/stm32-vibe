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
  /**
   * 调用方预览时捕获的 oldSha256（审查 P0-2）：apply 时文件被外部修改
   * → 拒绝覆盖，避免静默 clobber 用户在预览后的编辑。
   * 未提供时不做该校验（兼容旧调用方）。
   */
  expectedOldSha256?: string,
): Promise<PatchResult> {
  const absPath = path.resolve(workspaceRoot, op.filePath);
  await assertPathAllowed(workspaceRoot, absPath);

  const preview = await previewPatch(workspaceRoot, op);
  // 一致性校验：当前磁盘内容必须仍是用户确认时看到的内容
  if (expectedOldSha256 !== undefined && preview.oldSha256 !== expectedOldSha256) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `File '${op.filePath}' changed since preview (sha256 mismatch: expected ${expectedOldSha256.slice(0, 12)}…, got ${preview.oldSha256.slice(0, 12)}…); refusing to overwrite`,
      "security.patch",
      {
        filePath: op.filePath,
        expectedSha256: expectedOldSha256,
        actualSha256: preview.oldSha256,
        correlationId,
      },
    );
  }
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
  /**
   * 可选 correlationId（审查 P0-2）：缺省时从备份文件名解析——备份命名
   * `<absPath>.bak-<correlationId>` 即唯一身份，提供与解析不一致的 id 一律拒绝。
   * 这样 apply 与 rollback 永远使用同一个 correlation 标识，不会再出现
   * "rollback-xxx" vs "web-xxx" 的错配。
   */
  correlationId?: string,
): Promise<PatchResult> {
  await assertPathAllowed(workspaceRoot, backupPath);
  if (!fs.existsSync(backupPath)) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Backup '${backupPath}' not found`,
      "security.rollback",
    );
  }
  // 从备份文件名尾部解析 `<target>.bak-<correlationId>`。贪婪 `.*` 保证
  // 目标文件名本身含 ".bak-"（如 report.bak-2023.txt）时仍正确剥离追加的
  // 后缀，而不是截断到错误路径（审查：rollback-bak-collision）。
  const match = /^(.*)\.bak-([A-Za-z0-9_-]+)$/.exec(backupPath);
  if (!match) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Backup '${backupPath}' is not a valid applyPatch backup (expected suffix '.bak-<correlationId>')`,
      "security.rollback",
    );
  }
  const absPath = match[1]!;
  const parsedCorrelation = match[2]!;
  if (correlationId !== undefined && correlationId !== parsedCorrelation) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Backup '${backupPath}' does not match correlation '${correlationId}'`,
      "security.rollback",
    );
  }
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
    correlationId: parsedCorrelation,
  };
}

/**
 * 紧凑统一 diff（供确认对话框使用；M1：公共前后缀算法，不做 Myers）。
 * 输出形如：
 *   --- (original)
 *   +++ (modified)
 *   @@ -1,3 +1,3 @@
 *   -  return 0;
 *   +  return 1;
 */
export function renderUnifiedDiff(
  oldContent: string,
  newContent: string,
  maxLines = 40,
): string {
  const oldLines = oldContent.split(/\r?\n/);
  const newLines = newContent.split(/\r?\n/);
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start++;
  }
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (
    endOld > start &&
    endNew > start &&
    oldLines[endOld - 1] === newLines[endNew - 1]
  ) {
    endOld--;
    endNew--;
  }
  const body = [
    ...oldLines.slice(start, endOld).map((l) => `-${l}`),
    ...newLines.slice(start, endNew).map((l) => `+${l}`),
  ];
  if (body.length === 0) {
    return "--- (original)\n+++ (modified)\n(no changes)";
  }
  const out = [
    "--- (original)",
    "+++ (modified)",
    `@@ -${start + 1},${endOld - start} +${start + 1},${endNew - start} @@`,
    ...body.slice(0, maxLines),
  ];
  if (body.length > maxLines) {
    out.push(`... (${body.length - maxLines} more diff lines)`);
  }
  return out.join("\n");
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
