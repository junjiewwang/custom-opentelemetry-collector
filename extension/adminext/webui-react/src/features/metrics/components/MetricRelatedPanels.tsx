/**
 * Breakdown 的 Related metrics / Related logs 面板与页签。
 *
 * 与 Grafana Metrics Drilldown 的 `Breakdown | Related metrics | Related logs`
 * 三段页签对齐：顶图（heatmap/percentiles）在三个页签下常驻，切换只换下方内容，
 * 页签状态写回 URL。相关指标按名称族从当前指标目录派生，不伪称标签关联度计算；
 * 相关日志给出去 Logs 页的时间范围/服务深链，不做跨信号标签匹配。
 */

import { useMemo } from 'react';
import { PanelCard } from '@/components/ui/panel-card';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
export type BreakdownTab = 'breakdown' | 'related' | 'logs';

/** 同族指标：取名称前两段作为族前缀，去掉当前指标本身，最多 limit 个。 */
export function relatedMetricNames(metric: string, names: string[], limit = 12): string[] {
  const stem = metric.replace(/_(bucket|count|sum|total)$/, '');
  const parts = stem.split('_').filter(Boolean);
  if (parts.length < 2) return [];
  const prefix = `${parts.slice(0, 2).join('_')}_`;
  return names.filter(n => n !== metric && n.startsWith(prefix)).slice(0, limit);
}

export function BreakdownTabs({ tab, onTab }: { tab: BreakdownTab; onTab: (v: BreakdownTab) => void }) {
  const items: { v: BreakdownTab; label: string }[] = [
    { v: 'breakdown', label: 'Breakdown' },
    { v: 'related', label: 'Related metrics' },
    { v: 'logs', label: 'Related logs (0)' },
  ];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface p-1"
      role="tablist" aria-label="Breakdown 视图" data-slot="metric-breakdown-tabs" data-tab={tab}>
      {items.map(({ v, label }) => (
        <button key={v} type="button" role="tab" data-tab={v} aria-selected={tab === v}
          data-slot="metric-breakdown-tab" onClick={() => onTab(v)}
          className={`rounded-md px-3 py-1.5 text-xs ${RING} ${tab === v
            ? 'bg-primary-50 font-medium text-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
            : 'text-ink-muted hover:bg-line-strong'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function RelatedMetricsPanel({ metric, metricNames, onSelectMetric }: {
  metric: string;
  metricNames: string[];
  onSelectMetric: (name: string) => void;
}) {
  const related = useMemo(() => relatedMetricNames(metric, metricNames), [metric, metricNames]);
  return (
    <section role="tabpanel" aria-label="Related metrics" data-slot="metric-related-metrics"
      data-count={related.length} data-family={metric.replace(/_(bucket|count|sum|total)$/, '').split('_').slice(0, 2).join('_')}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-soft">Related metrics</h3>
        <span className="text-xs text-ink-muted" role="status" data-slot="metric-related-count">
          {related.length} 个同族指标
        </span>
      </div>
      <p className="mb-3 text-xs text-ink-muted" data-slot="metric-related-hint">
        按名称族从当前指标目录派生（最多 12 个），Select 进入该指标的 Breakdown；
        不做 Grafana 的标签关联度排序。
      </p>
      {related.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-sm text-ink-muted"
          role="status" data-slot="metric-related-empty">当前指标目录里没有同族指标</div>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3" role="group" aria-label="同族指标" data-slot="metric-related-grid">
          {related.map(name => (
            <PanelCard key={name} title={name} className="mb-0"
              actions={<button type="button" data-slot="metric-related-select" data-metric={name}
                aria-label={`Select ${name}`} onClick={() => onSelectMetric(name)}
                className={`rounded-md border border-line bg-canvas px-2 py-1 text-xs text-primary-700 hover:bg-line-strong dark:text-primary-200 ${RING}`}>
                Select
              </button>}>
              <span className="text-xs text-ink-muted" data-slot="metric-related-card-name">{name}</span>
            </PanelCard>
          ))}
        </div>
      )}
    </section>
  );
}

export function RelatedLogsPanel({ onOpenLogs }: { onOpenLogs: () => void }) {
  return (
    <section role="tabpanel" aria-label="Related logs" data-slot="metric-related-logs" data-count="0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-soft">Related logs</h3>
        <span className="text-xs text-ink-muted" role="status" data-slot="metric-related-logs-count">0 条已关联日志</span>
      </div>
      <div className="rounded-xl border border-line bg-surface p-6">
        <p className="text-sm text-ink-soft">当前条件下没有可直接关联的日志</p>
        <p className="mt-2 text-xs leading-relaxed text-ink-muted">
          跨信号的标签关联度计算尚未实现；可以先带当前时间范围与服务筛选打开 Logs 页，
          再按实际标签收窄查询。
        </p>
        <button type="button" data-slot="metric-related-logs-open" onClick={onOpenLogs}
          className={`mt-4 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 ${RING}`}>
          打开 Logs
        </button>
      </div>
    </section>
  );
}
