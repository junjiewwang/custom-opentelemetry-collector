/** Query 视图的 Format=Table：Grafana Explore 的表格呈现（min/max/avg/last）。 */
import { useMemo } from 'react';
import { computeSeriesStats } from '@/components/charts/chartTheme';
import { formatYAxisValue } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';

export function QueryResultTable({ series }: { series: ChartSeries[] }) {
  const stats = useMemo(() => computeSeriesStats(series), [series]);
  return (
    <div className="overflow-x-auto" data-slot="metric-query-table">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-line text-ink-muted">
            <th className="px-3 py-2 text-left font-medium">Series</th>
            {(['min', 'max', 'avg', 'last'] as const).map(k => (
              <th key={k} className="px-3 py-2 text-right font-medium">{k}</th>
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
