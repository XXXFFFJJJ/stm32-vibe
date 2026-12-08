# STM32-VIBE 2.0 安全威胁清单与对策（阶段 3）

- 日期：2026-12-06
- 状态：待用户确认后进入实现

## 威胁对策表

| # | 威胁 | 对策 | 强制等级 |
|---|------|------|---------|
| T1 | MCP 暴露任意命令/文件写入 | 无 execute_shell；仅注册受控工具，JSON Schema 校验参数 | 强制 |
| T2 | MCP 被远程访问 | 默认 stdio 本机进程；HTTP 备选仅限 127.0.0.1 + 一次性令牌 | 强制 |
| T3 | 凭证泄漏（API Key/密码进 settings.json、Webview、日志） | 仅 SecretStorage 注入；日志 Talent 脱敏过滤器；审计导入 .gitleaks 规则（cline 已用 .gitleaks.toml，可借鉴） | 强制 |
| T4 | 烧录误操作（错芯片/错地址/擦除 Bootloader） | 烧录前校验芯片 IDCODE、地址区间、镜像校验和；逐次用户确认；single-flight 锁 | 强制 |
| T5 | AI/工具越权写文件 | 文件修改 = Diff 预览 → 备份 → 原子写入 → 回滚；路径限定工作区，符号链接/路径穿越检查 | 强制 |
| T6 | 上下文泄露（整工作区上传） | Context Engine 只返回请求内容：裁剪、忽略规则、来源标注、敏感脱敏 | 强制 |
| T7 | 日志含敏感数据进诊断包 | 导出前预览确认；默认不含源码与完整串口数据 | 强制 |
| T8 | 模型管理中心复活（范围蔓延） | 目录中不出现 Provider*；未来 AI 适配器必须先过新 ADR | 强制 |
| T9 | Node 原生模块供应链（serialport 等） | 固定版本 + lockfile；npm audit 进 CI；仅 MIT/Apache/0BSD 依赖 | 强制 |
| T10 | GPL 依赖污染（M CUViewer 类） | 依赖白名单制度；GPL 依赖需独立评估，不为写声明而引入 | 强制 |

## 权限分级

- L0 只读（get_*）
- L1 构建（build_project，受限工作目录/参数/并发）
- L2 文件修改（Diff 确认后）
- L3 副作用硬件（serial_write，限端口/长度/频率）
- L4 高风险（flash_firmware / debug_control，逐次授权）

MCP、Webview、CLI 三入口共享同一授权判定点（core/security），不允许分叉。
