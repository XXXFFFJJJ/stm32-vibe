/**
 * vscode API 桩（仅用于扩展加载冒烟测试，不进入发布包）。
 * 覆盖 extension.ts activate/resolveWebviewView 用到的最小 API 面。
 */
const handlers = {
  commands: new Map(),
  webviewProviders: new Map(),
};

function uri(fsPath) {
  return { fsPath, toString: () => `file://${fsPath}`, scheme: "file" };
}

function makeWebviewStub() {
  return {
    options: null,
    html: null,
    postMessage: () => {},
    asWebviewUri: (u) => ({ toString: () => "webview://" + (u && u.fsPath) }),
    onDidReceiveMessage: (cb) => {},
    cspSource: "webview://stm32vibe",
  };
}

module.exports = {
  version: "1.90.0",
  Uri: {
    file: (p) => uri(p),
    joinPath: (base, ...segs) => uri([base.fsPath, ...segs].join("/")),
  },
  window: {
    registerWebviewViewProvider: (id, provider, opts) => {
      handlers.webviewProviders.set(id, { provider, opts });
    },
    showWarningMessage: () => {},
    showErrorMessage: () => {},
    showInformationMessage: () => {},
    createOutputChannel: (name) => ({
      name,
      appendLine: () => {},
      append: () => {},
      show: () => {},
      hide: () => {},
      dispose: () => {},
    }),
    createWebviewPanel: (id, title) => ({
      id,
      title,
      webview: makeWebviewStub(),
      onDidDispose: (cb) => {},
    }),
  },
  ViewColumn: { Two: 2 },
  commands: {
    registerCommand: (id, fn) => {
      handlers.commands.set(id, fn);
      return { dispose: () => {} };
    },
  },
  workspace: {
    get workspaceFolders() {
      const ws = process.env.VIBE_SMOKE_WS || "D:/fake/workspace";
      return [{ uri: { fsPath: ws, toString: () => `file:///${ws.replace(/\\/g, "/")}` } }];
    },
    getConfiguration: () => ({
      get: (name) => {
        if (name === "openocdConfigPath") return undefined;
        if (name === "toolchainTimeoutMs") return 60_000;
        if (name === "buildParallelism") return 4;
        if (name === "serialBufferLines") return 50_000;
        if (name === "serialFlushIntervalMs") return 16;
        return undefined;
      },
      update: async () => {},
    }),
  },
  Webview: undefined,
  __handlers: handlers,
};
