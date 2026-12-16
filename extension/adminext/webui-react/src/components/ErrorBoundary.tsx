/**
 * ErrorBoundary — 顶层渲染错误兜底
 *
 * 在组件树渲染抛错时展示可恢复的界面，避免整个 WebUI 变成白屏。
 * 目前只做展示与本地告警；前端监控接入后再补充上报。
 */

import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('WebUI render error', error, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ error: null });
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas p-6">
        <div role="alert" className="max-w-lg w-full bg-surface rounded-xl shadow-sm border border-line p-8 text-center">
          <div className="w-14 h-14 rounded-full bg-danger-50 dark:bg-danger-900/30 flex items-center justify-center mx-auto mb-4">
            <i aria-hidden="true" className="fas fa-triangle-exclamation text-danger-600 dark:text-danger-300 text-xl" />
          </div>
          <h1 className="text-lg font-semibold text-ink mb-2">页面加载失败</h1>
          <p className="text-sm text-ink-muted mb-6">
            渲染过程中发生异常，可尝试重新加载页面。若问题持续，请查看浏览器控制台。
          </p>
          <details className="text-left mb-6">
            <summary className="text-xs text-ink-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded">错误详情</summary>
            <pre className="mt-2 p-3 bg-canvas rounded text-xs text-ink-soft overflow-auto whitespace-pre-wrap">
              {error.message}
            </pre>
          </details>
          <button
            onClick={this.handleReload}
            className="px-4 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
          >
            <i aria-hidden="true" className="fas fa-sync-alt mr-2" />
            重新加载
          </button>
        </div>
      </div>
    );
  }
}
