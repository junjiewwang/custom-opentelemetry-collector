/**
 * MetricSparkline — 指标预览网格用的极简曲线
 *
 * Grafana Metrics Drilldown 的预览图不显示坐标轴标签/图例，只靠卡片下方的
 * avg 小图例读数；这里用最小 ECharts 配置，避免小卡片里标签互相重叠。
 */

import ReactECharts from 'echarts-for-react';
import { useMemo } from 'react';
import { GRAFANA_COLORS } from '@/components/charts/chartTheme';
import type { ChartSeries } from '@/types/metric';

export interface MetricSparklineProps {
  series: ChartSeries[];
  height?: number;
}

export function MetricSparkline({ series, height = 110 }: MetricSparklineProps) {
  const option = useMemo(() => ({
    animation: false,
    grid: { top: 6, right: 6, bottom: 6, left: 6 },
    xAxis: { type: 'time' as const, show: false },
    yAxis: { type: 'value' as const, show: false, scale: true },
    series: series.slice(0, 12).map((s, i) => ({
      type: 'line' as const,
      name: s.name,
      showSymbol: false,
      smooth: false,
      lineStyle: { width: 1.2, color: GRAFANA_COLORS[i % GRAFANA_COLORS.length] },
      areaStyle: { opacity: 0.12, color: GRAFANA_COLORS[i % GRAFANA_COLORS.length] },
      data: s.data.map(d => [d.time, d.value]),
    })),
  }), [series]);
  return <ReactECharts option={option} style={{ height }} opts={{ renderer: 'canvas' }} />;
}

export default MetricSparkline;
