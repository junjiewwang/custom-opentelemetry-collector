/**
 * ColumnSetting — 结果列表的列显示设置
 *
 * 设计：必选列不可取消，勾选结果由调用方持久化（URL 或本地偏好），
 * 组件本身不持有持久化逻辑。用原生 checkbox + 语义令牌，不依赖外部组件库。
 */

import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export interface ColumnOption {
  key: string;
  label: string;
  /** 必选列不可取消 */
  required?: boolean;
}

export interface ColumnSettingProps {
  options: ColumnOption[];
  selected: string[];
  onChange: (keys: string[]) => void;
  className?: string;
  /** 弹层相对触发按钮的方向；卡片头部上方有图表时改用 bottom 避免被 canvas 拦截 */
  placement?: 'top' | 'bottom';
}

export function ColumnSetting({ options, selected, onChange, className, placement = 'top' }: ColumnSettingProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (open) document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  // 打开时 Escape 关闭并把焦点还给触发按钮，与其余自绘弹层口径一致。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const toggle = (key: string) => {
    const option = options.find(o => o.key === key);
    if (option?.required) return;
    onChange(selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key]);
  };

  return (
    <div className={cn('relative', className)} ref={ref} data-slot="column-setting">
      <button
        ref={buttonRef}
        type="button"
        aria-label="列设置"
        title="列设置"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-line rounded-lg bg-surface hover:bg-canvas transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
      >
        <i aria-hidden="true" className="fas fa-columns text-xs" />
        <span>Columns</span>
      </button>
      {open && (
        <div
          data-slot="column-setting-panel"
          id={panelId}
          role="group"
          aria-label="列设置选项"
          className={`absolute right-0 z-30 max-h-[70vh] w-48 overflow-auto rounded-lg border border-line bg-surface p-3 shadow-lg ${
            placement === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1'
          }`}
        >
          <div className="mb-2 text-xs font-medium text-ink-soft">显示列</div>
          <div className="space-y-1.5">
            {options.map(option => (
              <label
                key={option.key}
                data-column-key={option.key}
                className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(option.key)}
                  disabled={option.required}
                  onChange={() => toggle(option.key)}
                  className="h-3.5 w-3.5 accent-primary-600"
                />
                {option.label}
                {option.required && <span className="ml-auto text-[10px] text-ink-muted">必选</span>}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default ColumnSetting;
