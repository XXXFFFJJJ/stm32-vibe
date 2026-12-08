/**
 * 冒烟测试：以桩 vscode 加载 dist/extension.js，调用 activate，
 * resolve 模拟 WebviewView，驱动通道收发全部注册的 RPC 方法，
 * 断言每个方法都返回响应信封（防"面板调用静默失败"）。
 * 运行：node test/fixtures/smoke-activate.js（需在仓库根目录执行）
 */
const Module = require("module");
const path = require("path");
const assert = require("assert");

const stubPath = path.join(__dirname, "vscode-stub.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "vscode") return stubPath;
  return origResolve.call(this, request, ...args);
};

const { activate } = require("../../dist/extension.js");

const fs = require("fs");
const os = require("os");
// previewPatch（审查 #2 修复后）要求工作区根真实存在（realpath 契约）——建临时目录
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-smoke-ws-"));
const fakeContext = {
  extensionUri: { fsPath: "D:/fake/ext" },
  globalStorageUri: { fsPath: wsDir },
  subscriptions: [],
};
// vscode-stub 的 workspaceFolders 需指向同一真实目录
process.env.VIBE_SMOKE_WS = wsDir;
activate(fakeContext);

const { __handlers } = require(stubPath);
const entry = __handlers.webviewProviders.get("stm32Vibe.workbench");
assert.ok(entry, "view provider not registered");
assert.ok(entry.opts.webviewOptions.retainContextWhenHidden, "retainContextWhenHidden missing");

let posted = [];
let receiveCb = null;
const webview = {
  options: null,
  html: null,
  postMessage: (env) => posted.push(env),
  asWebviewUri: (u) => ({ toString: () => `webview://${u.fsPath}` }),
  onDidReceiveMessage: (cb) => { receiveCb = cb; },
  onDidDispose: (cb) => {},
};
const view = { webview, onDidDispose: (cb) => {} };

entry.provider.resolveWebviewView(view, { cancellation: null }, null);

assert.ok(webview.options.enableScripts, "webview options not set");
assert.ok(webview.html.includes("Content-Security-Policy"), "CSP missing from html");
assert.ok(webview.html.includes("nonce="), "nonce missing");
assert.ok(webview.html.includes("bundle.js"), "bundle script missing");
assert.equal(typeof receiveCb, "function", "onDidReceiveMessage handler not wired");

// Webview 应调用的全部方法面（App.tsx + 面板）
// READ 级：必须返回响应（无论成功或结构化错误）
const READ_METHODS = [
  "core.demoInfo",
  "toolchain.check",
  "serial.list",
  "serial.read",
  "flash.status",
  "build.run",
  "serial.open",
  "file.previewPatch",
  "diagnostics.pack",
  "cubemx.checkConflicts",
  "cubemx.generate",
  "datasheet.genHeader",
  "datasheet.genSource",
  "debug.hardfault",
  "rtos.pushEvent",
  "rtos.stats",
];
// WRITE 级（L2+）：会话未授权 → 授权门拒绝（无响应信封，安全行为）
const WRITE_METHODS = [
  "project.create",
  "file.applyPatch",
  "file.rollbackPatch",
  "agent.run",
];

// 载荷（READ 方法用安全形状）
const payloads = {
  "cubemx.checkConflicts": { requests: [] },
  "cubemx.generate": { requests: [], projectName: "smoke" },
  "datasheet.genHeader": [],
  "datasheet.genSource": [],
  "debug.hardfault": { excReturn: 0xFFFFFFFD, frame: [0, 0, 0, 0, 0, 0, 0x08001234, 0x01000000] },
  "rtos.pushEvent": { eventType: "tick", taskId: 0, timestamp: 1 },
  "file.previewPatch": { filePath: "x.c", newContent: "int x;\n" },
  "serial.open": { port: "COM3" },
  "build.run": { preset: "Debug" },
};

let seq = 0;
const responses = [];
const drive = (method, payload) =>
  new Promise((resolve) => {
    const id = `web-${++seq}`;
    const prev = posted.length;
    receiveCb({ protocolVersion: 1, kind: "request", id, method, payload });
    let tries = 0;
    const check = () => {
      tries++;
      const env = posted.slice(prev).find((e) => e.id === id && e.kind === "response");
      if (env) {
        responses.push({ method, ok: !env.err, err: env.err });
        resolve();
      } else if (tries > 1600) {
        responses.push({ method, ok: false, err: "no response (timeout)" });
        resolve();
      } else {
        setTimeout(check, 5);
      }
    };
    setTimeout(check, 5);
  });

(async () => {
  // READ 方法：必须返回响应信封（成功或结构化错误均可）
  const readResponses = [];
  for (const m of READ_METHODS) {
    await drive(m, payloads[m]);
    readResponses.push(...responses.splice(0, responses.length));
  }
  const readFailed = readResponses.filter((r) => !r.ok && r.err);
  const readNoResponse = READ_METHODS.filter(
    (m) => !readResponses.some((r) => r.method === m),
  );
  console.log(`READ methods responded: ${readResponses.length}/${READ_METHODS.length}`);

  // WRITE 方法（webview 通道已去除方法级门——确认对话框即授权）：直达 handler
  const writeSilenced = [];
  for (const m of WRITE_METHODS) {
    posted = [];
    receiveCb({ protocolVersion: 1, kind: "request", id: `web-w-${++seq}`, method: m, payload: payloads[m] ?? {} });
    await new Promise((r) => setTimeout(r, 150));
    if (posted.length === 0) writeSilenced.push(m);
  }
  console.log(`WRITE methods gated (no response): ${writeSilenced.length}/${WRITE_METHODS.length}`);

  if (readNoResponse.length) {
    console.error("READ methods with NO response:", readNoResponse.join(", "));
    process.exit(1);
  }
  if (readFailed.length) {
    console.error("READ methods erroring unexpectedly:", readFailed.map((f) => `${f.method}: ${JSON.stringify(f.err)}`).join("; "));
    process.exit(1);
  }
  // 新行为：WRITE 方法应到达 handler（响应信封为 cancelled——stub 环境无真实确认 UI）
  const writeSilencedNow = [];
  for (const m of WRITE_METHODS) {
    posted = [];
    receiveCb({ protocolVersion: 1, kind: "request", id: `web-w-${++seq}`, method: m, payload: payloads[m] ?? {} });
    await new Promise((r) => setTimeout(r, 150));
    if (posted.length === 0) writeSilencedNow.push(m);
  }
  console.log(`WRITE methods reached handler (responded): ${WRITE_METHODS.length - writeSilencedNow.length}/${WRITE_METHODS.length}`);
  if (writeSilencedNow.length) {
    console.error("WRITE methods still blocked:", writeSilencedNow.join(", "));
    process.exit(1);
  }
  console.log("SMOKE OK: activate + CSP + channel + method surface + authz gating");
})();
