/**
 * USER CODE 提取器验收（总计划 §4.5 场景：5 种 main.c 变体）。
 * 注：tree-sitter 为 P1 后续，当前为字符串标记版（计划允许：正则只做简单标记识别）。
 */
import { describe, it, expect } from "vitest";
import {
  extractUserCodeRegions,
  extractTemplateRegion,
  isUserCodeLine,
} from "../../src/cubemx";

// 场景 1：标准 0 区域
const standard = `int main(void)
{
    HAL_Init();
    /* USER CODE BEGIN 0 */
    my_init();
    /* USER CODE END 0 */
    while (1);
}`;

// 场景 2：多区域（0 + 1）+ 不同缩进（Tab vs 空格）
const multiIndent = `int main(void)
{
\t/* USER CODE BEGIN 0 */
\tLED_ON();
\t/* USER CODE END 0 */
    if (1) {
        /* USER CODE BEGIN 1 */
        sensor_read();
        /* USER CODE END 1 */
    }
}`;

// 场景 3：无 USER CODE 区域（纯模板）
const noUser = `int main(void)
{
    HAL_Init();
    while (1);
}`;

// 场景 4：语法错误区域（C 语法破损但标记完整——提取器不得崩溃）
const syntaxBroken = `int main(void)
{
    /* USER CODE BEGIN 0 */
    if (x {  /* 破损语法 */
    /* USER CODE END 0 */
}`;

// 场景 5：未闭合 BEGIN（损坏文件——残区必须保留，不静默吞）
const unclosed = `int main(void)
{
    /* USER CODE BEGIN 0 */
    half_done();
}`;

describe("extractUserCodeRegions — 5-file scenario matrix", () => {
  it("场景1 标准 0 区域：提取内容+行号", () => {
    const r = extractUserCodeRegions(standard);
    expect(r).toHaveLength(1);
    expect(r[0]!.id).toBe("0");
    expect(r[0]!.content).toContain("my_init();");
    expect(r[0]!.startLine).toBe(4);
    expect(r[0]!.endLine).toBe(6);
  });

  it("场景2 多区域 + Tab/空格混缩进：两区独立提取", () => {
    const r = extractUserCodeRegions(multiIndent);
    expect(r).toHaveLength(2);
    expect(r[0]!.content).toContain("LED_ON();");
    expect(r[1]!.content).toContain("sensor_read();");
    // 模板区不包含用户区内容
    const tmpl = extractTemplateRegion(multiIndent);
    expect(tmpl).not.toContain("LED_ON");
    expect(tmpl).not.toContain("sensor_read");
    expect(tmpl).toContain("int main");
  });

  it("场景3 无区域：模板区 = 全文", () => {
    expect(extractUserCodeRegions(noUser)).toEqual([]);
    expect(extractTemplateRegion(noUser)).toBe(noUser);
  });

  it("场景4 语法破损：标记完整即提取（提取器不解析 C 语法）", () => {
    const r = extractUserCodeRegions(syntaxBroken);
    expect(r).toHaveLength(1);
    expect(r[0]!.content).toContain("if (x {");
  });

  it("场景5 未闭合：残区保留到文末（不静默吞——下游 Diff 可见）", () => {
    const r = extractUserCodeRegions(unclosed);
    expect(r).toHaveLength(1);
    expect(r[0]!.content).toContain("half_done();");
    expect(r[0]!.endLine).toBe(5); // 文末
  });

  it("写入安全：isUserCodeLine 判定用户行", () => {
    expect(isUserCodeLine(standard, 4)).toBe(true);
    expect(isUserCodeLine(standard, 6)).toBe(true);
    expect(isUserCodeLine(standard, 1)).toBe(false); // HAL_Init 行
    expect(isUserCodeLine(standard, 3)).toBe(false);
  });

  it("嵌套/重复 BEGIN：拒绝（防歧义）", () => {
    expect(() =>
      extractUserCodeRegions(`/* USER CODE BEGIN 0 */
a
/* USER CODE BEGIN 0 */
b
/* USER CODE END 0 */
/* USER CODE END 0 */`),
    ).toThrow(/begun twice/);
  });

  it("孤立 END（损坏文件）：忽略不崩溃", () => {
    const r = extractUserCodeRegions(`int main(void) { /* USER CODE END 3 */ }`);
    expect(r).toEqual([]);
  });
});
