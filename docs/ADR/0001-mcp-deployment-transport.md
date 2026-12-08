# ADR-0001：MCP Server 部署与传输方案

- 状态：提议（待用户确认后进入实现）
- 日期：2026-12-06
- 相关：STM32-VIBE 2.0 总计划 §2.2、§12

## 背景

外部 AI 客户端（Claude Code、Cursor、OpenCode）通过 MCP 调用 STM32-VIBE 的嵌入式工具。VS Code Extension Host 不能被外部 MCP 客户端直接调用，需独立进程或受控桥接。

## 决策

1. **架构**：双进程设计——VS Code Extension（UI/构建任务宿主）与独立 MCP Server 进程并存，共享同一套领域服务实现（单一事实源，不允许两套硬件逻辑）。
2. **传输**：M0 阶段并行验证两种方案后定案：
   - **首选 stdio**：独立 MCP Server 由扩展（或用户）在本地启动，stdin/stdout 通信，进程生命周期简单，天然仅本机。
   - **备选本地 HTTP**：仅当 stdio 与目标客户端生命周期不兼容时采用，必须绑定 127.0.0.1 + 随机端口 + 一次性令牌，拒绝未授权远程访问。
3. **服务边界**：MCP Server 不实现领域逻辑，仅通过明确的工作区参数连接 Extension 内置的领域服务（本地代理 IPC 或直接加载共享库模块）。首批 Criterion：`build_project` 在 MCP 中执行与在 VS Code 任务面板中执行调用的是同一函数。
4. **MCP 工具第一批**：`get_workspace_info`、`get_device_info`、`get_build_logs`、`build_project`、`serial_read`、`get_diagnostics`（只读+构建，全部低/中风险）。`serial_write`、`flash_firmware`、`debug_control` 为副作用工具，逐次授权。
5. **不暴露** `execute_shell(command)` 之类的任意命令工具。

## 后果

- M0 必须验证：Claude Code 真实连接 PoC + stdio/HTTP 各一版。
- 领域服务层必须从第一天就与 UI、MCP 解耦，否则会出现双实现。
- 若未来需要 Streamable HTTP 远程访问，另开 ADR。

## M0 验证步骤

1. 用官方 MCP SDK 建最小 Server，暴露单个只读工具（如 `get_workspace_info`）。
2. stdio 方案：在 Claude Code 配置中注册，进程由客户端拉起，验证工具调用往返与进程退出。
3. HTTP 备选方案：本地 127.0.0.1 服务，验证令牌拒绝无效来源。
4. 对比两方案在 Windows/macOS/Linux 下的生命周期表现，定案。
