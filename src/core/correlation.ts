/**
 * correlationId 生成（总计划 §8.1 错误模型的一部分）。
 * 纯函数式；不引入随机库依赖，用 crypto.randomUUID（Node ≥19 内建）。
 */

import { randomUUID } from "node:crypto";

let fallbackSeq = 0;

/** 生成请求/错误关联 ID。Node 环境用 randomUUID；不可用时降级。 */
export function newCorrelationId(prefix = "corr"): string {
  try {
    return `${prefix}-${randomUUID()}`;
  } catch {
    fallbackSeq += 1;
    return `${prefix}-${Date.now().toString(36)}-${fallbackSeq}`;
  }
}
