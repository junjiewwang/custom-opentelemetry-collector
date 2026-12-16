/**
 * AppRetentionRow — 单个信号的 retention 只读行
 *
 * 职责：展示当前值，点击或 Enter/Space 打开 RetentionEditModal 进行设置。
 * 高内聚低耦合：编辑逻辑完全在 Modal 中，本组件只有展示 + 回调。
 */

import { useState } from 'react';
import { apiClient } from '@/api/client';
import RetentionEditModal from '@/components/RetentionEditModal';
import type { SignalRetention } from '@/types/storage';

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
  appId: string;
  signal: string;
  data: SignalRetention | null;
  onChange: () => void;
}

export default function AppRetentionRow({ appId, signal, data, onChange }: Props) {
  const [modalOpen, setModalOpen] = useState(false);

  const isFromApp = data?.source === 'app';
  const currentDays = parseDays(data?.value ?? '');

  const handleSave = async (days: number): Promise<void> => {
    await apiClient.setAppRetention(appId, signal, `${days * 24}h`);
    onChange();
  };

  const handleReset = async () => {
    await apiClient.deleteAppRetention(appId, signal);
    onChange();
  };

  const PRESETS = [7, 14, 30, 60, 90];
  const isPreset = isFromApp && currentDays != null && PRESETS.includes(currentDays);
  const rowLabel = `设置 ${signal} 保留策略，当前 ${
    isFromApp && currentDays != null ? `${currentDays} 天（应用自定义）` : `${parseDays(data?.platform_default ?? '')} 天（平台默认）`
  }`;

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        aria-label={rowLabel}
        onClick={() => setModalOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setModalOpen(true);
          }
        }}
        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border cursor-pointer transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
          isFromApp ? 'border-primary-200 bg-primary-50 dark:border-primary-700 dark:bg-primary-900/30' : 'border-line'
        }`}
      >
        <i aria-hidden="true" className={`fas ${SIGNAL_ICONS[signal]} ${SIGNAL_COLORS[signal]} text-sm`} />
        <span className="text-sm font-medium text-ink-soft capitalize">{signal}</span>
        <span className="flex-1 text-right text-sm">
          {isFromApp && currentDays != null ? (
            <b className="text-ink mr-1">{currentDays}d</b>
          ) : (
            <span className="text-ink-muted mr-1">{parseDays(data?.platform_default ?? '')}d</span>
          )}
        </span>
        {/* Status tag */}
        {isFromApp && !isPreset && (
          <span className="text-[10px] px-1.5 py-0.5 bg-warning-100 text-warning-800 dark:bg-warning-900/40 dark:text-warning-200 rounded">自定义</span>
        )}
        {!isFromApp && (
          <span className="text-[10px] text-ink-muted">默认</span>
        )}
        {/* Reset (stop propagation so it doesn't open modal) */}
        {isFromApp && (
          <button
            aria-label={`重置 ${signal} 保留策略`}
            title={`重置 ${signal} 保留策略`}
            onClick={e => { e.stopPropagation(); void handleReset(); }}
            onKeyDown={e => e.stopPropagation()}
            className="text-[10px] text-ink-muted hover:text-danger-600 dark:hover:text-danger-300 cursor-pointer ml-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
          >
            <i aria-hidden="true" className="fas fa-undo" />
          </button>
        )}
      </div>

      <RetentionEditModal
        open={modalOpen}
        signal={signal}
        currentDays={currentDays}
        onSave={handleSave}
        onClose={() => setModalOpen(false)}
      />
    </>
  );
}

function parseDays(dur: string): number | null {
  const m = dur.match(/^(\d+)h/);
  if (!m?.[1]) return null;
  return Math.floor(parseInt(m[1], 10) / 24);
}
