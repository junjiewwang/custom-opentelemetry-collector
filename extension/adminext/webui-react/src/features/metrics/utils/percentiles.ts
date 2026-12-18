/**
 * PercentileSeries 数据层 — _bucket 指标的显式 percentiles 口径。
 *
 * Grafana Metrics Drilldown 在直方图 Breakdown 顶图给出
 * `percentiles` / `heatmap` 单选组（heatmap 默认选中）；percentiles 是
 * `histogram_quantile` 的 p50 / p90 / p99 分位数折线，不是把累计桶序列
 * 直接画成 avg 折线。这里复用热力图同样的前端派生：
 *   sum by (le) → 相邻采样点正增量 / 步长 = 每秒速率 → 按 le 累积 →
 *   线性插值求分位数。不新增后端接口，也不改 query_range 语义。
 */

import type { ChartSeries } from '@/types/metric';
import { stepToMs } from './heatmap';

/** 与 Grafana 图例一致的三个分位数（顺序也按 99th/90th/50th）。 */
export const PERCENTILES = [
  { q: 0.99, label: '99th Percentile' },
  { q: 0.90, label: '90th Percentile' },
  { q: 0.50, label: '50th Percentile' },
] as const;

function leBound(le: string): number {
  if (le === '+Inf' || le === 'Inf' || le === 'Infinity') return Infinity;
  const n = Number(le);
  return Number.isFinite(n) && n >= 0 ? n : -1;
}

/** Prometheus histogram_quantile 的单点线性插值；桶率已按 le 升序累积。 */
function quantileAt(q: number, bounds: number[], cumulative: number[]): number | null {
  const total = cumulative[cumulative.length - 1] ?? 0;
  if (!(total > 0)) return null; // 空直方图：不画点，保留折线间隙
  const highestFinite = bounds.length > 1 ? bounds[bounds.length - 2]! : 0;
  if (q <= 0) return bounds[0] ?? 0;
  if (q >= 1) return highestFinite;
  const rank = q * total;
  for (let i = 0; i < cumulative.length; i += 1) {
    const count = cumulative[i]!;
    if (count < rank) continue;
    const upper = bounds[i]!;
    // 落在 +Inf 桶时 Prometheus 返回最高的有限上界。
    if (!Number.isFinite(upper)) return highestFinite;
    const lower = i === 0 ? 0 : bounds[i - 1]!;
    const lowerCount = i === 0 ? 0 : cumulative[i - 1]!;
    const span = count - lowerCount;
    if (span <= 0) return lower;
    return lower + (upper - lower) * Math.min(1, Math.max(0, (rank - lowerCount) / span));
  }
  return highestFinite;
}

/** 把原始累计桶序列派生为 p99/p90/p50 三条分位数曲线。 */
export function buildPercentileSeries(series: ChartSeries[], step: string): ChartSeries[] {
  if (!series.length) return [];
  // 与 buildBucketHeatmap 同口径：按 le 累加同一时间戳的原始累计值。
  const sums = new Map<string, Map<number, number>>();
  for (const s of series) {
    const le = s.labels?.le;
    if (!le || leBound(le) < 0) continue;
    const perTime = sums.get(le) ?? new Map<number, number>();
    for (const d of s.data) perTime.set(d.time, (perTime.get(d.time) ?? 0) + d.value);
    sums.set(le, perTime);
  }
  if (!sums.size) return [];
  const buckets = [...sums.keys()].sort((a, b) => leBound(a) - leBound(b));
  const bounds = buckets.map(leBound);
  const stepSeconds = stepToMs(step) / 1000;
  const times = [...new Set([...sums.values()].flatMap(m => [...m.keys()]))].sort((a, b) => a - b);
  // rates[timeIndex][bucketIndex]：相邻采样点正增量 / 步长（计数器 reset 钳到 0）。
  const rates: number[][] = [];
  for (let t = 1; t < times.length; t += 1) {
    const prev = times[t - 1]!, cur = times[t]!;
    rates.push(buckets.map(le => {
      const m = sums.get(le)!;
      const delta = cur > prev ? Math.max(0, (m.get(cur) ?? 0) - (m.get(prev) ?? 0)) : 0;
      return delta / stepSeconds;
    }));
  }
  const rows = rates.map(r => {
    // 速率已钳到非负，按 le 升序累加天然单调（等价于 Prometheus 的 ensureMonotonic 结果）。
    const cumulative: number[] = [];
    let acc = 0;
    for (const v of r) { acc += v; cumulative.push(acc); }
    return cumulative;
  });
  return PERCENTILES.map(({ q, label }) => ({
    name: label,
    labels: { __name__: label },
    data: rows.flatMap((cumulative, i) => {
      const value = quantileAt(q, bounds, cumulative);
      return value === null ? [] : [{ time: times[i + 1]!, value }];
    }),
  }));
}

/** 顶图状态摘要：序列数、采样点数与 99th≥90th≥50th 的逐点单调性，便于断言不靠截图像素。 */
export function percentileSummary(series: ChartSeries[]) {
  const count = series.length;
  const points = series[0]?.data.length ?? 0;
  let monotonic = true;
  const byTime = new Map<number, number[]>();
  series.forEach((s, i) => {
    for (const d of s.data) {
      const row = byTime.get(d.time) ?? [];
      row[i] = d.value;
      byTime.set(d.time, row);
    }
  });
  for (const row of byTime.values()) {
    for (let i = 1; i < row.length; i += 1) {
      if ((row[i - 1] ?? 0) + 1e-9 < (row[i] ?? 0)) { monotonic = false; break; }
    }
    if (!monotonic) break;
  }
  return { count, points, monotonic };
}

export default buildPercentileSeries;
