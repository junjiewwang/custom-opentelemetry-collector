/**
 * PageTimeControls — 页面右上角统一的时间/刷新操作区
 *
 * 借鉴 tapm-web `Content.Header` 的 operation 槽约定：
 * 辅助项 → 时间选择器 → 自动刷新 → 操作按钮，顺序固定、位置固定。
 * tapm-web 自己把这套写成了 12 个页面各复制一次（`c/header/index.tsx` 是废弃的统一尝试），
 * 这里反过来把它收敛成一个组件，由 PageHeader.actions 承载，避免再次分裂。
 *
 * 值与 useTimeRange 一致（预设字符串或 custom_<start>_<end>），
 * 自动刷新复用与 Metrics 页相同的 RefreshInterval 语义（默认关闭）。
 */

import type { ReactNode } from 'react';
import TimeRangeControl from '@/components/TimeRangeControl';
import { REFRESH_OPTIONS } from '@/features/metrics/hooks/useAutoRefresh';
import type { RefreshInterval } from '@/features/metrics/hooks/useAutoRefresh';
import { cn } from '@/lib/utils';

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
  return (
    <div data-slot="page-time-controls" className={cn('flex items-center gap-2', className)}>
      {leading}
      <div className="w-56 flex-shrink-0">
        <TimeRangeControl value={value} onChange={onChange} />
      </div>
      {onRefreshIntervalChange && (
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {refreshing && (
            <span className="text-xs text-ink-faint whitespace-nowrap">
              <i className="fas fa-sync-alt fa-spin mr-1 text-primary-500" />
              {refreshInterval}
            </span>
          )}
          <select
            aria-label="自动刷新间隔"
            value={refreshInterval}
            onChange={e => onRefreshIntervalChange(e.target.value as RefreshInterval)}
            className="px-2 py-2 bg-canvas border border-line rounded-lg text-xs text-ink-soft focus:ring-2 focus:ring-primary-500"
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
          <i className="fas fa-sync-alt text-xs" />
        </button>
      )}
    </div>
  );
}

export default PageTimeControls;
