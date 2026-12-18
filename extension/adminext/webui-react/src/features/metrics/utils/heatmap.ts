/**
 * BucketHeatmap 数据层 — 把 _bucket 指标的累计序列派生为「桶 × 时间」热力图。
 *
 * 与 Grafana Metrics Drilldown 的 percentiles heatmap 口径对齐，但不新增后端接口：
 * 同一 le 的多条序列按时间戳求和（sum by (le)），再取相邻采样点的正增量
 * （计数器 reset 时钳到 0），除以采样步长得到每秒速率。
 * 只做前端派生，query_range 的查询语义与 Tempo 兼容端点都不变。
 */

import type { ChartSeries } from '@/types/metric';

export interface HeatmapCell {
  time: number;
  /** le 桶字符串，如 '5'、'+Inf' */
  le: string;
  /** 每秒速率 */
  value: number;
}

export interface HeatmapRow {
  le: string;
  min: number;
  max: number;
  avg: number;
  last: number;
}

export interface BucketHeatmapData {
  /** 数值升序，+Inf 排最后；Y 轴 inverse 后大桶在上方（Grafana 口径） */
  buckets: string[];
  /** 升序去重的时间戳：X 轴用 category，格子才有可辨认的宽度 */
  times: number[];
  cells: HeatmapCell[];
  rows: HeatmapRow[];
  min: number;
  max: number;
  /** 是否可作为直方图热力图呈现：有 le 且至少一个桶有相邻采样点 */
  valid: boolean;
}

/** 直方图桶指标统一判定：Browser 预览 / Breakdown / Query 结果共用同一口径。 */
export function isBucketMetric(name: string): boolean {
  return name.trim().endsWith('_bucket');
}

/** 把 '15s' / '300s' 这类 step 解析成毫秒；异常时退化为 15s。 */
export function stepToMs(step: string): number {
  const n = Number.parseInt(step, 10);
  return Number.isFinite(n) && n > 0 ? n * 1000 : 15_000;
}

function leValue(le: string): number {
  if (le === '+Inf' || le === 'Inf' || le === 'Infinity') return Infinity;
  const n = Number(le);
  return Number.isFinite(n) ? n : -1;
}

export function buildBucketHeatmap(series: ChartSeries[], step: string): BucketHeatmapData {
  const empty: BucketHeatmapData = { buckets: [], times: [], cells: [], rows: [], min: 0, max: 0, valid: false };
  if (!series.length) return empty;
  // 按 le 分组求和：Grafana 的 sum by (le) 口径，避免 avg 抹掉累计计数。
  const sums = new Map<string, Map<number, number>>();
  for (const s of series) {
    const le = s.labels?.le;
    if (!le) continue;
    const perTime = sums.get(le) ?? new Map<number, number>();
    for (const d of s.data) perTime.set(d.time, (perTime.get(d.time) ?? 0) + d.value);
    sums.set(le, perTime);
  }
  if (!sums.size) return empty;
  const buckets = [...sums.keys()].sort((a, b) => leValue(a) - leValue(b));
  const stepSeconds = stepToMs(step) / 1000;
  const cells: HeatmapCell[] = [];
  const rows: HeatmapRow[] = buckets.map(le => {
    const points = [...(sums.get(le)?.entries() ?? [])].sort((a, b) => a[0] - b[0]);
    const rates: number[] = [];
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1]!;
      const cur = points[i]!;
      // reset 或乱序采样点不产生负速率；只取相邻采样点的正增量
      const delta = cur[0] > prev[0] ? Math.max(0, cur[1] - prev[1]) : 0;
      const value = delta / stepSeconds;
      rates.push(value);
      cells.push({ time: cur[0], le, value });
    }
    const min = rates.length ? Math.min(...rates) : 0;
    const max = rates.length ? Math.max(...rates) : 0;
    return {
      le,
      min,
      max,
      avg: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0,
      last: rates.length ? rates[rates.length - 1]! : 0,
    };
  });
  const values = cells.map(c => c.value);
  const positive = values.filter(v => v > 0);
  return {
    buckets,
    times: [...new Set(cells.map(c => c.time))].sort((a, b) => a - b),
    cells,
    rows,
    // 色阶下限取最小正值：与 Grafana 一样，零值格子不占颜色、不画出来，
    // 否则整张图会被「最小值色」填满成条纹噪声。
    min: positive.length ? Math.min(...positive) : 0,
    max: values.length ? Math.max(...values) : 0,
    valid: cells.length > 0,
  };
}

/** 热力图数值统一格式：小速率保留有效数字，大值用常规小数。 */
export function formatRate(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (value === 0) return '0';
  if (Math.abs(value) < 0.01) return value.toExponential(2);
  if (Math.abs(value) < 10) return value.toFixed(3);
  return value.toFixed(1);
}

/** Grafana 经典热力图色阶：蓝 → 青 → 绿 → 黄 → 红，深浅主题共用。 */
export const HEATMAP_COLORS = ['#5470c6', '#73c0de', '#91cc75', '#fac858', '#ee6666'];

export default buildBucketHeatmap;
