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
  /** 只重试一张预览卡，不必整页重取 */
  retry: (name: string) => void;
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
  /** 自动/手动刷新计数；变化即让当前可见预览失效并重取 */
  refreshKey = 0,
): UseMetricBrowserReturn {
  const [count, setCount] = useState(BROWSER_PAGE_SIZE);
  const [items, setItems] = useState<Record<string, BrowserItem>>({});
  const [sort, setSortState] = useState<'default' | 'name' | 'data'>('default');
  const seq = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const contextRef = useRef<{ appId: string; service: string; filterKey: string; params: () => TimeParams } | null>(null);
  const refreshRef = useRef(refreshKey);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q ? metricNames.filter(n => n.toLowerCase().includes(q)) : metricNames;
    if (sort === 'name') return [...base].sort();
    if (sort === 'data') {
      // 用渲染时的探测快照排一次即可。不把 items 放进依赖：预览响应回来再重排
      // 会改变 visibleKey → 又发一轮预览 → 无限重取，卡片也会在眼前乱跳。
      const snapshot = itemsRef.current;
      return [...base].sort((a, b) => {
        const av = (snapshot[a]?.series.length ?? 0) > 0 ? 0 : 1;
        const bv = (snapshot[b]?.series.length ?? 0) > 0 ? 0 : 1;
        return av - bv || a.localeCompare(b);
      });
    }
    return base;
  }, [metricNames, query, sort]);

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
    // 整页条件（App/Service/Filters/时间窗）或显式刷新才让预览缓存失效；
    // 搜索、排序、加载更多只补取新进入可见集的指标，不重复查已有曲线的指标。
    const prev = contextRef.current;
    const refreshChanged = refreshRef.current !== refreshKey;
    refreshRef.current = refreshKey;
    const contextChanged = !prev || prev.appId !== appId || prev.service !== service
      || prev.filterKey !== filterKey || prev.params !== getTimeParams || refreshChanged;
    contextRef.current = { appId, service, filterKey, params: getTimeParams };
    const cache = contextChanged ? {} : itemsRef.current;
    const names = visibleKey ? visibleKey.split('|') : [];
    const nextItems: Record<string, BrowserItem> = {};
    const targets: string[] = [];
    for (const name of names) {
      const cached = cache[name];
      if (cached && cached.series.length > 0 && !cached.error) {
        nextItems[name] = cached;
      } else {
        nextItems[name] = { name, series: [], loading: true, error: '' };
        targets.push(name);
      }
    }
    setItems(nextItems);
    if (targets.length === 0) return;

    const id = ++seq.current;
    const { start, end, step } = getTimeParams();
    const scoped = filterParams(decodeFilters(filterKey));
    void Promise.all(targets.map(async name => {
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
  }, [visibleKey, appId, service, getTimeParams, enabled, filterKey, refreshKey]);

  const retry = useCallback((name: string) => {
    const id = ++seq.current;
    setItems(prev => ({ ...prev, [name]: { name, series: prev[name]?.series ?? [], loading: true, error: '' } }));
    const { start, end, step } = getTimeParams();
    const scoped = filterParams(decodeFilters(filterKey));
    void (async () => {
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
    })();
  }, [getTimeParams, appId, service, filterKey]);

  return {
    filtered, visible, items,
    hasMore: count < filtered.length,
    loadMore, retry, sort, setSort,
  };
}

export default useMetricBrowser;
