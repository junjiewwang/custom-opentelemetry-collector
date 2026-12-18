/**
 * Grafana-inspired chart theme for ECharts time series.
 *
 * Features:
 * - Sparse grid lines (not distracting)
 * - Calibrated color palette (Grafana Classic adapted to light theme)
 * - Cross-hair tooltip with value-desc sort
 * - DataZoom slider with minimal chrome
 * - Legend table with stats (min/max/avg/last)
 * - Threshold line support (SLO / alert level)
 */

import * as echarts from 'echarts/core';
import type { ChartSeries } from '@/types/metric';

/** Grafana-inspired color palette, light theme optimized */
export const GRAFANA_COLORS = [
  '#5470c6',  // blue
  '#91cc75',  // green
  '#fac858',  // yellow
  '#ee6666',  // red
  '#73c0de',  // light blue
  '#fc8452',  // orange
  '#9a60b4',  // purple
  '#ea7ccc',  // pink
];

/** 右侧统计图例的序列数上限；与 TimeSeriesChart 的 footer 截断口径一致。 */
export const LEGEND_MAX_SERIES = 8;

/** 图例/统计文字统一截断，避免超长标签组合把画布撑开。 */
export function clipLegendLabel(name: string, max = 18): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Statistics computed for each series (for legend display) */
export interface SeriesStats {
  name: string;
  min: number;
  max: number;
  avg: number;
  last: number;
}

/** Shared axis styles matching Grafana's sparse grid aesthetic, per theme. */
function chartAxisStyles(dark: boolean) {
  return {
    gridLineStyle: { color: dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.04)', type: 'dashed' as const },
    axisLabelStyle: { color: dark ? '#cbd5e1' : '#6b7280', fontSize: 11, fontFamily: 'Inter, system-ui, sans-serif' },
    axisLineStyle: { lineStyle: { color: dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.06)' } },
  };
}

/** tooltip 用 HTML formatter，后端返回的序列名必须先转义。 */
function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** inline style 里的颜色只接受已知格式，避免从数据注入 CSS。 */
function safeColor(color: unknown): string {
  const c = String(color ?? '');
  return /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,%\s]+\)$/.test(c) ? c : '#5470c6';
}

/** Tooltip / legend / zoom colors follow the shell theme, not a fixed light palette. */
function chartTextColors(dark: boolean) {
  return {
    tooltipBg: dark ? 'rgba(15,23,42,0.96)' : 'rgba(255,255,255,0.98)',
    tooltipBorder: dark ? '#334155' : '#e5e7eb',
    tooltipText: dark ? '#e2e8f0' : '#374151',
    pointer: dark ? '#64748b' : '#d1d5db',
    label: dark ? '#cbd5e1' : '#6b7280',
    zoomBg: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.03)',
    zoomText: dark ? '#cbd5e1' : '#9ca3af',
  };
}

/** Compute min/max/avg/last for a ChartSeries (raw values, no formatting) */
export function computeSeriesStats(series: ChartSeries[]): SeriesStats[] {
  return series.map(s => {
    const values = s.data.map(d => d.value);
    if (values.length === 0) return { name: s.name, min: 0, max: 0, avg: 0, last: 0 };
    // 循环求极值：Math.min(...values) 会把几十万个采样点展开成参数，直接栈溢出白屏。
    let min = Infinity;
    let max = -Infinity;
    for (const v of values) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return {
      name: s.name,
      min,
      max,
      avg: values.reduce((a, b) => a + b, 0) / values.length,
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      last: values[values.length - 1]!,
    };
  });
}

export function buildTimeSeriesOption(params: {
  series: ChartSeries[];
  chartType: 'line' | 'area' | 'points' | 'stacked-area' | 'bar' | 'stacked-bar';
  yAxisFormatter: (value: number) => string;
  showDataZoom?: boolean;
  legendPlacement?: 'bottom' | 'right';
  /** Show min/max/avg/last in legend (default false) */
  showLegendStats?: boolean;
  /** Horizontal threshold line value (e.g. SLO) */
  threshold?: { value: number; label: string; color?: string };
  /** 深色主题：坐标轴 / 图例 / tooltip 用深色配色 */
  dark?: boolean;
  /** 紧凑小卡：稀疏 X 轴刻度并抑制重叠标签（默认口径不变） */
  compactAxis?: boolean;
}): echarts.EChartsCoreOption {
  const {
    series, chartType, yAxisFormatter,
    showDataZoom = true,
    legendPlacement = 'bottom',
    showLegendStats = false,
    threshold,
    dark = false,
    compactAxis = false,
  } = params;
  const { gridLineStyle, axisLabelStyle, axisLineStyle } = chartAxisStyles(dark);
  const colors = chartTextColors(dark);
  const isArea = chartType === 'area' || chartType === 'stacked-area';
  const isBar = chartType === 'bar' || chartType === 'stacked-bar';
  const isStacked = chartType === 'stacked-area' || chartType === 'stacked-bar';
  const isPoints = chartType === 'points';
  /** 统计型右侧图例最多放 8 条：100 条超长序列名会把 ECharts 图例铺满画布、盖住曲线。 */
  const legendCap = legendPlacement === 'right' && showLegendStats ? LEGEND_MAX_SERIES : Infinity;
  const showLegend = series.length > 1 && series.length <= legendCap;
  const stats = showLegendStats ? computeSeriesStats(series) : [];

  // -- Tooltip ----------------------------------------------------------
  const tooltip: echarts.EChartsCoreOption['tooltip'] = {
    trigger: 'axis',
    backgroundColor: colors.tooltipBg,
    borderColor: colors.tooltipBorder,
    borderWidth: 1,
    textStyle: { color: colors.tooltipText, fontSize: 12 },
    axisPointer: { type: 'cross', crossStyle: { color: colors.pointer } },
    order: 'valueDesc' as const,
    formatter: (params: unknown) => {
      const items = (params as Array<{ seriesName: string; value: [number, number]; color: string }>);
      if (!items?.length) return '';
      const first = items[0]!;
      const time = new Date(first.value[0]).toLocaleString('zh-CN');
      let html = `<div style="font-weight:600;margin-bottom:4px;font-size:12px">${time}</div>`;
      for (const p of items) {
        const val = yAxisFormatter(p.value[1]);
        html += `<div style="display:flex;align-items:center;gap:6px;margin:2px 0;font-size:12px">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${safeColor(p.color)};flex-shrink:0"></span>
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px">${escapeHtml(String(p.seriesName ?? ''))}</span>
          <span style="font-weight:600;font-variant-numeric:tabular-nums">${escapeHtml(String(val))}</span>
        </div>`;
      }
      return html;
    },
  };

  // -- Legend -----------------------------------------------------------
  const legend: echarts.EChartsCoreOption['legend'] = showLegend
    ? legendPlacement === 'right'
      ? {
          type: 'scroll' as const,
          orient: 'vertical' as const,
          right: 0,
          top: 'middle',
          textStyle: { fontSize: 11, color: colors.label, width: 118, overflow: 'truncate' as const },
          itemWidth: 12,
          itemHeight: 8,
          formatter: showLegendStats ? (name: string) => {
            const s = stats.find(st => st.name === name);
            return s ? `${clipLegendLabel(name)}  avg:${yAxisFormatter(s.avg)}` : clipLegendLabel(name, 22);
          } : undefined,
        }
      : {
          bottom: 0,
          type: 'scroll' as const,
          textStyle: { fontSize: 11, color: colors.label, width: 110, overflow: 'truncate' as const },
          itemWidth: 12,
          itemHeight: 8,
        }
    : { show: false };

  // -- Grid -------------------------------------------------------------
  const legendBottomHeight = showLegend && legendPlacement === 'bottom' ? 36 : 0;
  const dataZoomHeight = showDataZoom ? 24 : 0;
  const grid = {
    top: 12,
    right: legendPlacement === 'right' && showLegend ? 130 : 16,
    bottom: legendBottomHeight + dataZoomHeight + 4,
    left: 0,
    containLabel: true,
  };

  // -- X Axis -----------------------------------------------------------
  const xAxis: echarts.EChartsCoreOption['xAxis'] = {
    type: 'time',
    splitNumber: compactAxis ? 4 : undefined,
    axisLine: axisLineStyle,
    axisTick: { show: false },
    axisLabel: {
      ...axisLabelStyle,
      hideOverlap: compactAxis,
      formatter: (value: unknown) => {
        const d = new Date(value as number);
        return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
      },
    },
    splitLine: { show: false },
  };

  // -- Y Axis -----------------------------------------------------------
  const yAxis: echarts.EChartsCoreOption['yAxis'] = {
    type: 'value',
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      ...axisLabelStyle,
      fontVariantNumeric: 'tabular-nums',
      formatter: (value: unknown) => yAxisFormatter(value as number),
    },
    splitLine: { lineStyle: gridLineStyle },
  };

  // -- DataZoom ---------------------------------------------------------
  const dataZoom: echarts.EChartsCoreOption['dataZoom'] = showDataZoom
    ? [
        {
          type: 'inside' as const,
          xAxisIndex: 0,
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
        },
        {
          type: 'slider' as const,
          xAxisIndex: 0,
          height: 20,
          bottom: legendBottomHeight,
          borderColor: 'transparent',
          backgroundColor: colors.zoomBg,
          fillerColor: 'rgba(84,112,198,0.12)',
          handleStyle: { color: '#5470c6', width: 20 },
          textStyle: { fontSize: 10, color: colors.zoomText },
          showDetail: false,
          brushSelect: true,
        },
      ]
    : undefined;

  // -- Threshold markLine (applied to first series) --------------------
  const thresholdMarkLine = threshold
    ? {
        silent: true,
        symbol: 'none',
        lineStyle: { type: 'dashed' as const, color: threshold.color ?? '#ef4444', width: 1 },
        label: {
          show: true,
          position: 'end' as const,
          formatter: `${threshold.label}: ${yAxisFormatter(threshold.value)}`,
          fontSize: 11,
          color: threshold.color ?? '#ef4444',
        },
        data: [{ yAxis: threshold.value }],
      }
    : undefined;

  // -- Series -----------------------------------------------------------
  const echartsSeries: echarts.EChartsCoreOption['series'] = series.map((s, i) => ({
    name: s.name,
    type: (isBar ? 'bar' : 'line') as 'line' | 'bar',
    data: s.data.map(d => [d.time, d.value]),
    smooth: !isBar && !isPoints,
    symbol: isPoints ? 'circle' : 'none',
    symbolSize: isPoints ? 5 : undefined,
    stack: isStacked ? 'total' : undefined,
    barMaxWidth: isBar ? 18 : undefined,
    lineStyle: {
      width: isPoints ? 0 : 1.5,
      color: GRAFANA_COLORS[i % GRAFANA_COLORS.length],
    },
    itemStyle: {
      color: GRAFANA_COLORS[i % GRAFANA_COLORS.length],
    },
    areaStyle: isArea
      ? {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: GRAFANA_COLORS[i % GRAFANA_COLORS.length] + '40' },
            { offset: 1, color: GRAFANA_COLORS[i % GRAFANA_COLORS.length] + '05' },
          ]),
        }
      : undefined,
    // Apply threshold to first series only (avoids duplicate markLines)
    markLine: (i === 0 && thresholdMarkLine) ? thresholdMarkLine : undefined,
  }));

  return {
    tooltip,
    legend,
    grid,
    xAxis,
    yAxis,
    dataZoom,
    series: echartsSeries,
  };
}

export default buildTimeSeriesOption;
