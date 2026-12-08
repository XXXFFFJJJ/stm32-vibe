# MCP 工具契约（模块 14，ADR-0001/0002）

MCP Server 是独立 Node 进程（stdio 传输），直接加载共享领域内核（extension `src/` 的零框架模块），
与 VS Code UI 共享同一套服务与授权判定（见 `docs/ARCHITECTURE/overview.md`）。

## 启动

```bash
STM32_VIBE_WORKSPACE=/path/to/project node mcp-server/dist/server.js
```

客户端注册示例（Claude Code `.mcp.json`）：

```json
{
  "mcpServers": {
    "stm32-vibe": {
      "command": "node",
      "args": ["/path/to/stm32-vibe/mcp-server/dist/server.js"],
      "env": { "STM32_VIBE_WORKSPACE": "/path/to/project" }
    }
  }
}
```

## 第一批工具（默认授权：只读 + 构建）

| 工具 | 风险 | 说明 |
|------|------|------|
| `get_workspace_info` | L0 | 工作区结构、工程检测（CMakeLists/meta）、模板版本；不泄露文件内容 |
| `get_device_info` | L0 | 工具链检测结果 + 设备识别状态（未知值标 unknown） |
| `get_build_logs` | L0 | 读取工作区内已有构建日志；不触发构建 |
| `build_project` | L1 | 工作区内 `cmake --build`（preset 白名单 Debug/Release、超时、结构化失败） |
| `serial_read` | L0 | 串口枚举与有限读取；无硬件/无后端时结构化报错 |
| `hardware_detect` | L0 | 本机硬件能力探测：CubeProgrammer CLI 是否安装 + 串口后端类型（serialport 可加载性）；未安装诚实报 unavailable |
| `get_diagnostics` | L0 | 结构化证据：工具链状态、构建状态、日志证据、时间戳 |
| `cubemx_check_conflicts` | L0 | 引脚/AF/时钟冲突检查（STM32F103C8T6） |
| `cubemx_generate_init_code` | L0 | 生成外设初始化代码（需经 file.applyPatch 写盘） |
| `run_agent_loop` | L1 | 编排多文件修改闭环（Preview only headless） |

## 副作用工具（默认拒绝）

`serial_write`（L3）、`flash_firmware`（L4）、`debug_control`（L4）已注册 schema
（客户端可见完整能力面），但执行需启动时显式开启：

```
STM32_VIBE_ALLOW_SIDE_EFFECTS=1 node mcp-server/dist/server.js
```

每次启动即一次明确授权决策。真正的逐次确认（烧录前确认对话框）由带 UI 的入口
（webview/extension）执行；headless MCP 进程无法弹窗，故以启动门为 M2 安全姿态。
带 elicitation 能力的客户端出现后可升级为逐次确认（另行 ADR）。

## 安全约束

- 无 `execute_shell` 工具；`build_project` 只执行 cmake 白名单命令，参数不拼接用户字符串
- `build_project` 工作目录固定为工作区根；超时 configure 120s / build 300s
- 所有错误返回统一结构 `{ error: { code, message, operation } }`（VibeError 模型）
- 审计：每次工具调用记录操作/参数摘要/结果（Logger MCP 通道）
