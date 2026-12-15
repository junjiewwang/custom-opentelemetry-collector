/**
 * useDialogKeyboard — 自绘模态的键盘边界
 *
 * 与 DetailDrawer 的焦点陷阱口径一致：初始焦点进入面板、Tab/Shift+Tab 在首尾循环、
 * Escape 关闭、关闭后归还焦点，并锁定/恢复背景滚动。用 ref 精确绑定面板，
 * 避免页面上同时存在抽屉与其它 role="dialog" 时串台。
 */

import { useEffect, useRef, type RefObject } from 'react';

export function useDialogKeyboard(
  open: boolean,
  onClose: () => void,
  dialogRef: RefObject<HTMLElement | null>,
) {
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    restoreRef.current = document.activeElement as HTMLElement | null;
    const focusables = () => [...dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
    )].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 || r.height > 0; });
    const raf = requestAnimationFrame(() => (focusables()[0] ?? dialog).focus());
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) { e.preventDefault(); dialog.focus(); return; }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement;
      if (!dialog.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (active === first || active === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', handleKey);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus();
    };
  }, [open, onClose, dialogRef]);
}
