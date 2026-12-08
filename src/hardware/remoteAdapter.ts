/**
 * Remote 适配（模块 16 尾巴，Remote-SSH/WSL）。
 * 分层原则（总计划 §4.9）：
 *  - **Workspace Host（远端）跑**：文本类操作——工程生成、编译、工具链检测、诊断导出
 *  - **Local Machine（本机）跑**：硬件操作——串口、烧录、调试（USB/调试器物理在本机）
 * 本骨架提供**归属判定 + 代理路由**：Remote-SSH 视图中调用硬件操作时，
 * 重定向回 Local Machine 侧的 HardwareProxy（v1.1 实代理为 P2，当前为判定+提示）。
 */
import { OperationSide } from "./remoteBoundary";
import { vibeError } from "../core/errors";

export interface RemoteOperationRequest {
  operation: string;
  args: Record<string, unknown>;
}

export interface RemoteProxyResult {
  routedTo: OperationSide;
  via: "workspace-host" | "hardware-proxy";
  note?: string;
}

/** 操作路由决策（Remote 场景入口）。 */
export function routeRemoteOperation(req: RemoteOperationRequest): RemoteProxyResult {
  const side = getOperationSideSafe(req.operation);
  if (side === "workspace-host") {
    // 文本操作：直接在远端执行（无代理）
    return { routedTo: "workspace-host", via: "workspace-host" };
  }
  // 硬件操作：重定向到 Local Machine 侧 HardwareProxy
  return {
    routedTo: "local-machine",
    via: "hardware-proxy",
    note: `Operation '${req.operation}' requires local hardware (USB/debugger); proxying to Local Machine side (v1.1 live proxy — until then the proxy endpoint is a stub)`,
  };
}

/** 副作用声明：本模块无任何真实 I/O（纯决策函数）。 */
export const REMOTE_ADAPTER_PHASE = "v1.1-skeleton";

function getOperationSideSafe(name: string): OperationSide {
  // 复用 remoteBoundary 的表（单一事实源）
  const ops: Record<string, OperationSide> = {
    build: "workspace-host",
    "project.create": "workspace-host",
    "toolchain.detect": "workspace-host",
    "diagnostics.export": "workspace-host",
    "serial.open": "local-machine",
    "flash.program": "local-machine",
    debug_control: "local-machine",
  };
  return ops[name] ?? "workspace-host"; // 未知操作默认远端（保守：文本侧）
}

/** Remote 工作区健康检查（Remote-SSH 进入时调用）。 */
export function checkRemoteWorkspace(
  remoteHasToolchain: boolean,
  localHasHardware: boolean,
): { ok: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (!remoteHasToolchain) {
    warnings.push("Remote host lacks ARM toolchain — builds will fail (copy toolchain or run locally)");
  }
  if (!localHasHardware) {
    warnings.push("Local machine has no USB serial/debugger detected — hardware operations unavailable");
  }
  return { ok: warnings.length === 0, warnings };
}

/** 声明本模块零副作用（供审计）。 */
export function _noSideEffects(): never {
  throw vibeError("INTERNAL", "remoteAdapter is decision-only; no I/O", "remote.none");
}
