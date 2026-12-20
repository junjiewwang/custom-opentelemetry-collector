import type { ChartSeries } from '@/types/metric';

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** 取绝对偏差较小的一半求中位数，避免少数尖峰把自己的离散度撑大。 */
function lowerMad(values: number[], center: number): number {
  const deviations = values.map(v => Math.abs(v - center)).sort((a, b) => a - b);
  return median(deviations.slice(0, Math.max(1, Math.ceil(deviations.length / 2)))) * 1.4826;
}

/**
 * Grafana 的 Outlying series 用 WASM DBSCAN（sensitivity 0.9）找离群区间，
 * 按 -outlierIntervals.length 排序；无离群时稳定排序保持数据原序（名称序）。
 * 这里做本地近似（不宣称复刻 DBSCAN 结果）：在同一 label 的取值之间比较相邻
 * 采样点的增量，只有「某取值连续 ≥3 个区间既偏离其它取值、也偏离自己的
 * 常见增量，且此刻只有它偏离」才算持续异常；按异常区间数、自身波动幅度、
 * 取值名称依次排序。全局性突增/重置与持续不同的斜率都不算单个取值的离群。
 */
export function sortByOutlying(series: ChartSeries[]): ChartSeries[] {
  const base = [...series].sort((a, b) => a.name.localeCompare(b.name));
  // 少于 3 条序列没有「其它取值」基准，保持名称序。
  if (base.length < 3) return base;
  const times = [...new Set(base.flatMap(s => s.data.map(d => d.time)))].sort((a, b) => a - b);
  if (times.length < 4) return base;
  const maps = base.map(s => new Map(s.data.map(d => [d.time, d.value])));
  const deltas: Map<number, number>[] = base.map(() => new Map());
  for (let i = 0; i < base.length; i += 1) {
    let prev: { time: number; value: number } | null = null;
    for (const time of times) {
      const value = maps[i]!.get(time);
      if (value === undefined) continue;
      if (prev && time > prev.time) deltas[i]!.set(time, value - prev.value);
      prev = { time, value };
    }
  }
  const ownCenter = deltas.map(d => median([...d.values()]));
  const ownSpread = deltas.map((d, i) => lowerMad([...d.values()], ownCenter[i] ?? 0));
  const isolated: Set<number>[] = base.map(() => new Set());
  const variability = base.map(() => 0);
  for (let t = 1; t < times.length; t += 1) {
    const time = times[t]!;
    const peers = deltas.map((d, i) => ({ i, v: d.get(time) })).filter(x => x.v !== undefined) as { i: number; v: number }[];
    if (peers.length < 3) continue;
    const center = median(peers.map(p => p.v));
    const spread = median(peers.map(p => Math.abs(p.v - center))) * 1.4826;
    const peerThreshold = Math.max(spread * 2, Math.abs(center) * 0.1, 1e-9);
    const away = peers.map(({ i, v }) => {
      const ownMid = ownCenter[i] ?? 0;
      const ownMad = ownSpread[i] ?? 0;
      const selfThreshold = Math.max(ownMad * 3, Math.abs(ownMid) * 0.5, 1);
      return { i, awaySelf: Math.abs(v - ownMid) > selfThreshold,
        awayPeers: Math.abs(v - center) > peerThreshold, diff: Math.abs(v - ownMid) };
    });
    // 全局事件（多个取值同时偏离自身基线）不算某个取值「行为不同」。
    if (away.filter(a => a.awaySelf).length !== 1) continue;
    for (const a of away) {
      variability[a.i] = (variability[a.i] ?? 0) + a.diff;
      if (a.awaySelf && a.awayPeers) isolated[a.i]!.add(t);
    }
  }
  const outliers = isolated.map(set => {
    const ts = [...set].sort((a, b) => a - b);
    let run = 0, total = 0, prev = -99;
    for (const t of ts) {
      run = t === prev + 1 ? run + 1 : 1;
      prev = t;
      if (run === 3) total += 3;
      else if (run > 3) total += 1;
    }
    return total;
  });
  // 没有任何取值出现持续离群区间时，与 Grafana 稳定排序一致，保持名称序。
  if (outliers.every(n => n === 0)) return base;
  return base.map((s, i) => ({ s, out: outliers[i] ?? 0, spread: variability[i] ?? 0 }))
    .sort((a, b) => b.out - a.out || b.spread - a.spread || a.s.name.localeCompare(b.s.name))
    .map(x => x.s);
}
