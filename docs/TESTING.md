# STM32-VIBE 手动测试指南（真实开发板版）

> 面向**首次接触本插件的人类开发者**。按顺序执行即可。每个测试项均含【前置条件】【操作步骤】【预期结果】【失败时的排错指南】。
>
> **当前版本状态（v0.1.0）**：UI 全功能可用；串口真实后端就绪； CubeProgrammer CLI 探测真实可用；**烧录命令序列与真实回读待 M1 硬件验证**（真实知乎硬边界使用中）。

---

## 0. 环境与启动

### 0.1 开发环境准备（装插件的人用预编译 VSIX 可跳过本节）

【前置条件】
- Node.js ≥ 22、Git Bash（或 PowerShell）、VS Code ≥ 1.90
- 已安装 `@vscode/vsce`（`npm i -g @vscode/vsce`）

【操作步骤】
```bash
cd D:\stm32-vibe
npm install                 # 装依赖（首次）
npm run build               # 编译扩展（tsc）+ Webview bundle（esbuild）
npx vsce package --no-dependencies --allow-star-activation
# 产出 stm32-vibe-0.1.0.vsix
```

【预期结果】
- `npm run build` 末尾出现 `Done in xx ms`
- 命令结束后工作区根出现 `stm32-vibe-0.1.0.vsix`

【失败时的排错指南】
- `npm install` 失败 → 检查 npm registry 网络；`serialport` 为可选原生依赖，失败时仍可用（Mock 回退）
- `vsce package` 报 README 链接错误 → README.md 里用纯文本路径（`docs/…`），非 markdown 链接

### 0.2 安装并打开工作台

【前置条件】上节产出的 VSIX。

【操作步骤】
1. VS Code → `Ctrl+Shift+P` → **"Extensions: Install from VSIX..."** → 选 `stm32-vibe-0.1.0.vsix`
2. `Ctrl+Shift+P` → **"Developer: Reload Window"**
3. **若面板未自动弹出**：`Ctrl+Shift+P` → **"STM32-VIBE: Open Workbench"**
   （或点击左侧活动栏的**芯片图标** → 欢迎页 → 点 `[打开工作台]`）

【预期结果】
- **右侧弹出 "STM32-VIBE Workbench" 面板**，含 9 个标签：Overview / Toolchain / Project / Serial / Flash / Diagnostics / CubeMX / RTOS / Agent
- 左侧活动栏出现芯片图标（STM32 VIBE 容器）

【失败时的排错指南】
- **"There is no data provider registered..."** → 说明 WebviewView 握手竞态（已知边界）：用命令 `STM32-VIBE: Open Workbench` 打开面板即可，欢迎视图不受影响
- **无芯片图标** → 扩展未激活：`Ctrl+Shift+P` → **"Extensions: Show Installed Extensions"** 确认 `local-dev.stm32-vibe` 在列；再 Developer: Reload Window
- **Output 面板选 "STM32-VIBE Diagnostics" 频道** → 应看到 `activate() entered` + `workbenchPanel entered`；无记录 = 扩展未加载（检查 VSIX 安装路径）

---

## 1. Webview UI 交互

### 1.1 CSP 生效验证

【前置条件】Workbench 面板已打开。

【操作步骤】
1. 面板内任意位置右键 → **"Inspect"**（或 `Ctrl+Shift+I` 聚焦 webview 后）
2. Console 输入：`document.querySelector('script')?.nonce` → 应返回非空字符串
3. Console 输入：`location.href` → 应以 `webview://` 开头

【预期结果】
- nonce 非空（CSP `script-src 'nonce-…'` 生效；无 inline 脚本可执行）
- 无任何 CSP violation 报错（Console 红色）

【失败时的排错指南】
- 有 CSP violation → 检查 `src/extension.ts` 的 `renderHtml()`：`default-src 'none'` + nonce 是唯一允许的脚本来源；不要改 CSP 允许 CDN

### 1.2 标签页切换状态保持

【前置条件】面板已打开。

【操作步骤】
1. **Toolchain** 标签 → 点 **Detect** → 等结果出来
2. 切到 **Serial** 标签 → 再切回 **Toolchain**

【预期结果】
- Toolchain 结果**仍在**（`retainContextWhenHidden: true` 生效——面板隐藏不销毁）
- 检测结果不重复发起（缓存 60s TTL）

【失败时的排错指南】
- 结果丢失 → 面板被重建：检查 `createWebviewPanel` 的 `retainContextWhenHidden`；勿在 `onDidDispose` 之外 dispose channel

### 1.3 主题跟随 VS Code

【前置条件】VS Code 主题可切换。

【操作步骤】
1. `Ctrl+K Ctrl+T` 切换主题（如 Dark+ → Light+）
2. 观察 Workbench 面板背景/文字对比度

【预期结果】
- 面板颜色跟随主题（用 `var(--vscode-*)` CSS 变量：背景/前景/按钮均主题自适应）
- Light 主题下面板文字清晰可读（无黑底黑字）

【失败时的排错指南】
- 颜色不跟随 → 检查 `webview-ui/src/App.tsx` 样式是否用 `var(--vscode-*)`；不要硬编码 `#000`/`#fff`

---

## 2. 工程生成与编译

### 2.1 生成工程

【前置条件】打开一个**空的工作区文件夹**（文件 → 打开文件夹 → 新建空目录）。

【操作步骤】
1. **Project** 标签 → 输入项目名（如 `blink`）→ 框架选 **LL / bare-metal** → 点 **Create**
2. 弹窗 "Create project 'blink' (ll) in workspace?" → 点 **Create**
3. 等待 Overview 出现 `Project 'blink' created`

【预期结果】
- 工作区内出现 `blink/` 目录，含：`CMakeLists.txt`、`CMakePresets.json`、`cmake/gcc-arm-none-eabi.cmake`、`src/main.c`、`ld/stm32f103c8t6.ld`、`.vscode/launch.json`、`README.md`、`.gitignore`
- **重复创建同名项目会被拒绝**（防覆盖提示）

【失败时的排错指南】
- **"no workspace folder open"** → 先打开文件夹再操作
- **"already exists"** → 换个名字或删旧目录
- **创建后文件缺失** → Output "STM32-VIBE Build" 频道看 `project.create` 审计记录；工作区根是否真实存在

### 2.2 编译（需真实 ARM GCC）

【前置条件】
- ARM GNU Toolchain 装在 PATH（`arm-none-eabi-gcc --version` 可运行）
- CMake ≥ 3.22、Ninja 也在 PATH

【操作步骤】
1. **Toolchain** 标签 → **Detect** → 应列出 gcc/cmake/ninja 版本
2. 集成终端（`` Ctrl+` ``）依次执行：
```bash
cd blink
cmake --preset Debug
cmake --build --preset Debug
```

【预期结果】
- `cmake --build` 输出 `[N/N] Building C object ...` 后链接成功，无 `error:`
- 产出 `build/blink.elf`

【失败时的排错指南】
- **Toolchain 标签报 TOOL_MISSING** → `echo %PATH%` 检查 gcc/cmake/ninja；VS Code 需重启才能感知 PATH 变化
- **cmake configure 失败** → 看错误是否引用链接脚本缺失：确认 `ld/stm32f103c8t6.ld` 存在（CubeMX 固件包无需——模板已含标准区域脚本）
- **build 失败** → `Problems` 面板：GCC 诊断已自动映射（`src/main.c:行:列: error: …` 点击跳源码）

---

## 3. 串口终端

### 3.1 连接真实串口

【前置条件】
- STM32 板（USB CDC，如 Blue Pill +usb 或 ST-Link 虚拟串口）
- 固件已烧录且串口已初始化（如 main.c 里 `HAL_UART_Transmit` 周期打印）

【操作步骤】
1. **Serial** 标签 → **List Ports**

【预期结果】
- 显示板子端口：`COMx (厂商名)`（如 `COM5 (STMicroelectronics)`）
- **Backend** 行显示 `serialport`（真实后端；若显示 `mock` = 分发版无原生模块，从仓库运行或 `npm i` 后重载）

【失败时的排错指南】
- **无端口** → 检查设备管理器（Windows）/ `ls /dev/tty*`（Linux）；板子 USB 驱动未装 → 装 ST drivers
- **Backend 显示 mock** → 分发 VSIX 不含 serialport 原生模块（`--no-dependencies`）：从仓库根目录 `npm install` 后**重新打包安装**，或接受 Mock（UI 逻辑相同，无真实硬件）
- **端口列表为空但设备管理器有** → VS Code 未刷新：List Ports 前先拔插一次 USB

### 3.2 拔 USB 线（断连行为）

【前置条件】Serial 标签已>List Ports 成功。

【操作步骤】
1. **拔掉 USB 线**
2. 面板保持打开，等待 2 秒
3. 再点 **List Ports**

【预期结果】
- **UI 不卡死**（无同步阻塞；串口操作全部异步）
- List Ports 返回空列表或端口消失；无红色异常弹窗（结构化 `ok:false` + note）

【失败时的排错指南】
- **UI 卡死/白屏** → 串口写操作未捕获异常：查 `src/hardware/serialportBackend.ts` 的 open/write 全部走 vibeError（DEVICE_DISCONNECTED）；若仍卡，检查 webview 无同步 RPC
- **无提示（静默）** → 已知边界：M0 前无主动断连事件推送；List Ports 手动刷新是当前唯一通道

---

## 4. 硬件烧录

> ⚠️ **当前状态（诚实）**：CubeProgrammer CLI **探测真实可用**（Toolchain/Flash 面板显示路径）；但 `program`/`verifyReadback` 命令序列**待 M1 真实硬件验证**——点击确认流当前为**桩**（任何调用走取消）。测试目标是验证**确认 UI 与诚实状态报告**，不是真实烧录。

### 4.1 确认流 UI（当前可验证部分）

【前置条件】CubeProgrammer CLI 已安装（Flash 面板 `cliDetected: true`）。

【操作步骤】
1. **Flash** 标签 → **Status**

【预期结果】
```
cliDetected: true
state: detected-unverified     ← 诚实：不报 ready:true
confirmed: false
cubeProgrammerCli: C:/Program Files/STMicroelectronics/...
```
- **无虚假 "ready"**（若看到 `ready: true` = 状态谎报，报告 bug）

【失败时的排错指南】
- `driver-not-detected` → CubeProgrammer 未装：装 STM32CubeProgrammer（CLI 在 `bin/STM32_Programmer_CLI.exe`）

### 4.2 烧录真实流程（M1 硬件验证后）

【前置条件】M1 真实硬件验证通过（`flashController.program` 已接真实命令序列）。

【操作步骤】
1. Flash 面板 → **Flash Firmware** → 选 `build/blink.elf`
2. 弹窗应显示摘要：**`Flash build/blink.elf on STM32F103C8T6: N bytes at 0x08000000`**（芯片/大小/地址/文件四项）
3. 点 **确认** → 进度 → 完成

【预期结果】
- **成功**：`Flash verified: …`（含回读校验）
- **失败**（芯片不匹配/地址越界）：确认前即结构化拒绝（`DEVICE_MISMATCH` / `INVALID_ARGUMENT`），**不触达写操作**
- **取消**：`User cancelled flash operation`，零写入

【失败时的排错指南】
- **烧录误操作防护**：芯片 IDCODE 不匹配 → `DEVICE_MISMATCH`（防错芯片）；地址 < 0x08000000 → 拒（Bootloader 区保护）；镜像 > 64KB → 拒
- **并发烧录**：single-flight 锁——第二次调用报 `already in progress`
- **确认流消失**（M1 前）：桩 confirm 返回 false = 设计内行为（真实确认流 M1 接入）

---

## 5. MCP 桥接

### 5.1 配置 MCP Server

【前置条件】Claude Code 或 Cursor 已装；`mcp-server/dist/server.js` 存在（`cd mcp-server && npm i && npm run build`）。

【操作步骤】

**Claude Code**（项目根 `.mcp.json`）：
```json
{
  "mcpServers": {
    "stm32-vibe": {
      "command": "node",
      "args": ["D:/stm32-vibe/mcp-server/dist/server.js"],
      "env": { "STM32_VIBE_WORKSPACE": "D:/your/stm32/project" }
    }
  }
}
```
**Cursor**（`.cursor/mcp.json`）：同结构。

重启客户端 → 应看到 `stm32-vibe` 服务器上线（13 工具）。

【预期结果】
- 客户端工具列表含：`get_workspace_info`、`get_device_info`、`get_build_logs`、`get_diagnostics`、`serial_read`、`hardware_detect`、`cubemx_check_conflicts`、`cubemx_generate_init_code`、`run_agent_loop`、`build_project`、`serial_write`、`flash_firmware`、`debug_control`

【失败时的排错指南】
- **服务器不出现** → `STM32_VIBE_WORKSPACE` 路径不存在（server.js 启动即校验）；stderr 看 `stm32-vibe mcp-server fatal: …`
- **`dist/server.js` 缺失** → `cd mcp-server && npm run build`

### 5.2 自然语言控制（只读批）

【前置条件】MCP 已连接；工作区是 STM32-VIBE 工程（含 CMakeLists.txt）。

【操作步骤】（在 Claude Code / Cursor 对话里直接说）
1. "检查一下当前工作区的工程结构和工具链状态"
2. "检查 PA3 的 USART1_TX 引脚有没有冲突"
3. "探测本机硬件能力（CubeProgrammer 和串口后端）"

【预期结果】
1. AI 调 `get_workspace_info` + `get_device_info` → 返回目录/文件清单 + 工具链版本（诚实：gcc 缺失报 `TOOL_MISSING` 不假装）
2. AI 调 `cubemx_check_conflicts` → PF001 规则结果（pass/fail + severity + 修复建议）
3. AI 调 `hardware_detect` → `cubeProgrammer.available: true` + 真实 CLI 路径；`serialport` 真实可用性（诚实降级）

【失败时的排错指南】
- **AI 说"读取串口数据"但只拿到端口列表** → `serial_read` 当前为枚举+诚实 note（真实打开读取需硬件验证后开放）；描述已如实标注
- **AI 调用被拒（PERMISSION_DENIED）** → 只读批默认放行；`serial_write`/`flash_firmware`/`debug_control` 需启动时 `STM32_VIBE_ALLOW_SIDE_EFFECTS=1`（且 flash/debug 为预留接口，headless 拒绝属设计）
- **AI 编造不存在的工具** → SDK 层 validation error（未注册工具不可调用）

### 5.3 副作用工具（授权门）

【前置条件】理解风险：这些工具真实写硬件。

【操作步骤】重启 MCP Server 带环境变量：
```bash
STM32_VIBE_WORKSPACE=… STM32_VIBE_ALLOW_SIDE_EFFECTS=1 node mcp-server/dist/server.js
```

【预期结果】
- `serial_write`：授权后真实写串口（端口白名单 COM*/ttyUSB*；未连接报 `DEVICE_DISCONNECTED`）
- `flash_firmware` / `debug_control`：**预留接口**（headless 无确认流 → 拒绝是设计；真实烧录经扩展 UI 确认流）

【失败时的排错指南】
- **开了 flag 仍 PERMISSION_DENIED** → flash/debug 的 handler 门为诚实设计（headless 无法弹窗确认）；文档描述已标注"预留接口"

---

## 6. 快速健康自检（一页纸）

| 检查 | 通过标准 |
|------|---------|
| 扩展激活 | Output "STM32-VIBE Diagnostics" 有 `activate() entered` |
| 面板打开 | 右侧 Workbench 面板 9 标签 |
| CSP | webview Console 无 violation、nonce 非空 |
| Toolchain | Detect 列出本机工具（或诚实 TOOL_MISSING） |
| 工程创建 | Project 标签 Create → 文件落盘 |
| 串口 | List Ports 显示真口（Backend=serialport）或诚实 mock |
| CubeProgrammer | Flash 标签 `cliDetected: true` |
| MCP | 客户端 13 工具在线；只读批自然语言可控 |
| 诚实降级 | 缺工具/缺硬件 → 结构化错误，无假成功 |

---

## 附录：自动化 QA 实测证据（2026-12-08 验收记录）

### 第 1 步 MCP 报文级抓包（无 Mock，真实 stdio）
- `get_workspace_info`：真实返回工作区根/目录/文件清单（JSON 原文见抓包脚本输出）
- `build_project`：**诚实结构化降级** `{"code":"TOOL_MISSING","message":"'cmake' not found on PATH","operation":"build.run","retryable":false}`（本机 PATH 无 cmake，不假装成功）
- `flash_firmware`（L4，未授权）：**结构化拒绝**
  ```json
  {"error":{"code":"PERMISSION_DENIED","message":"Operation 'flash_firmware' requires risk level L4-hw-control (L4); granted: [L0-read, L1-build]","operation":"security.authz","retryable":false,"details":{"operation":"flash_firmware","required":"L4-hw-control","granted":["L0-read","L1-build"]}}}
  ```
  **判定：PASS**（真实报文非假数据）

### 第 2 步 串口真实枚举
- plain Node MODULE_VERSION=147；serialport 真实加载；**枚举到 5 个真实端口**（COM3/4/5/6/12）——无 ABI 崩溃
- Electron 宿主 ABI 实测需 `@vscode/test-electron` 集成环境（本环境未装）；**已知覆盖手段**：serialport 惰性加载 + ABI 失败回退 Mock + 诊断标注（见 `src/hardware/serialportBackend.ts` / `extension.ts:createRealSerial`）
- **判定：PASS**（真实加载+枚举）；Electron ABI = **设计验证+环境限制**（安装 `@electron/rebuild` 后可从源码重跑验证）

### 第 3 步 极端破坏性 main.c（嵌套 #ifdef + Tab/空格混缩进 + 中文 + 语法干扰）
- 提取区域：`#2 [L15-20]`、`#WHILE_LOOP [L25-27]`（**命名区域支持**——CubeMX 真实用法）
- 两次提取字节级一致（确定性）✓；区域内容与源文件行切片逐字节相等 ✓
- 补丁写入（append）后用户区字节不变 ✓
- **修复的真实缺陷**：命名区域（`USER CODE BEGIN WHILE_LOOP`）此前不匹配数字正则 → 用户区被模板覆盖风险 → 正则改 `[A-Za-z0-9_]+`
- gcc 语法检查：gcc 二进制在（部分安装），`cc1` 缺失——语法拦截验证待完整工具链（诚实 PENDING）

### 第 4 步 数据手册防幻觉
- 编造寄存器描述 → 结构化 JSON → `validateRegisterEnhanced` + `generateHeader/Source`
- 未核验字段标注 `TODO…UNVERIFIED`（不编造数值）✓；已核验字段含 MASK ✓
- **修复的真实缺陷**：`1 << 32` JS 位移溢出为 1 → 所有地址误报 ADDRESS_OUT_OF_RANGE → 改 `2 ** addrBits`（QA 实测发现，vibeError 级）
- gcc -E 预处理：cc1 缺失待完整工具链

### 修复汇总（QA 轮新增）
| 缺陷 | 根因 | 修复 |
|------|------|------|
| 命名 USER CODE 区域不提取 | 正则仅数字 | `[A-Za-z0-9_]+`（CubeMX 命名区域全覆盖） |
| 寄存器地址全误报越界 | `1 << 32` 位移溢出 | `2 ** addrBits` |

### 复活的回归基线
- 扩展 vitest **216/216**（20 文件）；MCP **26/26**；冒烟 14+4；E2E stdio ✓
