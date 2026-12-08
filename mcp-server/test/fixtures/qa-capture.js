/** QA 第 1 步：MCP 报文级抓包（真实 JSON-RPC，无 Mock）。 */
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "qa-ws-"));
  fs.writeFileSync(path.join(ws, "CMakeLists.txt"), "project(qa)\n");
  fs.writeFileSync(path.join(ws, "README.md"), "qa\n");

  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/server.js"],
    env: { ...process.env, STM32_VIBE_WORKSPACE: ws },
  });
  const client = new Client({ name: "qa-capture", version: "0" });
  await client.connect(transport);

  console.log("=== STEP 1a: initialize + tools/list（握手报文摘要）===");
  const ping = await client.ping();
  console.log("ping payload:", JSON.stringify(ping));
  const tools = await client.listTools();
  console.log("tools count:", tools.tools.length);

  console.log("\n=== STEP 1b: get_workspace_info（L0 只读）——原始响应报文 ===");
  const t0 = Date.now();
  const r1 = await client.callTool({ name: "get_workspace_info" });
  console.log("RAW RESPONSE:", r1.content[0].text);

  console.log("\n=== STEP 1c: build_project（L1 构建）——原始响应报文 ===");
  const r2 = await client.callTool({ name: "build_project", arguments: { preset: "Debug" } });
  console.log("RAW RESPONSE:", r2.content[0].text.slice(0, 400));

  console.log("\n=== STEP 1d: flash_firmware（L4，无授权门控）——拒绝报文 ===");
  const r3 = await client.callTool({
    name: "flash_firmware",
    arguments: { file: "build/qa.elf", address: 0x08000000 },
  });
  console.log("RAW RESPONSE:", r3.content[0].text);
  const denied = JSON.parse(r3.content[0].text);
  console.log("\nVERDICT:", denied.error && denied.error.code === "PERMISSION_DENIED" ? "PASS（未授权调用被结构化拒绝）" : "FAIL");

  fs.rmSync(ws, { recursive: true, force: true });
  await client.close();
})().catch((e) => { console.error("QA FAILED:", e.message); process.exit(1); });
