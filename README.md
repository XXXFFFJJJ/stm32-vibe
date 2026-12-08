# STM32-VIBE

AI 驱动的 STM32 嵌入式开发平台（VS Code Extension + MCP 桥）。

外部 AI 客户端（Claude Code / Cursor / OpenCode）负责思考与模型选择；
STM32-VIBE 负责可靠的嵌入式工程：工程创建、工具链检测、编译、烧录、串口、调试、诊断与安全边界。

## 核心原则

- MCP 是唯一对外 AI 接口；不开发模型市场 / Provider / 模型切换（CCSwitch 等外部工具负责）。
- Webview 与 MCP 调用同一套领域服务；三入口共享统一授权（L0 只读 → L4 硬件控制）。
- 文件修改必须 Diff 预览 + 确认 + 备份 + 原子写入 + 可回滚。
- 烧录前必须校验芯片 / 地址 / 大小并逐次确认。
- Mock 测试不得冒充真实硬件验收。

## 功能总览（v0.1.0）

| 模块 | 功能 | 状态 |
|------|------|------|
| 01 底座与 RPC | Envelope RPC（超时/取消/背压）、Activity Bar 面板、CSP | 完成 |
| 02 工具链检测 | 异步检测 gcc/gdb/cmake/ninja/openocd，版本解析，Problems | 内核完成 |
| 03 烧录与串口 | SerialBackend 抽象、烧录 5 步状态机、single-flight 锁；真实 CubeProgrammer CLI 探测（本机已验证可用）、serialport 真实串口后端（惰性加载；Electron ABI 不兼容时回退 Mock 并诊断） | 内核完成 + 真实硬件探测 |
| 04 Context Engine | 工程/日志/构建上下文采集、裁剪、脱敏、来源标注 | 完成 |
| 05 Mini-CubeMX | 引脚/AF/时钟树、冲突检查、USER CODE 保护代码生成 | 内核完成 |
| 06 深度调试 | HardFault 栈帧解析（EXC_RETURN → PSP/MSP/FPU 帧） | 内核完成 |
| 07 RTOS 可视化 | UART 追踪帧协议（sync/type/task/timestamp/CRC8） | 内核完成 |
| 08 数据手册驱动 | 寄存器 JSON → .h/.c 驱动生成、页码追溯、不编造 | 内核完成 |
| 09 工程化 | Vitest（216 测试 / 20 文件）、CI（三平台）、VSIX 内容检查 | 完成 |
| 10 配置安全 | 设置 schema、SecretStorage 白名单（L0–L4 授权） | 完成 |
| 11 可观测性 | 6 OutputChannel、脱敏诊断包导出 | 完成 |
| 12 国际化 | en/zh-cn 本地化 | 完成 |
| 13 安全边界 | Diff 闭环、路径边界、认证授权、原子写入 | 完成 |
| 14 MCP 桥 | stdio Server、13 工具、启动门控 | 完成 + E2E 验证 |
| 15 模板迁移 | templateId@version 迁移路径预览 | 内核完成 |
| 16 Remote 边界 | Workspace Host / Local Machine 分层声明 | 完成 |
| Agent 闭环 | 分析→Diff→构建→诊断状态机（确认门；MCP autoRollback：build 失败自动回滚） | 内核完成 |

状态口径（三态）：**Skeleton** = 结构就位未接线；**Kernel** = 内核完成（逻辑可测，无需真机）；**Hardware-verified** = 真实硬件验证通过。上表"完成"= Kernel 完成；真实验收以"已知限制"为准。

## 开发

```bash
npm install
npm run build     # tsc + esbuild webview bundle
npm test          # 216 unit tests (20 files)
npm run package   # vsce → stm32-vibe-*.vsix
```

MCP Server（独立进程，stdio 传输，随 VSIX 分发）：

```bash
npm run package     # 构建并打包；VSIX 内含 mcp-server/dist/server.js（esbuild 单文件 bundle，依赖已内联）
```

安装后从扩展目录运行（`<扩展安装目录>/mcp-server/dist/server.js`）：

```bash
node <扩展目录>/mcp-server/dist/server.js   # STM32_VIBE_WORKSPACE=/path STM32_VIBE_ALLOW_SIDE_EFFECTS=1
```

本地开发（改源码后重新构建）：

```bash
cd mcp-server
npm install
npm run build
node dist/server.js
```

外部 AI 客户端注册方式见 `mcp-server/src/server.ts` 文件头注释。

## 文档

- 架构总览：`docs/ARCHITECTURE/overview.md`
- ADR-0001…0004：`docs/ADR/`
- 威胁模型（T1–T10）：`docs/SECURITY/threat-model.md`
- MCP 工具契约：`docs/MCP/tools.md`
- 里程碑与验收标准：《STM32-VIBE 2.0 改进版开发总计划》

## 许可证

MIT，见 `LICENSE`。第三方声明见 `NOTICE`。

## 已知限制

- 真实硬件验证（GCC 构建 / 串口 / 烧录）待工具链与板卡就绪；CubeProgrammer CLI 本机探测已成功，烧录/烧录后校验链路仍待真机确认。
- PDF.js 真实解析未集成（数据手册管线结构就绪）。
- MCP 副作用工具为启动门控（逐次确认待 elicitation 客户端 + ADR）。
- 视图入口为欢迎页 + 面板自动打开（规避 WebviewView 握手竞态）；M3 可升级为原生视图入口。
