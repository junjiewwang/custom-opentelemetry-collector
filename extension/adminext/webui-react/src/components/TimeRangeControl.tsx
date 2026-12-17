/**
 * TimeRangeControl — 全站共享的时间范围控件
 *
 * 归一目标：时间范围状态统一为 `utils/metric.ts` 的单一事实源
 * （TIME_RANGE_PRESETS / encodeCustomRange / parseCustomRange），
 * 页面不再各自维护 datetime-local ↔ 毫秒的换算与预设映射。
 *
 * 值语义与 features/metrics/hooks/useTimeRange 完全一致：
 * - 预设字符串，如 '15m' / '24h'
 * - 自定义范围 'custom_<startMs>_<endMs>'（由 encodeCustomRange 生成）
 *
 * 纯展示组件，状态由调用方持有；本组件不发起请求、不写 URL。
 */

import { useState, useRef, useEffect } from 'react';
import {
  TIME_RANGE_PRESETS, encodeCustomRange, parseCustomRange,
} from '@/utils/metric';

const PRESETS = TIME_RANGE_PRESETS.map(p => ({ label: p.zhLabel ?? p.label, value: p.value }));

function formatDateTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromCustom(value: string): { start: string; end: string } | null {
  const range = parseCustomRange(value);
  if (!range) return null;
  return { start: formatDateTime(new Date(range.start)), end: formatDateTime(new Date(range.end)) };
}

export function formatTimeRangeLabel(value: string): string {
  const custom = fromCustom(value);
  if (custom) {
    // 同日省略重复日期，避免长标签在页头按钮里换行、与旁边刷新按钮高度不齐。
    const [startDate = '', startTime = ''] = custom.start.split('T');
    const [endDate = '', endTime = ''] = custom.end.split('T');
    return startDate === endDate
      ? `${startDate} ${startTime} → ${endTime}`
      : `${startDate.slice(5)} ${startTime} → ${endDate.slice(5)} ${endTime}`;
  }
  return PRESETS.find(p => p.value === value)?.label ?? PRESETS.find(p => p.value === '1h')!.label;
}

export interface TimeRangeControlProps {
  value: string;
  onChange: (value: string) => void;
}

export default function TimeRangeControl({ value, onChange }: TimeRangeControlProps) {
  const [open, setOpen] = useState(false);
  const initial = fromCustom(value);
  const [draftStart, setDraftStart] = useState(initial?.start ?? '');
  const [draftEnd, setDraftEnd] = useState(initial?.end ?? '');
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      const custom = fromCustom(value);
      setDraftStart(custom?.start ?? '');
      setDraftEnd(custom?.end ?? '');
      setActivePreset(null);
    }
  }, [open, value]);

  // Escape 与其它下拉/建议面板一致：按下即收起，并把焦点还给触发按钮
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (open) document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const confirm = () => {
    const start = new Date(draftStart).getTime();
    const end = new Date(draftEnd).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      onChange(encodeCustomRange(start, end));
      setOpen(false);
      triggerRef.current?.focus();
    }
  };
  const startMs = new Date(draftStart).getTime();
  const endMs = new Date(draftEnd).getTime();
  const invalidRange = Boolean(draftStart && draftEnd && Number.isFinite(startMs)
    && Number.isFinite(endMs) && endMs <= startMs);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        ref={triggerRef}
        data-slot="time-range-control"
        title={formatTimeRangeLabel(value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? 'time-range-popover' : undefined}
        onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2 border border-line rounded-lg text-sm text-left bg-surface hover:border-primary-400 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 flex items-center justify-between gap-1"
      >
        <span className="truncate">{formatTimeRangeLabel(value)}</span>
        <i aria-hidden="true" className="fas fa-chevron-down text-ink-muted text-xs" />
      </button>

      {open && (
        <div id="time-range-popover" role="dialog" aria-label="时间选择"
          className="absolute z-20 mt-1 right-0 bg-surface rounded-lg shadow-lg border border-line p-4 w-[420px] max-w-[calc(100vw-2rem)]">
          <div className="text-sm font-medium text-ink-soft mb-3">时间选择</div>
          <div className="grid grid-cols-4 gap-2 mb-3" role="group" aria-label="时间范围预设">
            {PRESETS.map(p => (
              <button
                key={p.value}
                type="button"
                onClick={() => { setActivePreset(p.value); onChange(p.value); setOpen(false); triggerRef.current?.focus(); }}
                className={`px-2 py-1.5 text-xs border rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                  activePreset === p.value || (!activePreset && value === p.value)
                    ? 'bg-primary-600 text-white border-primary-600'
                    : 'border-line text-ink-soft hover:border-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/40 dark:hover:text-primary-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="mb-2 space-y-2">
            <label className="block">
              <span className="mb-1 block text-xs text-ink-muted">开始</span>
              <input
                type="datetime-local"
                aria-label="起始时间"
                value={draftStart}
                onChange={e => { setDraftStart(e.target.value); setActivePreset(null); }}
                className="w-full min-w-0 px-2 py-1.5 border border-line rounded text-sm bg-canvas text-ink focus:border-primary-500 focus:ring-2 focus:ring-primary-500/40"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-ink-muted">结束</span>
              <input
                type="datetime-local"
                aria-label="结束时间"
                aria-invalid={invalidRange || undefined}
                aria-describedby={invalidRange ? 'time-range-error' : undefined}
                value={draftEnd}
                onChange={e => { setDraftEnd(e.target.value); setActivePreset(null); }}
                className="w-full min-w-0 px-2 py-1.5 border border-line rounded text-sm bg-canvas text-ink focus:border-primary-500 focus:ring-2 focus:ring-primary-500/40"
              />
            </label>
          </div>
          {invalidRange && (
            <p id="time-range-error" data-slot="time-range-error" role="alert"
              className="mb-2 text-xs text-danger-600 dark:text-danger-300">结束时间必须晚于起始时间</p>
          )}
          <button
            type="button"
            onClick={confirm}
            disabled={!draftStart || !draftEnd || invalidRange}
            className="w-full px-3 py-1.5 bg-primary-600 text-white text-sm rounded hover:bg-primary-700 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            确定
          </button>
        </div>
      )}
    </div>
  );
}
