/**
 * useMetricQuery — Metric 查询面板状态管理 hook
 *
 * 职责：
 * - 管理 metric name / service filter / aggregation / groupBy / fill 状态
 * - 管理查询 loading / error / result 状态
 * - 封装 API 调用和数据转换
 */

import { useState, useCallback } from 'react';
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
  executeQuery: (overrides?: QueryOverrides) => Promise<void>;
  /** 从左栏 facet 选中指标：写入输入框并用该名称立即查询，避免 setState 时序竞态 */
  selectMetric: (name: string) => Promise<void>;
  /** 切换 Applications 时清掉本页查询条件与结果 */
  reset: () => void;
}

export function useMetricQuery(getTimeParams: () => TimeParams, appId = '', filterKey = ''): UseMetricQueryReturn {
  const [metricInput, setMetricInput] = useState('');
  const [serviceFilter, setServiceFilter] = useState('');
  const [labels, setLabels] = useState('');
  const [step, setStep] = useState('');
  const [aggregation, setAggregation] = useState('avg');
  const [groupBy, setGroupBy] = useState('');
  const [fill, setFill] = useState('null');
  const [chartSeries, setChartSeries] = useState<ChartSeries[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = useCallback(async (metric: string, overrides?: QueryOverrides) => {
    const effMetric = overrides?.metric ?? metric;
    const effLabels = overrides?.labels ?? labels;
    const scoped = mergeLabels(effLabels.trim() || undefined, decodeFilters(filterKey));
    const effAgg = overrides?.aggregation ?? aggregation;
    const effStep = overrides?.step ?? step;
    const effService = overrides?.service ?? serviceFilter;
    if (!effMetric.trim()) {
      setError('Please enter a metric name');
      return;
    }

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
        groupBy: groupBy || undefined,
        fill: fill !== 'null' ? fill : undefined,
      });

      const series = seriesToChartSeries(resp);
      setChartSeries(series);

      // 空结果由结果区图表自带的 No data 空态表达，不再叠加一条红色错误提示。
    } catch (err: unknown) {
      const apiErr = err as { message?: string };
      setError(apiErr.message ?? 'Query failed');
      setChartSeries([]);
    } finally {
      setLoading(false);
    }
  }, [serviceFilter, labels, step, aggregation, groupBy, fill, getTimeParams, appId, filterKey]);

  const executeQuery = useCallback((overrides?: QueryOverrides) => run(metricInput.trim(), overrides), [run, metricInput]);
  const selectMetric = useCallback((name: string) => {
    setMetricInput(name);
    return run(name);
  }, [run]);
  const reset = useCallback(() => {
    setMetricInput('');
    setServiceFilter('');
    setLabels('');
    setChartSeries([]);
    setError('');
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
    executeQuery,
    selectMetric,
    reset,
  };
}

export default useMetricQuery;
