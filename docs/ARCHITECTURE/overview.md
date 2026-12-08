# STM32-VIBE 2.0 架构总览（阶段 3：模块依赖与数据流）

- 日期：2026-12-06
- 状态：待用户确认后进入实现

## 分层与依赖方向（严格单向）

```
Webview UI (React) ──Envelope RPC──▶ core/ (RPC/事件/任务/错误模型)
                                    │
Extension Host (vscode API) ────────┤
                                    ▼
                        领域服务层 (纯 TS, 零框架依赖)
        project | toolchain | build | hardware | context |
        diagnostics | cubemx | debug | rtos | datasheet | security
                                    │
            ┌───────────────────────┼────────────────────┐
        Extension 适配           MCP Server            HardwareProxy
        (vscode API)            (JSON-RPC/stdio)       (本地文件/串口/烧录)
```

- 领域服务层禁止 import `vscode`；Webview 禁止直接 Node.js；MCP 不实现领域逻辑。
- `config/`、SecretStorage 仅 Extension 可访问，领域服务通过显式注入的凭据接口获取。

## 16 模块依赖图（要点）

- **01 底座**（core/webview）→ 一切模块的上游。
- **09 工程化**（lint/test/CI）→ 横切，随模块增量演进。
- **10 配置 / 11 可观测 / 13 安全** → 横切基座，ADR-0002 中由 core 提供基础设施。
- **02 工程模板 → 03 烧录串口 → 04 诊断/Context → 05 Mini-CubeMX → 06 调试 → 07 RTOS → 08 数据手册** 依次依赖上游。
- **14 MCP** 依赖 04（诊断证据）与全部只读/构建工具。
- **15 迁移** 依赖 02；**16 Remote** 依赖 hardware/HardwareProxy（第一版仅预留接口）。
- 新增模块不得另建平行架构；统一走 core + 领域服务。

## 数据流（核心链路示例）

```
创建工程: webview → project.createFromTemplate → templates/stm32-hal →
  生成 CMake 工程 → toolchain.detect(gcc/cmake/ninja/openocd) →
  build.run(gcc) → GCC 输出 → Problem Matcher → Problems 面板

烧录: hardware.probeDevice → flash.validate(chip, addr, size, sha256) →
  用户确认(含数字签名确认) → openocd.program → flash.verifyReadback →
  报告写入 diagnostics + OutputChannel

AI 分析: MCP get_diagnostics → context.collect(脱敏, 来源, 时间戳) →
  返回结构化证据; AI 仅建议, 写入仍走 service 层权限流
```

## 部署建议

- **MCP Server**：esbuild 单文件 bundle，产物 `mcp-server/dist/server.js`（stdio 传输，无运行时依赖），由 MCP 客户端直接以 `node dist/server.js` 拉起；工作区经 `STM32_VIBE_WORKSPACE` 环境变量指定（详见 `docs/MCP/tools.md` 注册示例）。stdio 为首选传输，本地 HTTP 仅为备选（ADR-0001）。
- Extension 与 MCP Server 共享同一套领域服务实现（单一事实源），HardwareProxy 负责本地文件/串口/烧录访问。
- 串口经 serialport 惰性加载；Electron ABI 不兼容时扩展回退 Mock 后端并在诊断中标注（不冒充真实硬件）。

## 统一错误模型

`{ code, message, operation, retryable, details, correlationId }`；错误码区分：TOOL_MISSING / PERMISSION_DENIED / DEVICE_DISCONNECTED / DEVICE_MISMATCH / TIMEOUT / USER_CANCELLED / INVALID_ARGUMENT / TOOL_FAILED。

## M0 验证步骤汇总（技术风险清单）

| # | 风险 | 验证方法 | 通过标准 |
|---|------|---------|---------|
| 1 | VS Code Extension + React Webview 最小骨架 | `vsce package` 出 VSIX，`code --install-extension` 加载，面板可开关 | 扩展可激活，面板状态恢复正常 |
| 2 | Envelope RPC 双向通信 | 单元测试：请求/响应/事件关联、超时、取消、背压 | 1000 条请求 0 错配 |
| 3 | MCP Server stdio 连接 | Claude Code 真实配置并调用 `get_workspace_info` | 往返成功，进程生命周期正常 |
| 4 | MCP Server 本地 HTTP 备选 | 127.0.0.1 + 令牌，受限验证 | 无效来源被拒 |
| 5 | serialport Electron ABI | extension 环境 `require('serialport')` + 真实端口读写 | 双平台回环通过 |
| 6 | GCC + CMake + Ninja 真实构建 | 用 cubecmake 参考模板编译 F103 最小工程 | 0 error，Problems 定位编译错误 |
| 7 | OpenOCD 真烧录 F103C8T6 | openocd.cfg + verify | 读回 HEX 一致，IDCODE 匹配 |
| 8 | 许可证合规 | 全部直接依赖过 LICENSE 审查 | NOTICE 清单生成，无 GPL 引入 |

参考项目核验记录（稀疏克隆，MIT/0BSD/Apache 均可引入；MCUViewer GPL-3.0 仅参考）：
- liutaigang/vscode-webview-extension-example（MIT）→ RPC 通信结构
- MaJerle/stm32-cube-cmake-vscode（MIT）→ CMake 模板（templates/ 已核验）
- Marus/cortex-debug（MIT）→ DebugConfigurationProvider 集成方式
- Rance-OwO/Serial-Agent（MIT）→ 双进程 + MCP 桥参考
- bmd-studio/stm32-for-vscode（MIT）、platformio（MIT/Apache）→ 工作流参考
- stm32-rs/stm32-metapac（0BSD）→ 芯片元数据
- cline/cline → 权限/工具调用组织，仅稀疏参考
- klonyyy/MCUViewer（GPL-3.0）→ 仅架构参考，禁止代码引入
