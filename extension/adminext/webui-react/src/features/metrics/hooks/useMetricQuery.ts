/**
 * useMetricQuery — Metric 查询面板状态管理 hook
 *
 * 职责：
 * - 管理 metric name / service filter / aggregation / groupBy / fill 状态
 * - 管理查询 loading / error / result 状态
 * - 封装 API 调用和数据转换
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { seriesToChartSeries } from '@/utils/metric';
import type { ChartSeries } from '@/types/metric';
import type { TimeParams } from './useTimeRange';
import { decodeFilters, mergeLabels } from '../utils/filters';

export interface QueryOverrides {
  metric?: string;
  labels?: string;
  aggregation?: string;
  step?: string;
  service?: string;
  /** Code 模式的原始表达式，仅用于写回 URL，不进 API 参数 */
  raw?: string;
  /** 从 URL 恢复后自动重查：条件已在 URL 上，不要再写回覆盖它 */
  silent?: boolean;
  /** 从 Query history 重跑：一次带齐全部口径，避免 setState 与请求竞态 */
  groupBy?: string;
  fill?: string;
}

/** 一次显式提交的完整查询口径，供页面写回 URL 做深链/刷新还原。 */
export interface CommittedQuery {
  metric: string;
  raw?: string;
  labels?: string;
  aggregation?: string;
  step?: string;
  service?: string;
  groupBy?: string;
  fill?: string;
}

/** 深链/刷新时从 URL 还原的 Builder 高级条件。 */
export interface InitialQueryScope {
  service?: string;
  groupBy?: string;
  fill?: string;
}

export interface UseMetricQueryReturn {
  metricInput: string;
  setMetricInput: (v: string) => void;
  serviceFilter: string;
  setServiceFilter: (v: string) => void;
  labels: string;
  setLabels: (v: string) => void;
  step: string;
  setStep: (v: string) => void;
  aggregation: string;
  setAggregation: (v: string) => void;
  groupBy: string;
  setGroupBy: (v: string) => void;
  fill: string;
  setFill: (v: string) => void;
  chartSeries: ChartSeries[];
  loading: boolean;
  error: string;
  /** 后端错误信封里的 request_id，便于用户报错时提供排查线索 */
  requestId: string;
  executeQuery: (overrides?: QueryOverrides) => Promise<void>;
  /** 从左栏 facet 选中指标：写入输入框并用该名称立即查询，避免 setState 时序竞态 */
  selectMetric: (name: string) => Promise<void>;
  /** 从 Query history 重跑一条完整口径（同时写回编辑器与 URL） */
  applyQuery: (query: CommittedQuery) => Promise<void>;
  /** 切换 Applications 时清掉本页查询条件与结果 */
  reset: () => void;
}

/**
 * @param refreshKey 整页条件签名（时间范围）；变化时结果跟着条件重取
 * @param enabled 仅在当前视图展示结果时自动重取，避免后台视图发请求
 */
export function useMetricQuery(
  getTimeParams: () => TimeParams,
  appId = '',
  filterKey = '',
  refreshKey = '',
  enabled = true,
  /** 深链/刷新时从 URL 恢复的当前指标 */
  initialMetric = '',
  /** 提交查询时把当前口径写回 URL（Code 模式可带原始表达式） */
  onCommit?: (query: CommittedQuery) => void,
  initialLabels = '',
  initialAggregation = 'avg',
  /** 深链/刷新时从 URL 恢复的 Step 选项 */
  initialStep = '',
  /** 深链/刷新时从 URL 恢复的 Service / GroupBy / Fill */
  initialScope: InitialQueryScope = {},
): UseMetricQueryReturn {
  const [metricInput, setMetricInput] = useState(initialMetric);
  const [serviceFilter, setServiceFilter] = useState(initialScope.service ?? '');
  const [labels, setLabels] = useState(initialLabels);
  const [step, setStep] = useState(initialStep);
  const [aggregation, setAggregation] = useState(initialAggregation);
  const [groupBy, setGroupBy] = useState(initialScope.groupBy ?? '');
  const [fill, setFill] = useState(initialScope.fill ?? 'null');
  const [chartSeries, setChartSeries] = useState<ChartSeries[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [requestId, setRequestId] = useState('');
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const metricInputRef = useRef(metricInput);
  metricInputRef.current = metricInput;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; seqRef.current += 1; };
  }, []);

  const run = useCallback(async (metric: string, overrides?: QueryOverrides) => {
    const effMetric = overrides?.metric ?? metric;
    const effLabels = overrides?.labels ?? labels;
    const scoped = mergeLabels(effLabels.trim() || undefined, decodeFilters(filterKey));
    const effAgg = overrides?.aggregation ?? aggregation;
    const effStep = overrides?.step ?? step;
    const effService = overrides?.service ?? serviceFilter;
    const effGroupBy = overrides?.groupBy ?? groupBy;
    const effFill = overrides?.fill ?? fill;
    if (!effMetric.trim()) {
      setError('Please enter a metric name');
      return;
    }

    const seq = ++seqRef.current;
    setLoading(true);
    setError('');

    try {
      const { start, end, step: defaultStep } = getTimeParams();
      const resp = await apiClient.metricQueryRange({
        metric: effMetric.trim(),
        app_id: appId || undefined,
        service: effService || undefined,
        labels: scoped.labels,
        labelNot: scoped.labelNot,
        start,
        end,
        step: effStep || defaultStep,
        aggregation: effAgg !== 'avg' ? effAgg : undefined,
        groupBy: effGroupBy || undefined,
        fill: effFill !== 'null' ? effFill : undefined,
      });

      const series = seriesToChartSeries(resp);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setChartSeries(series);
      setRequestId('');

      // 空结果由结果区图表自带的 No data 空态表达，不再叠加一条红色错误提示。
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      const apiErr = err as { status?: number; message?: string; requestId?: string };
      // status 存在说明是后端错误信封（含超时），沿用可读的 message；
      // 否则是客户端解析/类型异常，不把 JS 异常细节推给用户。
      const serverError = typeof apiErr?.status === 'number';
      setError(serverError ? (apiErr.message ?? 'Query failed') : '查询结果无法解析，请重试');
      setRequestId(serverError ? (apiErr.requestId ?? '') : '');
      setChartSeries([]);
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }, [serviceFilter, labels, step, aggregation, groupBy, fill, getTimeParams, appId, filterKey]);

  const runRef = useRef(run);
  runRef.current = run;

  // 整页条件（时间范围 / ad hoc filters / App / 回到当前视图）变化时让结果跟上条件，
  // 否则 URL 与顶部控件已变、图上还是旧数据。只依赖条件本身：编辑 Builder 表单
  // （SELECT / Step / GroupBy 等）仍按 Run Query 的显式语义执行，不会边填边发请求。
  useEffect(() => {
    if (!enabled) return;
    const metric = metricInputRef.current.trim();
    if (metric) void runRef.current(metric);
  }, [enabled, appId, filterKey, refreshKey]);

  /** 当前口径供提交时写回 URL；overrides 优先，避免 setState 时序竞态。 */
  const committed = useCallback((metric: string, overrides?: QueryOverrides): CommittedQuery => ({
    metric,
    raw: overrides?.raw,
    labels: overrides?.labels ?? labels,
    aggregation: overrides?.aggregation ?? aggregation,
    step: overrides?.step ?? step,
    service: overrides?.service ?? serviceFilter,
    groupBy: overrides?.groupBy ?? groupBy,
    fill: overrides?.fill ?? fill,
  }), [labels, aggregation, step, serviceFilter, groupBy, fill]);

  const executeQuery = useCallback((overrides?: QueryOverrides) => {
    if (!overrides?.silent) onCommit?.(committed(overrides?.metric ?? metricInput.trim(), overrides));
    return run(metricInput.trim(), overrides);
  }, [run, metricInput, onCommit, committed]);
  const selectMetric = useCallback((name: string) => {
    setMetricInput(name);
    // 首屏 / 切 App 自动选默认指标不是用户显式提交：不写 URL、不进 Query history。
    return run(name);
  }, [run]);
  /** 历史重跑：先同步编辑器状态，再用同一份显式 overrides 发请求，
   *  这样 groupBy / fill 不会因为 setState 尚未落地而用旧值。 */
  const applyQuery = useCallback((query: CommittedQuery) => {
    const metric = query.metric.trim();
    if (!metric) return Promise.resolve();
    const next: QueryOverrides = {
      metric, labels: query.labels ?? '', aggregation: query.aggregation ?? 'avg',
      step: query.step ?? '', service: query.service ?? '',
      groupBy: query.groupBy ?? '', fill: query.fill ?? 'null', raw: query.raw,
    };
    setMetricInput(metric);
    setLabels(next.labels!);
    setAggregation(next.aggregation!);
    setStep(next.step!);
    setServiceFilter(next.service!);
    setGroupBy(next.groupBy!);
    setFill(next.fill!);
    onCommit?.({ ...query, metric });
    return run(metric, next);
  }, [run, onCommit]);
  const reset = useCallback(() => {
    seqRef.current += 1;
    setMetricInput('');
    setServiceFilter('');
    setLabels('');
    setStep('');
    setGroupBy('');
    setFill('null');
    setChartSeries([]);
    setError('');
    setRequestId('');
    setLoading(false);
  }, []);

  return {
    metricInput,
    setMetricInput,
    serviceFilter,
    setServiceFilter,
    labels,
    setLabels,
    step,
    setStep,
    aggregation,
    setAggregation,
    groupBy,
    setGroupBy,
    fill,
    setFill,
    chartSeries,
    loading,
    error,
    requestId,
    executeQuery,
    selectMetric,
    applyQuery,
    reset,
  };
}

export default useMetricQuery;
