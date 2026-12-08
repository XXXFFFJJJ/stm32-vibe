/**
 * USER CODE 区域提取（模块 05）。
 * 当前实现：字符串标记版（/* USER CODE BEGIN n *\/ ... /* USER CODE END n *\/）。
 * tree-sitter 结构化定位为 P1 后续（总计划 §4.5：正则只做简单标记识别，不能承担复杂语法修改）。
 *
 * 用途：代码生成/补丁写入前提取并保留用户区——写入只发生在标记外，
 * 用户区内容永不被模板覆盖（威胁 T5）。
 */
export interface UserCodeRegion {
  /** 区域号（如 "0"、"1"）。 */
  id: string;
  /** 区域内容（含标记行）。 */
  content: string;
  /** 起止行（1-based，便于 Diff 定位）。 */
  startLine: number;
  endLine: number;
}

// 区域号支持数字（0,1…）与 CubeMX 命名（OVERRIDE, WHILE_LOOP…）——非全局保留捕获组
const BEGIN_RE = /\/\*\s*USER CODE BEGIN\s*([A-Za-z0-9_]+)\s*\*\//;
const END_RE = /\/\*\s*USER CODE END\s*([A-Za-z0-9_]+)\s*\*\//;

/** 提取 main.c 中全部 USER CODE 区域（配对校验：END 必须匹配 BEGIN 的区域号）。 */
export function extractUserCodeRegions(source: string): UserCodeRegion[] {
  const lines = source.split(/\r?\n/);
  const regions: UserCodeRegion[] = [];
  const pending = new Map<string, { startLine: number; lines: string[] }>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const bm = line.match(BEGIN_RE);
    if (bm) {
      // 同区域重复 BEGIN：拒绝（防嵌套歧义）
      if (pending.has(bm[1]!)) {
        throw new Error(`USER CODE region ${bm[1]} begun twice (nested/duplicate not supported)`);
      }
      pending.set(bm[1]!, { startLine: i + 1, lines: [line] });
      continue;
    }
    const em = line.match(END_RE);
    if (em) {
      const id = em[1]!;
      const open = pending.get(id);
      if (!open) {
          // 孤立 END：忽略（容忍损坏文件，不崩溃）
        continue;
      }
      if (open.lines[open.lines.length - 1] !== line) open.lines.push(line);
      regions.push({
        id,
        content: open.lines.join("\n"),
        startLine: open.startLine,
        endLine: i + 1,
      });
      pending.delete(id);
    } else {
      for (const [, open] of pending) open.lines.push(line);
    }
  }

  if (pending.size > 0) {
    // 未闭合 BEGIN：保留残区（下游 Diff 可见，不静默吞）
    for (const [id, open] of pending) {
      regions.push({
        id,
        content: open.lines.join("\n"),
        startLine: open.startLine,
        endLine: lines.length,
      });
    }
  }
  return regions;
}

/** 提取区域外的模板区（生成器写入目标；永不触碰用户区）。 */
export function extractTemplateRegion(source: string): string {
  const regions = extractUserCodeRegions(source);
  if (regions.length === 0) return source;
  // 拼接所有区域之外的行
  const lines = source.split(/\r?\n/);
  const remove = new Set<number>();
  for (const r of regions) {
    for (let i = r.startLine - 1; i < r.endLine; i++) remove.add(i);
  }
  return lines.filter((_, i) => !remove.has(i)).join("\n");
}

/** 判断行是否属于用户区（写入安全检查）。 */
export function isUserCodeLine(source: string, lineNumber: number): boolean {
  return extractUserCodeRegions(source).some(
    (r) => lineNumber >= r.startLine && lineNumber <= r.endLine,
  );
}
