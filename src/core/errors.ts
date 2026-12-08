/**
 * STM32-VIBE 统一错误模型。
 * 总计划 §8.1：code / message / operation / retryable / details / correlationId。
 * 领域服务层使用；不依赖 vscode，可在三个入口（Extension/MCP/Webview）复用。
 */

export interface ErrorDetails {
  [key: string]: unknown;
}

export interface VibeError {
  code: ErrorCode;
  message: string;
  operation: string;
  retryable: boolean;
  details?: ErrorDetails;
  correlationId?: string;
}

export type ErrorCode =
  | "TOOL_MISSING"
  | "PERMISSION_DENIED"
  | "DEVICE_DISCONNECTED"
  | "DEVICE_MISMATCH"
  | "TIMEOUT"
  | "USER_CANCELLED"
  | "INVALID_ARGUMENT"
  | "INTERNAL"
  | "TOOL_FAILED";

export const RETRYABLE: Record<ErrorCode, boolean> = {
  TOOL_MISSING: false,
  PERMISSION_DENIED: false,
  DEVICE_DISCONNECTED: true,
  DEVICE_MISMATCH: false,
  TIMEOUT: true,
  USER_CANCELLED: false,
  INVALID_ARGUMENT: false,
  INTERNAL: false,
  TOOL_FAILED: true,
};

/** 创建一个统一错误；operation 即出错的服务名（如 "serial.write"）。 */
export function vibeError(
  code: ErrorCode,
  message: string,
  operation: string,
  details?: ErrorDetails,
  correlationId?: string,
): VibeError {
  return {
    code,
    message,
    operation,
    retryable: RETRYABLE[code] ?? false,
    details,
    correlationId,
  };
}

/** 统一 JSON 错误信封（Webview RPC / MCP 共用）。 */
export function toErrorEnvelope(err: unknown): {
  code: string;
  message: string;
  operation: string;
  retryable: boolean;
  details?: ErrorDetails;
  correlationId?: string;
} {
  if (vibeErrorCheck(err)) {
    return {
      code: err.code,
      message: err.message,
      operation: err.operation,
      retryable: err.retryable,
      details: err.details,
      correlationId: err.correlationId,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    code: "INTERNAL",
    message: msg,
    operation: "core",
    retryable: false,
  };
}

function vibeErrorCheck(e: unknown): e is VibeError {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    "message" in e &&
    "operation" in e &&
    "retryable" in e
  );
}
