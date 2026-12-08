const Module = require("module");
const path = require("path");
const stub = path.join(__dirname, "vscode-stub.js");
const o = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === "vscode") return stub; return o.call(this, r, ...a); };
const { activate } = require("../../dist/extension.js");
const fs = require("fs"); const os = require("os");
const ws = fs.mkdtempSync(path.join(os.tmpdir(), "qa-dbg-"));
process.env.VIBE_SMOKE_WS = ws;
activate({ extensionUri: { fsPath: "D:/fake/ext" }, globalStorageUri: { fsPath: ws }, subscriptions: [] });
const { __handlers } = require(stub);
const entry = __handlers.webviewProviders.get("stm32Vibe.workbench");
let posted = []; let rcb = null;
const webview = { options: null, html: null, postMessage: (e) => posted.push(e), asWebviewUri: (u) => ({ toString: () => "w://" + u }), onDidReceiveMessage: (cb) => { rcb = cb; }, onDidDispose: () => {} };
entry.provider.resolveWebviewView({ webview, onDidDispose: () => {} }, { cancellation: null }, null);
(async () => {
  for (const m of ["build.run", "serial.open"]) {
    posted = [];
    rcb({ protocolVersion: 1, kind: "request", id: "w1", method: m, payload: m === "build.run" ? { preset: "Debug" } : { port: "COM3" } });
    await new Promise((r) => setTimeout(r, 3000));
    console.log(m, "→", posted.length ? ("responded ok=" + posted[0].payload?.ok) : "NO RESPONSE");
  }
  process.exit(0);
})();
