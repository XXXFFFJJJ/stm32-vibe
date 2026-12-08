import { describe, it, expect, vi } from "vitest";
import {
  RpcClient,
  RpcEndpoint,
  RPC_PROTOCOL_VERSION,
  errorToRpc,
} from "../../src/core/rpc";

/** 两端互联：client 发 → endpoint 收；endpoint 回 → client onResponse。 */
function link() {
  const fromClient: any[] = [];
  const fromEndpoint: any[] = [];
  const client = new RpcClient((env) => fromClient.push(env));
  const endpoint = new RpcEndpoint((env) => fromEndpoint.push(env));
  return { fromClient, fromEndpoint, client, endpoint };
}

describe("RpcClient / RpcEndpoint", () => {
  it("request/response 按 id 关联", async () => {
    const { client, endpoint, fromClient, fromEndpoint } = link();
    endpoint.register("echo", (p) => p);
    const p = client.request<{ x: number }>("echo", { x: 42 });
    const env = fromClient[0];
    expect(env.kind).toBe("request");
    expect(env.method).toBe("echo");
    expect(env.protocolVersion).toBe(RPC_PROTOCOL_VERSION);
    await endpoint.handle(env);
    const resp = fromEndpoint[0];
    expect(resp.kind).toBe("response");
    expect(resp.id).toBe(env.id);
    expect(client.onResponse(resp)).toBe(true);
    await expect(p).resolves.toEqual({ x: 42 });
  });

  it("未注册方法 handle 返回 false", async () => {
    const { endpoint } = link();
    expect(
      await endpoint.handle({ protocolVersion: RPC_PROTOCOL_VERSION, kind: "request", method: "nope", payload: 1 }),
    ).toBe(false);
  });

  it("畸形消息被拒绝", async () => {
    const { endpoint } = link();
    expect(await endpoint.handle(null)).toBe(false);
    expect(await endpoint.handle({ kind: "request" })).toBe(false);
    expect(await endpoint.handle({ protocolVersion: "1", kind: "bogus", id: "a" })).toBe(false);
  });

  it("远端错误信封被转成 rejected", async () => {
    const { client, fromClient } = link();
    const p = client.request("boom");
    const sent = fromClient[0];
    expect(
      client.onResponse({
        protocolVersion: RPC_PROTOCOL_VERSION,
        kind: "response",
        id: sent.id,
        err: { code: "TOOL_FAILED", message: "gcc not found" },
      }),
    ).toBe(true);
    await expect(p).rejects.toMatchObject({ code: "TOOL_FAILED" });
  });

  it("事件无需响应；event 出站队列背压丢弃最老事件", () => {
    const { client, fromClient } = link();
    client.event("log.line", "a");
    client.event("log.line", "b");
    expect(fromClient).toHaveLength(0);
    const drained = client.drainOutbound();
    expect(drained.map((e) => e.payload)).toEqual(["a", "b"]);
    // 队列上限 2，push 第三个后最早的被丢弃
    client.event("log.line", "c");
    client.event("log.line", "d");
    const d2 = client.drainOutbound();
    expect(d2.map((e) => e.payload)).toEqual(["c", "d"]);
    // 恢复默认上限行为：事件不受 request 影响
    expect(d2[0].kind).toBe("event");
  });

  it("超时后 pending 被清理", async () => {
    const { client } = link();
    const p = client.request("slow", undefined, { timeoutMs: 30 });
    await expect(p).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(client["pending"].size).toBe(0);
  });

  it("取消信号触发 USER_CANCELLED", async () => {
    const { client } = link();
    const ctrl = new AbortController();
    const p = client.request("cancel", undefined, { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ code: "USER_CANCELLED" });
  });

  it("dispose 拒绝进行中的请求并清空队列", async () => {
    const { client } = link();
    const p = client.request("pending");
    client.event("log.line", "x");
    client.dispose();
    await expect(p).rejects.toMatchObject({ code: "INTERNAL" });
    expect(client.drainOutbound()).toHaveLength(0);
  });

  it("errorToRpc 转换 VibeError 结构", () => {
    const r = errorToRpc({
      code: "DEVICE_DISCONNECTED",
      message: "no device",
      operation: "flash.write",
      retryable: true,
      details: { port: "COM3" },
    });
    expect(r.code).toBe("DEVICE_DISCONNECTED");
    expect(r.details).toEqual({ port: "COM3" });
    expect(errorToRpc(new Error("plain"))).toEqual({
      code: "INTERNAL",
      message: "plain",
    });
  });

  it("directEvents：事件直发不经队列（webview/MCP 短通道防丢失）", () => {
    const { client, fromClient } = link();
    (client as any)["directEvents"] = true;
    client.event("log.line", "x");
    expect(fromClient).toHaveLength(1);
    expect(fromClient[0]!.kind).toBe("event");
  });

  it("默认队列模式：事件进队列待 drain", () => {
    const { client, fromClient } = link();
    client.event("log.line", "y");
    expect(fromClient).toHaveLength(0);
    expect(client.drainOutbound().length).toBe(1);
  });

  it("响应乱序到达仍按 id 正确关联（1000 条）", async () => {
    const { client } = link();
    const sent: { id: string; payload: number }[] = [];
    const realSend = (client as any)["send"];
    (client as any)["send"] = (env: any) => {
      if (env.kind === "request") sent.push({ id: env.id, payload: env.payload });
    };
    const ps = Array.from({ length: 1000 }, (_, i) =>
      client.request<number>("batch.echo", i),
    );
    (client as any)["send"] = realSend;

    // 模拟对端：把响应以乱序逐条塞回 client
    const shuffled = [...sent];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    for (const s of shuffled) {
      client.onResponse({
        protocolVersion: RPC_PROTOCOL_VERSION,
        kind: "response",
        id: s.id,
        payload: s.payload,
      });
    }
    const results = await Promise.all(ps);
    expect(results).toHaveLength(1000);
    expect(new Set(results).size).toBe(1000);
  });
});

describe("RPC — protocol version mismatch (audit gap)", () => {
  it("对端报 protocolVersion 不匹配 → handle 返回 false（拒绝分派）", async () => {
    const { endpoint } = link();
    expect(
      await endpoint.handle({ protocolVersion: 99, kind: "request", method: "x", id: "1" }),
    ).toBe(false);
  });

  it("RpcClient.onResponse 忽略非 v1 响应（协议漂移防御）", () => {
    const { client } = link();
    expect(
      client.onResponse({ protocolVersion: 99, kind: "response", id: "x", payload: {} }),
    ).toBe(false);
  });
});
