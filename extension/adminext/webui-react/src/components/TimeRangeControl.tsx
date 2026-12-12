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
import { REFRESH_OPTIONS } from '@/features/metrics/hooks/useAutoRefresh';
import type { RefreshInterval } from '@/features/metrics/hooks/useAutoRefresh';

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

  useEffect(() => {
    if (open) {
      const custom = fromCustom(value);
      setDraftStart(custom?.start ?? '');
      setDraftEnd(custom?.end ?? '');
      setActivePreset(null);
    }
  }, [open, value]);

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
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        data-slot="time-range-control"
        title={formatTimeRangeLabel(value)}
        onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2 border border-line rounded-lg text-sm text-left bg-surface hover:border-primary-400 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 flex items-center justify-between gap-1"
      >
        <span className="truncate">{formatTimeRangeLabel(value)}</span>
        <i className="fas fa-chevron-down text-ink-faint text-xs" />
      </button>

      {open && (
        <div className="absolute z-20 mt-1 right-0 bg-surface rounded-lg shadow-lg border border-line p-4 w-[420px]">
          <div className="text-sm font-medium text-ink-soft mb-3">时间选择</div>
          <div className="grid grid-cols-4 gap-2 mb-3">
            {PRESETS.map(p => (
              <button
                key={p.value}
                type="button"
                onClick={() => { setActivePreset(p.value); onChange(p.value); setOpen(false); }}
                className={`px-2 py-1.5 text-xs border rounded transition-colors ${
                  activePreset === p.value || (!activePreset && value === p.value)
                    ? 'bg-primary-600 text-white border-primary-600'
                    : 'border-line text-ink-soft hover:border-primary-400 hover:bg-primary-50'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex gap-2 items-center mb-2">
            <input
              type="datetime-local"
              aria-label="起始时间"
              value={draftStart}
              onChange={e => { setDraftStart(e.target.value); setActivePreset(null); }}
              className="flex-1 px-2 py-1.5 border border-line rounded text-sm"
            />
            <span className="text-ink-faint">—</span>
            <input
              type="datetime-local"
              aria-label="结束时间"
              value={draftEnd}
              onChange={e => { setDraftEnd(e.target.value); setActivePreset(null); }}
              className="flex-1 px-2 py-1.5 border border-line rounded text-sm"
            />
          </div>
          <button
            type="button"
            onClick={confirm}
            disabled={!draftStart || !draftEnd}
            className="w-full px-3 py-1.5 bg-primary-600 text-white text-sm rounded hover:bg-primary-700 transition-colors disabled:opacity-50"
          >
            确定
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 工具栏形态（Metrics 页头操作区）：预设按钮组 + 自定义弹窗 + 自动刷新。
 * 与 dropdown 形态共用同一预设表、custom 编码与值语义，不再维护第二套实现。
 */
export interface TimeRangeToolbarProps {
  value: string;
  onChange: (value: string) => void;
  refreshInterval?: RefreshInterval;
  onRefreshChange?: (v: RefreshInterval) => void;
}

export function TimeRangeToolbar({
  value, onChange, refreshInterval = 'off', onRefreshChange,
}: TimeRangeToolbarProps) {
  const [showCustom, setShowCustom] = useState(false);
  const initial = fromCustom(value);
  const [customFrom, setCustomFrom] = useState(initial?.start ?? '');
  const [customTo, setCustomTo] = useState(initial?.end ?? '');
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showCustom) return;
    const handler = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setShowCustom(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showCustom]);

  const applyCustomRange = () => {
    const from = new Date(customFrom).getTime();
    const to = new Date(customTo).getTime();
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
      onChange(encodeCustomRange(from, to));
    }
    setShowCustom(false);
  };

  const isRefreshing = refreshInterval !== 'off';

  return (
    <div className="flex items-center gap-3" data-slot="time-range-toolbar">
      <span className="text-sm text-ink-muted flex-shrink-0">
        <i className="fas fa-clock mr-1" />
        Range:
      </span>

      <div className="flex items-center gap-1 flex-wrap">
        {TIME_RANGE_PRESETS.map(preset => (
          <button
            key={preset.value}
            onClick={() => onChange(preset.value)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition whitespace-nowrap ${
              value === preset.value
                ? 'bg-primary-600 text-white shadow-sm'
                : 'bg-canvas text-ink-muted hover:bg-line-strong hover:text-ink'
            }`}
          >
            {preset.label}
          </button>
        ))}

        <div className="relative" ref={popoverRef}>
          <button
            onClick={() => {
              const custom = fromCustom(value);
              setCustomFrom(custom?.start ?? '');
              setCustomTo(custom?.end ?? '');
              setShowCustom(o => !o);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition whitespace-nowrap ${
              value.startsWith('custom_')
                ? 'bg-primary-600 text-white shadow-sm'
                : 'bg-canvas text-ink-muted hover:bg-line-strong hover:text-ink'
            }`}
          >
            <i className="fas fa-calendar-alt mr-1" />
            Custom
          </button>

          {showCustom && (
            <div className="absolute top-full right-0 mt-2 bg-surface border border-line rounded-lg shadow-lg p-4 z-50 w-72">
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-ink-muted mb-1">From</label>
                  <input
                    type="datetime-local"
                    aria-label="起始时间"
                    value={customFrom}
                    onChange={e => setCustomFrom(e.target.value)}
                    className="w-full px-3 py-1.5 border border-line rounded text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-muted mb-1">To</label>
                  <input
                    type="datetime-local"
                    aria-label="结束时间"
                    value={customTo}
                    onChange={e => setCustomTo(e.target.value)}
                    className="w-full px-3 py-1.5 border border-line rounded text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={applyCustomRange}
                    disabled={!customFrom || !customTo}
                    className="flex-1 px-3 py-1.5 bg-primary-600 text-white rounded text-xs font-medium hover:bg-primary-700 transition disabled:opacity-50"
                  >
                    Apply
                  </button>
                  <button
                    onClick={() => setShowCustom(false)}
                    className="px-3 py-1.5 bg-canvas text-ink-soft rounded text-xs hover:bg-line-strong transition"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {onRefreshChange && (
        <div className="flex items-center gap-2 ml-auto">
          {isRefreshing && (
            <span className="text-xs text-ink-faint">
              <i className="fas fa-sync-alt fa-spin mr-1 text-primary-500" />
              {refreshInterval}
            </span>
          )}
          <select
            value={refreshInterval}
            onChange={e => onRefreshChange(e.target.value as RefreshInterval)}
            className="px-2 py-1.5 bg-canvas border border-line rounded-md text-xs text-ink-soft focus:ring-2 focus:ring-primary-500"
          >
            {REFRESH_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
