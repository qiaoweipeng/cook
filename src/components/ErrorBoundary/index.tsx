// React 错误边界：捕获子树渲染阶段抛出的异常，上报后给一个兜底界面
// 用法：<ErrorBoundary><App /></ErrorBoundary>，放在 App 外层兜底整个应用。
//
// 注意：ErrorBoundary 只能捕获「渲染阶段」的错误，事件回调、异步代码里的
// 异常它抓不到 —— 那些走 main.tsx 里的 window.onerror / unhandledrejection。

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '@/lib/errorLog';

interface Props {
  children: ReactNode;
  /** 自定义兜底界面，不传就用内置的 */
  fallback?: (reset: () => void) => ReactNode;
}

interface State {
  hasError: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 把组件栈也带进去，方便定位是哪个组件炸的
    reportError(error, 'react_error', { componentStack: info.componentStack });
  }

  reset = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback(this.reset);
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
            background: '#fff',
          }}
        >
          <div style={{ fontSize: 48, marginBottom: 16 }}>😵</div>
          <h2 style={{ margin: '0 0 8px', color: '#333' }}>页面出错了</h2>
          <p style={{ margin: '0 0 24px', color: '#888', fontSize: 14, maxWidth: 360 }}>
            这个错误已经自动上报给管理员，你可以试试重试，不行就刷新页面。
          </p>
          <button
            onClick={this.reset}
            style={{
              padding: '8px 24px',
              borderRadius: 8,
              border: 'none',
              background: '#ff7a00',
              color: '#fff',
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
