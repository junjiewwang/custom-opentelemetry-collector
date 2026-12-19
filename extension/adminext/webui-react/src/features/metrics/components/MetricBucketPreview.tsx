/**
 * MetricBucketPreview — Metrics Browser 预览卡里 _bucket 指标的热力图
 *
 * 与 Grafana 12 Metrics Drilldown 的指标列表一致：普通指标是 avg 曲线预览，
 * 直方图指标是 le × 时间热力图 + 色阶；与 Breakdown 顶图共用同一份
 * buildBucketHeatmap / buildHeatmapOption，口径不会两张页面各写一套。
 */

import { useMemo } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import { useThemeContext } from '@/hooks/useTheme';
import { buildBucketHeatmap, formatRate, HEATMAP_COLORS } from '../utils/heatmap';
import { echarts, buildHeatmapOption } from '../utils/heatmapOption';
import type { ChartSeries } from '@/types/metric';

export interface MetricBucketPreviewProps {
  series: ChartSeries[];
  step: string;
  height?: number;
}

export function MetricBucketPreview({ series, step, height = 138 }: MetricBucketPreviewProps) {
  const { theme } = useThemeContext();
  const dark = theme === 'dark';
  const data = useMemo(() => buildBucketHeatmap(series, step), [series, step]);
  const option = useMemo(() => buildHeatmapOption(data, dark, true), [data, dark]);
  const nonZero = data.cells.filter(c => c.value > 0).length;
  const scaleHeight = 22;

  return (
    <div data-slot="metric-bucket-preview" data-buckets={data.buckets.length}
      data-cells={data.cells.length} data-columns={data.times.length} data-nonzero={nonZero}
      data-min={formatRate(data.min)} data-max={formatRate(data.max)}>
      <div role="img" data-slot="metric-bucket-preview-canvas"
        aria-label={`${data.buckets.length} 个 le 桶、${data.times.length} 个时间窗的直方图热力图，颜色表示每秒速率`}>
        <ReactEChartsCore echarts={echarts} option={option}
          style={{ height: height - scaleHeight, width: '100%' }} notMerge={true} lazyUpdate={true} />
      </div>
      <div className="mt-0.5 flex items-center justify-center gap-1.5" role="img"
        data-slot="metric-bucket-preview-scale"
        aria-label={`色阶：${formatRate(data.min)} 到 ${formatRate(data.max)} 每秒`}>
        <span className="text-[10px] tabular-nums text-ink-muted">{formatRate(data.min)}</span>
        <span aria-hidden="true" className="h-1.5 w-28 rounded-full"
          style={{ background: `linear-gradient(to right, ${HEATMAP_COLORS.join(', ')})` }} />
        <span className="text-[10px] tabular-nums text-ink-muted">{formatRate(data.max)}</span>
      </div>
    </div>
  );
}

export default MetricBucketPreview;
