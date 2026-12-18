/** Query 视图的 Format=Table：Grafana Explore 的表格呈现（min/max/avg/last）。 */
import { useMemo } from 'react';
import EmptyState from '@/components/EmptyState';
import { computeSeriesStats } from '@/components/charts/chartTheme';
import { formatYAxisValue } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';

/** 与 TimeSeriesChart 同高，切 Format 时卡片不跳动。 */
const HEIGHT = 360;

export function QueryResultTable({ series, loading = false }: { series: ChartSeries[]; loading?: boolean }) {
  const stats = useMemo(() => computeSeriesStats(series), [series]);

  // 与图表口径一致：加载中不展示上一轮的旧数值，空结果给出 No data 引导
  if (loading) {
    return (
      <div style={{ height: HEIGHT }} data-slot="metric-query-table" className="bg-canvas rounded-lg"
        role="status" aria-live="polite">
        <EmptyState icon="fas fa-spinner fa-spin" iconColor="text-primary-700 dark:text-primary-200" iconBg="bg-primary-50 dark:bg-primary-900/40"
          title="Loading..." size="sm" />
      </div>
    );
  }
  if (stats.length === 0) {
    return (
      <div style={{ height: HEIGHT }} data-slot="metric-query-table" className="bg-canvas rounded-lg"
        role="status">
        <EmptyState icon="fas fa-chart-line" title="No data" size="sm" />
      </div>
    );
  }

  return (
    <div style={{ height: HEIGHT }} className="overflow-auto bg-canvas rounded-lg" data-slot="metric-query-table"
      role="region" aria-label="指标序列统计表">
      <table className="w-full text-xs">
        <caption className="sr-only">指标序列统计：min/max/avg/last</caption>
        <thead className="sticky top-0 bg-surface">
          <tr className="border-b border-line text-ink-muted">
            <th scope="col" className="px-3 py-2 text-left font-medium">Series</th>
            {(['min', 'max', 'avg', 'last'] as const).map(k => (
              <th key={k} scope="col" className="px-3 py-2 text-right font-medium">{k}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {stats.map(s => (
            <tr key={s.name}>
              <td className="max-w-[420px] truncate px-3 py-2 text-ink-soft" title={s.name}>{s.name}</td>
              {(['min', 'max', 'avg', 'last'] as const).map(k => (
                <td key={k} className="px-3 py-2 text-right tabular-nums text-ink-soft">{formatYAxisValue(s[k])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default QueryResultTable;
