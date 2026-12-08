import { describe, it, expect } from "vitest";
import { createWebviewChannel } from "../../src/webview/rpcChannel";
import { SessionAuthz, RiskLevel } from "../../src/security/authz";
import { RPC_PROTOCOL_VERSION } from "../../src/core/rpc";

/** 假 webview：只暴露通道用到的 postMessage。 */
function fakeWebview() {
  const posted: unknown[] = [];
  const webview = {
    postMessage: (env: unknown) => posted.push(env),
  };
  return { webview, posted };
}

function request(method: string, id = "1", payload?: unknown) {
  return { protocolVersion: RPC_PROTOCOL_VERSION, kind: "request" as const, id, method, payload };
}

describe("webview channel — RPC 路径授权（审查 P0-3）", () => {
  it("默认会话：L0 方法通过授权并分派（响应回传）", async () => {
    const { webview, posted } = fakeWebview();
    const session = new SessionAuthz();
    const ch = createWebviewChannel(webview as never, {
      authorize: (op) => session.check(op),
    });
    ch.webview.register("core.demoInfo", () => ({ ok: true }));
    const handled = await ch.routeInbound(request("core.demoInfo", "id-1"));
    expect(handled).toBe(true);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "response", id: "id-1", payload: { ok: true } });
  });

  it("未授权方法（默认会话无 L2）被拒绝：不分派、不回响应信封", async () => {
    const { webview, posted } = fakeWebview();
    const session = new SessionAuthz();
    let dispatched = false;
    const ch = createWebviewChannel(webview as never, {
      authorize: (op) => session.check(op),
    });
    ch.webview.register("file.applyPatch", () => {
      dispatched = true;
      return {};
    });
    const handled = await ch.routeInbound(
      request("file.applyPatch", "id-2", { filePath: "x.c", newContent: "y" }),
    );
    expect(handled).toBe(false);
    expect(dispatched).toBe(false);
    expect(posted).toHaveLength(0); // 静默拒绝（信息不泄漏给 webview）
  });

  it("未注册操作 fail-closed 拒绝（不在 authz 注册表）", async () => {
    const { webview, posted } = fakeWebview();
    const session = new SessionAuthz();
    const ch = createWebviewChannel(webview as never, {
      authorize: (op) => session.check(op),
    });
    let dispatched = false;
    ch.webview.register("evil.rmRf", () => {
      dispatched = true;
      return {};
    });
    const handled = await ch.routeInbound(request("evil.rmRf", "id-3"));
    expect(handled).toBe(false);
    expect(dispatched).toBe(false);
    expect(posted).toHaveLength(0);
  });

  it("会话授予 L2 后方法分派（模拟用户已确认）", async () => {
    const { webview, posted } = fakeWebview();
    const session = new SessionAuthz();
    const ch = createWebviewChannel(webview as never, {
      authorize: (op) => session.check(op),
    });
    ch.webview.register("file.applyPatch", () => ({ ok: true }));
    session.grant(RiskLevel.FILE_WRITE);
    const handled = await ch.routeInbound(request("file.applyPatch", "id-4"));
    expect(handled).toBe(true);
    expect(posted[0]).toMatchObject({ kind: "response", payload: { ok: true } });
  });

  it("授权钩子收到 method 与 payload（diff 确认可用的前提）", async () => {
    const { webview } = fakeWebview();
    const session = new SessionAuthz();
    const seen: Array<{ op: string; payload: unknown }> = [];
    const ch = createWebviewChannel(webview as never, {
      authorize: (op, payload) => {
        seen.push({ op, payload });
        session.check(op);
      },
    });
    ch.webview.register("core.demoInfo", () => ({}));
    await ch.routeInbound(request("core.demoInfo", "id-5", { hello: 1 }));
    expect(seen).toEqual([{ op: "core.demoInfo", payload: { hello: 1 } }]);
  });

  it("未提供 authorize 时仅协议校验（纯结构模式，向后兼容）", async () => {
    const { webview, posted } = fakeWebview();
    const ch = createWebviewChannel(webview as never);
    ch.webview.register("core.demoInfo", () => ({ ok: true }));
    const handled = await ch.routeInbound(request("core.demoInfo", "id-6"));
    expect(handled).toBe(true);
    expect(posted[0]).toMatchObject({ kind: "response", payload: { ok: true } });
  });

  it("异步授权钩子（确认对话框风格）被等待后再分派", async () => {
    const { webview, posted } = fakeWebview();
    const session = new SessionAuthz();
    const ch = createWebviewChannel(webview as never, {
      authorize: async (op) => {
        await new Promise((r) => setTimeout(r, 5));
        session.check(op);
      },
    });
    ch.webview.register("core.demoInfo", () => ({ ok: true }));
    const handled = await ch.routeInbound(request("core.demoInfo", "id-7"));
    expect(handled).toBe(true);
    expect(posted[0]).toMatchObject({ payload: { ok: true } });
  });
});
