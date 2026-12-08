/**
 * Envelope RPC 协议实现（总计划 §4.1）。
 * 三入口共用：Extension Host ↔ Webview（postMessage）、Extension ↔ MCP Server（stdio）。
 *
 * 约束：
 * - request/response 携带 id 关联；event 无 id。
 * - 超时、取消由本地 pending map 管理；事件出站队列超限时丢弃最老事件（背压）。
 */

export interface RpcError {
  code: string;
  message: string;
  details?: unknown;
}

export interface RpcEnvelope<T = unknown> {
  protocolVersion: number;
  id?: string;
  kind: "request" | "response" | "event";
  method?: string;
  payload?: T;
  err?: RpcError;
}

export const RPC_PROTOCOL_VERSION = 1;

/** 方法处理器；payload 为请求负载，ctx 可携带取消信号。 */
export type RpcHandler = (
  payload: unknown,
  ctx: { correlationId?: string; signal?: AbortSignal },
) => Promise<unknown> | unknown;

export interface RpcClientOptions {
  defaultTimeoutMs?: number;
  outboundQueueLimit?: number;
  newId?: () => string;
  /**
   * 事件直发（不经出站队列）。webview/MCP 短连接通道使用：
   * 队列无人 drain 时事件会静默丢失。默认 false 保留队列语义（测试用）。
   */
  directEvents?: boolean;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: RpcError) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** 远端（RPC 对端）调用入口：解析信封并分派到已注册处理器。 */
export class RpcEndpoint {
  private readonly handlers = new Map<string, RpcHandler>();

  constructor(private readonly sendResponse: (env: RpcEnvelope) => void) {}

  /** 注册方法处理器；同名重注册覆盖旧值。 */
  register(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  /** 处理对端发来的一条消息。返回 false 表示消息无法解析/分派。 */
  async handle(env: unknown, ctx: { correlationId?: string } = {}): Promise<boolean> {
    if (!isEnvelope(env)) return false;
    if (env.kind === "event") {
      return true; // 事件无需响应，对端自丢弃/订阅
    }
    if (env.kind === "response") {
      return true; // 响应由发起方（RpcClient）处理
    }
    const handler = this.handlers.get(env.method ?? "");
    if (!handler) return false;
    try {
      const result = await handler(env.payload, {
        correlationId: ctx.correlationId,
      });
      this.sendResponse({
        protocolVersion: RPC_PROTOCOL_VERSION,
        id: env.id,
        kind: "response",
        payload: result,
      });
    } catch (e) {
      this.sendResponse({
        protocolVersion: RPC_PROTOCOL_VERSION,
        id: env.id,
        kind: "response",
        err: errorToRpc(e),
      });
    }
    return true;
  }
}

/** 信封类型守卫：只校验协议要求的最小字段，不强行转型。 */
function isEnvelope(env: unknown): env is RpcEnvelope {
  if (typeof env !== "object" || env === null) return false;
  const e = env as Record<string, unknown>;
  return (
    typeof e.protocolVersion === "number" &&
    (e.kind === "request" || e.kind === "response" || e.kind === "event")
  );
}

/** 本地侧：发起请求、登记 pending、管理超时与取消。 */
export class RpcClient {
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly pending = new Map<string, Pending>();
  private readonly outbound: RpcEnvelope[] = [];
  private readonly outboundLimit: number;
  private readonly defaultTimeout: number;
  private readonly newId: () => string;
  private readonly directEvents: boolean;
  private sequence = 0;
  private disposed = false;

  constructor(
    private readonly send: (env: RpcEnvelope) => void,
    opts: RpcClientOptions = {},
  ) {
    this.outboundLimit = opts.outboundQueueLimit ?? 256;
    this.defaultTimeout = opts.defaultTimeoutMs ?? 30_000;
    this.directEvents = opts.directEvents ?? false;
    this.newId =
      opts.newId ?? (() => `rpc-${++this.sequence}-${Date.now().toString(36)}`);
  }

  /** 注册方法；同名重注册覆盖旧值。 */
  register(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  /** 发起请求；超时/取消/远端返回 err 均 rejected。 */
  request<T = unknown>(
    method: string,
    payload?: unknown,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(
        toRpcError("TIMEOUT", `RPC client disposed: ${method}`),
      );
    }
    const id = this.newId();
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeout;
    return new Promise<T>((resolve, reject) => {
      // 先注册 pending 再发送（审查 #9：防同步通道同 tick 回响应被静默丢弃）
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          toRpcError("TIMEOUT", `Request '${method}' timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.send({
        protocolVersion: RPC_PROTOCOL_VERSION,
        id,
        kind: "request",
        method,
        payload,
      });
      if (opts.signal) {
        if (opts.signal.aborted) {
          this.settle(id, toRpcError("USER_CANCELLED", `Request '${method}' cancelled`));
        } else {
          opts.signal.addEventListener(
            "abort",
            () =>
              this.settle(id, toRpcError("USER_CANCELLED", `Request '${method}' cancelled`)),
            { once: true },
          );
        }
      }
    });
  }

  /** 无需响应的事件；队列满时丢弃最老事件（背压，不报错）。 */
  event<T = unknown>(method: string, payload?: T): void {
    if (this.disposed) return;
    const env: RpcEnvelope = {
      protocolVersion: RPC_PROTOCOL_VERSION,
      kind: "event",
      method,
      payload,
    };
    if (this.directEvents) {
      this.send(env); // 直发通道：无人 drain 出站队列时事件会丢失
      return;
    }
    if (this.outbound.length >= this.outboundLimit) {
      this.outbound.shift();
    }
    this.outbound.push(env);
  }

  /** 处理远端响应信封。 */
  onResponse(env: unknown): boolean {
    if (typeof env !== "object" || env === null) return false;
    const e = env as Record<string, unknown>;
    if (e.kind !== "response" || typeof e.id !== "string") return false;
    if (e.protocolVersion !== RPC_PROTOCOL_VERSION) return false; // 协议漂移防御
    this.settle(e.id, e.err as RpcError | undefined, e.payload);
    return true;
  }

  get outboundSize(): number {
    return this.outbound.length;
  }

  /** 取出待发的出站消息（自定义发送循环/测试调用）。 */
  drainOutbound(): RpcEnvelope[] {
    const out = this.outbound.splice(0);
    return out;
  }

  dispose(): void {
    this.disposed = true;
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(toRpcError("INTERNAL", `RPC client disposed while '${id}' pending`));
    }
    this.pending.clear();
    this.outbound.length = 0;
  }

  private settle(id: string, err: RpcError | undefined, result?: unknown): void {
    const p = this.pending.get(id);
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    this.pending.delete(id);
    if (err) p.reject(err);
    else p.resolve(result);
  }
}

function toRpcError(
  code: string,
  message: string,
  details?: unknown,
): RpcError {
  return details === undefined
    ? { code, message }
    : { code, message, details };
}

/** VibeError → RPC 错误信封。 */
export function errorToRpc(e: unknown): RpcError {
  if (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    "message" in e &&
    "operation" in e
  ) {
    const v = e as { code: string; message: string; operation: string; retryable?: boolean; details?: unknown };
    return { code: v.code, message: v.message, details: v.details };
  }
  return { code: "INTERNAL", message: e instanceof Error ? e.message : String(e) };
}
