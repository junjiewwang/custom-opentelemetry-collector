/**
 * useMetricAvailability — Metric 后端可用性检测 hook
 *
 * 职责：
 * - 检测 metric storage backend 是否可用
 * - 按 Application + 时间范围加载 metric names 列表（FROM autocomplete）
 * - 返回 null/true/false 三态，并暴露失败原因与重试入口
 *
 * 重试与竞态：attempt 递增触发重查，序号保证只有最后一次检测结果能写入 state；
 * 名单请求另用 namesSeq，切 App / 切时间范围时旧响应不能覆盖新名单。
 * 列表加载失败仍降为空数组（可选能力），不影响「后端可用」的判定。
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/api/client';
import { normalizeError } from '@/hooks/useAsync';
import type { ApiError } from '@/types/api';

export interface UseMetricAvailabilityReturn {
  available: boolean | null; // null=checking, true=available, false=unavailable
  metricNames: string[];
  labelNames: string[];      // available label keys for GROUP BY dropdown
  /** 当前 FROM 名单所属 app_id；切 App 期间可据此避免展示上一个 App 的名单 */
  metricNamesAppId: string;
  namesLoading: boolean;
  error: ApiError | null;
  retry: () => void;
}

export function useMetricAvailability(
  appId = '',
  timeParams?: { start: number; end: number },
): UseMetricAvailabilityReturn {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [metricNames, setMetricNames] = useState<string[]>([]);
  const [metricNamesAppId, setMetricNamesAppId] = useState('');
  const [namesLoading, setNamesLoading] = useState(false);
  const [labelNames, setLabelNames] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const namesSeq = useRef(0);
  const start = timeParams?.start;
  const end = timeParams?.end;

  useEffect(() => {
    const id = ++seq.current;
    void apiClient.getMetricLabels()
      .then(() => {
        if (id !== seq.current) return;
        setAvailable(true);
        setError(null);
      })
      .catch((e: unknown) => {
        if (id !== seq.current) return;
        setAvailable(false);
        setError(normalizeError(e));
      });
    return () => { seq.current += 1; };
  }, [attempt]);

  useEffect(() => {
    // 传了 timeParams 表示按 App 隔离：应用还没解析出来时不发全局名单请求，
    // 避免切 App 或首屏短暂把全站指标塞进 FROM。
    if (!available || (timeParams !== undefined && !appId)) return;
    const id = ++namesSeq.current;
    setNamesLoading(true);
    // app_id 交给 names 端点做候选隔离；时间范围与页面一致，避免名单和图表对不上。
    void apiClient.getMetricNames(start, end, appId || undefined)
      .then(resp => {
        if (id !== namesSeq.current) return;
        setMetricNames(resp.data ?? []);
        setMetricNamesAppId(appId);
        setNamesLoading(false);
      })
      .catch(() => {
        if (id !== namesSeq.current) return;
        setMetricNames([]);
        setMetricNamesAppId(appId);
        setNamesLoading(false);
      });
    return () => { namesSeq.current += 1; };
  }, [available, appId, start, end, attempt]);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    void apiClient.getMetricLabels()
      .then(resp => { if (!cancelled) setLabelNames(resp.data ?? []); })
      .catch(() => { if (!cancelled) setLabelNames([]); });
    return () => { cancelled = true; };
  }, [available, attempt]);

  const retry = useCallback(() => {
    setAvailable(null);
    setError(null);
    setMetricNames([]);
    setMetricNamesAppId('');
    setNamesLoading(false);
    setLabelNames([]);
    setAttempt(a => a + 1);
  }, []);

  return { available, metricNames, labelNames, metricNamesAppId, namesLoading, error, retry };
}

export default useMetricAvailability;
