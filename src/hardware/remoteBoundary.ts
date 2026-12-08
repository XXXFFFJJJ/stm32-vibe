/** Remote 适配边界（模块 16，总计划 §4.9）。
 * Workspace Host 与 Local Machine 分层：哪些操作在远端执行、哪些必须本机。 */
export type OperationSide = "workspace-host" | "local-machine" | "either";

export interface RemoteOperation {
  name: string;
  side: OperationSide;
  description: string;
}

export const REMOTE_OPERATIONS: RemoteOperation[] = [
  { name: "build", side: "workspace-host", description: "CMake 构建在远端执行所需文件系统" },
  { name: "project.create", side: "workspace-host", description: "工程生成在远端文件系统" },
  { name: "serial.open", side: "local-machine", description: "串口必须在本机（USB 设备）" },
  { name: "flash.program", side: "local-machine", description: "烧录必须在本机（调试器）" },
  { name: "debug_control", side: "local-machine", description: "调试必须在本机（调试器）" },
  { name: "toolchain.detect", side: "workspace-host", description: "工具链在远端执行环境" },
  { name: "diagnostics.export", side: "workspace-host", description: "诊断包在工作区导出" },
];

export function getOperationSide(name: string): OperationSide {
  return REMOTE_OPERATIONS.find((o) => o.name === name)?.side ?? "workspace-host";
}
