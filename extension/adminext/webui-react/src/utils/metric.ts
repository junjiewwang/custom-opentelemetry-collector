/**
 * Metric 数据工具函数
 *
 * 从 OTel V2 API 响应数据中提取和转换前端展示用数据。
 */

import type {
  MetricRangeResult,
  ChartSeries,
  TimeRangePreset,
  MetricPanel,
} from '@/types/metric';

/**
 * 将 MetricRangeResult 转换为 ECharts 图表系列数据。
 */
export function seriesToChartSeries(result: MetricRangeResult): ChartSeries[] {
  if (!result.data || result.data.length === 0) return [];

  return result.data.map((series) => {
    const safeLabels = series.labels ?? {};
    const name = formatMetricLabels(safeLabels);
    return {
      name,
      labels: safeLabels,
      data: series.values.map((tv) => ({
        time: Number(tv.timeUnixMilli), // millisecond Unix timestamp
        value: tv.value,
      })),
    };
  });
}

/**
 * 格式化 Metric labels 为人类可读字符串。
 * Null-safe: handles null or undefined labels gracefully.
 */
export function formatMetricLabels(labels: Record<string, string> | null | undefined): string {
  if (!labels || typeof labels !== 'object') return 'value';

  const filtered = Object.entries(labels).filter(([k]) => k !== '__name__' && k !== 'metric');
  if (filtered.length === 0) {
    return labels['__name__'] ?? labels['metric'] ?? 'value';
  }
  const metricName = labels['__name__'] ?? labels['metric'] ?? '';
  const labelStr = filtered.map(([k, v]) => `${k}="${v}"`).join(', ');
  return metricName ? `${metricName}{${labelStr}}` : `{${labelStr}}`;
}

/**
 * 根据时间范围计算合适的 step。
 */
export function calculateStep(rangeSeconds: number): string {
  if (rangeSeconds <= 3600) return '15s';        // <=1h: 15s step
  if (rangeSeconds <= 6 * 3600) return '60s';    // <=6h: 1m step
  if (rangeSeconds <= 24 * 3600) return '300s';  // <=24h: 5m step
  if (rangeSeconds <= 7 * 86400) return '1800s'; // <=7d: 30m step
  return '3600s';                                 // >7d: 1h step
}

/**
 * 格式化 Y 轴数值。
 */
export function formatYAxisValue(value: number, unit?: string): string {
  switch (unit) {
    case 'percent':
      return `${value.toFixed(1)}%`;
    case 'seconds':
      if (value < 0.001) return `${(value * 1_000_000).toFixed(0)}μs`;
      if (value < 1) return `${(value * 1000).toFixed(1)}ms`;
      return `${value.toFixed(2)}s`;
    case 'bytes':
      if (value < 1024) return `${value.toFixed(0)}B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`;
      if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)}MB`;
      return `${(value / (1024 * 1024 * 1024)).toFixed(2)}GB`;
    case 'ops':
      if (value < 1) return value.toFixed(3);
      if (value > 1000) return `${(value / 1000).toFixed(1)}k`;
      return value.toFixed(1);
    default:
      if (Number.isInteger(value)) return String(value);
      return value.toFixed(2);
  }
}

/**
 * 时间范围预设：全站唯一事实源。
 * Metrics / Traces / Logs / TimeRangeControl 均从此派生，不再各自维护映射表。
 */
export const TIME_RANGE_PRESETS: TimeRangePreset[] = [
  { label: '5m', value: '5m', seconds: 5 * 60, zhLabel: '近 5 分钟' },
  { label: '15m', value: '15m', seconds: 15 * 60, zhLabel: '近 15 分钟' },
  { label: '30m', value: '30m', seconds: 30 * 60, zhLabel: '近 30 分钟' },
  { label: '1h', value: '1h', seconds: 3600, zhLabel: '近 1 小时' },
  { label: '3h', value: '3h', seconds: 3 * 3600, zhLabel: '近 3 小时' },
  { label: '6h', value: '6h', seconds: 6 * 3600, zhLabel: '近 6 小时' },
  { label: '12h', value: '12h', seconds: 12 * 3600, zhLabel: '近 12 小时' },
  { label: '24h', value: '24h', seconds: 24 * 3600, zhLabel: '近 24 小时' },
  { label: '2d', value: '2d', seconds: 2 * 86400, zhLabel: '近 2 天' },
  { label: '7d', value: '7d', seconds: 7 * 86400, zhLabel: '近 7 天' },
  { label: '15d', value: '15d', seconds: 15 * 86400, zhLabel: '近 15 天' },
  { label: '30d', value: '30d', seconds: 30 * 86400, zhLabel: '近 30 天' },
];

/** 预设值对应的毫秒数；未知值回落到传入的 fallback。 */
export function timeRangeMs(value: string, fallbackMs = 3600 * 1000): number {
  const preset = TIME_RANGE_PRESETS.find(p => p.value === value);
  return preset ? preset.seconds * 1000 : fallbackMs;
}

/** 自定义时间范围的编码格式：custom_<startMs>_<endMs>，用于跨组件传递绝对起止时间。 */
export const CUSTOM_RANGE_PREFIX = 'custom_';

export function encodeCustomRange(startMs: number, endMs: number): string {
  return `${CUSTOM_RANGE_PREFIX}${startMs}_${endMs}`;
}

export function parseCustomRange(value: string): { start: number; end: number } | null {
  if (!value.startsWith(CUSTOM_RANGE_PREFIX)) return null;
  const parts = value.slice(CUSTOM_RANGE_PREFIX.length).split('_');
  if (parts.length !== 2) return null;
  const start = Number(parts[0]);
  const end = Number(parts[1]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

/**
 * 预设的 RED 指标面板（Rate / Error / Duration）。
 *
 * 使用 OTel metric names + service filter。
 */
export const RED_PANELS: MetricPanel[] = [
  {
    id: 'request_rate',
    title: 'Request Rate',
    description: '每秒请求数 (QPS)',
    metric: 'http_server_request_duration_seconds_count',
    chartType: 'area',
    unit: 'ops',
  },
  {
    id: 'error_rate',
    title: 'Error Rate',
    description: '错误率百分比',
    metric: 'http_server_request_error_count',
    chartType: 'area',
    unit: 'percent',
  },
  {
    id: 'latency_p50',
    title: 'Latency P50',
    description: '50th percentile 延迟',
    metric: 'http_server_request_duration_seconds_p50',
    chartType: 'line',
    unit: 'seconds',
  },
  {
    id: 'latency_p95',
    title: 'Latency P95',
    description: '95th percentile 延迟',
    metric: 'http_server_request_duration_seconds_p95',
    chartType: 'line',
    unit: 'seconds',
  },
  {
    id: 'latency_p99',
    title: 'Latency P99',
    description: '99th percentile 延迟',
    metric: 'http_server_request_duration_seconds_p99',
    chartType: 'line',
    unit: 'seconds',
  },
  {
    id: 'request_by_status',
    title: 'Requests by Status Code',
    description: '按 HTTP 状态码分组的请求速率',
    metric: 'http_server_request_duration_seconds_count',
    labels: { http_response_status_code: '*' },
    chartType: 'area',
    unit: 'ops',
  },
];

/**
 * 图表颜色调色板。
 */
export const CHART_COLORS = [
  '#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#8b5cf6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
  '#14b8a6', '#e11d48', '#0891b2', '#65a30d', '#7c3aed',
];
