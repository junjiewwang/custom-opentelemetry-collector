/**
 * useMetricBreakdown — Grafana Metrics Drilldown 的 Breakdown 数据层
 *
 * 选中的指标只取一次 query_range（与预览网格同一端点、同一筛选口径），
 * 在前端把原始序列按 label 维度折叠成可读的「维度值」序列：
 * 顶部一条 avg 聚合曲线，下面每个 label 维度给出该维度各取值的曲线。
 * 竞态序号 + 卸载保护保证切换指标/时间窗/筛选时旧响应不覆盖新结果。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { seriesToChartSeries } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';
import type { TimeParams } from './useTimeRange';
import { decodeFilters, filterParams } from '../utils/filters';

/** 折叠一组序列：同一时间戳取算术平均，保持与面板统计一致的 avg 口径。 */
export function aggregateAvg(series: ChartSeries[], name: string, labels: Record<string, string>): ChartSeries {
  const acc = new Map<number, { sum: number; count: number }>();
  for (const s of series) for (const d of s.data) {
    const cur = acc.get(d.time) ?? { sum: 0, count: 0 };
    cur.sum += d.value;
    cur.count += 1;
    acc.set(d.time, cur);
  }
  return { name, labels, data: [...acc.entries()].sort((a, b) => a[0] - b[0])
    .map(([time, v]) => ({ time, value: v.sum / v.count })) };
}

export interface BreakdownDimension {
  key: string;
  /** 每个维度取值一条序列，name 就是取值本身（Grafana 的 VizLegend 口径）。 */
  series: ChartSeries[];
}

export interface BreakdownData {
  aggregate: ChartSeries[];
  dimensions: BreakdownDimension[];
  total: number;
}

/** 从原始序列派生 avg 与按维度分组的取值序列；不改动后端查询语义。 */
export function buildBreakdown(metric: string, series: ChartSeries[]): BreakdownData {
  const aggregate = series.length ? [aggregateAvg(series, 'avg', { __name__: metric })] : [];
  const keys = new Set<string>();
  for (const s of series) for (const key of Object.keys(s.labels ?? {})) {
    if (key !== '__name__' && key !== 'metric') keys.add(key);
  }
  const dimensions = [...keys].sort().map(key => {
    const groups = new Map<string, ChartSeries[]>();
    for (const s of series) {
      const raw = s.labels?.[key] ?? '';
      const value = raw || `<unspecified ${key}>`;
      groups.set(value, [...(groups.get(value) ?? []), s]);
    }
    return { key, series: [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([value, members]) => aggregateAvg(members, value, { [key]: value })) };
  });
  return { aggregate, dimensions, total: series.length };
}

/** 空结果时探测其它应用是否拥有该指标数据，用于给出可执行的切换出路。 */
export async function probeMetricApps(
  metric: string,
  apps: { id: string; name: string }[],
  currentAppId: string,
  getTimeParams: () => TimeParams,
  filterKey: string,
): Promise<{ id: string; name: string; count: number }[]> {
  if (!metric || apps.length < 2) return [];
  const { start, end, step } = getTimeParams();
  const scoped = filterParams(decodeFilters(filterKey));
  return (await Promise.all(apps.filter(a => a.id !== currentAppId).map(async a => {
    try {
      const resp = await apiClient.metricQueryRange({
        metric, app_id: a.id, labels: scoped.labels, labelNot: scoped.labelNot,
        start, end, step,
      });
      return { id: a.id, name: a.name, count: seriesToChartSeries(resp).length };
    } catch { return { id: a.id, name: a.name, count: 0 }; }
  }))).filter(x => x.count > 0);
}

export interface UseMetricBreakdownReturn {
  data: BreakdownData;
  /** 原始序列：桶热力图需要 le 逐序列求和，不能用聚合后的 avg。 */
  series: ChartSeries[];
  loading: boolean;
  error: string;
  retry: () => void;
}

export function useMetricBreakdown(
  metric: string,
  getTimeParams: () => TimeParams,
  appId: string,
  service: string,
  enabled: boolean,
  filterKey = '',
  refreshKey = 0,
): UseMetricBreakdownReturn {
  const [series, setSeries] = useState<ChartSeries[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!enabled || !metric) { setSeries([]); setLoading(false); setError(''); return; }
    const id = ++seq.current;
    setLoading(true);
    setError('');
    const { start, end, step } = getTimeParams();
    const scoped = filterParams(decodeFilters(filterKey));
    void apiClient.metricQueryRange({
      metric, app_id: appId || undefined, service: service || undefined,
      labels: scoped.labels, labelNot: scoped.labelNot,
      start, end, step,
    }).then(resp => {
      if (id !== seq.current) return;
      setSeries(seriesToChartSeries(resp));
      setLoading(false);
    }).catch((e: unknown) => {
      if (id !== seq.current) return;
      setSeries([]);
      setError((e as { message?: string }).message ?? 'Query failed');
      setLoading(false);
    });
    return () => { seq.current += 1; };
  }, [metric, appId, service, getTimeParams, enabled, filterKey, refreshKey, retryKey]);

  const data = useMemo(() => buildBreakdown(metric, series), [metric, series]);
  return { data, series, loading, error, retry: () => setRetryKey(k => k + 1) };
}

export default useMetricBreakdown;
