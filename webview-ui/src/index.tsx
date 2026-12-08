/**
 * STM32-VIBE Webview UI 入口。
 * ErrorBoundary：渲染崩溃显示具体错误（替代黑屏——点击工具后崩溃可诊断）。
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchApp } from "./App";

interface BoundaryState {
  error: { message: string; stack?: string } | null;
}

class ErrorBoundary extends React.Component<{}, BoundaryState> {
  constructor(props: {}) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return {
      error: { message: String(error.message ?? error), stack: String(error.stack ?? "") },
    };
  }

  render(): React.ReactNode {
    const err = (this.state as BoundaryState).error;
    if (err) {
      return (
        <div
          style={{
            padding: 12,
            fontFamily: "var(--vscode-font-family)",
            fontSize: 13,
            color: "var(--vscode-errorForeground)",
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 6 }}>面板渲染崩溃（已捕获，未黑屏）</div>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>
            {err.message}
            {'\n'}
            {(err.stack ?? "").split("\n").slice(0, 6).join("\n")}
          </pre>
          <div style={{ marginTop: 8, color: "var(--vscode-foreground)" }}>
            请把以上错误文本截图/复制发给开发者。
          </div>
        </div>
      );
    }
    return this.props.children as React.ReactNode;
  }
}

const container = document.getElementById("root");
if (!container) throw new Error("#root not found");

createRoot(container).render(
  <ErrorBoundary>
    <WorkbenchApp />
  </ErrorBoundary>,
);
