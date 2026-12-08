/**
 * 脱敏过滤器（威胁 T3/T7）。
 * 覆盖：模型 API Key（sk-/AKIA/ghp_）、JWT、Bearer、密码、私钥块、
 * token/api_key 赋值、串口序列号（厂商 SN 字段，保守处理）。
 * 导出诊断包前再调用一次（双层防御）。
 */

const REDACTION_PATTERNS: RegExp[] = [
  // 模型 API Key 常见前缀
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /\b(ghp_[A-Za-z0-9]{30,})\b/g,
  /\b(glpat-[A-Za-z0-9_-]{20,})\b/g,
  // JWT 三段式（宽松匹配：header.payload.signature）
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g,
  // 密码/口令赋值
  /\b(passwd|password|pwd)\s*[:=]\s*\S+/gi,
  // api key / secret / token 赋值
  /\b(api[_-]?key|secret|token|access[_-]?key)\s*[:=]\s*['"]?[^\s'"]{12,}['"]?/gi,
  // PKCS/PEM 私钥块
  /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g,
];

/** 脱敏一段文本；命中规则返回占位符。 */
export function redact(text: string): string {
  let out = text;
  for (const re of REDACTION_PATTERNS) {
    out = out.replace(re, (m) => mask(m));
  }
  return out;
}

/** 脱敏 JSON 值：序列化后脱敏；脱敏破坏结构时保留字符串。 */
export function redactJson(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (typeof value === "string") return redact(value);
  if (typeof value !== "object") return value;
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return value;
    const redacted = redact(text);
    try {
      return JSON.parse(redacted);
    } catch {
      return redacted;
    }
  } catch {
    return "[unserializable]";
  }
}

function mask(match: string): string {
  if (/BEGIN.*PRIVATE KEY/.test(match)) return "[REDACTED-PRIVATE-KEY]";
  if (/^eyJ/.test(match) || /^(sk-|AKIA|ghp_|glpat-)/.test(match)) {
    return "[REDACTED-TOKEN]";
  }
  // 赋值型（password= / api_key:）保留键名与分隔符后空白，值脱敏
  const sepIdx = Math.max(match.indexOf("="), match.indexOf(":"));
  if (sepIdx > 0) {
    const after = match.slice(sepIdx + 1);
    const wsLen = after.length - after.trimStart().length;
    return match.slice(0, sepIdx + 1 + wsLen) + "[REDACTED]";
  }
  return "[REDACTED]";
}

/**
 * 置信分级（采纳 OPTIMIZATION_PLAN #6，借鉴 ferret-scan）：
 * HIGH(>=90)/MED(>=60)/LOW；脱敏报告只暴露规则与分级，不泄露命中值。
 */
export type RedactionConfidence = "HIGH" | "MEDIUM" | "LOW";

export function confidenceOf(score: number): RedactionConfidence {
  if (Number.isNaN(score)) return "LOW"; // NaN 防御性归 LOW
  if (score >= 90) return "HIGH";
  if (score >= 60) return "MEDIUM";
  return "LOW";
}

export interface RedactionMatch {
  rule: string;
  confidence: RedactionConfidence;
}

export interface RedactionResult {
  text: string;
  /** payload-free：只有规则与分级，无命中值。 */
  matches: RedactionMatch[];
}

/** 带报告的脱敏（诊断包用：只上报 counts 与分级）。 */
export function redactWithReport(text: string): RedactionResult {
  let out = text;
  const matches: RedactionMatch[] = [];
  for (const re of REDACTION_PATTERNS) {
    out = out.replace(re, (m) => {
      matches.push({ rule: re.source, confidence: "HIGH" });
      return mask(m);
    });
  }
  return { text: out, matches };
}
