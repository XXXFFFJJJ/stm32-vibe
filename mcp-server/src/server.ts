/**
 * STM32-VIBE MCP Server 入口（stdio 传输，ADR-0001）。
 *
 * 用法：
 *   STM32_VIBE_WORKSPACE=/path/to/project node dist/server.js
 *   STM32_VIBE_ALLOW_SIDE_EFFECTS=1  # 显式授权副作用工具（每次启动 = 一次决策）
 *
 * 外部 AI 客户端（Claude Code / Cursor / OpenCode）把本进程注册为 MCP server：
 *   Claude Code: .mcp.json → { "mcpServers": { "stm32-vibe": { "command": "node",
 *                "args": ["/path/to/stm32-vibe/mcp-server/dist/server.js"],
 *                "env": { "STM32_VIBE_WORKSPACE": "/path/to/project" } } } }
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerTools, ToolContext } from "./tools/registry";

async function main(): Promise<void> {
  const workspace = process.env.STM32_VIBE_WORKSPACE ?? process.cwd();
  const allowSideEffects = process.env.STM32_VIBE_ALLOW_SIDE_EFFECTS === "1";

  const server = new McpServer({ name: "stm32-vibe", version: "0.1.0" });
  const ctx: ToolContext = { workspace, allowSideEffects };
  registerTools(server, ctx);

  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));

  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  process.stderr.write(`stm32-vibe mcp-server fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
