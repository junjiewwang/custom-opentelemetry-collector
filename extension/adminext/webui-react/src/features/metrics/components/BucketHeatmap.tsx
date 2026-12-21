/**
 * BucketHeatmap — _bucket 指标的 Grafana 式「桶 × 时间」热力图
 *
 * 顶部视图替换 avg 单线图：Y 轴为 le 桶（+Inf 在上）、X 轴为时间，
 * 每格颜色表示每秒速率；下方给出色阶、数值摘要与可展开的数值表，
 * 让只用键盘/读屏的用户也能拿到颜色承载的信息。
 */

import { useId, useMemo } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import { buildBucketHeatmap, formatRate, HEATMAP_COLORS, type BucketHeatmapData } from '../utils/heatmap';
import { echarts, buildHeatmapOption } from '../utils/heatmapOption';
import type { ChartSeries } from '@/types/metric';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

export interface BucketHeatmapProps {
  metric: string;
  series: ChartSeries[];
  step: string;
  dark: boolean;
}

export function BucketHeatmap({ metric, series, step, dark }: BucketHeatmapProps) {
  const titleId = useId();
  const data: BucketHeatmapData = useMemo(() => buildBucketHeatmap(series, step), [series, step]);
  const nonZero = useMemo(() => data.cells.filter(c => c.value > 0).length, [data]);
  const option = useMemo(() => buildHeatmapOption(data, dark), [data, dark]);

  return (
    <section className="mb-4 rounded-xl border border-line bg-surface p-3 shadow-sm"
      role="region" aria-labelledby={titleId} data-slot="bucket-heatmap"
      data-buckets={data.buckets.length} data-cells={data.cells.length} data-nonzero={nonZero}
      data-columns={data.times.length}
      data-min={formatRate(data.min)} data-max={formatRate(data.max)}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} title={metric} className="min-w-0 max-w-full truncate text-sm font-semibold text-ink-soft">{metric}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-muted" role="status" aria-live="polite" aria-atomic="true"
            data-slot="bucket-heatmap-summary">
            {data.buckets.length} 个 le 桶 · {data.times.length} 个时间窗 · {nonZero}/{data.cells.length} 个有色格子 · 每秒速率
          </span>
        </div>
      </div>
      {data.valid ? (
        <>
          <div role="img" data-slot="bucket-heatmap-canvas"
            aria-label={`直方图桶热力图：${data.buckets.length} 个 le 桶、${data.times.length} 个时间窗，颜色表示窗内平均每秒速率`}>
            <ReactEChartsCore echarts={echarts} option={option} style={{ height: 220, width: '100%' }}
              notMerge={true} lazyUpdate={true} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2" data-slot="bucket-heatmap-scale"
            role="img" aria-label={`色阶：${formatRate(data.min)} 到 ${formatRate(data.max)} 每秒`}>
            <span className="text-[11px] text-ink-muted">{formatRate(data.min)}</span>
            <span aria-hidden="true" className="h-2 w-40 rounded-full"
              style={{ background: `linear-gradient(to right, ${HEATMAP_COLORS.join(', ')})` }} />
            <span className="text-[11px] text-ink-muted">{formatRate(data.max)}</span>
            <span className="text-[11px] text-ink-muted">/s</span>
          </div>
          <details className="mt-2 text-xs text-ink-muted" data-slot="bucket-heatmap-details">
            <summary className={`cursor-pointer rounded px-1 py-0.5 text-ink-soft ${RING}`}>
              查看各桶速率数值表
            </summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs" data-slot="bucket-heatmap-table">
                <caption className="sr-only">各 le 桶每秒速率的最小值、最大值、平均值与最后值</caption>
                <thead><tr>
                  <th scope="col" className="px-2 py-1 font-medium">le</th>
                  <th scope="col" className="px-2 py-1 font-medium">min</th>
                  <th scope="col" className="px-2 py-1 font-medium">max</th>
                  <th scope="col" className="px-2 py-1 font-medium">avg</th>
                  <th scope="col" className="px-2 py-1 font-medium">last</th>
                </tr></thead>
                <tbody>{data.rows.map(r => (
                  <tr key={r.le} className="border-t border-line">
                    <th scope="row" className="px-2 py-1 font-mono font-normal text-ink-soft">{r.le}</th>
                    <td className="px-2 py-1 tabular-nums">{formatRate(r.min)}</td>
                    <td className="px-2 py-1 tabular-nums">{formatRate(r.max)}</td>
                    <td className="px-2 py-1 tabular-nums">{formatRate(r.avg)}</td>
                    <td className="px-2 py-1 tabular-nums">{formatRate(r.last)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <p className="py-6 text-center text-sm text-ink-muted" role="status" data-slot="bucket-heatmap-empty">
          当前时间窗没有可用于热力图的相邻采样点
        </p>
      )}
    </section>
  );
}

export default BucketHeatmap;
