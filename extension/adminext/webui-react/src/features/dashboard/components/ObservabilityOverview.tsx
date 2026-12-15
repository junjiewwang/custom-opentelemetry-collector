/**
 * ObservabilityOverview — Dashboard 的「概览 → 图表 → Top5 → 下钻」信息层次
 *
 * 信息层次：
 * - 健康度胶囊：数字本身是筛选入口，点击即下钻
 * - 图表区 + 高频接口榜单
 * - 统一卡壳（PanelCard）
 *
 * 所有数字来自 useObservabilityOverview 的真实后端数据，不是静态占位。
 */

import { lazy, Suspense, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { PanelCard } from '@/components/ui/panel-card';
import { ErrorBanner } from '@/components/ui/error-banner';
import EmptyState from '@/components/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { buildDrilldown, currentReferer, DRILLDOWN } from '@/lib/drilldown';
import { formatTimeRangeLabel } from '@/components/TimeRangeControl';
import type { ApiError } from '@/types/api';
import type { OverviewData } from '../hooks/useObservabilityOverview';
import { topOperations, traceBuckets, signalSummary } from '../utils/overview';

const TraceTimelineChart = lazy(() => import('./TraceTimelineChart'));

export interface ObservabilityOverviewProps {
  data: OverviewData | null;
  loading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  /** 与页头统一控件同源的时间范围值（预设或 custom_ 编码） */
  timeRange: string;
}

export function ObservabilityOverview({ data, loading, error, onRetry, timeRange }: ObservabilityOverviewProps) {
  const navigate = useNavigate();
  const derived = useMemo(() => {
    if (!data) return null;
    return {
      top: topOperations(data.traces),
      buckets: traceBuckets(data.traces),
      signals: signalSummary(data.traces, data.logStats, data.traceTotal),
    };
  }, [data]);

  if (error && !data) {
    return (
      <div data-slot="overview-error" className="mb-6">
        <ErrorBanner onDismiss={onRetry} dismissLabel="重试">可观测性概览加载失败：{error.message}</ErrorBanner>
      </div>
    );
  }
  if (loading && !data) {
    return (
      <div data-slot="overview-loading" className="mb-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
        {[0, 1].map(i => <Skeleton key={i} className="h-64 rounded-xl" />)}
      </div>
    );
  }
  if (!data || !derived || !data.service) {
    return (
      <div data-slot="overview-empty" className="mb-6">
        <EmptyState
          icon="fas fa-chart-line"
          title="暂无可观测性数据"
          description="接入应用并上报 Trace / Log 后，这里会显示信号分布、趋势与高频接口"
        />
      </div>
    );
  }

  const { service } = data;
  const { top, buckets, signals } = derived;
  const rangeLabel = formatTimeRangeLabel(timeRange);
  const from = currentReferer();
  const go = (path: string, params: Record<string, string | number>) =>
    navigate(buildDrilldown(path, {
      [DRILLDOWN.range]: timeRange,
      ...params,
      [DRILLDOWN.metric]: params[DRILLDOWN.metric] ?? 'overview',
    }, from));

  const pills = [
    {
      key: 'traces', label: 'Traces', value: signals.traceCount, tone: 'text-primary-700 dark:text-primary-300',
      onClick: () => go('/traces', { [DRILLDOWN.service]: service, metric: 'trace_count' }),
    },
    {
      key: 'logs', label: 'Logs', value: signals.logTotal, tone: 'text-ink-soft',
      onClick: () => go('/logs', { [DRILLDOWN.service]: service, metric: 'log_count' }),
    },
    {
      key: 'warn', label: 'Warn / Error', value: signals.warnCount, tone: signals.warnCount > 0 ? 'text-danger-700 dark:text-danger-300' : 'text-ink-soft',
      onClick: () => go('/logs', { [DRILLDOWN.service]: service, severity: 'WARN,ERROR', metric: 'warn_count' }),
    },
  ];

  const maxCount = top[0]?.count ?? 1;

  return (
    <div data-slot="observability-overview" className="mb-6 space-y-4">
      {/* 健康度胶囊：数字即下钻入口 */}
      <div className="flex flex-wrap items-center gap-2" data-slot="overview-pills">
        <span className="mr-1 text-xs text-ink-muted">{rangeLabel} 信号（当前时间窗总量）</span>
        {pills.map(pill => (
          <button
            key={pill.key}
            type="button"
            data-slot="overview-pill"
            data-metric={pill.key}
            onClick={pill.onClick}
            className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs transition-colors hover:border-primary-400 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <span className="text-ink-muted">{pill.label}</span>
            <span className={`font-semibold ${pill.tone}`}>{pill.value.toLocaleString()}</span>
            <i className="fas fa-arrow-right text-[10px] text-ink-muted" />
          </button>
        ))}
        <span className="w-full text-[11px] text-ink-muted" data-slot="overview-scope-hint">
          趋势与高频接口基于最近 {data.traces.length} 条采样；胶囊为后端返回的当前时间窗总量（Traces 受聚合上限影响）。
        </span>
        {signals.errorCount > 0 && (
          <button
            type="button"
            data-slot="overview-pill"
            data-metric="errors"
            onClick={() => go('/traces', { [DRILLDOWN.service]: service, metric: 'error_count' })}
            className="inline-flex items-center gap-2 rounded-full border border-danger-100 bg-danger-50 px-3 py-1.5 text-xs text-danger-700 transition-colors hover:bg-danger-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:border-danger-800 dark:bg-danger-900/30 dark:text-danger-300 dark:hover:bg-danger-900/40"
          >
            异常 Trace <span className="font-semibold">{signals.errorCount}</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 高频接口榜单 */}
        <PanelCard
          title="高频接口 Top 5"
          description={`${service} · ${rangeLabel} 的采样 Trace`}
          className="mb-0"
          actions={<span className="text-xs text-ink-muted">{signals.traceCount} traces</span>}
        >
          {top.length === 0 ? (
            <div className="py-8 text-center text-sm text-ink-muted">暂无 Trace 采样</div>
          ) : (
            <ul className="space-y-2" data-slot="overview-top-list">
              {top.map((item, idx) => (
                <li key={item.name} data-slot="overview-top-item" className="group">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <button
                      type="button"
                      onClick={() => go('/traces', {
                        [DRILLDOWN.service]: service, operation: item.name, metric: 'top_operation',
                      })}
                      className="min-w-0 truncate text-left text-primary-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                      title={`${item.name} · 点击查看 Traces`}
                    >
                      <span className="mr-2 text-xs text-ink-muted">{idx + 1}</span>
                      {item.name}
                    </button>
                    <span className="flex-shrink-0 font-medium text-ink-soft">{item.count}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-canvas">
                    <div
                      className="h-full rounded-full bg-primary-600"
                      style={{ width: `${Math.max(4, (item.count / maxCount) * 100)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>

        {/* 时间分布图（lazy ECharts，避免主 bundle 膨胀） */}
        <PanelCard
          title="Trace 时间分布"
          description="按时间桶 · 数量与 P95 耗时"
          className="mb-0"
          actions={<span className="text-xs text-ink-muted">{buckets.length} buckets</span>}
        >
          {buckets.length === 0 ? (
            <div className="py-8 text-center text-sm text-ink-muted">暂无可绘制的时间分布</div>
          ) : (
            <Suspense fallback={<Skeleton className="h-[220px] w-full rounded-lg" />}>
              <TraceTimelineChart buckets={buckets} />
            </Suspense>
          )}
        </PanelCard>
      </div>
    </div>
  );
}

export default ObservabilityOverview;
