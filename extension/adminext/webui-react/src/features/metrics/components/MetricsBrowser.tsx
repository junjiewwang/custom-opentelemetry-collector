/**
 * MetricsBrowser — Grafana Metrics Drilldown 风格的指标预览网格
 *
 * 顶部变量栏（指标搜索 / 排序 / Grid·Rows 布局），下面是每个指标一张精简预览图，
 * 与 Grafana 12 的 Metrics Drilldown 形态一致（普通指标 avg 曲线、_bucket 指标
 * le × 时间热力图 + 色阶）；Select 进入该指标的 Breakdown 下钻。
 */

import MetricSparkline, { metricPreviewColor } from './MetricSparkline';
import MetricBucketPreview from './MetricBucketPreview';
import { computeSeriesStats } from '@/components/charts/chartTheme';
import { formatYAxisValue } from '@/utils/metric';
import { useMetricBrowser } from '../hooks/useMetricBrowser';
import { isBucketMetric } from '../utils/heatmap';
import type { TimeParams } from '../hooks/useTimeRange';

export interface MetricsBrowserProps {
  metricNames: string[];
  query: string;
  onQueryChange: (v: string) => void;
  layout: 'grid' | 'rows';
  onLayoutChange: (v: 'grid' | 'rows') => void;
  getTimeParams: () => TimeParams;
  appId: string;
  service: string;
  filterKey?: string;
  /** App 与指标后端就绪后才发预览，避免首屏用空 app_id 白查一轮 */
  enabled?: boolean;
  /** 自动/手动刷新计数 */
  refreshKey?: number;
  onSelect: (name: string) => void;
}

export function MetricsBrowser({
  metricNames, query, onQueryChange, layout, onLayoutChange, getTimeParams, appId, service, filterKey = '', enabled = true, refreshKey = 0, onSelect,
}: MetricsBrowserProps) {
  const browser = useMetricBrowser(metricNames, query, getTimeParams, appId, service, enabled, filterKey, refreshKey);

  return (
    <div data-slot="metrics-browser">
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3" data-slot="metrics-browser-toolbar">
        <div className="relative min-w-[220px] flex-1">
          <i aria-hidden="true" className="fas fa-search absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-ink-muted" />
          <input
            type="text"
            value={query}
            onChange={e => onQueryChange(e.target.value)}
            placeholder="Search metric"
            aria-label="Search metric"
            autoComplete="off"
            spellCheck={false}
            data-slot="metrics-browser-search"
            className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-8 pr-14 text-sm text-ink focus-visible:outline-none focus-visible:border-primary-500 focus-visible:ring-2 focus-visible:ring-primary-500/40"
          />
          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs tabular-nums text-ink-muted" data-slot="metrics-browser-count">
            {browser.filtered.length}
          </span>
        </div>
        <select
          aria-label="Sort by"
          value={browser.sort}
          onChange={e => browser.setSort(e.target.value as 'default' | 'name' | 'data')}
          className="rounded-lg border border-line bg-canvas px-2 py-1.5 text-xs text-ink-soft focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40"
          data-slot="metrics-browser-sort"
        >
          <option value="default">Default</option>
          <option value="name">Name</option>
          <option value="data">有数据优先</option>
        </select>
        <div className="flex items-center rounded-lg border border-line bg-canvas p-0.5" role="group" aria-label="布局方式" data-slot="metrics-browser-layout">
          {(['grid', 'rows'] as const).map(v => (
            <button
              key={v}
              type="button"
              data-layout={v}
              aria-pressed={layout === v}
              onClick={() => onLayoutChange(v)}
              className={`rounded-md px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${layout === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}
            >
              {v === 'grid' ? 'Grid' : 'Rows'}
            </button>
          ))}
        </div>
      </div>

      <div className={`grid gap-4 ${layout === 'grid' ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1'}`}
        data-slot="metrics-browser-grid" data-layout={layout}
        aria-busy={Object.values(browser.items).some(i => i.loading) || undefined}>
        {browser.visible.map(name => {
          const item = browser.items[name];
          const stats = computeSeriesStats(item?.series ?? []);
          const avg = stats.length > 0 ? stats.reduce((s, x) => s + x.avg, 0) / stats.length : null;
          const seriesColor = metricPreviewColor(name);
          // Grafana 对 _bucket 指标的预览就是热力图，不能拿累计计数画 avg 曲线。
          // 只看指标名口径：即使当前 app/筛选下没有数据，也不能把直方图指标
          // 的卡片退化成 avg 折线口径（Grafana 的 _bucket 预览固定是热力图）。
          const isBucket = isBucketMetric(name);
          return (
            <section key={name} role="region" aria-labelledby={`metrics-browser-title-${name}`}
              className="rounded-xl border border-line bg-surface shadow-sm" data-slot="metrics-browser-card" data-metric={name}>
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <h4 id={`metrics-browser-title-${name}`}
                  className="min-w-0 truncate text-xs font-semibold text-ink-soft" title={name}>{name}</h4>
                <button
                  type="button"
                  data-slot="metrics-browser-select"
                  onClick={() => onSelect(name)}
                  className="flex-shrink-0 rounded border border-primary-200 bg-primary-50 px-2 py-1 text-[11px] text-primary-700 hover:bg-primary-100 dark:border-primary-700 dark:bg-primary-900/30 dark:text-primary-200 dark:hover:bg-primary-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  Select
                </button>
              </div>
              <div className="px-2 pb-1" data-slot="metrics-browser-preview">
                {item?.series.length ? (
                  isBucket
                    ? <MetricBucketPreview series={item.series} step={getTimeParams().step} />
                    : <MetricSparkline series={item.series} height={138} metricName={name} />
                ) : item?.error ? (
                  <div className="flex h-[138px] flex-col items-center justify-center gap-1" role="alert" data-slot="metrics-browser-error">
                    <span className="text-[11px] text-danger-600 dark:text-danger-300">查询失败</span>
                    <span className="max-w-[90%] truncate text-[10px] text-ink-muted" title={item.error}>{item.error}</span>
                    <button type="button" data-slot="metrics-browser-retry" onClick={() => browser.retry(name)}
                      className="mt-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line-strong min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                      重试
                    </button>
                  </div>
                ) : (
                  <div className="flex h-[138px] items-center justify-center text-[11px] text-ink-muted" role="status">
                    {item?.loading ? '加载中…' : 'No data'}
                  </div>
                )}
              </div>
              {isBucket ? (
                <div className="flex items-center gap-1.5 px-3 pb-2 text-[10px] text-ink-muted"
                  role="status" data-slot="metrics-browser-bucket-footer"
                  title="直方图指标按 le 桶 × 时间呈现每秒速率热力图">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: seriesColor }} />
                  直方图热力图 · {item?.series.length ?? 0} 条序列
                </div>
              ) : (
                <div className="flex items-center gap-1.5 px-3 pb-2 text-[10px] text-ink-muted"
                  title="当前时间窗内可见序列 avg 的平均（原始值，未做单位换算）">
                  <span aria-hidden="true" data-slot="metrics-browser-avg-dot" data-series-color={seriesColor}
                    className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: seriesColor }} />
                  avg{avg !== null ? `: ${formatYAxisValue(avg)}` : ''}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {browser.filtered.length === 0 && (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-sm text-ink-muted" role="status" data-slot="metrics-browser-empty">
          <div>没有匹配「{query.trim()}」的指标</div>
          <button type="button" onClick={() => onQueryChange('')} data-slot="metrics-browser-clear"
            className="mt-2 rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
            清除搜索
          </button>
        </div>
      )}
      {browser.hasMore && (
        <div className="mt-4 text-center">
          <button
            type="button"
            data-slot="metrics-browser-more"
            onClick={browser.loadMore}
            className="rounded-lg border border-line bg-surface px-4 py-1.5 text-xs text-ink-soft hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            加载更多（还有 {browser.filtered.length - browser.visible.length} 个）
          </button>
        </div>
      )}
    </div>
  );
}

export default MetricsBrowser;
