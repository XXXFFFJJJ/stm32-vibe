# ADR-0002：统一领域服务层边界

- 状态：提议（待用户确认）
- 日期：2026-12-06
- 相关：STM32-VIBE 2.0 总计划 §2.1、§2.3

## 背景

Webview 命令与 MCP Tool 最终必须调用同一套服务方法；Webview 不直接访问 Node.js。

## 决策

1. **分层**：
   - `src/core/`：RPC、事件、任务、状态、统一错误模型（code/message/operation/retryable/details/correlationId）。
   - 领域服务（project/toolchain/build/serial/flash/debug/context/diagnostics）：纯 TS 模块，无 vscode 依赖，可被三个调用方复用——Extension Host、Webview RPC、MCP Server。
   - `src/hardware/`：HardwareProxy 抽象。本机在 Mac/Linux 通过 SerialBackend 访问串口；MCP Server 进程与 Extension 进程分离时，串口等本地硬件经 Extension 内的 HardwareProxy 转发（代理同样调用同一 SerialBackend 实现）。
2. **调用方适配**：Extension 适配 vscode API；MCP 适配 JSON-RPC；Webview 适配 Envelope RPC。共享层零框架依赖。
3. **禁止**：领域服务内出现 `require('vscode')`；MCP 与 Webview 各写一套串口/烧录逻辑。
4. **MCP Server 与 Extension 进程通信**（若采用进程分离而非共享模块）：stdio 本地 RPC，消息过大时按需分段；超时/取消/背压复用 Envelope RPC 机制。

## 后果

- 每个模块实现一次，三个入口复用，权限统一单点实现。
- 测试可直接对领域服务做单元测试，无需 VS Code 环境。
- HardwareProxy 层为 Remote 扩展预留，不在第一版实现。
