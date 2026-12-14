/**
 * AppDetailDrawer — 右侧滑动抽屉，展示 App Retention + Token 管理
 *
 * 功能：
 * - 遮罩层点击关闭 / ✕ 按钮关闭 / ESC 关闭
 * - Retention Tab：三行 signal retention 配置
 * - Token 管理（底部）
 * - 300ms ease-out 滑动动画
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import AppRetentionRow from '@/components/AppRetentionRow';
import { copyText } from '@/utils/clipboard';
import type { App } from '@/types/api';
import type { AppRetentionResponse } from '@/types/storage';

interface Props {
  app: App | null;
  open: boolean;
  onClose: () => void;
  onDelete?: (appId: string) => void;
}

export default function AppDetailDrawer({ app, open, onClose, onDelete }: Props) {
  const { showToast } = useToast();
  const [retention, setRetention] = useState<AppRetentionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  const loadRetention = useCallback(async () => {
    if (!app) return;
    setLoading(true);
    try {
      const r = await apiClient.getAppRetention(app.id);
      setRetention(r);
    } catch { setRetention(null); }
    finally { setLoading(false); }
  }, [app]);

  useEffect(() => {
    if (open && app) loadRetention();
  }, [open, app, loadRetention]);

  useEffect(() => {
    if (!open) {
      prevFocusRef.current?.focus();
      prevFocusRef.current = null;
      return;
    }
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => drawerRef.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return; }
      if (e.key !== 'Tab') return;
      const panel = drawerRef.current;
      if (!panel) return;
      const focusables = [...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 || r.height > 0; });
      if (focusables.length === 0) { e.preventDefault(); panel.focus(); return; }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (!panel.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !app) return null;

  const signals = ['trace', 'metric', 'log'];

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-30 bg-black/30 backdrop-blur-sm transition-opacity" onClick={onClose} />

      {/* Drawer */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label={`应用 ${app.name || app.id} 配置`}
        tabIndex={-1}
        className="fixed top-0 right-0 z-40 h-full w-full max-w-md bg-surface shadow-2xl transform transition-transform duration-300 ease-out overflow-y-auto outline-none"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 border-b border-line bg-surface">
          <div>
            <h2 className="text-lg font-bold text-ink">{app.name || app.id}</h2>
            <p className="text-xs text-ink-muted font-mono">{app.id}</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-canvas cursor-pointer text-ink-faint hover:text-ink-soft">
            <i className="fas fa-times" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-5">
          {/* Retention Section */}
          <div>
            <h3 className="text-sm font-semibold text-ink-soft mb-3">Retention Policy</h3>
            {loading ? (
              <div className="space-y-3">
                {signals.map(s => (<div key={s} className="h-20 bg-canvas rounded-lg animate-pulse" />))}
              </div>
            ) : (
              <div className="space-y-3">
                {signals.map(signal => (
                  <AppRetentionRow
                    key={signal}
                    appId={app.id}
                    signal={signal}
                    data={retention?.[signal] ?? null}
                    onChange={loadRetention}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Divider */}
          <hr className="border-line" />

          {/* Token Section */}
          <div>
            <h3 className="text-sm font-semibold text-ink-soft mb-3">Token</h3>
            <div className="flex items-center gap-2">
              <code className={`flex-1 px-3 py-2 text-xs rounded-md border border-line bg-canvas text-ink-soft ${showToken ? '' : 'blur-sm select-none'}`}>
                {app.token}
              </code>
              <button
                onClick={() => {
                  void copyText(app.token).then((ok) => {
                    showToast(ok ? 'Token copied' : 'Failed to copy', ok ? 'success' : 'error');
                  });
                }}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-line text-ink-faint hover:text-sky-600 cursor-pointer text-sm"
                title="Copy Token"
              >
                <i className="far fa-copy" />
              </button>
              <button
                onClick={() => setShowToken(s => !s)}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-line text-ink-faint hover:text-ink-soft cursor-pointer text-sm"
                title={showToken ? 'Hide' : 'Show'}
              >
                <i className={`fas ${showToken ? 'fa-eye-slash' : 'fa-eye'}`} />
              </button>
            </div>
            <p className="text-xs text-ink-faint mt-1">用于 Agent 连接认证，请妥善保管</p>
          </div>

          {/* Delete */}
          {onDelete && (
            <button
              onClick={() => { onDelete(app.id); onClose(); }}
              className="w-full py-2 text-sm text-red-600 border border-red-200 rounded-lg hover:bg-red-50 cursor-pointer"
            >
              删除应用
            </button>
          )}
        </div>
      </div>
    </>
  );
}
