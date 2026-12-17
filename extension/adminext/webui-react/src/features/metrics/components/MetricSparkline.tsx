/**
 * MetricSparkline — 指标预览网格用的轻量曲线
 *
 * 与 Grafana 12 Metrics Drilldown 的预览卡一致：显示 Y 轴数值刻度、X 轴时间刻度
 * 与稀疏网格线，让用户不必打开详情就能读出量级与时间；颜色按指标名稳定分配，
 * 同一指标在预览网格、avg 图例与详情面板中的身份色保持一致。
 */

import ReactECharts from 'echarts-for-react';
import { useMemo } from 'react';
import { useThemeContext } from '@/hooks/useTheme';
import { formatYAxisValue } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';

/** 深浅两态对卡片背景都 ≥3:1 的分类色，供预览曲线与 avg 身份点共用。 */
export const METRIC_PREVIEW_COLORS = [
  '#3b82f6', // blue
  '#16a34a', // green
  '#d97706', // amber
  '#dc2626', // red
  '#0891b2', // cyan
  '#ea580c', // orange
  '#a855f7', // purple
  '#db2777', // pink
];

/** 指标名到分类色的稳定映射：同一指标换布局/换视口/换主题都不变色。 */
export function metricPreviewColor(name: string): string {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return METRIC_PREVIEW_COLORS[(hash >>> 0) % METRIC_PREVIEW_COLORS.length]!;
}

export interface MetricSparklineProps {
  series: ChartSeries[];
  height?: number;
  /** 指标名，用于稳定分配身份色；缺省退回第一条序列名。 */
  metricName?: string;
}

export function MetricSparkline({ series, height = 138, metricName }: MetricSparklineProps) {
  const { theme } = useThemeContext();
  const dark = theme === 'dark';
  const color = metricPreviewColor(metricName || series[0]?.name || '');
  const label = dark ? '#cbd5e1' : '#6b7280';
  const grid = dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.04)';

  const option = useMemo(() => ({
    animation: false,
    grid: { top: 6, right: 8, bottom: 4, left: 0, containLabel: true },
    xAxis: {
      type: 'time' as const,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: label, fontSize: 10, hideOverlap: true,
        formatter: (value: unknown) => {
          const d = new Date(value as number);
          return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
        },
      },
      splitLine: { show: false },
      splitNumber: 4,
    },
    yAxis: {
      type: 'value' as const,
      scale: true,
      splitNumber: 4,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: label, fontSize: 10, formatter: (value: number) => formatYAxisValue(value) },
      splitLine: { lineStyle: { color: grid, type: 'dashed' as const } },
    },
    series: series.slice(0, 12).map((s, i) => ({
      type: 'line' as const,
      name: s.name,
      showSymbol: false,
      smooth: false,
      // 多序列预览沿用同一色系的后续色，单序列预览由指标名决定身份色。
      lineStyle: { width: 1.2, color: i === 0 ? color : METRIC_PREVIEW_COLORS[(METRIC_PREVIEW_COLORS.indexOf(color) + i) % METRIC_PREVIEW_COLORS.length] },
      areaStyle: { opacity: 0.12, color: i === 0 ? color : METRIC_PREVIEW_COLORS[(METRIC_PREVIEW_COLORS.indexOf(color) + i) % METRIC_PREVIEW_COLORS.length] },
      data: s.data.map(d => [d.time, d.value]),
    })),
  }), [series, color, label, grid]);

  return (
    <div data-slot="metric-sparkline" data-series-color={color}>
      <ReactECharts option={option} style={{ height }} opts={{ renderer: 'canvas' }} />
    </div>
  );
}

export default MetricSparkline;
