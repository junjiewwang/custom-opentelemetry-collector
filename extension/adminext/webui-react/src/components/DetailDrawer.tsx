/**
 * DetailDrawer - 可复用的右侧滑入抽屉组件
 *
 * 用于 Instances 和 Tasks 页面的详情展示面板。
 * 从右侧滑入，支持自定义宽度、标题、页脚按钮和关闭动画。
 *
 * @example
 * <DetailDrawer
 *   open={drawerOpen}
 *   onClose={() => setDrawerOpen(false)}
 *   title="Instance Details"
 *   subtitle="agent-001"
 *   width="lg"
 *   footer={<button onClick={handleAction}>Action</button>}
 * >
 *   <div>Detail content...</div>
 * </DetailDrawer>
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useShellChrome } from '@/contexts/ShellChromeContext';
import { copyText } from '@/utils/clipboard';

// ── 类型定义 ──────────────────────────────────────────

export interface DetailDrawerProps {
  /** 是否打开 */
  open: boolean;
  /** 关闭回调 */
  onClose: () => void;
  /** 抽屉标题 */
  title?: string;
  /** 副标题（如实例 ID、任务 ID） */
  subtitle?: string;
  /** 抽屉宽度：sm=384px, md=480px, lg=640px, xl=768px, wide=分析工作台, full=100% */
  width?: 'sm' | 'md' | 'lg' | 'xl' | 'wide' | 'full';
  /** 是否隐藏默认头部（由子组件自行渲染完整头部） */
  hideHeader?: boolean;
  /** 是否在打开时声明式隐藏全局浮动控件（如侧边栏折叠按钮） */
  suppressShellFloatingUI?: boolean;
  /** 自定义页脚内容 */
  footer?: ReactNode;
  /** 子内容 */
  children: ReactNode;
  /** 额外的 className（应用到抽屉面板） */
  className?: string;
  /** 内容区域额外 className（用于 full-bleed / 全高场景） */
  bodyClassName?: string;
  /** 遮罩层额外 className；语义黑透明覆盖层可由消费方指定 */
  backdropClassName?: string;
  /** 给 dialog 节点挂测试/无障碍探针用的稳定槽位 */
  dataSlot?: string;
}

// ── 宽度映射 ──────────────────────────────────────────

const WIDTH_MAP: Record<string, string> = {
  sm: 'max-w-sm',     // 384px
  md: 'max-w-md',     // 448px → 实际 480px
  lg: 'max-w-lg',     // 512px → 实际 640px
  xl: 'max-w-xl',     // 576px → 实际 768px
  wide: 'max-w-[min(92vw,1600px)]',
  full: 'max-w-full',
};

const DRAWER_ANIMATION_MS = 250;

// ── 组件实现 ──────────────────────────────────────────

export default function DetailDrawer({
  open,
  onClose,
  title,
  subtitle,
  width = 'lg',
  hideHeader = false,
  suppressShellFloatingUI = false,
  footer,
  children,
  className = '',
  bodyClassName = '',
  backdropClassName = 'bg-gray-900/40',
  dataSlot,
}: DetailDrawerProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { acquireFloatingUILock } = useShellChrome();
  const [shouldRender, setShouldRender] = useState(open);
  const [isClosing, setIsClosing] = useState(false);

  // ── open/close 生命周期：关闭时保留 DOM，等待退出动画结束再卸载 ─────

  useEffect(() => {
    if (open) {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (!shouldRender) prevFocusRef.current = document.activeElement as HTMLElement | null;
      setShouldRender(true);
      setIsClosing(false);
      // 打开后把焦点放进抽屉，键盘/读屏用户不必从页面开头 Tab 进来。
      requestAnimationFrame(() => drawerRef.current?.focus());
      return;
    }

    if (!shouldRender) return;

    setIsClosing(true);
    closeTimerRef.current = setTimeout(() => {
      setShouldRender(false);
      setIsClosing(false);
      closeTimerRef.current = null;
      // 退出动画结束后把焦点还给打开抽屉的那个控件。
      prevFocusRef.current?.focus();
      prevFocusRef.current = null;
    }, DRAWER_ANIMATION_MS);

    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [open, shouldRender]);

  // ── Escape 键关闭 ──────────────────────────────────

  useEffect(() => {
    if (!shouldRender) return;

    const handleKey = (e: KeyboardEvent) => {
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
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [shouldRender, onClose]);

  // ── 抽屉在 DOM 中期间都锁定 body 滚动；退出动画结束后再释放 ─────────

  useEffect(() => {
    if (!shouldRender) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, [shouldRender]);

  // ── 沉浸式抽屉可声明隐藏全局浮动控件；退出动画结束后再释放 ─────────

  useEffect(() => {
    if (!shouldRender || !suppressShellFloatingUI) return;
    const release = acquireFloatingUILock();
    return release;
  }, [shouldRender, suppressShellFloatingUI, acquireFloatingUILock]);

  // ── 组件卸载时清理动画定时器 ──────────────────────────

  useEffect(() => () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  if (!shouldRender) return null;

  const widthClass = WIDTH_MAP[width] || WIDTH_MAP.lg;
  const backdropClass = isClosing ? 'opacity-0' : 'opacity-100';
  const panelAnimationClass = isClosing ? 'animate-slide-out-right' : 'animate-slide-in-right';

  return (
    <div className="fixed inset-0 z-[70] flex">
      {/* 遮罩层 */}
      <div
        className={`fixed inset-0 ${backdropClassName} backdrop-blur-[2px] transition-opacity ${backdropClass}`}
        style={{ transitionDuration: `${DRAWER_ANIMATION_MS}ms` }}
        onClick={onClose}
      />

      {/* 抽屉面板 */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label={title || '详情面板'}
        tabIndex={-1}
        data-slot={dataSlot}
        className={`fixed right-0 top-0 h-full w-full ${widthClass} bg-surface shadow-2xl flex flex-col z-10 outline-none ${panelAnimationClass} ${className}`}
        style={{ animationDuration: `${DRAWER_ANIMATION_MS}ms` }}
      >
        {/* 头部 */}
        {!hideHeader && (
          <div className="flex items-center justify-between px-6 py-4 border-b border-line flex-shrink-0">
            <div className="min-w-0 flex-1">
              {title && (
                <h3 className="text-lg font-bold text-ink truncate">{title}</h3>
              )}
              {subtitle && (
                <p className="text-sm text-ink-muted font-mono truncate mt-0.5">{subtitle}</p>
              )}
            </div>
            <button
              onClick={onClose}
              className="ml-4 p-2 text-ink-muted hover:text-ink hover:bg-canvas rounded-lg transition flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              aria-label="Close"
              title="Close"
            >
              <i aria-hidden="true" className="fas fa-times" />
            </button>
          </div>
        )}

        {/* 内容区域（默认可滚动；复杂页面可通过 bodyClassName 接管） */}
        <div className={`flex-1 min-h-0 overflow-y-auto px-6 py-4 ${bodyClassName}`}>
          {children}
        </div>

        {/* 页脚（可选） */}
        {footer && (
          <div className="flex-shrink-0 px-6 py-4 border-t border-line bg-canvas">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

// ── 抽屉内容辅助子组件 ──────────────────────────────────

/** 抽屉内的分区标题 */
export function DrawerSection({ title, children, className = '' }: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mb-6 ${className}`}>
      <h4 className="text-sm font-semibold text-ink-muted uppercase tracking-wider mb-3">{title}</h4>
      {children}
    </div>
  );
}

/** 抽屉内的 Key-Value 信息行 */
export function DrawerInfoRow({ label, value, mono = false, copyable = false }: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  copyable?: boolean;
}) {
  const handleCopy = () => {
    if (typeof value === 'string') {
      void copyText(value);
    }
  };

  return (
    <div className="flex items-start py-2 border-b border-line last:border-b-0">
      <span className="text-sm text-ink-muted w-36 flex-shrink-0">{label}</span>
      <span className={`text-sm text-ink flex-1 break-all ${mono ? 'font-mono text-xs' : ''}`}>
        {value || <span className="text-ink-muted">-</span>}
      </span>
      {copyable && typeof value === 'string' && value && (
        <button
          onClick={handleCopy}
          className="ml-2 text-ink-muted hover:text-ink transition flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          aria-label="Copy"
          title="Copy"
        >
          <i aria-hidden="true" className="fas fa-copy text-xs" />
        </button>
      )}
    </div>
  );
}
