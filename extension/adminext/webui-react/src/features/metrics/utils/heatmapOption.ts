/**
 * ECharts 热力图 option 的唯一实现：Breakdown 顶图与 Metrics Browser 预览卡共用，
 * 保证 _bucket 指标在两张页面上的色阶、零值口径、le 轴方向完全一致。
 */

import * as echarts from 'echarts/core';
import { HeatmapChart } from 'echarts/charts';
import { TooltipComponent, GridComponent, VisualMapComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { formatRate, HEATMAP_COLORS, type BucketHeatmapData } from './heatmap';

echarts.use([HeatmapChart, TooltipComponent, GridComponent, VisualMapComponent, CanvasRenderer]);

export { echarts };

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function hhmm(value: number): string {
  const d = new Date(value);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

export function buildHeatmapOption(data: BucketHeatmapData, dark: boolean, compact = false): echarts.EChartsCoreOption {
  if (!data.valid) return {};
  const axisColor = dark ? '#cbd5e1' : '#6b7280';
  const axisLine = dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.06)';
  const grid = dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.04)';
  const index = new Map(data.buckets.map((le, i) => [le, i]));
  const timeIndex = new Map(data.times.map((t, i) => [t, i]));
  const fontSize = compact ? 9 : 11;
  return {
    animation: false,
    tooltip: {
      trigger: 'item' as const,
      backgroundColor: dark ? 'rgba(15,23,42,0.96)' : 'rgba(255,255,255,0.98)',
      borderColor: dark ? '#334155' : '#e5e7eb',
      textStyle: { color: dark ? '#e2e8f0' : '#374151', fontSize: 12 },
      formatter: (params: unknown) => {
        const v = params as { value?: [number, number, number] };
        if (!v.value) return '';
        const le = data.buckets[v.value[1]] ?? '';
        return `<div style="font-size:12px">${escapeHtml(new Date(data.times[v.value[0]] ?? 0).toLocaleString('zh-CN'))}</div>
          <div style="font-size:12px">le=${escapeHtml(le)} · ${escapeHtml(formatRate(v.value[2]))}/s</div>`;
      },
    },
    grid: { top: compact ? 4 : 8, right: compact ? 8 : 16, bottom: compact ? 4 : 8, left: 0, containLabel: true },
    xAxis: {
      // category 让 ECharts 按格数均分带宽，格子是可辨认的矩形而不是 1px 竖线
      type: 'category' as const,
      data: data.times.map(t => String(t)),
      axisLine: { lineStyle: { color: axisLine } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { color: axisColor, fontSize, hideOverlap: true,
        interval: Math.max(0, Math.ceil(data.times.length / (compact ? 4 : 8)) - 1),
        formatter: (value: unknown) => hhmm(Number(value)) },
    },
    yAxis: {
      type: 'category' as const,
      data: data.buckets,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: compact ? { lineStyle: { color: grid, type: 'dashed' as const } } : { show: false },
      axisLabel: { color: axisColor, fontSize, fontFamily: 'Inter, system-ui, sans-serif' },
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
      // 相邻格子不留缝：Grafana 热力图是连续色带，0.5px 描边会把宽步长色带切成虚线。
      itemStyle: { borderWidth: 0 },
      emphasis: { itemStyle: { borderWidth: 1, borderColor: dark ? '#e2e8f0' : '#111827' } },
    }],
  };
}

export default buildHeatmapOption;
