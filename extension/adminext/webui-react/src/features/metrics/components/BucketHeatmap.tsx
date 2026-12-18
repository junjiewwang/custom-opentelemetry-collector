/**
 * BucketHeatmap — _bucket 指标的 Grafana 式「桶 × 时间」热力图
 *
 * 顶部视图替换 avg 单线图：Y 轴为 le 桶（+Inf 在上）、X 轴为时间，
 * 每格颜色表示每秒速率；下方给出色阶、数值摘要与可展开的数值表，
 * 让只用键盘/读屏的用户也能拿到颜色承载的信息。
 */

import { useId, useMemo } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { HeatmapChart } from 'echarts/charts';
import { TooltipComponent, GridComponent, VisualMapComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import {
  buildBucketHeatmap, formatRate, HEATMAP_COLORS,
  type BucketHeatmapData,
} from '../utils/heatmap';
import type { ChartSeries } from '@/types/metric';

echarts.use([HeatmapChart, TooltipComponent, GridComponent, VisualMapComponent, CanvasRenderer]);

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

export interface BucketHeatmapProps {
  metric: string;
  series: ChartSeries[];
  step: string;
  dark: boolean;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function BucketHeatmap({ metric, series, step, dark }: BucketHeatmapProps) {
  const titleId = useId();
  const data: BucketHeatmapData = useMemo(() => buildBucketHeatmap(series, step), [series, step]);
  const nonZero = useMemo(() => data.cells.filter(c => c.value > 0).length, [data]);
  const axisColor = dark ? '#cbd5e1' : '#6b7280';
  const axisLine = dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.06)';
  const option = useMemo(() => {
    if (!data.valid) return {};
    const index = new Map(data.buckets.map((le, i) => [le, i]));
    const timeIndex = new Map(data.times.map((t, i) => [t, i]));
    return {
      animation: false,
      tooltip: {
        trigger: 'item' as const,
        backgroundColor: dark ? 'rgba(15,23,42,0.96)' : 'rgba(255,255,255,0.98)',
        borderColor: dark ? '#334155' : '#e5e7eb',
        textStyle: { color: dark ? '#e2e8f0' : '#374151', fontSize: 12 },
        formatter: (p: unknown) => {
          const v = p as { value?: [number, number, number] };
          if (!v.value) return '';
          const le = data.buckets[v.value[1]] ?? '';
          return `<div style="font-size:12px">${escapeHtml(new Date(data.times[v.value[0]] ?? 0).toLocaleString('zh-CN'))}</div>
            <div style="font-size:12px">le=${escapeHtml(le)} · ${escapeHtml(formatRate(v.value[2]))}/s</div>`;
        },
      },
      grid: { top: 8, right: 16, bottom: 8, left: 0, containLabel: true },
      xAxis: {
        // category 让 ECharts 按格数均分带宽，格子才是可辨认的矩形而不是 1px 竖线
        type: 'category' as const,
        data: data.times.map(t => String(t)),
        axisLine: { lineStyle: { color: axisLine } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: axisColor, fontSize: 11, hideOverlap: true,
          interval: Math.max(0, Math.ceil(data.times.length / 8) - 1),
          formatter: (value: unknown) => {
            const d = new Date(Number(value));
            return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
          } },
      },
      yAxis: {
        type: 'category' as const,
        data: data.buckets,
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: axisColor, fontSize: 11, fontFamily: 'Inter, system-ui, sans-serif' },
      },
      visualMap: {
        show: false,
        min: data.min,
        max: data.max || data.min + 1,
        seriesIndex: 0,
        inRange: { color: HEATMAP_COLORS },
      },
      series: [{
        type: 'heatmap' as const,
        // 0 速率的格子传 null：ECharts 不绘制，背景留白（Grafana no-data 口径）。
        data: data.cells.map(c => [timeIndex.get(c.time) ?? 0, index.get(c.le) ?? 0, c.value > 0 ? c.value : null]),
        progressive: 0,
        itemStyle: { borderWidth: 0.5, borderColor: dark ? '#0f172a' : '#ffffff' },
        emphasis: { itemStyle: { borderWidth: 1, borderColor: dark ? '#e2e8f0' : '#111827' } },
      }],
    };
  }, [data, dark, axisColor, axisLine]);

  return (
    <section className="mb-4 rounded-xl border border-line bg-surface p-3 shadow-sm"
      role="region" aria-labelledby={titleId} data-slot="bucket-heatmap"
      data-buckets={data.buckets.length} data-cells={data.cells.length} data-nonzero={nonZero}
      data-min={formatRate(data.min)} data-max={formatRate(data.max)}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold text-ink-soft">{metric}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-muted" role="status" aria-live="polite" aria-atomic="true"
            data-slot="bucket-heatmap-summary">
            {data.buckets.length} 个 le 桶 · {nonZero}/{data.cells.length} 个有色格子 · 每秒速率
          </span>
        </div>
      </div>
      {data.valid ? (
        <>
          <div role="img" data-slot="bucket-heatmap-canvas"
            aria-label={`直方图桶热力图：${data.buckets.length} 个 le 桶、${data.cells.length} 个格子，颜色表示每秒速率`}>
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
