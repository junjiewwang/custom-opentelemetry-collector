/**
 * useMetricBrowser — Grafana Metrics Drilldown 风格的指标预览数据层
 *
 * 候选来自 /metrics/names（与 Grafana 显示的 117 个一致），按搜索词过滤后
 * 只对当前可见的指标并发查预览曲线（默认 12 个，可加载更多），避免一次打满后端。
 * 竞态序号 + 卸载保护保证快速搜索时旧响应不覆盖新结果。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { seriesToChartSeries } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';
import type { TimeParams } from './useTimeRange';
import { decodeFilters, filterParams } from '../utils/filters';

export const BROWSER_PAGE_SIZE = 12;

export interface BrowserItem {
  name: string;
  series: ChartSeries[];
  loading: boolean;
  error: string;
}

export interface UseMetricBrowserReturn {
  filtered: string[];
  visible: string[];
  items: Record<string, BrowserItem>;
  hasMore: boolean;
  loadMore: () => void;
  sort: 'default' | 'name' | 'data';
  setSort: (v: 'default' | 'name' | 'data') => void;
}

export function useMetricBrowser(
  metricNames: string[],
  query: string,
  getTimeParams: () => TimeParams,
  appId: string,
  service: string,
  enabled: boolean,
  filterKey = '',
): UseMetricBrowserReturn {
  const [count, setCount] = useState(BROWSER_PAGE_SIZE);
  const [items, setItems] = useState<Record<string, BrowserItem>>({});
  const [sort, setSortState] = useState<'default' | 'name' | 'data'>('default');
  const seq = useRef(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q ? metricNames.filter(n => n.toLowerCase().includes(q)) : metricNames;
    if (sort === 'name') return [...base].sort();
    if (sort === 'data') {
      // 已探测到有序列的指标优先，其余保持原名序
      return [...base].sort((a, b) => {
        const av = (items[a]?.series.length ?? 0) > 0 ? 0 : 1;
        const bv = (items[b]?.series.length ?? 0) > 0 ? 0 : 1;
        return av - bv || a.localeCompare(b);
      });
    }
    return base;
  }, [metricNames, query, sort, items]);

  const visible = useMemo(() => filtered.slice(0, count), [filtered, count]);
  const visibleKey = visible.join('|');

  const setSort = useCallback((v: 'default' | 'name' | 'data') => {
    setSortState(v);
    setCount(BROWSER_PAGE_SIZE);
  }, []);
  const loadMore = useCallback(() => setCount(c => c + BROWSER_PAGE_SIZE), []);

  useEffect(() => { setCount(BROWSER_PAGE_SIZE); }, [query]);

  useEffect(() => {
    if (!enabled) return;
    const id = ++seq.current;
    const names = visibleKey ? visibleKey.split('|') : [];
    if (names.length === 0) { setItems({}); return; }
    const { start, end, step } = getTimeParams();
    const scoped = filterParams(decodeFilters(filterKey));
    setItems(prev => {
      const next: Record<string, BrowserItem> = {};
      for (const name of names) next[name] = { name, series: prev[name]?.series ?? [], loading: true, error: '' };
      return next;
    });
    void Promise.all(names.map(async name => {
      try {
        const resp = await apiClient.metricQueryRange({
          metric: name, app_id: appId || undefined, service: service || undefined,
          labels: scoped.labels, labelNot: scoped.labelNot,
          start, end, step,
        });
        if (id !== seq.current) return;
        setItems(prev => ({ ...prev, [name]: { name, series: seriesToChartSeries(resp), loading: false, error: '' } }));
      } catch (e: unknown) {
        if (id !== seq.current) return;
        const message = (e as { message?: string }).message ?? 'Query failed';
        setItems(prev => ({ ...prev, [name]: { name, series: [], loading: false, error: message } }));
      }
    }));
    return () => { seq.current += 1; };
  }, [visibleKey, appId, service, getTimeParams, enabled, filterKey]);

  return {
    filtered, visible, items,
    hasMore: count < filtered.length,
    loadMore, sort, setSort,
  };
}

export default useMetricBrowser;
