/**
 * 工作区路径边界（威胁 T5）。
 * 纯 TS 模块：判断目标路径是否严格位于工作区内，处理：
 * - 归一化（\ → /、解析 ..、大小写为 Windows 大小写不敏感）
 * - 符号链接逃逸（realpath 解析）
 * - 路径穿越（../、绝对盘符差异）
 *
 * 注意：Windows 上 drive letter / UNC 路径的处理保留大小写fold。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { vibeError } from "../core/errors";

export interface PathBoundaryOptions {
  /** 解析符号链接时使用的 fs（测试注入）；默认 node fs。 */
  realpath?: typeof fs.promises.realpath;
  /** 大小写不敏感平台（Windows/macOS 默认 true，Linux false）。 */
  caseInsensitive?: boolean;
  /** realpath 失败时是否允许降级为语法检查（默认 false，安全优先）。 */
  allowFallbackOnRealpathError?: boolean;
}

/** 判断 candidate 是否严格在 root 内（含 root 本身可选）。 */
export async function isPathAllowed(
  root: string,
  candidate: string,
  opts: PathBoundaryOptions = {},
): Promise<boolean> {
  const ri =
    opts.caseInsensitive ??
    (process.platform === "win32" || process.platform === "darwin");
  const normalizedRoot = normalize(root, ri);
  const normalizedTarget = normalize(candidate, ri);
  if (!normalizedRoot || !normalizedTarget) return false;

  // 1) 先做语法级边界检查（不解析 symlink）
  if (!isSyntaxInside(normalizedRoot, normalizedTarget)) return false;
  // 1.5) 拒绝 .git 及 git 元数据路径（采纳 OPTIMIZATION_PLAN #5）
  if (normalizedTarget.split("/").includes(".git")) return false;

  // 2) 再解析真实路径，防 symlink 逃逸。
  //    新文件尚未存在：realpath 抛 ENOENT 时，降级为"最深已存在祖先"的 realpath
  //    + 剩余相对段校验（否则任何创建新文件的操作都会被误拒）。
  try {
    const realRoot = await resolveReal(normalizedRoot, opts);
    const cmpRoot = normalize(realRoot, ri);
    const realTarget = await resolveExistingAncestor(normalizedTarget, opts);
    const cmpTarget = normalize(realTarget, ri);
    return (
      cmpTarget === cmpRoot ||
      cmpTarget.startsWith(withSeparator(cmpRoot))
    );
  } catch {
    if (opts.allowFallbackOnRealpathError) {
      // 降级只允许语法级判定（已在上面通过）
      return true;
    }
    return false;
  }
}

/** realpath 候选路径；不存在时逐级上溯到最近的存在祖先并拼接剩余段。 */
async function resolveExistingAncestor(
  target: string,
  opts: PathBoundaryOptions,
): Promise<string> {
  try {
    return await resolveReal(target, opts);
  } catch {
    // ENOENT：上溯
    const parts = target.split("/");
    let acc = "";
    for (let i = parts.length - 1; i >= 0; i--) {
      acc = parts.slice(0, i + 1).join("/");
      try {
        const real = normalize(await resolveReal(acc, opts), false);
        const rest = parts.slice(i + 1).join("/");
        return rest ? `${real}/${rest}` : real;
      } catch {
        // 继续上溯；全部失败时最终抛给调用方（deny）
      }
    }
    throw new Error(`cannot resolve ancestor of '${target}'`);
  }
}

/** 断言式版本：不允许时用 vibeError 抛错。 */
export async function assertPathAllowed(
  root: string,
  candidate: string,
  opts?: PathBoundaryOptions,
): Promise<string> {
  const allowed = await isPathAllowed(root, candidate, opts);
  if (!allowed) {
    throw vibeError(
      "INVALID_ARGUMENT",
      `Path "${candidate}" is outside workspace boundary ("${root}")`,
      "security.pathBoundary",
      { root, candidate },
    );
  }
  return candidate;
}

function normalize(p: string, caseInsensitive: boolean): string {
  const folded = caseInsensitive ? p.toLowerCase() : p;
  // 统一分隔符为 /，避免 Windows 反斜杠与边界比较不一致
  return path.normalize(folded).replace(/\\/g, "/").replace(/[\/]+$/, "");
}

/** 语法级包含判断：target 必须 root 开头且边界为分隔符或相等。 */
function isSyntaxInside(root: string, target: string): boolean {
  if (target === root) return true;
  const withSep = withSeparator(root);
  if (target.startsWith(withSep)) return true;
  // root 无尾分隔符且 target 恰为 root 前缀（罕见）已被上面覆盖；这里防 "rootX" 误判
  return false;
}

function withSeparator(p: string): string {
  return p.endsWith("/") || p.endsWith("\\") ? p : `${p}/`;
}

async function resolveReal(p: string, opts: PathBoundaryOptions): Promise<string> {
  if (opts.realpath) return opts.realpath(p);
  return fs.promises.realpath(p);
}

/** 为测试提供的纯语法判定（不碰 fs）。 */
export function isSyntaxAllowed(root: string, candidate: string, caseInsensitive = false): boolean {
  const ri = caseInsensitive;
  return isSyntaxInside(normalize(root, ri), normalize(candidate, ri));
}
