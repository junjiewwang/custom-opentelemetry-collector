/**
 * TimeRangePicker 组件 - 弹出式时间范围选择器
 *
 * 模仿 Kibana/Trace 风格：
 * - 触发按钮显示当前选中的范围
 * - 点击后弹出面板，内含 12 个快捷预设 + 2 个 datetime-local 输入 + 确定按钮
 * - 选定后通过 onChange 回调通知父组件
 */

import { useState, useRef, useEffect } from 'react';

import { TIME_RANGE_PRESETS, timeRangeMs } from '@/utils/metric';

/** 预设选项统一从 utils/metric 的单一事实源派生。 */
const PRESETS = TIME_RANGE_PRESETS.map(p => ({ label: p.zhLabel ?? p.label, value: p.value }));

function formatDateTime(d: Date): string {
  // datetime-local expects LOCAL time (no timezone marker).
  // Use toISOString-aligned LOCAL components to avoid UTC drift.
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    '-' + pad(d.getMonth() + 1) +
    '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) +
    ':' + pad(d.getMinutes())
  );
}

function applyPreset(value: string): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - timeRangeMs(value));
  return { start: formatDateTime(start), end: formatDateTime(end) };
}

function formatRangeLabel(start: string, end: string): string {
  // If matches a known preset, show preset name; otherwise show date range
  for (const p of PRESETS) {
    const r = applyPreset(p.value);
    if (r.start === start && r.end === end) return p.label;
  }
  return `${start} → ${end}`;
}

interface TimeRangePickerProps {
  start: string;
  end: string;
  onChange: (start: string, end: string) => void;
}

export default function TimeRangePicker({ start, end, onChange }: TimeRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState(start);
  const [draftEnd, setDraftEnd] = useState(end);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setDraftStart(start);
      setDraftEnd(end);
      setActivePreset(null);
    }
  }, [open, start, end]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (open) document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const applyPresetLocal = (value: string) => {
    setActivePreset(value);
    const r = applyPreset(value);
    setDraftStart(r.start);
    setDraftEnd(r.end);
  };

  const confirm = () => {
    onChange(draftStart, draftEnd);
    setOpen(false);
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full px-3 py-2 border border-line rounded-lg text-sm text-left bg-surface hover:border-primary-400 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 flex items-center justify-between gap-1"
      >
        <span>{formatRangeLabel(start, end)}</span>
        <i className="fas fa-chevron-down text-ink-faint text-xs" />
      </button>

      {open && (
        <div className="absolute z-20 mt-1 right-0 bg-surface rounded-lg shadow-lg border border-line p-4 w-[420px]">
          <div className="text-sm font-medium text-ink-soft mb-3">时间选择</div>

          {/* Preset grid: 4 columns */}
          <div className="grid grid-cols-4 gap-2 mb-3">
            {PRESETS.map(p => (
              <button
                key={p.value}
                type="button"
                onClick={() => applyPresetLocal(p.value)}
                className={`px-2 py-1.5 text-xs border rounded transition-colors ${
                  activePreset === p.value
                    ? 'bg-primary-600 text-white border-primary-600'
                    : 'border-line text-ink-soft hover:border-primary-400 hover:bg-primary-50'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Custom range inputs + confirm */}
          <div className="flex gap-2 items-center mb-2">
            <input
              type="datetime-local"
              value={draftStart}
              onChange={e => { setDraftStart(e.target.value); setActivePreset(null); }}
              className="flex-1 px-2 py-1.5 border border-line rounded text-sm"
            />
            <span className="text-ink-faint">—</span>
            <input
              type="datetime-local"
              value={draftEnd}
              onChange={e => { setDraftEnd(e.target.value); setActivePreset(null); }}
              className="flex-1 px-2 py-1.5 border border-line rounded text-sm"
            />
          </div>
          <button
            type="button"
            onClick={confirm}
            className="w-full px-3 py-1.5 bg-primary-600 text-white text-sm rounded hover:bg-primary-700 transition-colors"
          >
            确定
          </button>
        </div>
      )}
    </div>
  );
}
