/**
 * RetentionEditModal — 单个信号的 retention 设置弹窗
 *
 * 独立于详情页面，高内聚低耦合：
 *   - 接收 onSave 回调，不关心父组件如何刷新
 *   - 预设列表和自定义输入完全自包含
 *   - 自绘模态复用 useDialogKeyboard 的初始焦点/Tab/Escape/滚动锁/焦点归还
 */

import { useCallback, useRef, useState } from 'react';
import { useDialogKeyboard } from '@/hooks/useDialogKeyboard';

const PRESETS = [
  { label: '7d', days: 7 },
  { label: '14d', days: 14 },
  { label: '30d', days: 30 },
  { label: '60d', days: 60 },
  { label: '90d', days: 90 },
];

const SIGNAL_ICONS: Record<string, string> = {
  trace: 'fa-bolt',
  metric: 'fa-chart-line',
  log: 'fa-file-lines',
};
const SIGNAL_COLORS: Record<string, string> = {
  trace: 'text-primary-700 dark:text-primary-300',
  metric: 'text-success-700 dark:text-success-300',
  log: 'text-warning-700 dark:text-warning-300',
};

interface Props {
  open: boolean;
  signal: string;
  currentDays: number | null;
  onSave: (days: number) => Promise<void>;
  onClose: () => void;
}

export default function RetentionEditModal({ open, signal, currentDays, onSave, onClose }: Props) {
  const [selected, setSelected] = useState<number | null>(currentDays);
  const [customOpen, setCustomOpen] = useState(false);
  const [customVal, setCustomVal] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const handleCancel = useCallback(() => {
    setSelected(currentDays);
    setCustomOpen(false);
    setError('');
    onClose();
  }, [currentDays, onClose]);
  useDialogKeyboard(open, handleCancel, dialogRef);

  if (!open) return null;

  const isPresetMatch = (d: number) => selected === d && !customOpen;

  const handlePreset = (days: number) => {
    setSelected(days);
    setCustomOpen(false);
    setError('');
  };

  const handleConfirm = async () => {
    const days = customOpen ? parseInt(customVal, 10) : selected;
    if (!days || days <= 0) {
      setError('请输入大于 0 的天数');
      if (customOpen) requestAnimationFrame(() => document.getElementById('retention-custom-days')?.focus());
      return;
    }
    setError('');
    setSaving(true);
    try { await onSave(days); onClose(); }
    catch { /* error handled by parent via toast */ }
    finally { setSaving(false); }
  };

  const chipClass = (active: boolean) => `px-3 py-1.5 text-sm rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
    active
      ? 'bg-primary-700 text-white border-primary-700 dark:bg-primary-600 dark:border-primary-600'
      : 'border-line text-ink-soft hover:border-primary-400'
  }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" data-slot="retention-edit-modal">
      <div className="fixed inset-0 bg-black/30 backdrop-blur-sm" onClick={handleCancel} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="retention-edit-title"
        aria-busy={saving || undefined}
        tabIndex={-1}
        className="relative bg-surface rounded-xl shadow-2xl w-full max-w-sm p-6 z-10 outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <h3 id="retention-edit-title" className="text-base font-bold text-ink flex items-center gap-2">
            <i aria-hidden="true" className={`fas ${SIGNAL_ICONS[signal]} ${SIGNAL_COLORS[signal]}`} />
            设置 {signalLabel(signal)} Retention
          </h3>
          <button
            onClick={handleCancel}
            aria-label="关闭保留策略设置"
            className="text-ink-muted hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
          >
            <i aria-hidden="true" className="fas fa-times" />
          </button>
        </div>

        {/* Preset chips */}
        <div role="group" aria-label="保留天数预设" className="flex flex-wrap gap-2 mb-3">
          {PRESETS.map(p => (
            <button key={p.days} type="button"
              aria-pressed={isPresetMatch(p.days)}
              onClick={() => handlePreset(p.days)}
              className={chipClass(isPresetMatch(p.days))}>
              {p.label}
            </button>
          ))}
          <button type="button"
            aria-pressed={customOpen}
            onClick={() => { setCustomOpen(true); setSelected(null); setError(''); }}
            className={chipClass(customOpen)}>
            自定义
          </button>
        </div>

        {/* Custom input */}
        {customOpen && (
          <div className="flex items-center gap-2 mb-3">
            <input id="retention-custom-days" type="number" min={1} placeholder="30" autoFocus
              aria-label="自定义保留天数"
              aria-invalid={!!error || undefined}
              aria-describedby={error ? 'retention-custom-error' : undefined}
              value={customVal}
              onChange={e => { setCustomVal(e.target.value); setError(''); }}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleConfirm(); } }}
              className="w-20 px-3 py-1.5 text-sm border border-line rounded-md bg-surface text-ink focus:border-primary-400 focus:ring-2 focus:ring-primary-500/30 outline-none" />
            <label htmlFor="retention-custom-days" className="text-sm text-ink-muted">天</label>
          </div>
        )}
        {error && (
          <p id="retention-custom-error" role="alert" className="mb-3 text-xs text-danger-700 dark:text-danger-300">{error}</p>
        )}

        {/* Actions */}
        <div className="flex gap-2 justify-end">
          <button onClick={handleCancel}
            className="px-4 py-1.5 text-sm border border-line rounded-lg text-ink-soft hover:bg-canvas cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
            取消
          </button>
          <button onClick={() => void handleConfirm()} disabled={saving}
            className="px-4 py-1.5 text-sm bg-primary-700 text-white dark:bg-primary-600 rounded-lg hover:bg-primary-800 dark:hover:bg-primary-700 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2">
            {saving ? '保存中...' : '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}

function signalLabel(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
