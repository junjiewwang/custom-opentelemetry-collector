/**
 * useMetricPanels — Grafana Dashboard 风格的可配置面板网格数据层
 *
 * 面板定义（指标 / 标签 / 聚合 / 可视化 / 单位 / 阈值）持久化到 localStorage，
 * 所有面板共用全局时间窗、App 与 Service 变量；时间或变量变化时并行重取。
 * 与 useAsync 同样的竞态序号/卸载保护，避免旧窗口响应覆盖新结果。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { seriesToChartSeries } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';
import type { TimeParams } from './useTimeRange';
import { decodeFilters, mergeLabels } from '../utils/filters';

export interface MetricPanelConfig {
  id: string;
  title: string;
  metric: string;
  labels: string;
  aggregation: string;
  chartType: 'line' | 'area';
  unit: string;
  threshold: string;
  /** Grafana 式面板呈现：时间序列 / 单值大数字 / 表格 */
  view?: 'timeseries' | 'stat' | 'table';
  legendPlacement?: 'bottom' | 'right';
  showLegendStats?: boolean;
  /** 自定义图例名模板（{{metric}} / {{name}} / {{labels}} / {{<label key>}}） */
  legendTemplate?: string;
  /** 面板独立的 Builder 高级条件，缺省沿用整页时间窗与无填充口径 */
  groupBy?: string;
  step?: string;
  fill?: string;
}

export interface MetricPanelState {
  series: ChartSeries[];
  loading: boolean;
  error: string;
}

export const METRIC_PANELS_STORAGE_KEY = 'otel_admin_metric_panels';
export const METRIC_PANELS_LAYOUT_KEY = 'otel_admin_metric_panel_columns';

/** 首次进入给一组可直接运行的面板，指标名来自后端真实候选的常见项。 */
export const DEFAULT_PANELS: MetricPanelConfig[] = [
  { id: 'panel-goroutines', title: 'Goroutines', metric: 'go_goroutines', labels: '', aggregation: 'avg', chartType: 'line', unit: 'none', threshold: '' },
  { id: 'panel-cpu', title: 'CPU', metric: 'process_cpu_seconds_total', labels: '', aggregation: 'avg', chartType: 'area', unit: 'none', threshold: '' },
  { id: 'panel-memory', title: 'Memory RSS', metric: 'otelcol_process_memory_rss', labels: '', aggregation: 'avg', chartType: 'area', unit: 'bytes', threshold: '', view: 'stat' },
];

function readPanels(): MetricPanelConfig[] {
  try {
    const raw = window.localStorage.getItem(METRIC_PANELS_STORAGE_KEY);
    if (!raw) return DEFAULT_PANELS;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PANELS;
    return parsed.filter((p): p is MetricPanelConfig =>
      typeof p === 'object' && p !== null && typeof (p as MetricPanelConfig).id === 'string'
      && typeof (p as MetricPanelConfig).metric === 'string');
  } catch {
    return DEFAULT_PANELS;
  }
}

export interface UseMetricPanelsReturn {
  panels: MetricPanelConfig[];
  states: Record<string, MetricPanelState>;
  columns: 1 | 2;
  setColumns: (n: 1 | 2) => void;
  addPanel: (metric?: string) => void;
  removePanel: (id: string) => void;
  updatePanel: (id: string, changes: Partial<MetricPanelConfig>) => void;
  resetPanels: () => void;
  refresh: () => void;
  /** 只重试一个面板，避免为一张卡的失败重取整页 */
  refreshPanel: (id: string) => void;
}

export function useMetricPanels(
  getTimeParams: () => TimeParams,
  appId: string,
  service: string,
  enabled: boolean,
  /** 时间范围值；变化即刷新所有面板，避免把每次渲染都变的时间戳放进依赖 */
  refreshKey: string,
  /** ad hoc filter 变量的 URL 编码；变化即让所有面板带上新条件 */
  filterKey = '',
): UseMetricPanelsReturn {
  const filters = useMemo(() => decodeFilters(filterKey), [filterKey]);
  const [panels, setPanels] = useState<MetricPanelConfig[]>(readPanels);
  const [columns, setColumnsState] = useState<1 | 2>(() => {
    try { return window.localStorage.getItem(METRIC_PANELS_LAYOUT_KEY) === '1' ? 1 : 2; } catch { return 2; }
  });
  const [states, setStates] = useState<Record<string, MetricPanelState>>({});
  const seq = useRef(0);
  // load 内部读最新面板（含可视化字段），但只在「查询签名」变化时重取，
  // 改标题/单位/阈值/图表类型不再触发无谓的 query_range 请求。
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const querySignature = useMemo(
    () => panels.map(p => [p.id, p.metric, p.labels, p.aggregation,
      p.groupBy ?? '', p.step ?? '', p.fill ?? ''].join(':')).join('|'),
    [panels],
  );

  const persist = useCallback((next: MetricPanelConfig[]) => {
    try { window.localStorage.setItem(METRIC_PANELS_STORAGE_KEY, JSON.stringify(next)); } catch { /* 退化为内存态 */ }
  }, []);

  const addPanel = useCallback((metric = '') => {
    setPanels(prev => {
      const next = [...prev, {
        id: `panel-${Date.now()}`,
        title: `Panel ${prev.length + 1}`,
        metric,  // 默认留空引导选指标；从指标预览网格 Select 时预选该指标
        labels: '', aggregation: 'avg', chartType: 'line' as const, unit: 'none', threshold: '',
        view: 'timeseries' as const, legendPlacement: 'bottom' as const, showLegendStats: true,
      }];
      persist(next);
      return next;
    });
  }, [persist]);

  const removePanel = useCallback((id: string) => {
    setPanels(prev => {
      const next = prev.filter(p => p.id !== id);
      persist(next);
      return next;
    });
    setStates(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, [persist]);

  const updatePanel = useCallback((id: string, changes: Partial<MetricPanelConfig>) => {
    setPanels(prev => {
      const next = prev.map(p => p.id === id ? { ...p, ...changes } : p);
      persist(next);
      return next;
    });
  }, [persist]);

  const resetPanels = useCallback(() => {
    setPanels(DEFAULT_PANELS);
    persist(DEFAULT_PANELS);
  }, [persist]);

  const setColumns = useCallback((n: 1 | 2) => {
    setColumnsState(n);
    try { window.localStorage.setItem(METRIC_PANELS_LAYOUT_KEY, String(n)); } catch { /* 退化为内存态 */ }
  }, []);

  const load = useCallback(async () => {
    if (!enabled) return;
    const id = ++seq.current;
    const { start, end, step } = getTimeParams();
    const targets = panelsRef.current.filter(p => p.metric.trim());

    if (targets.length === 0) {
      setStates({});
      return;
    }
    setStates(prev => {
      const next: Record<string, MetricPanelState> = {};
      for (const p of targets) next[p.id] = { series: prev[p.id]?.series ?? [], loading: true, error: '' };
      return next;
    });
    await Promise.all(targets.map(async panel => {
      try {
        const scoped = mergeLabels(panel.labels.trim() || undefined, filters);
        const resp = await apiClient.metricQueryRange({
          metric: panel.metric.trim(),
          app_id: appId || undefined,
          service: service || undefined,
          labels: scoped.labels,
          labelNot: scoped.labelNot,
          aggregation: panel.aggregation !== 'avg' ? panel.aggregation : undefined,
          groupBy: panel.groupBy || undefined,
          fill: panel.fill && panel.fill !== 'null' ? panel.fill : undefined,
          start,
          end,
          step: panel.step || step,
        });
        if (id !== seq.current) return;
        setStates(prev => ({ ...prev, [panel.id]: { series: seriesToChartSeries(resp), loading: false, error: '' } }));
      } catch (e: unknown) {
        if (id !== seq.current) return;
        const message = (e as { message?: string }).message ?? 'Query failed';
        setStates(prev => ({ ...prev, [panel.id]: { series: [], loading: false, error: message } }));
      }
    }));
  }, [querySignature, appId, service, getTimeParams, enabled, refreshKey, filters]);

  const refresh = useCallback(() => { void load(); }, [load]);

  const refreshPanel = useCallback((id: string) => {
    const panel = panelsRef.current.find(p => p.id === id);
    if (!panel || !panel.metric.trim()) return;
    const seqId = ++seq.current;
    const { start, end, step } = getTimeParams();
    const scoped = mergeLabels(panel.labels.trim() || undefined, filters);
    setStates(prev => ({ ...prev, [id]: { series: prev[id]?.series ?? [], loading: true, error: '' } }));
    void (async () => {
      try {
        const resp = await apiClient.metricQueryRange({
          metric: panel.metric.trim(), app_id: appId || undefined, service: service || undefined,
          labels: scoped.labels, labelNot: scoped.labelNot,
          aggregation: panel.aggregation !== 'avg' ? panel.aggregation : undefined,
          groupBy: panel.groupBy || undefined,
          fill: panel.fill && panel.fill !== 'null' ? panel.fill : undefined,
          start, end, step: panel.step || step,
        });
        if (seqId !== seq.current) return;
        setStates(prev => ({ ...prev, [id]: { series: seriesToChartSeries(resp), loading: false, error: '' } }));
      } catch (e: unknown) {
        if (seqId !== seq.current) return;
        const message = (e as { message?: string }).message ?? 'Query failed';
        setStates(prev => ({ ...prev, [id]: { series: [], loading: false, error: message } }));
      }
    })();
  }, [getTimeParams, appId, service, filters]);

  useEffect(() => {
    void load();
    return () => { seq.current += 1; };
  }, [load]);

  // 其它标签页改了面板/列数时同步过来，避免两个标签各自持有旧配置、后写覆盖先写。
  // storage 事件不会由当前标签自己的写入触发，不会形成循环。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === METRIC_PANELS_STORAGE_KEY || e.key === null) setPanels(readPanels());
      if (e.key === METRIC_PANELS_LAYOUT_KEY || e.key === null) {
        try { setColumnsState(window.localStorage.getItem(METRIC_PANELS_LAYOUT_KEY) === '1' ? 1 : 2); }
        catch { /* 退化为内存态 */ }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return {
    panels, states, columns, setColumns, addPanel, removePanel, updatePanel,
    resetPanels, refresh, refreshPanel,
  };
}

export default useMetricPanels;
