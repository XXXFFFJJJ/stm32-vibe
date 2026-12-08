/**
 * STM32-VIBE 扩展入口（任务 01：插件底座与 RPC）。
 * 职责：注册 Activity Bar 视图、装配 Webview 通道、注册演示服务方法。
 * 领域服务（真正的构建/串口/烧录）从 M1 起逐模块挂到 webview/endpoint 上。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { createWebviewChannel, WebviewChannel } from "./webview/rpcChannel";
import { RPC_PROTOCOL_VERSION } from "./core/rpc";
import { vibeError } from "./core/errors";
import { VscodeConfig } from "./config/vscodeConfig";
import { SessionAuthz, RiskLevel } from "./security/authz";
import { evaluateToolchain } from "./toolchain/detector";
import { generateProjectToDisk } from "./project/generator";
import { MockSerialBackend, SerialBackend } from "./hardware/serialBackend";
import { FlashController, FlashDriver, createDiskImageVerifier } from "./hardware/flashController";
import { createCubeProgrammerDriver, detectCubeProgrammer } from "./hardware/cubeProgrammerDriver";
import { SerialportBackend } from "./hardware/serialportBackend";
import { Logger, LogChannel } from "./core/logger";
import {
  buildDiagnosticPack,
  previewDiagnosticPack,
  packToJson,
} from "./diagnostics/diagnosticPack";
import { previewPatch, applyPatch, rollbackPatch } from "./security/patch";
import { checkConflictsRules, generateInitCode, F103C8T6_PINS, DEFAULT_CLOCK_TREE } from "./cubemx";
import {
  generateHeader,
  generateSource,
  driverStats,
  validateRegister,
  validateRegisterEnhanced,
  isCleanRegister,
  PeripheralRegisters,
} from "./datasheet";
import { parseHardFaultContext } from "./debug/hardfault";
import { TraceCollector } from "./rtos/collector";
import { runAgentLoop } from "./agent/loop";
import { PatchOperation, renderUnifiedDiff } from "./security/patch";
import { newCorrelationId } from "./core/correlation";

const VIEW_ID = "stm32Vibe.workbench";

let EXTENSION_URI: vscode.Uri;

let channel: WebviewChannel | undefined;
const sessionAuthz = new SessionAuthz();
/** 串口 RX 桥的取消注册（activate 装配；deactivate 停桥）。 */
let stopRxData: (() => void) | undefined;

/** RTOS 事件采集单例（审计：doResolve 重建曾导致侧栏/面板数据割裂；一次激活仅一份）。 */
const traceCollector = new TraceCollector();

/**
 * 通道门级写操作（审查 P0-3）：在分派前完成授权——
 * sessionAuthz.check 未通过 → 用户确认副作用 → 授予级别 → 才允许分派。
 */
const GATED_WRITES = new Map<string, { level: RiskLevel; ttlMs: number }>([
  ["file.applyPatch", { level: RiskLevel.FILE_WRITE, ttlMs: 60_000 }],
  ["file.rollbackPatch", { level: RiskLevel.FILE_WRITE, ttlMs: 60_000 }],
  ["agent.run", { level: RiskLevel.FILE_WRITE, ttlMs: 300_000 }],
  ["serial.open", { level: RiskLevel.SERIAL_WRITE, ttlMs: 300_000 }],
]);

/** 无对话框即授权的操作（既有产品语义：创建新目录拒绝覆盖 / 已确认端口的写入）。 */
const SILENT_GRANTS = new Map<string, { level: RiskLevel; ttlMs: number }>([
  ["project.create", { level: RiskLevel.FILE_WRITE, ttlMs: 60_000 }],
  ["serial.write", { level: RiskLevel.SERIAL_WRITE, ttlMs: 60_000 }],
]);

/** Webview 通道授权门：每个请求在分派前经 sessionAuthz.check 判定（审查 P0-3）。 */
export async function authorizeWebviewOperation(
  operation: string,
  payload?: unknown,
): Promise<void> {
  try {
    sessionAuthz.check(operation); // 未注册/级别不足 → PERMISSION_DENIED
    return;
  } catch (e) {
    const denied = e as { code?: string };
    if (denied?.code !== "PERMISSION_DENIED") throw e;
    const gated = GATED_WRITES.get(operation);
    if (gated) {
      if (!(await confirmWriteOperation(operation, payload))) {
        throw e; // 用户拒绝 → 未授权（静默拒绝，不回错误信封）
      }
      sessionAuthz.grant(gated.level, gated.ttlMs);
      return;
    }
    const silent = SILENT_GRANTS.get(operation);
    if (silent) {
      sessionAuthz.grant(silent.level, silent.ttlMs);
      return;
    }
    throw e; // L2+ 且无确认路径 → 拒绝（fail-closed）
  }
}

/** 门级确认内容（L2+ 副作用先展示再授权；补丁展示真实 diff）。 */
async function confirmWriteOperation(
  operation: string,
  payload?: unknown,
): Promise<boolean> {
  switch (operation) {
    case "file.applyPatch": {
      const p = payload as { filePath?: string; newContent?: string } | undefined;
      const folder = vscode.workspace.workspaceFolders?.[0];
      let diff = "(diff unavailable)";
      if (p?.filePath && typeof p.newContent === "string" && folder) {
        try {
          const preview = await previewPatch(folder.uri.fsPath, {
            filePath: p.filePath,
            newContent: p.newContent,
          });
          diff = renderUnifiedDiff(preview.oldContent, preview.newContent);
        } catch {
          diff = `(preview failed for ${p.filePath})`;
        }
      }
      const pick = await vscode.window.showInformationMessage(
        `Apply patch to ${p?.filePath ?? "?"}?\n\n${diff}`,
        "Apply",
      );
      return pick === "Apply";
    }
    case "file.rollbackPatch": {
      const backupPath = (payload as { backupPath?: string } | undefined)?.backupPath;
      const pick = await vscode.window.showInformationMessage(
        `Restore original content from backup ${backupPath ?? "?"}?`,
        "Restore",
      );
      return pick === "Restore";
    }
    case "agent.run": {
      const patches = (payload as { patches?: { filePath: string }[] } | undefined)?.patches ?? [];
      const names = patches.map((x) => x.filePath).join(", ");
      const pick = await vscode.window.showInformationMessage(
        `Agent will apply ${patches.length} patch(es) to: ${names || "(none)"}. Continue?`,
        "Continue",
      );
      return pick === "Continue";
    }
    case "serial.open": {
      const port = (payload as { port?: string } | undefined)?.port;
      const pick = await vscode.window.showInformationMessage(
        `Open serial port ${port}?（后续可发送数据）`,
        "Open",
      );
      return pick === "Open";
    }
    default:
      return false;
  }
}

/**
 * 串口 RX → webview 事件桥（审计：此前 onData 未接线，webview 只能手动 Read Buffer）。
 * 聚合节流：按 serialFlushIntervalMs（每次武装时读取当前配置——settings 改动无需重载）
 * 批量 flush 环形缓冲并以 hex 事件推给 webview；返回取消注册函数。
 */
export function startRxBridge(
  getChannel: () => WebviewChannel | undefined,
  backend: SerialBackend,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emit = () => {
    const ch = getChannel();
    if (!ch) return;
    const buf = backend.readBuffered(64 * 1024);
    if (buf.length > 0) ch.host.event("serial.data", buf.toString("hex"));
  };
  return backend.onData(() => {
    if (timer) return; // 已武装：窗口内继续涌入的数据在 flush 时一并导出
    const intervalMs = Math.max(1, VscodeConfig.read().serialFlushIntervalMs);
    timer = setTimeout(() => {
      timer = undefined;
      emit();
    }, intervalMs);
  });
}

// 硬件服务（M1 骨架：serial 为 Mock；flash 驱动为桩，OpenOCD 真实驱动
// 在 M1 硬件验证通过后接入——在此之前 flash.status 只报告状态，不暴露编程入口）
// 串口后端惰性单例：配置（serialBufferLines 等）在首次使用时读取——
// 模块加载期读取会让"改设置需重载窗口"（审计 #5：settings 改动不生效）
let serialBackend: SerialBackend | undefined;

/** 获取串口后端单例（首次调用时按当前配置构造；失败回退 Mock）。 */
function getSerialBackend(): SerialBackend {
  if (!serialBackend) {
    serialBackend = createRealSerial() ?? new MockSerialBackend(undefined, true, VscodeConfig.read().serialBufferLines);
  }
  return serialBackend;
}

function createRealSerial(): SerialBackend | null {
  try {
    const candidate = new SerialportBackend(VscodeConfig.read().serialBufferLines);
    // 审计 #2：加载延迟到 listPorts——预触发，ABI 失败在 diag 标注（UI 可区分 mock）
    void candidate.listPorts().then(
      () => diag('serial backend: serialport real'),
      (e) => diag('serialport load failed (Electron ABI?): ' + (e instanceof Error ? e.message : String(e))),
    );
    return candidate;
  } catch (e) {
    diag('serialport unavailable: ' + (e instanceof Error ? e.message : String(e)) + '; using Mock');
    return null;
  }
}
const flashDriver: FlashDriver = createCubeProgrammerDriver();
const flashController = new FlashController(flashDriver, {
  summary: "",
  confirm: async () => false, // 桩期间：任何 flash 调用都走取消（真实确认流 M1 接 UI）
}, createDiskImageVerifier(
  (p) => path.resolve(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(), p),
  vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
));

// 可观测性：6 个 OutputChannel（Serial/Build/Flash/MCP/Debug/Audit——总计划 §8.2；审查 #4 修正注释）
function createChannelSink(context: vscode.ExtensionContext): Record<LogChannel, vscode.OutputChannel> {
  const names: Record<LogChannel, string> = {
    Serial: "STM32-VIBE Serial",
    Build: "STM32-VIBE Build",
    Flash: "STM32-VIBE Flash",
    MCP: "STM32-VIBE MCP",
    Debug: "STM32-VIBE Debug",
    Audit: "STM32-VIBE Audit",
  };
  const channels: Partial<Record<LogChannel, vscode.OutputChannel>> = {};
  (Object.keys(names) as LogChannel[]).forEach((ch) => {
    channels[ch] = vscode.window.createOutputChannel(names[ch]);
    context.subscriptions.push(channels[ch]!);
  });
  return channels as Record<LogChannel, vscode.OutputChannel>;
}

let channels: Record<LogChannel, vscode.OutputChannel> | undefined;
let logger: Logger | undefined;
/** activate 捕获的 context（供 diag 文件写入）。 */
let capturedContext: vscode.ExtensionContext | undefined;
let workbenchOpened = false; // 每次激活仅自动开一次面板（审计报告 #2）

/** 获取已装配的 Logger（activate 中创建；失败时回退内建无 sink）。 */
function getLogger(): Logger {
  if (!logger) {
    logger = new Logger({ write: () => {} });
  }
  return logger;
}

/** 诊断通道：OutputChannel + 全局存储文件双写（文件直读排障用）。
 * diag.log 轮换上限（审计：此前无限增长）：超限时保留尾部一半后截断。 */
const DIAG_LOG_MAX_BYTES = 512 * 1024;

/** 诊断通道：OutputChannel + 全局存储文件双写（文件直读排障用）。 */
let diagChannel: vscode.OutputChannel | undefined;
function diag(msg: string, context?: vscode.ExtensionContext): void {
  const stamp = `${new Date().toISOString()} ${msg}`;
  try {
    if (!diagChannel) {
      diagChannel = vscode.window.createOutputChannel("STM32-VIBE Diagnostics");
    }
    diagChannel.appendLine(stamp);
  } catch {
    /* 诊断不可用时静默 */
  }
  try {
    if (context?.globalStorageUri) {
      const p = context.globalStorageUri.fsPath;
      fs.mkdirSync(p, { recursive: true });
      const logPath = `${p}/diag.log`;
      // 轮换：超上限时读尾部一半重写（保留最近历史，不静默丢全部）
      try {
        const st = fs.statSync(logPath);
        if (st.size > DIAG_LOG_MAX_BYTES) {
          const tail = fs.readFileSync(logPath).subarray(Math.floor(st.size / 2));
          fs.writeFileSync(logPath, tail);
        }
      } catch {
        /* stat/read 失败（如并发首次写入）时跳过轮换，直接追加 */
      }
      fs.appendFileSync(logPath, stamp + "\n");
    }
  } catch {
    /* 文件不可用时静默 */
  }
}

export function activate(context: vscode.ExtensionContext): void {
  capturedContext = context;
  diag("activate() entered", context);
  try {
    EXTENSION_URI = context.extensionUri;
    channels = createChannelSink(context);
  logger = new Logger({
    write: (entry) => {
      channels?.[entry.channel]?.appendLine(
        `${entry.timestamp} [${entry.channel}/${entry.level}] ${entry.message}` +
          (entry.data !== undefined ? ` ${JSON.stringify(entry.data)}` : ""),
      );
    },
  });
  const provider = new WorkbenchViewProvider();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );
  diag("provider registered for view " + VIEW_ID, capturedContext);

  // 串口 RX → webview 实时数据流（审计：此前 onData 未接线，webview 只能手动 Read Buffer）
  stopRxData = startRxBridge(() => channel, getSerialBackend());
  context.subscriptions.push({ dispose: () => stopRxData?.() });

  // 工作台面板（可靠入口：WebviewPanel，规避 WebviewView 加载竞态）
  context.subscriptions.push(
    vscode.commands.registerCommand("stm32-vibe.workbench.open", async () => {
      try {
        await openWorkbenchPanel();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        diag(`workbench.open failed: ${msg}`, capturedContext);
        vscode.window.showErrorMessage(`STM32-VIBE: open workbench failed: ${msg}`);
      }
    }),
  );

  // 演示命令：读当前生效配置（真实配置 UI 在后续模块）
  context.subscriptions.push(
    vscode.commands.registerCommand("stm32-vibe.config.show", async () => {
      const settings = VscodeConfig.read();
      await vscode.window.showInformationMessage(
        `STM32-VIBE config: toolchainTimeoutMs=${settings.toolchainTimeoutMs}, ` +
          `parallelism=${settings.buildParallelism}, buffer=${settings.serialBufferLines}`,
      );
    }),
  );

  // 工程创建命令（L2：写文件；目标目录已存在时拒绝，防用户代码被覆盖）
  context.subscriptions.push(
    vscode.commands.registerCommand("stm32-vibe.project.create", async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        await vscode.window.showErrorMessage("STM32-VIBE: open a workspace folder first");
        return;
      }
      const name = await vscode.window.showInputBox({
        prompt: "Project name",
        validateInput: (v) => (/^[A-Za-z0-9_-]+$/.test(v) ? undefined : "alphanumeric, '-', '_' only"),
      });
      if (!name) return;
      const items: Array<vscode.QuickPickItem & { framework: "hal" | "ll" }> = [
        { label: "HAL", description: "CubeMX / CubeF1 固件包提供库源码", framework: "hal" },
        { label: "LL", description: "bare-metal 寄存器直写", framework: "ll" },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: "Framework",
      });
      if (!picked) return;
      const fw = picked.framework;
      const outDirAbs = path.join(folder.uri.fsPath, name);
      if (fs.existsSync(outDirAbs)) {
        await vscode.window.showErrorMessage(
          `STM32-VIBE: '${name}' already exists at ${outDirAbs}; refusing to overwrite existing project`,
        );
        return;
      }
      try {
        const result = await generateProjectToDisk(folder.uri.fsPath, {
          projectName: name,
          chip: "STM32F103C8T6",
          framework: fw,
          outDir: name,
        });
        await vscode.window.showInformationMessage(
          `STM32-VIBE: project '${name}' created at ${outDirAbs} (${result.files.length} files)`,
        );
      } catch (e) {
        await vscode.window.showErrorMessage(
          `STM32-VIBE project create failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }),
  );

  // 工具链命令：异步检测（activate 不等待）；Problems 集成由 task 侧按需挂接
  context.subscriptions.push(
    vscode.commands.registerCommand("stm32-vibe.toolchain.check", async () => {
      const started = Date.now();
      const log = getLogger();
      try {
        const report = await evaluateToolchain();
        log.audit(
          "toolchain.check",
          "{}",
          "ok",
          Date.now() - started,
          report.correlationId,
        );
        const summary = report.tools
          .map((t) => `${t.tool}@${t.version ?? "?"}`)
          .join(", ");
        await vscode.window.showInformationMessage(
          `STM32-VIBE toolchain OK: ${summary}` +
            (report.missingOptional.length
              ? ` (optional missing: ${report.missingOptional.join(", ")})`
              : ""),
        );
      } catch (e) {
        log.audit(
          "toolchain.check",
          "{}",
          "error",
          Date.now() - started,
        );
        const msg = e instanceof Error ? e.message : String(e);
        log.error("Build", `toolchain check failed: ${msg}`);
        await vscode.window.showErrorMessage(`STM32-VIBE toolchain check failed: ${msg}`);
      }
    }),
  );

  // 诊断包导出：先预览 → 用户确认 → 写工作区内文件（L2 写文件）
  context.subscriptions.push(
    vscode.commands.registerCommand("stm32-vibe.diagnostics.export", async () => {
      const log = getLogger();
      const pack = buildDiagnosticPack({
        pluginVersion: "0.1.0",
        platform: process.platform,
        toolchains: [],
        ports: [],
        logs: log.recentLogs(30),
        errors: [],
        audit: log.recentAudits(20),
        generatedAt: new Date().toISOString(),
      });
      const preview = previewDiagnosticPack(pack);
      const ok = await vscode.window.showInformationMessage(
        preview,
        "Export diagnostic pack…",
      );
      if (ok !== "Export diagnostic pack…") return;
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        await vscode.window.showErrorMessage("STM32-VIBE: open a workspace folder first");
        return;
      }
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(folder.uri, "stm32-vibe-diagnostics.json"),
        filters: { JSON: ["json"] },
      });
      if (!target) return;
      await vscode.workspace.fs.writeFile(
        target,
        Buffer.from(packToJson(pack), "utf8"),
      );
      log.audit("diagnostics.export", `{to: ${target.fsPath}}`, "ok");
      await vscode.window.showInformationMessage(
        `STM32-VIBE: diagnostic pack exported to ${target.fsPath}`,
      );
    }),
  );
  diag("activate fully completed; all commands registered", capturedContext);

  // 自动打开工作台面板（WebviewView 握手竞态规避；每次扩展激活仅一次——审计报告 #2）
  if (!workbenchOpened) {
    workbenchOpened = true;
    setTimeout(() => {
      try {
        void openWorkbenchPanel();
        diag("auto-open workbench panel triggered", capturedContext);
      } catch (e) {
        diag(`auto-open failed: ${e instanceof Error ? e.message : String(e)}`, capturedContext);
      }
    }, 300);
  }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    diag(`activate() FAILED: ${msg}\n${e instanceof Error ? e.stack : ""}`);
    vscode.window.showErrorMessage(`STM32-VIBE: activate failed: ${msg}`);
    throw e;
  }
}

export async function deactivate(): Promise<void> {
  // 审计：deactivate 此前只 dispose 通道——串口一直开着，宿主退出时端口未关闭
  stopRxData?.();
  try {
    await getSerialBackend().close();
  } catch (e) {
    diag(`deactivate serial close failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  channel?.dispose();
  channel = undefined;
}

/** Webview 视图提供者：创建/复用面板并装配 RPC 通道。 */
class WorkbenchViewProvider implements vscode.WebviewViewProvider {
  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext<unknown>,
  ): void | Thenable<void> {
    // 防御：任何解析异常都写入 OutputChannel 并上抛为结构化错误，
    // 避免 VS Code 静默显示 "no data provider" 而无从排查。
    try {
      // 审计报告 #4：图标点击只渲染欢迎视图（面板由激活时自动打开或命令打开，
      // 避免重复叠开第二个面板）
      this.doResolve(
        webviewView.webview,
        "resolveWebviewView",
        (d) => webviewView.onDidDispose(d),
      );
      diag("resolveWebviewView completed; html written", capturedContext);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      diag(`resolveWebviewView FAILED: ${msg}`, capturedContext);
      getLogger().error("MCP", `resolveWebviewView failed: ${msg}`);
      vscode.window.showErrorMessage(`STM32-VIBE: view resolve failed: ${msg}`);
      throw e;
    }
  }

  private doResolve(
    webview: vscode.Webview,
    label: string,
    onDispose?: (dispose: () => void) => void,
  ): void {
    diag(`${label} entered`, capturedContext);
    // 审查 P0-3：通道装配授权门——每个请求分派前经 sessionAuthz.check 判定；
    // L2+ 在门内确认副作用后授予级别（不再留空对象 "fail-open"）。
    const ch = createWebviewChannel(webview, {
      authorize: (operation, payload) => authorizeWebviewOperation(operation, payload),
    });
    channel = ch;

    webview.options = {
      enableScripts: true,
      enableForms: false,
      enableCommandUris: false,
      localResourceRoots: [
        vscode.Uri.joinPath(EXTENSION_URI, "media"),
        vscode.Uri.joinPath(EXTENSION_URI, "webview-ui", "dist"),
      ],
    };

    ch.webview.register("core.demoInfo", () => ({
      extensionVersion: "0.1.0",
      rpcProtocolVersion: RPC_PROTOCOL_VERSION,
      workspace: vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [],
      timestamp: new Date().toISOString(),
    }));

    // 工程创建（L2：写文件；webview 面板调用，需确认）
    ch.webview.register("project.create", async (payload) => {
      const p = payload as { projectName: string; framework: "hal" | "ll" };
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "extension.context");
      // 一次点击即建（仅创建新目录、拒绝覆盖既有——无覆写风险；授权由通道门完成）
      const outDirAbs = path.join(folder.uri.fsPath, p.projectName);
      if (fs.existsSync(outDirAbs)) {
        return { ok: false, error: `'${p.projectName}' already exists; refusing to overwrite` };
      }
      const result = await generateProjectToDisk(folder.uri.fsPath, {
        projectName: p.projectName,
        chip: "STM32F103C8T6",
        framework: p.framework,
        outDir: p.projectName,
      });
      // 建完即打开（资源探索器可见——即时反馈）
      void vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(outDirAbs));
      return {
        ok: true,
        outDir: p.projectName,
        workspaceRoot: folder.uri.fsPath,
        files: result.files.map((f) => f.relativePath),
      };
    });

    ch.webview.register("serial.list", async () => {
      return { ports: await getSerialBackend().listPorts() };
    });

    // 串口打开 + 发送（审计 #11：此前无 RPC 注册——后端能力未接线）
    // 打开确认与授权在通道门完成（审查 P0-3）；此处仅执行
    ch.webview.register("serial.open", async (payload) => {
      const port = (payload as { port: string }).port;
      try {
        await getSerialBackend().openPort(port, 115200);
        return { ok: true, port };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, error: msg };
      } finally {
        sessionAuthz.revoke(RiskLevel.SERIAL_WRITE);
      }
    });

    // 串口关闭（审计：此前 serial.close 未注册——端口只能靠重开/退出清理）
    ch.webview.register("serial.close", async () => {
      try {
        await getSerialBackend().close();
        return { ok: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, error: msg };
      }
    });

    ch.webview.register("serial.write", async (payload) => {
      const p = payload as { data: string };
      const w = getSerialBackend() as unknown as { write: (d: Buffer) => Promise<void> };
      if (typeof w.write !== "function") {
        return { ok: false, error: "serial port not open (open it first via serial.open)" };
      }
      try {
        await w.write(Buffer.from(p.data, "utf8"));
        return { ok: true, bytesWritten: Buffer.byteLength(p.data, "utf8") };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      } finally {
        sessionAuthz.revoke(RiskLevel.SERIAL_WRITE);
      }
    });

    ch.webview.register("serial.read", async () => {
      const data = getSerialBackend().readBuffered(4096);
      return { bytes: data.length, hex: data.toString("hex") };
    });

    // 构建 RPC（真实 cmake --build；诚实错误——此前扩展侧无构建链路，审计 #10）
    ch.webview.register("build.run", async (payload) => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "build.run");
      const preset = (payload as { preset?: string })?.preset ?? "Debug";
      const { execFile } = await import("node:child_process");
      const out = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        let stdout = "";
        let stderr = "";
        const child = execFile(
          "cmake", ["--build", "--preset", preset],
          { cwd: folder.uri.fsPath, windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 },
          (err, out, errOut) => {
            if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
              resolve({ code: 127, stdout: "", stderr: "cmake not found on PATH" });
              return;
            }
            stdout = String(out);
            stderr = String(errOut);
            resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, stdout, stderr });
          },
        );
        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (d) => (stdout += d));
        child.stderr?.on("data", (d) => (stderr += d));
      });
      return {
        ok: out.code === 0,
        preset,
        exitCode: out.code,
        outputTail: out.stdout.slice(-3000) + out.stderr.slice(-1500),
      };
    });

    ch.webview.register("flash.status", async () => {
      const cli = (flashDriver as unknown as { cliPath: string | null }).cliPath;
      const backend = getSerialBackend() instanceof MockSerialBackend ? "mock" : "serialport";
      // 诚实状态（审计报告 #3）：驱动未探测/未确认/烧录中分级，不统一报 ready
      return {
        cliDetected: cli !== null,
        busy: flashController.busy,
        confirmed: false, // 真实确认流待 M1 硬件验证
        state: cli === null
          ? "driver-not-detected"
          : "detected-unverified",
        cubeProgrammerCli: cli ?? "not detected",
        serialBackend: backend,
      };
    });

    // 文件修改安全闭环（模块 13，L2）：预览 → 确认 → 备份 → 原子写 → 可回滚
    ch.webview.register("file.previewPatch", async (payload) => {
      const p = payload as { filePath: string; newContent: string };
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "extension.context");
      return await previewPatch(folder.uri.fsPath, { filePath: p.filePath, newContent: p.newContent });
    });

    ch.webview.register("file.applyPatch", async (payload) => {
      const p = payload as { filePath: string; newContent: string; expectedOldSha256?: string };
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "extension.context");
      // 确认与授权已在通道门完成（含真实 diff，审查 P0-3）；此处只做安全写盘。
      // webview 预览后回传 expectedOldSha256（可选）则校验磁盘内容未被外部修改。
      const preview = await previewPatch(folder.uri.fsPath, { filePath: p.filePath, newContent: p.newContent });
      try {
        // 唯一 correlation 身份：apply 生成的备份名即回滚键（审查 P0-2）
        const result = await applyPatch(
          folder.uri.fsPath,
          { filePath: p.filePath, newContent: p.newContent },
          newCorrelationId("web"),
          p.expectedOldSha256 ?? preview.oldSha256,
        );
        return result;
      } finally {
        sessionAuthz.revoke(RiskLevel.FILE_WRITE);
      }
    });

    ch.webview.register("file.rollbackPatch", async (payload) => {
      const backupPath = (payload as { backupPath: string }).backupPath;
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "extension.context");
      // 回滚亦为写操作：确认与授权在通道门完成；correlation 从备份文件名解析，
      // 与 applyPatch 的备份命名是同一身份（审查 P0-2），无需（也不应）另传 id。
      try {
        return await rollbackPatch(folder.uri.fsPath, backupPath);
      } finally {
        sessionAuthz.revoke(RiskLevel.FILE_WRITE);
      }
    });

    ch.webview.register("diagnostics.pack", async () => {
      const pack = buildDiagnosticPack({
        pluginVersion: "0.1.0",
        platform: process.platform,
        toolchains: [],
        ports: [],
        logs: logger!.recentLogs(30),
        errors: [],
        audit: logger!.recentAudits(20),
        generatedAt: new Date().toISOString(),
      });
      return previewDiagnosticPack(pack);
    });

    ch.webview.register("toolchain.check", async () => {
      try {
        const report = await evaluateToolchain();
        return {
          ok: true,
          tools: report.tools.map((t) => ({
            tool: t.tool,
            version: t.version,
          })),
          missingOptional: report.missingOptional,
        };
      } catch (e) {
        // vibeError 是普通对象（非 Error 实例）——提取结构化字段而非 String()
        const msg =
          e && typeof e === "object" && "message" in e
            ? String((e as { message: unknown }).message)
            : e instanceof Error
              ? e.message
              : String(e);
        // tools 字段必须存在（webview data.tools.map 防御——QA 崩溃根因）
        return { ok: false, error: msg, tools: [], missingOptional: [] };
      }
    });

    // CubeProgrammer 探测（用户机器真实可用）
    ch.webview.register("hardware.cubeprog", async () => {
      const cli = await detectCubeProgrammer();
      return {
        available: cli !== null,
        cliPath: cli ?? null,
        serialBackend: getSerialBackend() instanceof MockSerialBackend ? "mock (serialport unavailable)" : "serialport (real)",
      };
    });

    // Mini-CubeMX（模块 05）：引脚冲突检查 + 代码生成
    ch.webview.register("cubemx.checkConflicts", async (payload) => {
      const reqs = (payload as { requests: { port: string; pin: number; function: string }[] }).requests;
      return checkConflictsRules(reqs, F103C8T6_PINS, DEFAULT_CLOCK_TREE);
    });

    ch.webview.register("cubemx.generate", async (payload) => {
      const p = payload as { requests: { port: string; pin: number; function: string }[]; projectName: string };
      return generateInitCode(p.requests, DEFAULT_CLOCK_TREE, p.projectName);
    });

    // 数据手册驱动生成（模块 08；增强校验：重叠/重复/越界拒绝生成——计划 #4）
    ch.webview.register("datasheet.genHeader", async (payload) => {
      const regs = payload as PeripheralRegisters[];
      const problems: string[] = [];
      for (const p of regs) for (const r of p.registers) {
        validateRegister(r);
        if (!isCleanRegister(r)) {
          problems.push(`${r.name}: ${validateRegisterEnhanced(r).filter((f) => f.severity === "error").map((f) => f.code).join(",")}`);
        }
      }
      if (problems.length > 0) return { ok: false, problems };
      return { ok: true, header: generateHeader(regs), stats: driverStats(regs) };
    });

    ch.webview.register("datasheet.genSource", async (payload) => {
      const regs = payload as PeripheralRegisters[];
      const problems: string[] = [];
      for (const p of regs) for (const r of p.registers) {
        validateRegister(r);
        if (!isCleanRegister(r)) {
          problems.push(`${r.name}: ${validateRegisterEnhanced(r).filter((f) => f.severity === "error").map((f) => f.code).join(",")}`);
        }
      }
      if (problems.length > 0) return { ok: false, problems };
      return { ok: true, source: generateSource(regs), stats: driverStats(regs) };
    });

    // HardFault 解析（模块 06）
    ch.webview.register("debug.hardfault", async (payload) => {
      const p = payload as { excReturn: number; frame: number[] };
      return parseHardFaultContext(p.excReturn, p.frame);
    });

    // RTOS 追踪（模块 07）
    // RTOS 采集器为 activate 单例（审计：此前每次 doResolve 重建，
    // 侧栏/面板数据割裂）
    ch.webview.register("rtos.pushEvent", async (payload) => {
      const p = payload as { eventType: string; taskId: number; timestamp: number; data?: number[] };
      traceCollector.push({
        eventType: p.eventType as any,
        taskId: p.taskId,
        timestamp: p.timestamp,
        data: p.data ? new Uint8Array(p.data) : undefined,
      });
      return { ok: true, count: traceCollector.eventCount };
    });

    ch.webview.register("rtos.stats", async () => {
      return { tasks: traceCollector.taskStats(), timeline: traceCollector.timeline(50) };
    });

    // Agent 闭环（模块 16）：门级确认（L2）+ 每个补丁的真实 diff 确认（循环内）
    ch.webview.register("agent.run", async (payload) => {
      const patches = (payload as { patches: PatchOperation[] }).patches;
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw vibeError("INVALID_ARGUMENT", "no workspace folder open", "extension.context");
      try {
        return await runAgentLoop(folder.uri.fsPath, patches, {
          confirm: async (previewText) => {
            const pick = await vscode.window.showInformationMessage(previewText, "Apply");
            return pick === "Apply";
          },
        });
      } finally {
        sessionAuthz.revoke(RiskLevel.FILE_WRITE);
      }
    });

    const html = renderHtml(webview, EXTENSION_URI);
    webview.html = html;
    diag(`${label}: html set (${html.length} chars)`, capturedContext);

    webview.onDidReceiveMessage((msg) => {
      Promise.resolve(ch.routeInbound(msg)).then((ok) => {
        if (!ok) {
          // 诊断：记录未识别消息（authz 拒绝或未注册）——Output 频道可查
          const m = msg as { method?: string; kind?: string };
          diag(
            `unrecognized webview message: kind=${m?.kind ?? "?"} method=${m?.method ?? "(none)"}`,
            capturedContext,
          );
          void vscode.window.showWarningMessage(
            `STM32-VIBE: unrecognized webview message (${m?.method ?? m?.kind ?? "unknown"})`,
          );
        }
      });
    });

    if (onDispose) onDispose(() => {
      ch.dispose();
      if (channel === ch) channel = undefined;
    });
  }
}

/**
 * WebviewPanel 工作台（可靠入口：命令创建，规避 WebviewView 加载竞态）。
 * 面板生命周期由调用方（命令）持有。
 */
export async function openWorkbenchPanel(): Promise<void> {
  const panel = vscode.window.createWebviewPanel(
    "stm32Vibe.workbenchPanel",
    "STM32-VIBE Workbench",
    vscode.ViewColumn.Two,
    {
      enableScripts: true,
      enableForms: false,
      enableCommandUris: false,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(EXTENSION_URI, "media"),
        vscode.Uri.joinPath(EXTENSION_URI, "webview-ui", "dist"),
      ],
    },
  );
  const provider = new WorkbenchViewProvider();
  (provider as unknown as {
    doResolve: (w: vscode.Webview, l: string, d?: (x: () => void) => void) => void;
  })["doResolve"](panel.webview, "workbenchPanel", (d) => panel.onDidDispose(d));
}

/** 生成严格 CSP 的 webview HTML；静态脚本为本地打包的 bundle。 */
function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = getNonce();
  const scriptUri = webview
    .asWebviewUri(
      vscode.Uri.joinPath(
        extensionUri,
        "webview-ui",
        "dist",
        "bundle.js",
      ),
    )
    .toString();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src ${webview.cspSource}">
<title>STM32-VIBE Workbench</title>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function getNonce(): string {
  // 审计：Math.random 非密码学安全——CSP nonce 必须用 crypto.randomBytes
  return randomBytes(32).toString("base64url");
}
