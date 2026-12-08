/**
 * Webview ↔ Extension Host 的 Envelope RPC 通道（总计划 §4.1）。
 * - host → webview：RpcClient（发起请求/事件，直接 postMessage）
 * - webview → host：面板消息路由到 RpcEndpoint（分派已注册处理器）
 * 双方各持一个 Rpc 实例；Envelope 即消息体，无额外序列化层。
 */
import * as vscode from "vscode";
import {
  RpcClient,
  RpcEndpoint,
  RpcEnvelope,
  RPC_PROTOCOL_VERSION,
} from "../core/rpc";

export interface WebviewChannel {
  /** host 侧：向 webview 发请求/事件。 */
  host: RpcClient;
  /** webview 侧：处理 webview 发来的请求（注册处理器用）。 */
  webview: RpcEndpoint;
  /** 面板收到消息时的路由入口；返回 false 表示消息未识别（异步分派）。 */
  routeInbound(env: unknown): boolean | Promise<boolean>;
  dispose(): void;
}

export interface WebviewChannelOptions {
  /**
   * 授权判定（威胁 T1：webview 通道同样受 L0–L4 约束）。
   * 未提供时仅做协议校验（供纯结构测试）。
   */
  authorize?: (operation: string) => void;
}

export function createWebviewChannel(
  webview: vscode.Webview,
  opts: WebviewChannelOptions = {},
): WebviewChannel {
  const host = new RpcClient((env) => webview.postMessage(env), {
    // webview 通道无独立 drain 循环：事件直发，防静默丢失
    directEvents: true,
    // webview 可能被隐藏，队列留一点余量
    outboundQueueLimit: 512,
  });
  const endpoint = new RpcEndpoint((env) => webview.postMessage(env));
  // 注意：webview 端点其实也应能发送事件回 host，但第一版 host 是唯一服务方，
  // webview 的事件通过 kind:"event" 的信封由 routeInbound 记录/忽略。

  const routeInbound = (env: unknown): boolean | Promise<boolean> => {
    if (!isTrustedEnvelope(env)) return false;
    if (env.kind === "request" && opts.authorize) {
      try {
        opts.authorize(env.method ?? "");
      } catch {
        return false; // 授权失败：不回错误信封（避免信息泄漏给 webview）
      }
    }
    // webview 的 "response" 不会出现（webview 不发起请求）；请求直接分派
    return endpoint.handle(env);
  };

  return {
    host,
    webview: endpoint,
    routeInbound,
    dispose: () => host.dispose(),
  };
}

function isTrustedEnvelope(env: unknown): env is RpcEnvelope {
  if (typeof env !== "object" || env === null) return false;
  const e = env as Record<string, unknown>;
  return (
    e.protocolVersion === RPC_PROTOCOL_VERSION &&
    (e.kind === "request" || e.kind === "response" || e.kind === "event")
  );
}
