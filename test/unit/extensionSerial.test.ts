/**
 * 串口审计修复的端到端证明（任务：gate 可达 / serial.close / RX 事件总线 / 陈旧端口恢复）。
 * vscode 与 serialport 均以桩替换（vi.mock），extension.ts 经真实模块加载。
 */
import { describe, it, expect, vi } from "vitest";
import { RiskLevel } from "../../src/security/authz";

// ---------- 桩状态（vi.hoisted：工厂在模块加载前执行） ----------
const st = vi.hoisted(() => ({
  confirmResult: "Open" as string | undefined,
  dialogs: [] as string[],
  posted: [] as unknown[],
  messageListeners: [] as Array<(m: unknown) => void>,
  panels: [] as Array<{ webview: Record<string, unknown> }>,
}));

// ---------- vscode 桩 ----------
vi.mock("vscode", () => {
  const uri = (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}`, scheme: "file" });
  return {
    version: "1.90.0",
    Uri: {
      file: uri,
      joinPath: (b: { fsPath: string }, ...s: string[]) => uri([b.fsPath, ...s].join("/")),
    },
    ViewColumn: { Two: 2 },
    window: {
      registerWebviewViewProvider: () => ({ dispose: () => {} }),
      showInformationMessage: (text: string) => {
        st.dialogs.push(text);
        return st.confirmResult;
      },
      showWarningMessage: () => {},
      showErrorMessage: () => {},
      createOutputChannel: () => ({
        appendLine: () => {},
        show: () => {},
        hide: () => {},
        dispose: () => {},
      }),
      createWebviewPanel: (_id: string, _title: string) => {
        const webview = {
          options: null,
          html: null as string | null,
          cspSource: "webview://stm32vibe",
          postMessage: (env: unknown) => st.posted.push(env),
          asWebviewUri: (u: { fsPath: string }) => ({ toString: () => "webview://" + u.fsPath }),
          onDidReceiveMessage: (cb: (m: unknown) => void) => st.messageListeners.push(cb),
        };
        const panel = { webview, onDidDispose: () => {} };
        st.panels.push(panel);
        return panel;
      },
    },
    commands: { registerCommand: () => ({ dispose: () => {} }) },
    workspace: {
      get workspaceFolders() {
        return [{ uri: { fsPath: "D:/fake/workspace", toString: () => "file:///D:/fake/workspace" } }];
      },
      getConfiguration: () => ({
        get: (name: string) =>
          name === "serialFlushIntervalMs" ? 16 : name === "serialBufferLines" ? 50_000 : undefined,
        update: async () => {},
      }),
    },
  };
});

// ---------- serialport 桩 ----------
vi.mock("serialport", () => {
  class FakeSerialPort {
    static list = async () => [{ path: "COM3", manufacturer: "FakeBoard" }];
    isOpen = false;
    listeners: Record<string, (d: Buffer) => void> = {};
    constructor(public opts: Record<string, unknown>) {}
    open(cb: (err?: unknown) => void) {
      this.isOpen = true;
      cb();
    }
    write(_d: Buffer, cb: (err?: unknown) => void) {
      cb();
    }
    close(cb: () => void) {
      this.isOpen = false;
      cb();
    }
    on(ev: string, cb: (d: Buffer) => void) {
      this.listeners[ev] = cb;
    }
  }
  return { SerialPort: FakeSerialPort };
});

import { activate, authorizeWebviewOperation, openWorkbenchPanel, startRxBridge } from "../../src/extension";
import * as os from "node:os";
import * as path from "node:path";

const fakeContext = {
  extensionUri: { fsPath: "D:/fake/ext", toString: () => "file:///D:/fake/ext", scheme: "file" },
  subscriptions: [] as Array<{ dispose: () => void }>,
  globalStorageUri: { fsPath: path.join(os.tmpdir(), "vibe-ext-test") },
};
activate(fakeContext as never);
import { SerialportBackend } from "../../src/hardware/serialportBackend";
import { RPC_PROTOCOL_VERSION } from "../../src/core/rpc";

const requestEnv = (method: string, id: string, payload?: unknown) => ({
  protocolVersion: RPC_PROTOCOL_VERSION,
  kind: "request" as const,
  id,
  method,
  payload,
});

describe("serial.open 授权门可达性（审计 T1）", () => {
  it("registry 级别提升：serial.open 为 L3（不再静默 READ 通过）", async () => {
    const { getRiskLevel } = await import("../../src/security/authz");
    expect(getRiskLevel("serial.open")).toBe(RiskLevel.SERIAL_WRITE);
    expect(getRiskLevel("serial.close")).toBe(RiskLevel.READ);
  });

  it("用户拒绝 serial.open → PERMISSION_DENIED（fail-closed）", async () => {
    st.confirmResult = undefined;
    st.dialogs.length = 0;
    await expect(
      authorizeWebviewOperation("serial.open", { port: "COM5" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(st.dialogs).toHaveLength(1); // 确认对话框确实到达（门可达）
    expect(st.dialogs[0]).toContain("COM5");
  });

  it("用户确认 serial.open → 对话框展示端口并完成授权（不再静默通过）", async () => {
    st.confirmResult = "Open";
    st.dialogs.length = 0;
    await authorizeWebviewOperation("serial.open", { port: "COM3" });
    expect(st.dialogs).toHaveLength(1);
    expect(st.dialogs[0]).toContain("Open serial port COM3");
    // 授予后同级别操作不再询问（证明 grant 生效——此前 READ 级别永不询问）
    st.dialogs.length = 0;
    await authorizeWebviewOperation("serial.open", { port: "COM4" });
    expect(st.dialogs).toHaveLength(0);
  });
});

describe("serial.close RPC（审计：从未注册）", () => {
  it("已注册：webview 请求 serial.close 得到 {ok:true} 响应信封", async () => {
    st.dialogs.length = 0;
    st.posted.length = 0;
    await openWorkbenchPanel();
    expect(st.messageListeners.length).toBeGreaterThan(0);
    const cb = st.messageListeners[st.messageListeners.length - 1]!;
    const postedAtStart = st.posted.length;
    cb(requestEnv("serial.close", "close-1"));
    await new Promise((r) => setTimeout(r, 30));
    const responses = st.posted
      .slice(postedAtStart)
      .filter((e) => (e as { kind?: string }).kind === "response");
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      kind: "response",
      id: "close-1",
      payload: { ok: true },
    });
    expect(st.dialogs).toHaveLength(0); // READ 级别：无需确认门
  });
});

describe("RX → 事件总线桥（审计：onData 未接线）", () => {
  function fakeRxBridge() {
    const chunks: Buffer[] = [];
    let dataHandler: ((d: Buffer) => void) | undefined;
    const backend = {
      onData: (h: (d: Buffer) => void) => {
        dataHandler = h;
        return () => {
          dataHandler = undefined;
        };
      },
      pushRx: (d: Buffer) => {
        chunks.push(d);
        dataHandler?.(d);
      },
      readBuffered: (_maxBytes: number) => {
        const all = Buffer.concat(chunks.splice(0));
        return all;
      },
    };
    return backend as unknown as {
      onData: (h: (d: Buffer) => void) => () => void;
      pushRx: (d: Buffer) => void;
      readBuffered: (n: number) => Buffer;
    };
  }

  it("数据经 ~16ms 节流聚合后以 serial.data 事件到达总线", async () => {
    const received: Array<{ method: string; payload: string }> = [];
    const backend = fakeRxBridge();
    const stop = startRxBridge(
      () => ({ host: { event: (m: string, p: string) => received.push({ method: m, payload: p }) } } as never),
      backend as never,
    );
    backend.pushRx(Buffer.from("hello"));
    backend.pushRx(Buffer.from("world")); // 窗口内涌入 → 聚合为一次 flush
    await new Promise((r) => setTimeout(r, 60));
    expect(received).toEqual([
      { method: "serial.data", payload: Buffer.concat([Buffer.from("hello"), Buffer.from("world")]).toString("hex") },
    ]);
    stop();
    backend.pushRx(Buffer.from("after-stop"));
    await new Promise((r) => setTimeout(r, 60));
    expect(received).toHaveLength(1); // 取消注册后不再推送
  });

  it("无数据时不产生事件（空 flush 静默）", async () => {
    const received: string[] = [];
    const backend = fakeRxBridge();
    startRxBridge(
      () => ({ host: { event: (m: string) => received.push(m) } } as never),
      backend as never,
    );
    backend.pushRx(Buffer.alloc(0));
    await new Promise((r) => setTimeout(r, 60));
    expect(received).toHaveLength(0);
  });
});

describe("SerialportBackend 陈旧端口恢复（审计）", () => {
  it("isOpen=false 的陈旧对象不阻塞再次 open（此前永远报 already open）", async () => {
    const b = new SerialportBackend();
    (b as unknown as { port: unknown }).port = { isOpen: false }; // 断开后残留的死对象
    await b.openPort("COM3", 115200);
    expect((b as unknown as { port: { isOpen: boolean } }).port.isOpen).toBe(true);
  });

  it("端口 close 事件清空 port 引用 → 允许重开", async () => {
    const b = new SerialportBackend();
    await b.openPort("COM3", 115200);
    const port = (b as unknown as { port: { listeners: Record<string, (d: Buffer) => void> } }).port;
    port.isOpen = false; // 真实 serialport 在 close 事件前将 isOpen 置 false
    port.listeners["close"](Buffer.from("x"));
    expect((b as unknown as { port: unknown }).port).toBe(null);
    await b.openPort("COM3", 115200); // 重开不再报 already open
    expect((b as unknown as { port: { isOpen: boolean } }).port.isOpen).toBe(true);
  });

  it("真打开中再次 open 仍报 already open（不放宽语义）", async () => {
    const b = new SerialportBackend();
    await b.openPort("COM3", 115200);
    await expect(b.openPort("COM4", 115200)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      message: /already open/,
    });
  });
});
