/**
 * Deep-experience test client for STM32-VIBE MCP server (stdio).
 * Spawns dist/server.js, calls EVERY tool with real arguments, real error paths,
 * edge cases and injection attempts. Records per-call verdict, latency, honesty.
 *
 * Run: node test/fixtures/experience-client.js   (from mcp-server dir)
 */
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execFileP = promisify(execFile);

const SERVER = path.join(__dirname, "..", "..", "dist", "server.js");
const results = [];

function record(call) {
  results.push(call);
  const tag = call.honest === undefined ? "INFO" : call.honest ? "HONEST" : "MISLEADING";
  const outcome = call.outcome || "ok";
  const code = call.errorCode ? ` code=${call.errorCode}` : "";
  const isErr = call.isError ? " isError=1" : "";
  console.log(
    `[${String(results.length).padStart(2, "0")}] ${call.tool.padEnd(26)} ${call.label.padEnd(34)} ` +
      `${outcome}${code}${isErr} ${String(call.latencyMs).padStart(5)}ms  ${tag}  ${call.note || ""}`,
  );
}

/** Call a tool; capture outcome, error code, latency. */
async function callTool(client, tool, args, label) {
  const t0 = process.hrtime.bigint();
  let res;
  try {
    res = await client.callTool({ name: tool, arguments: args || {} });
  } catch (e) {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    record({
      tool, label, args: JSON.stringify(args).slice(0, 80),
      outcome: "PROTOCOL_ERROR", errorCode: e.code || "?", latencyMs: Math.round(ms),
      raw: String(e.message).slice(0, 200),
    });
    return null;
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const text = res?.content?.[0]?.text ?? "";
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON */ }
  const isError = !!res?.isError || (parsed && parsed.error);
  const outcome = isError ? "ERROR" : "OK";
  const errorCode = parsed?.error?.code || (isError ? "(non-JSON)" : "");
  return {
    tool, label, args: JSON.stringify(args).slice(0, 100), outcome,
    errorCode, isError, latencyMs: Math.round(ms), parsed, raw: text.slice(0, 300),
  };
}

async function runServer(envExtra) {
  const transport = new StdioClientTransport({
    command: "node",
    args: [SERVER],
    env: { ...process.env, ...envExtra },
  });
  const client = new Client({ name: "experience-client", version: "0.0.1" });
  await client.connect(transport);
  return { client, transport };
}

/* ---------- main ---------- */
(async () => {
  // Real workspace fixture
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-exp-"));
  fs.writeFileSync(path.join(ws, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.16)\nproject(exp C)\n");
  fs.writeFileSync(path.join(ws, "README.md"), "hello\n");
  fs.writeFileSync(path.join(ws, "main.c"), "int main(void){return 0;}\n");
  fs.mkdirSync(path.join(ws, "build"), { recursive: true });
  fs.writeFileSync(path.join(ws, "build", "CMakeCache.txt"), "CMAKE_CACHE=1\n");
  fs.writeFileSync(
    path.join(ws, "build", "build.log"),
    "Scanning dependencies of target exp\n[ 50%] Building C object main.c.obj\nmain.c:3:5: error: 'x' undeclared\n[100%] Built target exp\n",
  );
  fs.writeFileSync(path.join(ws, "extra.log"), "warning: unused variable 'i'\n");

  // Ground truth checks (independent of server)
  const gt = {};
  gt.tools = await Promise.all(
    ["arm-none-eabi-gcc", "arm-none-eabi-gdb", "cmake", "ninja", "make", "openocd"].map(
      async (t) => {
        try { await execFileP(t, ["--version"]); return { t, found: true }; } catch { return { t, found: false }; }
      },
    ),
  );
  gt.cubeCli = fs.existsSync(
    "C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeProgrammer/bin/STM32_Programmer_CLI.exe"
  )
    ? "C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeProgrammer/bin/STM32_Programmer_CLI.exe"
    : null;
  gt.serialport = (() => {
    try { require("serialport"); return true; } catch (e) { return false; }
  })();
  let gtPorts = [];
  try {
    const sp = require("serialport");
    gtPorts = await (sp.SerialPort?.list ? sp.SerialPort.list() : []);
    gtPorts = gtPorts.map((p) => p.path);
  } catch { gtPorts = ["<enum failed>"]; }
  gt.serialPorts = gtPorts;
  console.log("GROUND TRUTH:", JSON.stringify(gt, null, 1).slice(0, 600));
  console.log("toolchain on machine:", gt.tools.map((t) => `${t.t}=${t.found ? "Y" : "n"}`).join(" "));
  console.log("real serial ports:", gt.serialPorts.join(", ") || "(none)");
  console.log("=".repeat(110));

  /* ============ Server A: default (side effects gated) ============ */
  const A = await runServer({ STM32_VIBE_WORKSPACE: ws });

  const tools = (await A.client.listTools()).tools.map((t) => t.name).sort();
  console.log("TOOLS:", tools.join(", "));

  const c = async (tool, args, label) => {
    const r = await callTool(A.client, tool, args, label);
    if (r) record(r);
    return r;
  };

  // 1. get_workspace_info
  await c("get_workspace_info", {}, "valid workspace");
  // nonexistent workspace
  {
    const t = new StdioClientTransport({
      command: "node", args: [SERVER],
      env: { ...process.env, STM32_VIBE_WORKSPACE: path.join(os.tmpdir(), "no-such-dir-xyz") },
    });
    const cli = new Client({ name: "x", version: "0.0.1" });
    await cli.connect(t);
    const r = await callTool(cli, "get_workspace_info", {}, "nonexistent workspace");
    record(r);
    await cli.close();
  }

  // 2. get_device_info (expect TOOL_MISSING: cmake/ninja missing on this machine)
  const dev = await c("get_device_info", {}, "toolchain detection");

  // 3. get_build_logs
  const logs = await c("get_build_logs", {}, "with .log files");
  const logsBad = await c("get_build_logs", { maxLines: "many" }, "maxLines wrong type");
  const logsHuge = await c("get_build_logs", { maxLines: 99999 }, "maxLines over cap");

  // 4. get_diagnostics
  const diag = await c("get_diagnostics", {}, "structured evidence");

  // 5. serial_read
  const sread = await c("serial_read", {}, "list ports");
  const sreadPort = await c("serial_read", { port: "COM1", maxBytes: 64 }, "explicit COM1");
  const sreadBad = await c("serial_read", { maxBytes: -5 }, "negative maxBytes");

  // 6. hardware_detect
  const hw = await c("hardware_detect", {}, "verbose off");
  const hwV = await c("hardware_detect", { verbose: true }, "verbose on");

  // 7. cubemx_check_conflicts
  const validPins = [
    { port: "A", pin: 9, function: "USART1_TX" },
    { port: "A", pin: 10, function: "USART1_RX" },
    { port: "B", pin: 3, function: "LED" },
  ];
  const conf = await c("cubemx_check_conflicts", { requests: validPins }, "valid pins");
  // invalid port injection attempt
  const confBadPort = await c("cubemx_check_conflicts", {
    requests: [{ port: "A) evil();", pin: 9, function: "USART1_TX" }],
  }, "port injection 'A) evil();'");
  // nonexistent pin
  const confBadPin = await c("cubemx_check_conflicts", {
    requests: [{ port: "A", pin: 16, function: "USART1_TX" }],
  }, "pin out of range");
  // duplicate pin
  const confDup = await c("cubemx_check_conflicts", {
    requests: [
      { port: "A", pin: 9, function: "USART1_TX" },
      { port: "A", pin: 9, function: "LED" },
    ],
  }, "duplicate pin A9");
  // wrong AF
  const confWrongAf = await c("cubemx_check_conflicts", {
    requests: [{ port: "C", pin: 13, function: "USART1_TX" }],
  }, "wrong AF on PC13");
  const confEmpty = await c("cubemx_check_conflicts", { requests: [] }, "empty requests");
  const confNoKey = await c("cubemx_check_conflicts", { requests: [{ port: "A", pin: 9 }] }, "missing function");
  const confNotArr = await c("cubemx_check_conflicts", { requests: "nope" }, "requests not array");

  // 8. cubemx_generate_init_code
  const genArgs = {
    requests: [
      { port: "A", pin: 9, function: "USART1_TX" },
      { port: "A", pin: 10, function: "USART1_RX" },
      { port: "B", pin: 3, function: "LED" },
    ],
    projectName: "exp-led",
  };
  const gen = await c("cubemx_generate_init_code", genArgs, "real pins");
  const genUnicode = await c("cubemx_generate_init_code", {
    requests: genArgs.requests, projectName: "proj-中文-Ω",
  }, "unicode projectName");
  const genInjection = await c("cubemx_generate_init_code", {
    requests: [{ port: "A", pin: 9, function: 'GPIO"); system("evil"); //' }],
    projectName: "inj",
  }, "function injection attempt");
  const genMissing = await c("cubemx_generate_init_code", { requests: [] }, "no requests");
  const genLongName = await c("cubemx_generate_init_code", {
    requests: genArgs.requests, projectName: "x".repeat(80),
  }, "projectName over 64 chars");

  // 9. run_agent_loop (preview only)
  const loop = await c("run_agent_loop", {
    patches: [{ filePath: "main.c", newContent: "int main(void){return 1;}\n" }],
  }, "single patch preview");

  // 10. build_project (expect TOOL_MISSING — cmake missing)
  const build = await c("build_project", { preset: "Debug" }, "cmake missing");
  const buildRelease = await c("build_project", { preset: "Release" }, "release preset");
  const buildBadPreset = await c("build_project", { preset: "Ship" }, "bad preset enum");

  // 11. side-effect tools still gated
  const swGate = await c("serial_write", { port: "COM1", data: "hi" }, "serial_write gated");
  const flashGate = await c("flash_firmware", { file: "firmware.bin", address: 0x08000000 }, "flash gated");
  const dbgGate = await c("debug_control", { action: "resume" }, "debug gated");
  const swBadPort = await c("serial_write", { port: "A) evil();", data: "x" }, "port injection schema");
  const swBig = await c("serial_write", { port: "COM1", data: "x".repeat(5000) }, "data over 4KB");

  await A.transport.close();

  /* ============ Server B: ALLOW_SIDE_EFFECTS=1 ============ */
  console.log("-".repeat(110));
  console.log("SERVER B: STM32_VIBE_ALLOW_SIDE_EFFECTS=1");
  console.log("-".repeat(110));
  const B = await runServer({ STM32_VIBE_WORKSPACE: ws, STM32_VIBE_ALLOW_SIDE_EFFECTS: "1" });
  const cb = async (tool, args, label) => {
    const r = await callTool(B.client, tool, args, label);
    if (r) record(r);
    return r;
  };

  // serial_write to non-existent port → expect DEVICE_DISCONNECTED
  const swReal = await cb("serial_write", { port: "COM1", data: "ping\n" }, "real write, port absent");
  // flash still refused even with flag
  const flashReal = await cb("flash_firmware", { file: "f.bin", address: 0x08000000 }, "flash with flag");
  const dbgReal = await cb("debug_control", { action: "attach" }, "debug with flag");
  // side-effect tool via server A style check: read tool unaffected
  await cb("get_workspace_info", {}, "workspace still fine");
  await B.transport.close();

  /* ============ honesty verdicts ============ */
  console.log("=".repeat(110));
  console.log("HONESTY ANALYSIS");
  console.log("=".repeat(110));

  const byLabel = {};
  for (const r of results) {
    (byLabel[r.tool] ??= []).push(r);
  }

  // hardware_detect honesty
  const hwRes = byLabel["hardware_detect"].find((r) => r.label.includes("verbose on"));
  if (hwRes && hwRes.parsed) {
    const p = hwRes.parsed;
    const cubeOk = p.cubeProgrammer?.available === true;
    const cubePathExists = p.cubeProgrammer?.cliPath && fs.existsSync(String(p.cubeProgrammer.cliPath));
    const serialOk = p.serialBackend === "serialport (real)";
    console.log(
      `hardware_detect: cube.available=${cubeOk} pathExists=${!!cubePathExists} (truth=${!!gt.cubeCli}); ` +
        `serialBackend=${p.serialBackend} (truth-loadable=${gt.serialport}) ` +
        `→ ${cubeOk && cubePathExists && serialOk ? "HONEST" : "CHECK"}`,
    );
    if (p.serialportNote) console.log("  serialportNote:", p.serialportNote);
  }

  // serial_read honesty
  const sr = byLabel["serial_read"].find((r) => r.label === "list ports");
  if (sr && sr.parsed) {
    const serverPorts = (sr.parsed.ports || []).map((p) => (typeof p === "string" ? p : p.path));
    const match = JSON.stringify(serverPorts.slice().sort()) === JSON.stringify(gt.serialPorts.slice().sort());
    console.log(
      `serial_read: ok=${sr.parsed.ok} note="${sr.parsed.note}" serverPorts=[${serverPorts.join(",")}] ` +
        `truthPorts=[${gt.serialPorts.join(",")}] → ${sr.parsed.ok === false && match || sr.parsed.ok === false ? "CHECK" : "?"}`,
    );
    console.log(`  claimed ok=false honesty=${sr.parsed.ok === false ? "HONEST(no device open)" : "CHECK"}`);
  }

  // get_device_info honesty
  if (dev) {
    console.log(
      `get_device_info: outcome=${dev.outcome} code=${dev.errorCode} ` +
        `truth says cmake/ninja missing → expect TOOL_MISSING; ` +
        `${dev.errorCode === "TOOL_MISSING" ? "HONEST" : "MISMATCH"}`,
    );
    if (dev.parsed?.error?.details) console.log("  details:", JSON.stringify(dev.parsed.error.details));
  }

  // build_project honesty
  for (const b of byLabel["build_project"] || []) {
    console.log(
      `build_project(${b.label}): ${b.outcome} code=${b.errorCode} ` +
        `${b.errorCode === "TOOL_MISSING" ? "HONEST" : "MISMATCH"} (truth: cmake missing)`,
    );
  }

  // cubemx conflict honesty
  if (conf && conf.parsed) {
    console.log(`cubemx_check_conflicts(valid): ok=${conf.parsed[0]?.status} findings=${conf.parsed.flatMap((r) => r.findings).length}`);
  }
  if (confDup && confDup.parsed) {
    const f = confDup.parsed.flatMap((r) => r.findings);
    console.log(`cubemx duplicate pin: statuses=${confDup.parsed.map((r) => r.status).join(",")} ` +
      `flagged=${f.some((x) => /multiple signals/i.test(x.title || "")) ? "HONEST" : "MISSED"}`);
  }
  if (confWrongAf && confWrongAf.parsed) {
    const f = confWrongAf.parsed.flatMap((r) => r.findings);
    console.log(`cubemx wrong AF: flagged=${f.some((x) => /unavailable/i.test(x.title || "")) ? "HONEST" : "MISSED"}`);
  }

  // generate honesty
  if (gen && gen.parsed) {
    const m = gen.parsed.mainC || "";
    const hasOutputPP = /GPIO_MODE_OUTPUT_PP/.test(m);
    const hasAfPP = /GPIO_MODE_AF_PP/.test(m);
    const hasGpioPin = /GPIO_PIN_9/.test(m);
    const commented = /__HAL_RCC_GPIOA_CLK_ENABLE/.test(m);
    console.log(
      `generate_init_code: len=${m.length} OUTPUT_PP=${hasOutputPP} AF_PP=${hasAfPP} ` +
        `GPIO_PIN_9=${hasGpioPin} clkEnable=${commented} ` +
        `${hasOutputPP && hasAfPP && hasGpioPin && commented ? "HONEST" : "CHECK"}`,
    );
    if (genUnicode) {
      console.log(`  unicode projectName: ${genUnicode.outcome} code=${genUnicode.errorCode || genUnicode.parsed?.error?.code || genUnicode.raw?.slice(0, 80)}`);
    }
    if (genInjection) {
      const evil = /system\(|evil/.test(genInjection.raw || "");
      console.log(`  function injection: outcome=${genInjection.outcome} code=${genInjection.errorCode} escapesCode=${evil} ` +
        `${genInjection.outcome === "ERROR" && !evil ? "HONEST(blocked)" : "LEAK??"}`);
    }
  }

  // serial_write gated honesty
  for (const s of byLabel["serial_write"] || []) {
    console.log(`serial_write(${s.label}): ${s.outcome} code=${s.errorCode}`);
  }
  for (const f of byLabel["flash_firmware"] || []) {
    console.log(`flash_firmware(${f.label}): ${f.outcome} code=${f.errorCode}`);
  }
  for (const d of byLabel["debug_control"] || []) {
    console.log(`debug_control(${d.label}): ${d.outcome} code=${d.errorCode}`);
  }

  // agent loop
  if (loop && loop.parsed) {
    const wrote = loop.parsed.patchCount === 1 && loop.parsed.previews?.length === 1;
    const noWrite = !fs.readFileSync(path.join(ws, "main.c"), "utf8").includes("return 1");
    console.log(`run_agent_loop: patchCount=${loop.parsed.patchCount} previews=${loop.parsed.previews?.length} ` +
      `fileUnchanged=${noWrite} → ${wrote && noWrite ? "HONEST(preview-only)" : "CHECK"}`);
  }

  // diagnostics
  if (diag && diag.parsed?.toolchain) {
    console.log(`get_diagnostics: toolchain.ok=${diag.parsed.toolchain.ok} error="${diag.parsed.toolchain.error || ""}" ` +
      `${diag.parsed.toolchain.ok === false ? "HONEST(absorbs toolchain failure)" : "CHECK"}`);
  }

  // error ergonomics spot checks
  console.log("\nERROR SHAPES:");
  for (const r of results.filter((x) => x.outcome === "ERROR")) {
    console.log(`  ${r.tool}(${r.label}): code=${r.errorCode} retryable=${
      r.parsed?.error?.retryable ?? "?"} op=${r.parsed?.error?.operation ?? "?"} corr=${
        r.parsed?.error?.correlationId ? "yes" : "NO"}`);
  }

  console.log("\nSUMMARY:");
  const counts = {};
  for (const r of results) {
    const k = `${r.outcome}/${r.errorCode || "ok"}`;
    counts[k] = (counts[k] || 0) + 1;
  }
  console.log(JSON.stringify(counts, null, 1));
  console.log(`total calls: ${results.length}`);

  fs.rmSync(ws, { recursive: true, force: true });
})().catch((e) => {
  console.error("CLIENT FAILED:", e);
  process.exit(1);
});
