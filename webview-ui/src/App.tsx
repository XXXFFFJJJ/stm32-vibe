/**
 * STM32-VIBE Workbench 多面板 UI。
 * 标签页：Overview / Toolchain / Project / Serial / Flash / Diagnostics / CubeMX / RTOS / Agent。
 * 每个面板通过 Envelope RPC 调用 host 侧领域服务。
 */
import React, { useEffect, useRef, useState } from "react";

const vscode = window.acquireVsCodeApi();

interface Envelope {
  protocolVersion: number;
  id?: string;
  kind: "request" | "response" | "event";
  method?: string;
  payload?: unknown;
  err?: { code: string; message: string };
}

let seq = 0;

/** 默认超时（毫秒）：审计——此前 rpc 无超时，授权拒绝（host 静默不回包）会让
 * UI 无限 loading。host 侧 L2+ 拒绝不回响应信封，webview 只能以超时收尾。 */
const RPC_DEFAULT_TIMEOUT_MS = 30_000;

function rpcTimeoutError(method: string, timeoutMs: number): Error {
  const e = new Error(
    `Operation '${method}' timed out after ${timeoutMs}ms (PERMISSION_DENIED — host rejected or did not respond)`,
  );
  (e as Error & { code?: string }).code = "PERMISSION_DENIED";
  return e;
}

function rpc<T = unknown>(
  method: string,
  payload?: unknown,
  timeoutMs: number = RPC_DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const id = `web-${++seq}`;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", h);
      reject(rpcTimeoutError(method, timeoutMs));
    }, timeoutMs);
    const h = (ev: MessageEvent) => {
      const env = ev.data as Envelope | undefined;
      if (!env || env.id !== id || env.kind !== "response") return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", h);
      if (env.err) reject(new Error(env.err.message));
      else resolve(env.payload as T);
    };
    window.addEventListener("message", h);
    vscode.postMessage({ protocolVersion: 1, id, kind: "request", method, payload });
  });
}

type Tab = "overview" | "toolchain" | "project" | "serial" | "flash" | "diagnostics" | "cubemx" | "rtos" | "agent";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "toolchain", label: "Toolchain" },
  { id: "project", label: "Project" },
  { id: "serial", label: "Serial" },
  { id: "flash", label: "Flash" },
  { id: "diagnostics", label: "Diagnostics" },
  { id: "cubemx", label: "CubeMX" },
  { id: "rtos", label: "RTOS" },
  { id: "agent", label: "Agent" },
];

const btn = { padding: "4px 10px", cursor: "pointer", background: "var(--vscode-button-background)", color: "var(--vscode-button-foreground)", border: "none", margin: "2px" } as React.CSSProperties;
const btnSec = { ...btn, background: "var(--vscode-button-secondaryBackground)", color: "var(--vscode-button-secondaryForeground)" } as React.CSSProperties;
const mono = { fontFamily: "var(--vscode-editor-font-family)", fontSize: 12 } as React.CSSProperties;

/** 单面板错误隔离（类边界：真实捕获子树渲染错误——崩溃只黑当前面板）。 */
class PB extends React.Component<{ name: string; children: React.ReactNode }, { err: { message: string } | null }> {
  state = { err: null as { message: string } | null };
  static getDerivedStateFromError(error: Error) {
    return { err: { message: String(error.message ?? error) } };
  }
  render() {
    if (this.state.err) {
      return (
        <div style={{ padding: 12, fontFamily: "var(--vscode-font-family)", fontSize: 13, color: "var(--vscode-errorForeground)" }}>
          <div style={{ fontWeight: 700 }}>面板「{this.props.name}」渲染失败（其他面板不受影响）</div>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{this.state.err.message}</pre>
          <div style={{ color: "var(--vscode-foreground)" }}>请把错误文本发给开发者。</div>
        </div>
      );
    }
    return this.props.children as React.ReactElement;
  }
}

export function WorkbenchApp(): React.ReactElement {
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <div style={{ padding: 8, fontFamily: "var(--vscode-font-family)", fontSize: 13, height: "100%", boxSizing: "border-box" }}>
      <div style={{ display: "flex", gap: 2, flexWrap: "wrap", marginBottom: 8 }}>
        {TABS.map((t) => (
          <button key={t.id} style={{ ...btnSec, fontWeight: tab === t.id ? 600 : 400 }} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>
      {tab === "overview" && <PB name="Overview"><Overview /></PB>}
      {tab === "toolchain" && <PB name="Toolchain"><Toolchain /></PB>}
      {tab === "project" && <PB name="Project"><Project /></PB>}
      {tab === "serial" && <PB name="Serial"><Serial /></PB>}
      {tab === "flash" && <PB name="Flash"><Flash /></PB>}
      {tab === "diagnostics" && <PB name="Diagnostics"><Diagnostics /></PB>}
      {tab === "cubemx" && <PB name="CubeMX"><CubeMX /></PB>}
      {tab === "rtos" && <PB name="RTOS"><RTOS /></PB>}
      {tab === "agent" && <PB name="Agent"><AgentPanel /></PB>}
    </div>
  );
}

/* ---------- panels ---------- */

function Overview(): React.ReactElement {
  const [info, setInfo] = useState<{ extensionVersion: string; rpcProtocolVersion: number; workspace: string[]; timestamp: string } | null>(null);
  const [tcResult, setTcResult] = useState<{ ok: boolean; tools?: { tool: string; version?: string }[]; error?: string } | null>(null);
  const [hw, setHw] = useState<{ available: boolean; cliPath: string | null; serialBackend: string } | null>(null);

  const loadInfo = async () => {
    try { setInfo(await rpc("core.demoInfo")); } catch { /* ignore */ }
    try { setHw(await rpc("hardware.cubeprog")); } catch { /* optional */ }
  };
  const checkTc = async () => {
    try { setTcResult(await rpc("toolchain.check")); }
    catch (e) { setTcResult({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
  };

  useEffect(() => { void loadInfo(); void checkTc(); }, []);
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>STM32-VIBE Overview</h3>
      <p style={{ color: "var(--vscode-foreground)" }}>RPC v{info?.rpcProtocolVersion ?? "?"} | Extension {info?.extensionVersion ?? "—"}</p>
      <div style={mono}>Workspace: {info?.workspace.join(", ") ?? "(none)"}</div>
      <div style={{ marginTop: 8 }}>
        <button style={btn} onClick={() => void checkTc()}>Re-check Toolchain</button>
        {tcResult && (
          <div style={{ marginTop: 6, fontSize: 12 }}>
            {tcResult.ok ? (
              <div style={{ color: "var(--vscode-terminalCursor-foreground)" }}>
                {tcResult.tools?.map((t) => `${t.tool}@${t.version ?? "?"}`).join("  ·  ")}
              </div>
            ) : (
              <div style={{ color: "var(--vscode-errorForeground)" }}>{(tcResult as { error?: string }).error}</div>
            )}
          </div>
        )}
      </div>
      {hw && (
        <div style={{ marginTop: 8, padding: 8, background: "var(--vscode-editor-background)", borderRadius: 4, fontSize: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Hardware</div>
          <div>CubeProgrammer: <code>{hw.available ? "detected" : "not found"}</code></div>
          <div>Serial backend: <code>{hw.serialBackend}</code></div>
        </div>
      )}
    </div>
  );
}

function Toolchain(): React.ReactElement {
  const [data, setData] = useState<{ ok: boolean; tools: { tool: string; version?: string }[]; missingOptional: string[] } | null>(null);
  const [hw, setHw] = useState<{ available: boolean; cliPath: string | null; serialBackend: string } | null>(null);
  const [err, setErr] = useState<string>("");
  const check = async () => {
    setErr(""); setData(null); setHw(null);
    try { setData(await rpc("toolchain.check")); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    try { setHw(await rpc("hardware.cubeprog")); } catch { /* optional */ }
  };
  useEffect(() => { void check(); }, []);
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Toolchain &amp; Hardware</h3>
      <button style={btn} onClick={() => void check()}>Re-detect</button>
      {err && <div style={{ color: "var(--vscode-errorForeground)" }}>{err}</div>}
      {data && (
        <table style={{ width: "100%", marginTop: 8, borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr style={{ textAlign: "left", borderBottom: "1px solid var(--vscode-panel-border)" }}><th>Tool</th><th>Version</th></tr></thead>
          <tbody>
            {(data.tools ?? []).map((t) => <tr key={t.tool}><td style={{ padding: "2px 6px" }}>{t.tool}</td><td style={{ padding: "2px 6px" }}>{t.version ?? "—"}</td></tr>)}
          </tbody>
        </table>
      )}
      {data && data.missingOptional.length > 0 && (
        <div style={{ marginTop: 6, fontSize: 12, color: "var(--vscode-foreground)" }}>
          Optional missing: {data.missingOptional.join(", ")}
        </div>
      )}
      {data && (
        <KeilNote tools={(data.tools ?? []).map((t) => t.tool)} />
      )}
      <BuildPanel />
      {hw && (
        <div style={{ marginTop: 10, padding: 8, background: "var(--vscode-editor-background)", borderRadius: 4, fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>Hardware Backends</div>
          <div>CubeProgrammer CLI: <code>{hw.available ? hw.cliPath : "not detected"}</code></div>
          <div>Serial: <code>{hw.serialBackend}</code></div>
        </div>
      )}
    </div>
  );
}

function Project(): React.ReactElement {
  const [status, setStatus] = useState<string>("Type project name and click Create");
  const [name, setName] = useState<string>("blink");
  const [fw, setFw] = useState<string>("ll");
  const [files, setFiles] = useState<string[] | null>(null);
  const [wsRoot, setWsRoot] = useState<string>("");
  const create = async () => {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) { setStatus("Invalid name (alphanumeric, -, _)"); return; }
    setStatus("creating…");
    try {
      const r = (await rpc("project.create", { projectName: name, framework: fw })) as {
        ok: boolean; outDir: string; workspaceRoot: string; files: string[];
      };
      if (r.ok) {
        setFiles(r.files);
        setWsRoot(r.workspaceRoot);
        setStatus(null);
      } else {
        setStatus(`Error: ${r.outDir ?? ""}`);
      }
    } catch (e) { setStatus(`Failed: ${e instanceof Error ? e.message : String(e)}`); }
  };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Create Project</h3>
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6 }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="project name" style={{ flex: 1, padding: "4px 8px", background: "var(--vscode-input-background)", color: "var(--vscode-input-foreground)", border: "1px solid var(--vscode-input-border)", fontSize: 13 }} />
        <select value={fw} onChange={(e) => setFw(e.target.value)} style={{ padding: "4px 8px" }}>
          <option value="ll">LL / bare-metal</option>
          <option value="hal">HAL</option>
        </select>
        <button style={btn} onClick={() => void create()}>Create</button>
      </div>
      {status && <div style={{ marginTop: 8, fontSize: 12, color: "var(--vscode-errorForeground)" }}>{status}</div>}
      {files && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 12, color: "var(--vscode-terminalCursor-foreground)" }}>
            ✓ Project '{name}' created ({files.length} files) in {wsRoot}
          </div>
          <div style={{ fontSize: 11, color: "var(--vscode-descriptionForeground)", marginTop: 4 }}>
          {files.map((f) => <div key={f}>{f}</div>)}
          </div>
        </div>
      )}
    </div>
  );
}

function Serial(): React.ReactElement {
  const [ports, setPorts] = useState<{ path: string; displayName?: string }[]>([]);
  const [hexData, setHexData] = useState<string>("");
  const [backend, setBackend] = useState<string>("");
  const [openPortName, setOpenPortName] = useState<string>("");
  const [sendData, setSendData] = useState<string>("");
  const [sent, setSent] = useState<string>("");
  const list = async () => {
    try {
      const hw = (await rpc("hardware.cubeprog")) as { serialBackend: string };
      setBackend(hw.serialBackend);
      setPorts((await rpc("serial.list")) as { path: string; displayName?: string }[]);
    } catch {}
  };
  const open = async () => {
    if (!openPortName) return;
    try {
      const r = (await rpc("serial.open", { port: openPortName })) as { ok: boolean; error?: string };
      setSent(r.ok ? `Port ${openPortName} 已打开（115200）` : `打开失败: ${r.error ?? ""}`);
    } catch (e) { setSent(String(e)); }
  };
  const write = async () => {
    if (!sendData) return;
    try {
      const r = (await rpc("serial.write", { data: sendData })) as { ok: boolean; bytesWritten?: number; error?: string };
      setSent(r.ok ? `已发送 ${r.bytesWritten} 字节` : `发送失败: ${r.error ?? ""}`);
    } catch (e) { setSent(String(e)); }
  };
  const read = async () => {
    try { const r = (await rpc("serial.read")) as { bytes: number; hex: string }; setHexData(`${r.bytes} bytes: ${r.hex.slice(0, 200)}`); } catch {}
  };
  const close = async () => {
    try {
      const r = (await rpc("serial.close")) as { ok: boolean; error?: string };
      setSent(r.ok ? `端口 ${openPortName} 已关闭` : `关闭失败: ${r.error ?? ""}`);
    } catch (e) { setSent(String(e)); }
  };
  // 实时 RX：host 的串口数据事件（审计：此前无订阅，只能手动 Read Buffer）
  useEffect(() => {
    const h = (ev: MessageEvent) => {
      const env = ev.data as Envelope | undefined;
      if (!env || env.kind !== "event" || env.method !== "serial.data") return;
      const hex = (env.payload as string | undefined) ?? "";
      if (hex) setHexData(`RX ${hex.length / 2} bytes: ${hex.slice(0, 2000)}`);
    };
    window.addEventListener("message", h);
    return () => window.removeEventListener("message", h);
  }, []);
  useEffect(() => { void list(); }, []);
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Serial</h3>
      <div style={{ fontSize: 12, color: "var(--vscode-descriptionForeground)" }}>Backend: <code>{backend || "loading…"}</code></div>
      <button style={btn} onClick={() => void list()}>List Ports</button>
      {ports.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <select value={openPortName} onChange={(e) => setOpenPortName(e.target.value)} style={{ padding: "4px 8px", marginRight: 6 }}>
            <option value="">选择端口…</option>
            {ports.map((p) => <option key={p.path} value={p.path}>{p.displayName ?? p.path}</option>)}
          </select>
          <button style={btnSec} onClick={() => void open()}>Open</button>
        </div>
      )}
      {ports.length === 0 && <div style={{ fontSize: 12, color: "var(--vscode-foreground)", marginTop: 6 }}>No ports found (USB board not connected?)</div>}
      {openPortName && (
        <div style={{ marginTop: 8 }}>
          <textarea value={sendData} onChange={(e) => setSendData(e.target.value)} rows={2} placeholder="发送数据（如 AT commands）" style={{ width: "100%", padding: 4, boxSizing: "border-box", fontFamily: "var(--vscode-editor-font-family)", fontSize: 12 }} />
          <div style={{ marginTop: 4 }}>
            <button style={btnSec} onClick={() => void write()}>Send</button>
            <button style={{ ...btnSec, marginLeft: 6 }} onClick={() => void read()}>Read Buffer</button>
            <button style={{ ...btnSec, marginLeft: 6 }} onClick={() => void close()}>Close</button>
          </div>
        </div>
      )}
      {sent && <div style={{ marginTop: 6, fontSize: 12, color: "var(--vscode-terminalCursor-foreground)" }}>{sent}</div>}
      {hexData && <pre style={{ ...mono, marginTop: 8 }}>{hexData}</pre>}
    </div>
  );
}

function Flash(): React.ReactElement {
  const [status, setStatus] = useState<{ ready: boolean; busy: boolean; note?: string } | null>(null);
  const refresh = async () => { try { setStatus(await rpc("flash.status")); } catch {} };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Flash Controller</h3>
      <button style={btn} onClick={() => void refresh()}>Status</button>
      {status && <pre style={{ ...mono, marginTop: 8 }}>
        ready: {String(status.ready)}
        busy: {String(status.busy)}
        {status.note && `\n${status.note}`}
      </pre>}
    </div>
  );
}

function Diagnostics(): React.ReactElement {
  const [pack, setPack] = useState<string>("");
  const load = async () => { try { setPack((await rpc("diagnostics.pack")) as string); } catch {} };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Diagnostic Pack</h3>
      <button style={btn} onClick={() => void load()}>Build Pack</button>
      {pack && <pre style={{ ...mono, marginTop: 8, maxHeight: 300, overflow: "auto", whiteSpace: "pre-wrap" }}>{pack}</pre>}
    </div>
  );
}

function CubeMX(): React.ReactElement {
  const [result, setResult] = useState<string>("");
  const [requests, setRequests] = useState("A3:USART1_TX");
  const check = async () => {
    const reqs = requests.split(",").map((s) => {
      const [portPin, fn] = s.trim().split(":");
      const [port, pinStr] = portPin.trim().split(/([A-G])(\d+)/);
      const m = portPin.trim().match(/([A-G])(\d+)/);
      if (!m) return { port: "A", pin: 0, function: fn.trim() };
      return { port: m[1]!, pin: parseInt(m[2]!, 10), function: fn.trim() };
    });
    try { setResult(JSON.stringify(await rpc("cubemx.checkConflicts", { requests: reqs }), null, 2)); }
    catch (e) { setResult(String(e)); }
  };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Mini-CubeMX Conflict Check</h3>
      <input value={requests} onChange={(e) => setRequests(e.target.value)} placeholder="A3:USART1_TX, C13:GPIO" style={{ width: "100%", padding: "4px 8px", marginTop: 6, boxSizing: "border-box" }} />
      <button style={{ ...btn, marginTop: 4 }} onClick={() => void check()}>Check</button>
      {result && <pre style={{ ...mono, marginTop: 8, whiteSpace: "pre-wrap" }}>{result}</pre>}
    </div>
  );
}

function RTOS(): React.ReactElement {
  const [stats, setStats] = useState<string>("");
  const collect = async () => {
    try { setStats(JSON.stringify(await rpc("rtos.stats"), null, 2)); } catch {}
  };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>RTOS Trace</h3>
      <button style={btn} onClick={() => void collect()}>Stats</button>
      {stats && <pre style={{ ...mono, marginTop: 8, whiteSpace: "pre-wrap" }}>{stats}</pre>}
    </div>
  );
}

function AgentPanel(): React.ReactElement {
  const [steps, setSteps] = useState<AgentStep[] | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);
  const [patches, setPatches] = useState("main.c:int main(void){return 1;}\n");
  const phaseIcon: Record<string, string> = { done: "✓", failed: "✗", skipped: "–", running: "…", pending: "·" };
  const run = async () => {
    const lines = patches.split("\n").filter((l) => l.trim());
    if (lines.length === 0) return;
    const ps = lines.map((l) => {
      const idx = l.indexOf(":");
      if (idx < 0) return { filePath: l.trim(), newContent: "" };
      return { filePath: l.slice(0, idx), newContent: l.slice(idx + 1) };
    });
    try {
      const r = (await rpc("agent.run", { patches: ps })) as {
        steps: AgentStep[]; ok: boolean;
      };
      setSteps(r.steps);
      setOk(r.ok);
    } catch (e) {
      setSteps([{ name: "run", status: "failed", error: String(e) }]);
    }
  };
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Agent 闭环</h3>
      <div style={{ fontSize: 11, color: "var(--vscode-descriptionForeground)", marginBottom: 4 }}>
        格式：每行一个补丁 <code>文件路径:新内容</code>（冒号前路径，冒号后内容）
      </div>
      <textarea
        value={patches}
        onChange={(e) => setPatches(e.target.value)}
        rows={3}
        style={{ width: "100%", padding: 4, boxSizing: "border-box", fontFamily: "var(--vscode-editor-font-family)", fontSize: 12 }}
      />
      <div style={{ marginTop: 4 }}>
        <button style={btn} onClick={() => void run()} disabled={steps !== null}>Run</button>
        {ok !== null && (
          <span style={{ marginLeft: 8, fontSize: 12, color: ok ? "var(--vscode-terminalCursor-foreground)" : "var(--vscode-errorForeground)" }}>
          {ok ? "闭环完成" : "闭环中断（失败步已标红）"}
        </span>
        )}
      </div>
      {steps && (
        <div style={{ marginTop: 8 }}>
          {steps.map((st, i) => {
            const res = st.result as Record<string, unknown> | undefined;
            const diff = res && "preview" in (res as object) ? (res as { preview?: Record<string, unknown> }) : null;
            return (
              <div key={i} style={{ fontSize: 12, padding: "2px 0" }}>
                  <span style={{ color: st.status === "failed" ? "var(--vscode-errorForeground)" : "var(--vscode-foreground)" }}>
                    {phaseIcon[st.status] ?? "·"} {st.name}
                    {st.status === "done" ? " ✓" : st.status === "skipped" ? "（占位）" : st.status === "failed" ? ` ✗ ${st.error ?? ""}` : ""}
                  </span>
                  {diff && (
                    <div style={{ marginLeft: 16, color: "var(--vscode-descriptionForeground)" }}>
                      +{String((diff.preview as { added?: number })?.added ?? 0)} −{String((diff.preview as { removed?: number })?.removed ?? 0)} 行 Diff
                    </div>
                  )}
                </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Keil 兼容性说明（诚实：生成的 CMake 工程面向 GCC；Keil 用 CubeMX/MDK 流程）。 */
function KeilNote({ tools }: { tools: string[] }): React.ReactElement | null {
  const keil = tools.filter((t) => t === "armcc" || t === "armclang");
  const gcc = tools.some((t) => t === "arm-none-eabi-gcc");
  if (keil.length === 0) return null;
  return (
    <div style={{ marginTop: 8, padding: 8, background: "var(--vscode-editor-background)", borderRadius: 4, fontSize: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Detected Keil compilers</div>
      <div>{keil.join(", ")} {keil.map((t) => t === "armcc" ? "(AC5)" : "(AC6)").join(" ")}</div>
      {!gcc && (
        <div style={{ marginTop: 4, color: "var(--vscode-foreground)" }}>
          Note: STM32-VIBE 生成的 CMake 工程面向 GCC（arm-none-eabi-gcc）。
          Keil 编译器用于 CubeMX/MDK 工作流（.uvprojx 工程）。
          编译本插件生成的工程需 GCC 工具链；Keil 用户可用 CubeMX 导出 MDK 工程。
        </div>
      )}
    </div>
  );
}


/** 构建执行（cmake --build；真实输出尾部——审计 #10 补扩展侧构建链路）。 */
function BuildPanel(): React.ReactElement {
  const [out, setOut] = useState<{ ok: boolean; preset: string; outputTail: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setOut(null);
    try {
      const r = (await rpc("build.run", { preset: "Debug" }, 330_000)) as {
        ok: boolean; preset: string; outputTail: string;
      };
      setOut(r);
    } catch (e) {
      setOut({ ok: false, preset: "Debug", outputTail: String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ marginTop: 10 }}>
      <button style={btn} onClick={() => void run()} disabled={busy}>
        {busy ? "Building…" : "Build Project (cmake --build)"}
      </button>
      {out && (
        <pre style={{ ...mono, marginTop: 6, maxHeight: 200, overflow: "auto", whiteSpace: "pre-wrap", color: out.ok ? "var(--vscode-terminalCursor-foreground)" : "var(--vscode-errorForeground)" }}>
{out.outputTail.slice(-1500)}
        </pre>
      )}
    </div>
  );
}