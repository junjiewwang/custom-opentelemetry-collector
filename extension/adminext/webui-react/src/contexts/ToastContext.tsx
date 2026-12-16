/**
 * Toast 通知上下文 - 全局提示消息
 */

import { createContext, useContext, useState, useCallback, useRef, type ReactNode } from 'react';

type ToastType = 'success' | 'error' | 'info';

interface ToastState {
  show: boolean;
  message: string;
  type: ToastType;
}

interface ToastContextType {
  toast: ToastState;
  showToast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextType | null>(null);

const TOAST_DURATION = 3000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState>({ show: false, message: '', type: 'info' });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remainingRef = useRef(TOAST_DURATION);
  const startedRef = useRef(0);

  const hide = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setToast(prev => ({ ...prev, show: false }));
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    startedRef.current = Date.now();
    timerRef.current = setTimeout(hide, remainingRef.current);
  }, [hide]);

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    remainingRef.current = TOAST_DURATION;
    setToast({ show: true, message, type });
    startTimer();
  }, [startTimer]);

  // 悬停/键盘聚焦时暂停计时，避免 WCAG 2.2.1 的纯时间限制。
  const pause = useCallback(() => {
    if (!timerRef.current) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedRef.current));
  }, []);
  const resume = useCallback(() => {
    if (timerRef.current || !toast.show || remainingRef.current <= 0) return;
    startTimer();
  }, [startTimer, toast.show]);

  const card = toast.show ? (
    <div
      className={`flex max-w-full items-center gap-3 rounded-lg px-4 py-3 text-white shadow-lg sm:px-6 ${
        toast.type === 'success' ? 'bg-success-700' :
        toast.type === 'error' ? 'bg-danger-600' :
        'bg-primary-600'
      }`}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocusCapture={pause}
      onBlurCapture={resume}
      onKeyDown={e => { if (e.key === 'Escape') hide(); }}
    >
      <i aria-hidden="true" className={`fas ${
        toast.type === 'success' ? 'fa-check-circle' :
        toast.type === 'error' ? 'fa-exclamation-circle' :
        'fa-info-circle'
      }`} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{toast.message}</span>
      <button
        type="button"
        onClick={hide}
        aria-label="关闭提示"
        className="ml-1 shrink-0 rounded p-1 text-white/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        <i aria-hidden="true" className="fas fa-times" />
      </button>
    </div>
  ) : null;

  return (
    <ToastContext.Provider value={{ toast, showToast }}>
      {children}
      {/* 常驻 live region：提示出现时才能被辅助技术播报；错误走 assertive 通道。 */}
      <div aria-live="polite" aria-atomic="true"
        className="pointer-events-none fixed bottom-6 left-6 right-6 z-50 flex justify-end sm:left-auto">
        <div className="pointer-events-auto min-w-0 max-w-full animate-slide-up">{toast.type !== 'error' ? card : null}</div>
      </div>
      <div aria-live="assertive" aria-atomic="true"
        className="pointer-events-none fixed bottom-6 left-6 right-6 z-50 flex justify-end sm:left-auto">
        <div className="pointer-events-auto min-w-0 max-w-full animate-slide-up">{toast.type === 'error' ? card : null}</div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextType {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}
