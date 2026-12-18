/**
 * Metric 数据工具函数
 *
 * 从 OTel V2 API 响应数据中提取和转换前端展示用数据。
 */

import type {
  MetricRangeResult,
  ChartSeries,
  TimeRangePreset,
} from '@/types/metric';

/**
 * 将 MetricRangeResult 转换为 ECharts 图表系列数据。
 *
 * 后端偶发返回缺 values / 空采样点 / 非数值时不能直接把原始值交给
 * formatYAxisValue（会调用 toFixed 抛错导致整页白屏）：这里先做形状与数值校验。
 */
export function seriesToChartSeries(result: MetricRangeResult): ChartSeries[] {
  if (!result || !Array.isArray(result.data) || result.data.length === 0) return [];

  return result.data.filter((series): series is NonNullable<typeof series> => Boolean(series)).map((series) => {
    const safeLabels = series.labels && typeof series.labels === 'object' ? series.labels : {};
    const name = formatMetricLabels(safeLabels);
    const values = Array.isArray(series.values) ? series.values : [];
    return {
      name,
      labels: safeLabels,
      data: values
        .map((tv) => ({
          time: Number(tv?.timeUnixMilli),
          value: Number(tv?.value),
        }))
        .filter((d) => Number.isFinite(d.time) && Number.isFinite(d.value)),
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
  // NaN / Infinity / 非数值不该让 toFixed 抛错：统一显示占位符
  if (!Number.isFinite(value)) return '—';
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
 * 把预设或绝对范围解析成 [start, end]（毫秒）。预设以 now 为右端点，
 * 与 Grafana 的 from=now-1h&to=now 口径一致；不在这里做步长对齐，
 * 对齐由 useTimeRange.getParams 负责，URL 里的时间保持用户可见的整点语义。
 */
export function resolveTimeWindow(value: string, now = Date.now()): { start: number; end: number } {
  const custom = parseCustomRange(value);
  if (custom) return custom;
  const seconds = timeRangeMs(value) / 1000;
  return { start: now - seconds * 1000, end: now };
}

/**
 * 时间平移：后退/前进半个窗口，并把相对预设固化成绝对范围写回 URL。
 * Grafana 12 的 Move time range backwards/forwards 就是半窗平移，
 * 实测 now-30m..now 点一次后退得到 [now-45m, now-15m]。
 */
export function shiftTimeRange(value: string, direction: -1 | 1, now = Date.now()): string {
  const { start, end } = resolveTimeWindow(value, now);
  const half = Math.floor((end - start) / 2);
  return encodeCustomRange(start + direction * half, end + direction * half);
}

/** 时间缩放：围绕当前窗口中点各扩半个窗口，即窗口宽度翻倍。 */
export function zoomOutTimeRange(value: string, now = Date.now()): string {
  const { start, end } = resolveTimeWindow(value, now);
  const half = Math.floor((end - start) / 2);
  return encodeCustomRange(start - half, end + half);
}

/**
 * 图表颜色调色板。
 */
export const CHART_COLORS = [
  '#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#8b5cf6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
  '#14b8a6', '#e11d48', '#0891b2', '#65a30d', '#7c3aed',
];
