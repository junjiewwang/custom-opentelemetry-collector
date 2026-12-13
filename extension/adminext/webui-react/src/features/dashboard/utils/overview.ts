/**
 * Dashboard 概览区的纯聚合函数。
 * UI 只负责展示与下钻，数据口径集中在这里，便于护栏直接断言。
 */

import type { TraceListItem } from '@/types/trace';
import type { LogStats } from '@/types/log';

export interface RankedItem {
  name: string;
  count: number;
}

export interface TraceBucket {
  /** 桶起始时间（Unix ms） */
  time: number;
  count: number;
  /** 桶内 P95 耗时（微秒） */
  p95Us: number;
}

export interface SignalSummary {
  traceCount: number;
  errorCount: number;
  logTotal: number;
  warnCount: number;
}

/** 按 rootSpanName 聚合成高频接口榜单。 */
export function topOperations(traces: TraceListItem[], limit = 5): RankedItem[] {
  const counts = new Map<string, number>();
  for (const trace of traces) {
    const name = trace.rootSpanName || '(unknown)';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** 按时间桶聚合条数与 P95 耗时；桶宽按数据跨度动态取，目标约 20 桶。 */
export function traceBuckets(traces: TraceListItem[], bucketMs?: number): TraceBucket[] {
  if (traces.length === 0) return [];
  const times = traces.map(t => t.startTimeMs).filter(Number.isFinite);
  if (times.length === 0) return [];
  const min = Math.min(...times);
  const max = Math.max(...times);
  // 1 秒粒度起步：采样密集时跨度可能只有十几秒，10 秒粒度会塌成两根柱子。
  const step = bucketMs ?? Math.max(1_000, Math.ceil((max - min) / 20 / 1_000) * 1_000);
  const first = Math.floor(min / step) * step;
  const last = Math.floor(max / step) * step;
  const byBucket = new Map<number, number[]>();
  for (const trace of traces) {
    const key = Math.floor(trace.startTimeMs / step) * step;
    const list = byBucket.get(key) ?? [];
    list.push(trace.durationUs);
    byBucket.set(key, list);
  }
  const result: TraceBucket[] = [];
  for (let t = first; t <= last; t += step) {
    const durations = (byBucket.get(t) ?? []).slice().sort((a, b) => a - b);
    const p95Index = Math.max(0, Math.ceil(durations.length * 0.95) - 1);
    result.push({ time: t, count: durations.length, p95Us: durations[p95Index] ?? 0 });
  }
  // 防止极端数据产生过多空桶
  return result.slice(-120);
}

export function signalSummary(traces: TraceListItem[], logStats: LogStats | null, traceTotal?: number): SignalSummary {
  const severity = logStats?.severityCounts ?? {};
  const warnCount = Object.entries(severity)
    .filter(([key]) => /warn|error|fatal/i.test(key))
    .reduce((sum, [, count]) => sum + count, 0);
  return {
    traceCount: traceTotal ?? traces.length,
    errorCount: traces.filter(t => t.hasError).length,
    logTotal: logStats?.totalCount ?? 0,
    warnCount,
  };
}
