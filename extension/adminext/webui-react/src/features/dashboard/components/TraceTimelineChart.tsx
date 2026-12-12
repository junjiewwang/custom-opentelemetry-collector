/**
 * TraceTimelineChart — Dashboard 概览区的时间分布图
 *
 * 用真实 traces 按 5 分钟桶聚合，
 * 不是预设面板。用 React.lazy 由 ObservabilityOverview 加载，避免把 ECharts 塞进主 bundle。
 */

import ReactECharts from 'echarts-for-react';
import { useTheme } from '@/hooks/useTheme';
import type { TraceBucket } from '../utils/overview';

function formatTime(ms: number, withSeconds: boolean): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return withSeconds
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function TraceTimelineChart({ buckets }: { buckets: TraceBucket[] }) {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  const labelColor = dark ? '#94a3b8' : '#64748b';
  const splitColor = dark ? '#334155' : '#e2e8f0';
  // 相邻桶间隔小于 1 分钟时标签带秒，避免同一分钟内全显示成同一个 HH:mm
  const withSeconds = (buckets[1]?.time ?? 0) - (buckets[0]?.time ?? 0) < 60_000;

  const option = {
    animation: false,
    tooltip: {
      trigger: 'axis' as const,
      backgroundColor: dark ? '#1e293b' : '#ffffff',
      borderColor: splitColor,
      textStyle: { color: dark ? '#e2e8f0' : '#0f172a', fontSize: 12 },
    },
    legend: {
      data: ['Trace 数量', 'P95 耗时 (ms)'],
      bottom: 0,
      textStyle: { color: labelColor, fontSize: 11 },
    },
    grid: { top: 16, right: 48, bottom: 36, left: 44 },
    xAxis: {
      type: 'category' as const,
      data: buckets.map(b => formatTime(b.time, withSeconds)),
      axisLabel: { color: labelColor, fontSize: 10, interval: 'auto' as const, hideOverlap: true },
      axisLine: { lineStyle: { color: splitColor } },
      splitLine: { show: false },
    },
    yAxis: [
      {
        type: 'value' as const,
        name: '条',
        nameTextStyle: { color: labelColor, fontSize: 10 },
        axisLabel: { color: labelColor, fontSize: 10 },
        splitLine: { lineStyle: { color: splitColor, opacity: 0.5 } },
      },
      {
        type: 'value' as const,
        name: 'ms',
        nameTextStyle: { color: labelColor, fontSize: 10 },
        axisLabel: { color: labelColor, fontSize: 10 },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: 'Trace 数量',
        type: 'bar',
        data: buckets.map(b => b.count),
        itemStyle: { color: '#3b82f6', opacity: 0.75, borderRadius: [3, 3, 0, 0] },
        barMaxWidth: 18,
      },
      {
        name: 'P95 耗时 (ms)',
        type: 'line',
        yAxisIndex: 1,
        data: buckets.map(b => Number((b.p95Us / 1000).toFixed(2))),
        smooth: true,
        symbol: 'none',
        lineStyle: { color: '#f59e0b', width: 2 },
      },
    ],
  };

  return (
    <ReactECharts
      option={option}
      style={{ height: 220 }}
      opts={{ renderer: 'canvas' }}
      notMerge
    />
  );
}
