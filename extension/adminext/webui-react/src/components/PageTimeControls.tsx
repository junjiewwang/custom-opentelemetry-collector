/**
 * PageTimeControls — 页面右上角统一的时间/刷新操作区
 *
 * 页头右上 operation 槽约定：辅助项 → 时间选择器 → 自动刷新 → 操作按钮，
 * 顺序固定、位置固定；收敛成一个组件由 PageHeader.actions 承载，避免各页各自复制。
 *
 * 值与 useTimeRange 一致（预设字符串或 custom_<start>_<end>），
 * 自动刷新复用与 Metrics 页相同的 RefreshInterval 语义（默认关闭）。
 */

import { useId } from 'react';
import type { ReactNode } from 'react';
import TimeRangeControl from '@/components/TimeRangeControl';
import { REFRESH_OPTIONS } from '@/features/metrics/hooks/useAutoRefresh';
import type { RefreshInterval } from '@/features/metrics/hooks/useAutoRefresh';
import { cn } from '@/lib/utils';
import { shiftTimeRange, zoomOutTimeRange } from '@/utils/metric';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

export interface PageTimeControlsProps {
  value: string;
  onChange: (value: string) => void;
  /** 手动刷新；不传则不渲染刷新按钮 */
  onRefresh?: () => void;
  refreshInterval?: RefreshInterval;
  onRefreshIntervalChange?: (v: RefreshInterval) => void;
  /** 放在时间选择器左侧的辅助项（如结果计数、次要操作） */
  leading?: ReactNode;
  className?: string;
}

export function PageTimeControls({
  value, onChange, onRefresh, refreshInterval = 'off', onRefreshIntervalChange, leading, className,
}: PageTimeControlsProps) {
  const refreshing = refreshInterval !== 'off';
  const statusId = useId();
  return (
    <div data-slot="page-time-controls" role="group" aria-label="页面时间与刷新操作"
      className={cn('flex flex-wrap items-center justify-end gap-2', className)}>
      {leading}
      <div className="w-full min-w-0 md:w-56 md:flex-shrink-0">
        <TimeRangeControl value={value} onChange={onChange} />
      </div>
      <div className="flex flex-shrink-0 items-center gap-1 rounded-lg border border-line bg-canvas p-0.5"
        role="group" aria-label="时间范围平移与缩放" data-slot="page-time-nav">
        <button type="button" data-slot="page-time-back" onClick={() => onChange(shiftTimeRange(value, -1))}
          title="时间范围后退半窗" aria-label="时间范围后退半窗"
          className={`min-w-[28px] rounded-md px-2 py-1.5 text-xs text-ink-soft hover:bg-line-strong ${RING}`}>
          <i aria-hidden="true" className="fas fa-chevron-left text-[10px]" />
        </button>
        <button type="button" data-slot="page-time-forward" onClick={() => onChange(shiftTimeRange(value, 1))}
          title="时间范围前进半窗" aria-label="时间范围前进半窗"
          className={`min-w-[28px] rounded-md px-2 py-1.5 text-xs text-ink-soft hover:bg-line-strong ${RING}`}>
          <i aria-hidden="true" className="fas fa-chevron-right text-[10px]" />
        </button>
        <button type="button" data-slot="page-time-zoom" onClick={() => onChange(zoomOutTimeRange(value))}
          title="时间范围放大一倍" aria-label="时间范围放大一倍"
          className={`min-w-[28px] rounded-md px-2 py-1.5 text-xs text-ink-soft hover:bg-line-strong ${RING}`}>
          <i aria-hidden="true" className="fas fa-search-minus text-[10px]" />
        </button>
      </div>
      {onRefreshIntervalChange && (
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {/* 始终挂载的播报区：开/关与间隔变化都可读，关闭时用 sr-only 保持可见布局不变。 */}
          <span id={statusId} role="status" aria-live="polite" aria-atomic="true"
            className={refreshing ? 'text-xs text-ink-muted whitespace-nowrap' : 'sr-only'}>
            {refreshing ? (
              <>
                <i aria-hidden="true" className="fas fa-sync-alt fa-spin mr-1 text-primary-500" />
                <span className="sr-only">自动刷新已开启，</span>
                {refreshInterval}
              </>
            ) : '自动刷新已关闭'}
          </span>
          <select
            aria-label="自动刷新间隔"
            aria-describedby={refreshing ? statusId : undefined}
            value={refreshInterval}
            onChange={e => onRefreshIntervalChange(e.target.value as RefreshInterval)}
            className="px-2 py-2 bg-canvas border border-line rounded-lg text-xs text-ink-soft focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            {REFRESH_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      )}
      {onRefresh && (
        <button
          type="button"
          title="Refresh"
          aria-label="Refresh"
          onClick={onRefresh}
          className="px-3 py-2 text-sm border border-line rounded-lg bg-surface text-ink-soft hover:bg-canvas transition-colors flex items-center flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
        >
          <i aria-hidden="true" className="fas fa-sync-alt text-xs" />
        </button>
      )}
    </div>
  );
}

export default PageTimeControls;
