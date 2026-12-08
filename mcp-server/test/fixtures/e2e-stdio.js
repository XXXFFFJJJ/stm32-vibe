/**
 * 真实 stdio E2E：spawn server.js（MCP stdio 传输），
 * 走完整 JSON-RPC 握手：initialize → tools/list → tools/call(get_workspace_info)。
 * 运行：node test/fixtures/e2e-stdio.js
 */
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-e2e-"));
  fs.writeFileSync(path.join(ws, "CMakeLists.txt"), "project(e2e)\n");
  fs.writeFileSync(path.join(ws, "README.md"), "hello\n");

  const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(__dirname, "..", "..", "dist", "server.js")],
  env: { ...process.env, STM32_VIBE_WORKSPACE: ws },
});
  const client = new Client({ name: "e2e-test", version: "0.0.1" });
  await client.connect(transport);

  const ping = await client.ping();
  console.log("ping:", JSON.stringify(ping));

  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name).sort();
  console.log("tools:", JSON.stringify(names));
  const expected = [
    "build_project",
    "cubemx_check_conflicts",
    "cubemx_generate_init_code",
    "debug_control",
    "flash_firmware",
    "get_build_logs",
    "get_diagnostics",
    "get_device_info",
    "get_workspace_info",
    "hardware_detect",
    "run_agent_loop",
    "serial_read",
    "serial_write",
  ].sort();
  const okTools = expected.every((n) => names.includes(n));
  console.log("tool surface complete:", okTools);
  if (!okTools) throw new Error("missing tools: " + names.join(","));

  const res = await client.callTool({ name: "get_workspace_info" });
  const parsed = JSON.parse(res.content[0].text);
  console.log("get_workspace_info → project:", parsed.project?.buildSystem, "| files:", parsed.files?.join(","));
  if (parsed.project?.buildSystem !== "cmake") throw new Error("bad workspace info");

  const denied = await client.callTool({ name: "flash_firmware", arguments: { file: "x.bin", address: 134217728 } });
  const deniedParsed = JSON.parse(denied.content[0].text);
  console.log("flash_firmware gated:", deniedParsed.error?.code);
  if (deniedParsed.error?.code !== "PERMISSION_DENIED") throw new Error("gate failed");

  await client.close();
  fs.rmSync(ws, { recursive: true, force: true });
  console.log("E2E STDIO OK");
})().catch((e) => {
  console.error("E2E FAILED:", e.message);
  process.exit(1);
});
