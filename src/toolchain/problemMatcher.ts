/**
 * GCC 编译诊断 → VS Code Problems（模块 02，总计划 §4.2）。
 * 本文件产出 vscode ProblemMatcher 模式数组（纯数据），由 extension 侧注册到任务。
 * GCC 输出形如：
 *   ../src/main.c:42:5: error: 'x' undeclared (first use in this function)
 *   ../src/main.c:43:9: warning: implicit declaration of function 'foo'
 */
import { Problem } from "../core/diagnosticsTypes";

/** 一行 GCC 诊断 → Problem（行列从 1 起）。 */
export function parseGccDiagnostic(line: string): Problem | null {
  // file:line:col: severity: message
  const m = line.match(/^(.*?):(\d+):(\d+):\s+(error|warning|note):\s+(.*)$/);
  if (!m) return null;
  const [, file, ln, col, severity, message] = m;
  return {
    file,
    line: parseInt(ln, 10),
    column: parseInt(col, 10),
    severity: severity === "error" ? "error" : severity === "warning" ? "warning" : "info",
    message,
    source: "gcc",
  };
}

/** 批量解析；无诊断行返回空数组。 */
export function parseGccDiagnostics(output: string): Problem[] {
  const problems: Problem[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const p = parseGccDiagnostic(raw);
    if (p) problems.push(p);
  }
  return problems;
}
