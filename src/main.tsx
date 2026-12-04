import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ConfigProvider, App as AntApp } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'dayjs/locale/zh-cn';
import App from './App';
import { theme } from './theme';
import { clearLegacyLocalCache } from '@/lib/persistStorage';
import { disablePinchZoom } from '@/lib/noZoom';
import { disableDevtoolsShortcuts } from '@/lib/noDevtools';
import { installGlobalErrorHandlers } from '@/lib/errorLog';
import ErrorBoundary from '@/components/ErrorBoundary';
import '@sohumsuthar/liquid-glass/css/liquid-glass-core.css';
import './index.css';

// 全局错误监控：未捕获的 JS 异常和 Promise 拒绝自动写入 error_logs 表
installGlobalErrorHandlers();

// 本地缓存已从 localStorage 搬到 IndexedDB，清掉旧缓存释放配额
clearLegacyLocalCache();
// 禁掉双指缩放（主要针对 iOS Safari，它不认 viewport 的 user-scalable）
disablePinchZoom();

/*
  iOS「添加到主屏幕」后状态栏是透明的，页面从 y=0 开始画，各页面靠 --safe-top 避开状态栏。
  个别 iOS 版本在 standalone 下会把 env(safe-area-inset-top) 算成 0，
  这时内容会顶到状态栏底下。这里实测一次，取不到就按机型给个兜底值。
*/
function ensureSafeAreaTop() {
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    (navigator as unknown as { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  if (!isIOS || !standalone) return;

  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none;';
  document.body.appendChild(probe);
  const measured = probe.getBoundingClientRect().height;
  probe.remove();
  if (measured >= 1) return;

  // 刘海屏（iPhone X 及之后）状态栏约 47px，非刘海 20px
  const fallback = Math.max(window.screen.width, window.screen.height) >= 812 ? 47 : 20;
  document.documentElement.style.setProperty('--safe-top', `${fallback}px`);
}
ensureSafeAreaTop();

// 触屏设备（手机 / 接了外接键盘的 iPad）拦掉 F2、F12、Ctrl+Shift+I 这类调试入口。
// PC 端不拦：那边本来就要开控制台排查问题。
if (window.matchMedia('(pointer: coarse)').matches) {
  disableDevtoolsShortcuts();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider locale={zhCN} theme={theme}>
      <AntApp>
        <ErrorBoundary>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ErrorBoundary>
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>
);
