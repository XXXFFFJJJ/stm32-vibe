# ADR-0003：串口后端与烧录安全流

- 状态：提议（待用户确认）
- 日期：2026-12-06
- 相关：STM32-VIBE 2.0 总计划 §4.3、§8

## 背景

串口是第一版的核心硬件链路；node-serialport 原生模块在 VS Code Electron ABI 下的兼容性是主要技术风险。

## 决策

1. **SerialBackend 抽象接口**：streamOpen/streamClose/write/subscribe events。Node.js serialport 为第一实现，Sidecar（Go/Rust）为预留迁移空间，不在第一版引入。
2. **验证顺序**：先验证 `npm i serialport` 在 VS Code extension（electron runtime）下加载成功；若 ABI 失败，评估 electron-builder rebuild / 预编译产物，再考虑 Sidecar。
3. **终端**：xterm.js，50,000 行环形缓冲，约 16ms 批量刷新，暂停/继续，关键字/正则过滤。
4. **烧录流程（强制）**：探测设备 → 读取芯片 IDCODE/型号 → 检查地址范围/镜像大小/校验和 → 用户确认 → 烧录 → 回读/校验 → 报告。single-flight 锁防并发烧录。
5. **敏感信息**：端口名在导出诊断包时可脱敏；串口原始数据不进入日志全文，仅记录长度与错误摘要。

## 后果

- M0 必须有真实串口读写 PoC（哪怕只是回环），不算完成。
- 烧录必须真实烧录 STM32F103C8T6 验证（含回读校验），Mock 不算。
- 若 serialport 在任一平台 ABI 失败，记录并切换 Sidecar，不降低验收标准。
