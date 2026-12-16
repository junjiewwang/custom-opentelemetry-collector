/**
 * ConfirmDialog - 确认弹窗组件 + Context + useConfirm Hook
 *
 * 替代 window.confirm()，统一确认弹窗样式，支持自定义标题、消息和按钮文本。
 * 采用 Promise 模式，调用者可以 await 结果。
 *
 * @example
 * const confirm = useConfirm();
 *
 * const ok = await confirm({
 *   title: 'Delete Application',
 *   message: 'Are you sure? This cannot be undone.',
 *   confirmText: 'Delete',
 *   variant: 'danger',
 * });
 * if (ok) { ... }
 */

import { createContext, useContext, useState, useCallback, useRef, type ReactNode } from 'react';
import { useDialogKeyboard } from '@/hooks/useDialogKeyboard';

// ── 类型定义 ──────────────────────────────────────────

export interface ConfirmOptions {
  /** 弹窗标题 */
  title?: string;
  /** 弹窗消息 */
  message: string;
  /** 确认按钮文本（默认 "Confirm"） */
  confirmText?: string;
  /** 取消按钮文本（默认 "Cancel"） */
  cancelText?: string;
  /** 风格变体：danger 红色确认按钮，默认蓝色 */
  variant?: 'default' | 'danger';
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

interface ConfirmState {
  open: boolean;
  options: ConfirmOptions;
}

const ConfirmContext = createContext<ConfirmFn | null>(null);

// ── Provider ──────────────────────────────────────────

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ConfirmState>({
    open: false,
    options: { message: '' },
  });

  // 用 ref 存 resolve 函数，避免重渲染丢失
  const resolveRef = useRef<((value: boolean) => void) | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
      setState({ open: true, options });
    });
  }, []);

  const handleConfirm = useCallback(() => {
    resolveRef.current?.(true);
    resolveRef.current = null;
    setState(prev => ({ ...prev, open: false }));
  }, []);

  const handleCancel = useCallback(() => {
    resolveRef.current?.(false);
    resolveRef.current = null;
    setState(prev => ({ ...prev, open: false }));
  }, []);

  const { open, options } = state;
  // 与自绘模态同一套键盘边界：初始焦点（安全侧 Cancel）、Tab 循环、Esc 取消、焦点归还与滚动锁。
  useDialogKeyboard(open, handleCancel, dialogRef);
  const {
    title = 'Confirm',
    message,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    variant = 'default',
  } = options;

  const confirmBtnClass = variant === 'danger'
    ? 'bg-danger-600 hover:bg-danger-500 text-white'
    : 'bg-primary-600 hover:bg-primary-700 text-white';

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}

      {/* 弹窗渲染 */}
      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          {/* 遮罩层 */}
          <div className="fixed inset-0 bg-ink/60 backdrop-blur-sm" onClick={handleCancel} />

          {/* 弹窗卡片 */}
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            aria-describedby="confirm-dialog-message"
            tabIndex={-1}
            className="relative max-h-[88vh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface p-4 shadow-2xl z-10 fade-in sm:p-6"
          >
            {/* 图标 */}
            <div className="flex items-start gap-4">
              <div className={`flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${
                variant === 'danger' ? 'bg-danger-50 dark:bg-danger-900/40' : 'bg-primary-50 dark:bg-primary-900/40'
              }`}>
                <i className={`fas ${
                  variant === 'danger'
                    ? 'fa-exclamation-triangle text-danger-600 dark:text-danger-300'
                    : 'fa-question-circle text-primary-600 dark:text-primary-300'
                }`} />
              </div>

              <div className="flex-1 min-w-0">
                <h3 id="confirm-dialog-title" className="text-lg font-bold text-ink">{title}</h3>
                <p id="confirm-dialog-message" className="mt-2 text-sm text-ink-soft whitespace-pre-line">{message}</p>
              </div>
            </div>

            {/* 按钮 */}
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleCancel}
                className="flex-1 px-4 py-2 bg-canvas text-ink-soft rounded-lg hover:bg-line-strong transition text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                {cancelText}
              </button>
              <button
                onClick={handleConfirm}
                className={`flex-1 px-4 py-2 rounded-lg transition text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${confirmBtnClass}`}
              >
                {confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

// ── Hook ──────────────────────────────────────────────

export function useConfirm(): ConfirmFn {
  const context = useContext(ConfirmContext);
  if (!context) {
    throw new Error('useConfirm must be used within a ConfirmProvider');
  }
  return context;
}
