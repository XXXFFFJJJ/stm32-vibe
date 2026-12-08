/**
 * 统一授权判定点（威胁 T1/T5，权限分级见 SECURITY/threat-model.md）。
 * 纯 TS：三入口（Extension/MCP/Webview）共享同一 registry 与判定函数。
 *
 * 级别：L0 只读 / L1 构建 / L2 文件修改 / L3 串口写入 / L4 烧录与调试控制。
 */
import { vibeError } from "../core/errors";

export const RiskLevel = {
  READ: 0,
  BUILD: 1,
  FILE_WRITE: 2,
  SERIAL_WRITE: 3,
  HW_CONTROL: 4,
} as const;
export type RiskLevel = (typeof RiskLevel)[keyof typeof RiskLevel];

export const RISK_NAMES: Record<number, string> = {
  0: "L0-read",
  1: "L1-build",
  2: "L2-file-write",
  3: "L3-serial-write",
  4: "L4-hw-control",
};

/** 操作 → 风险级别注册表。新增操作必须在此声明（默认 L0 之外都要显式）。 */
const OPERATION_RISK = new Map<string, RiskLevel>([
  // 模块 14：MCP 第一批工具（总计划 §4.4）
  ["get_workspace_info", RiskLevel.READ],
  ["get_device_info", RiskLevel.READ],
  ["get_build_logs", RiskLevel.READ],
  ["get_diagnostics", RiskLevel.READ],
  ["build_project", RiskLevel.BUILD],
  ["cubemx_check_conflicts", RiskLevel.READ],
  ["cubemx_generate_init_code", RiskLevel.READ],
  ["run_agent_loop", RiskLevel.BUILD],
  ["serial_read", RiskLevel.READ],
  ["hardware_detect", RiskLevel.READ],
  // 副作用工具：逐次授权
  ["serial_write", RiskLevel.SERIAL_WRITE],
  ["flash_firmware", RiskLevel.HW_CONTROL],
  ["debug_control", RiskLevel.HW_CONTROL],
  // 内部 RPC 方法（webview 通道）
  ["core.demoInfo", RiskLevel.READ],
  ["build.run", RiskLevel.BUILD],
  ["toolchain.check", RiskLevel.READ],
  ["toolchain.detect", RiskLevel.READ],
  ["project.create", RiskLevel.FILE_WRITE],
  ["project.open", RiskLevel.READ],
  ["flash.program", RiskLevel.HW_CONTROL],
  ["serial.write", RiskLevel.SERIAL_WRITE],
  ["flash.verifyReadback", RiskLevel.READ],
  // 打开串口即获得向硬件写入的能力（L3），必须走确认门（审计：此前误注册为 READ，
  // 导致 GATED_WRITES 的确认分支不可达——打开端口静默通过）
  ["serial.open", RiskLevel.SERIAL_WRITE],
  ["serial.list", RiskLevel.READ],
  ["serial.read", RiskLevel.READ],
  // 关闭端口为良性操作（断开本插件持有的连接），不提升级别
  ["serial.close", RiskLevel.READ],
  ["flash.status", RiskLevel.READ],
  ["hardware.status", RiskLevel.READ],
  ["hardware.cubeprog", RiskLevel.READ],
  ["diagnostics.pack", RiskLevel.READ],
  ["diagnostics.export", RiskLevel.READ],
  ["file.applyPatch", RiskLevel.FILE_WRITE],
  ["file.previewPatch", RiskLevel.READ],
  ["file.rollbackPatch", RiskLevel.FILE_WRITE],
  ["cubemx.checkConflicts", RiskLevel.READ],
  ["cubemx.generate", RiskLevel.READ],
  ["datasheet.genHeader", RiskLevel.READ],
  ["datasheet.genSource", RiskLevel.READ],
  ["debug.hardfault", RiskLevel.READ],
  ["rtos.pushEvent", RiskLevel.READ],
  ["rtos.stats", RiskLevel.READ],
  ["agent.run", RiskLevel.FILE_WRITE],
]);

/** 未注册操作一律 L0？还是拒绝？——拒绝更安全：不允许未声明的操作。 */
export function getRiskLevel(operation: string): RiskLevel | undefined {
  return OPERATION_RISK.get(operation);
}

export interface AuthzDecision {
  allowed: boolean;
  level: RiskLevel;
  operation: string;
}

/**
 * 判定操作是否被授权。grantedLevels 来自会话授予（如 MCP 工具的临时授权、
 * webview 的 L0 内建权限、或显式 UI 确认）。
 * 未注册操作或级别不足的授权一律 PERMISSION_DENIED。
 */
export function authorize(
  operation: string,
  grantedLevels: readonly RiskLevel[],
): AuthzDecision {
  const level = getRiskLevel(operation);
  if (level === undefined) {
    throw vibeError(
      "PERMISSION_DENIED",
      `Operation '${operation}' is not registered in the authz registry`,
      "security.authz",
      { operation },
    );
  }
  const allowed = grantedLevels.includes(level);
  if (!allowed) {
    throw vibeError(
      "PERMISSION_DENIED",
      `Operation '${operation}' requires risk level ${RISK_NAMES[level]} (L${level}); granted: [${grantedLevels.map((l) => RISK_NAMES[l]).join(", ") || "none"}]`,
      "security.authz",
      { operation, required: RISK_NAMES[level], granted: grantedLevels.map((l) => RISK_NAMES[l]) },
    );
  }
  return { allowed: true, level, operation };
}

/** 会话默认授权集（L0 只读 + L1 构建由 UI 内建；L2-L4 必须逐项确认）。 */
export const DEFAULT_SESSION_LEVELS: readonly RiskLevel[] = [RiskLevel.READ, RiskLevel.BUILD];

interface GrantedLevel {
  level: RiskLevel;
  expiresAt: number | null;
}

/** 当前会话的授权状态（Extension 持有；MCP 每次调用注入）。 */
export class SessionAuthz {
  private granted: GrantedLevel[] = DEFAULT_SESSION_LEVELS.map((l) => ({ level: l, expiresAt: null }));
  private now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** 授权 UI 确认：授予级别；ttlMs 到期自动失效（审查 #5）。 */
  grant(level: RiskLevel, ttlMs: number | null = null): void {
    if (level <= RiskLevel.BUILD) return; // L0/L1 由默认集覆盖
    this.granted = [
      ...this.granted.filter((g) => g.level !== level),
      { level, expiresAt: ttlMs === null ? null : this.now() + ttlMs },
    ];
  }

  /** 撤销级别（操作完成后调用，防止级别永久泄漏）。 */
  revoke(level: RiskLevel): void {
    this.granted = this.granted.filter((g) => g.level !== level);
  }

  /** 判定一次操作（先剔除已过期授权——审查 #5）。 */
  check(operation: string): AuthzDecision {
    const active = this.granted.filter((g) => g.expiresAt === null || this.now() < g.expiresAt);
    this.granted = active;
    return authorize(operation, active.map((g) => g.level));
  }
}
