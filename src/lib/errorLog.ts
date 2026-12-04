// 前端错误监控：把未捕获的异常写到 error_logs 表
//   - reportError()：手动上报（也被全局 onerror / unhandledrejection / React ErrorBoundary 调用）
//   - listErrorLogs()：系统管理页展示
//
// 设计原则（与 opLog.ts 一致）：
//   1) fire-and-forget：写日志失败绝不能打断业务，静默 + console.warn
//   2) 去重节流：同一错误短时间内只写一条，防止死循环/高频错误把表刷爆
//   3) 不依赖用户登录态：未登录用户（如登录页本身）的错误也要能记下来

import { isCloudEnabled, pgInsert, pgSelect } from './supabase';
import { useAuthStore } from '@/store/useAuthStore';
import { APP_COMMIT } from './appVersion';

export type ErrorLogType =
  | 'js_error'            // window.onerror 捕获的同步异常
  | 'promise_rejection'   // 未处理的 Promise 拒绝
  | 'react_error'         // React 组件渲染错误（ErrorBoundary）
  | 'network'             // 网络请求失败（手动传入）
  | 'manual';             // 业务代码显式调用 reportError

export interface ErrorLogRow {
  id: string;
  uid: string | null;
  type: ErrorLogType;
  message: string;
  stack: string | null;
  url: string;
  user_agent: string;
  app_version: string;
  extra: Record<string, any> | null;
  created_at: string;
}

/**
 * 去重窗口：同一错误在 N 毫秒内只上报一次。
 * key = type + message + url，用于判断是否重复。
 */
const DEDUP_WINDOW_MS = 10_000;
const lastSent = new Map<string, number>();

function makeKey(type: string, message: string, url: string): string {
  return `${type}::${message.slice(0, 200)}::${url}`;
}

/**
 * 上报一条错误到 error_logs 表。fire-and-forget。
 *
 * @param error   Error 对象或字符串。字符串会被当成 message，没有 stack。
 * @param type    错误类型，默认 'manual'
 * @param extra   额外上下文，会序列化成 jsonb 存进去
 */
export function reportError(
  error: unknown,
  type: ErrorLogType = 'manual',
  extra?: Record<string, any>,
): void {
  if (!isCloudEnabled()) return;

  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String(error);

  const stack = error instanceof Error ? error.stack ?? null : null;
  const url = window.location.href;
  const key = makeKey(type, message, url);

  // 去重：同一错误 10 秒内只报一次
  const now = Date.now();
  const prev = lastSent.get(key);
  if (prev != null && now - prev < DEDUP_WINDOW_MS) return;
  lastSent.set(key, now);

  const u = useAuthStore.getState().user;
  const id = `err_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const row: ErrorLogRow = {
    id,
    uid: u?.uid ?? null,
    type,
    message: message.slice(0, 500),
    stack: stack ? stack.slice(0, 4000) : null,
    url,
    user_agent: navigator.userAgent.slice(0, 300),
    app_version: APP_COMMIT,
    extra: extra ?? null,
    created_at: new Date().toISOString(),
  };

  pgInsert('error_logs', row).catch((e) =>
    console.warn('[errorLog] 写入失败（error_logs 表可能没建）：', e),
  );
}

/** 最近 N 条错误日志（系统管理页用） */
export async function listErrorLogs(limit = 100): Promise<ErrorLogRow[]> {
  if (!isCloudEnabled()) return [];
  return pgSelect<ErrorLogRow>('error_logs', { order: 'created_at.desc', limit });
}

/**
 * 挂全局错误监听。在 main.tsx 里调用一次即可。
 *   - window.onerror：同步代码抛出的异常、资源加载失败
 *   - unhandledrejection：Promise 未捕获的拒绝
 */
export function installGlobalErrorHandlers(): void {
  window.addEventListener('error', (e) => {
    // 资源加载失败（<img> <script> 等）e.error 为 null，单独标记
    if (e.error instanceof Error) {
      reportError(e.error, 'js_error');
    } else if (e.message) {
      reportError(e.message, 'js_error', { filename: e.filename, lineno: e.lineno, colno: e.colno });
    }
  });

  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason;
    reportError(reason, 'promise_rejection');
  });
}
