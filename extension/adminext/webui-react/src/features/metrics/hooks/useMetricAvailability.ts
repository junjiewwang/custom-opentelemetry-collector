/**
 * useMetricAvailability — Metric 后端可用性检测 hook
 *
 * 职责：
 * - 检测 metric storage backend 是否可用
 * - 加载 metric names 列表（autocomplete）
 * - 返回 null/true/false 三态，并暴露失败原因与重试入口
 *
 * 重试与竞态：attempt 递增触发重查，序号保证只有最后一次检测结果能写入 state。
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
  error: ApiError | null;
  retry: () => void;
}

export function useMetricAvailability(): UseMetricAvailabilityReturn {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [metricNames, setMetricNames] = useState<string[]>([]);
  const [labelNames, setLabelNames] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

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
    if (available) {
      loadMetricNames();
      loadLabelNames();
    }
  }, [available]);

  const loadMetricNames = async () => {
    try {
      const resp = await apiClient.getMetricNames();
      setMetricNames(resp.data ?? []);
    } catch {
      setMetricNames([]);
    }
  };

  const loadLabelNames = async () => {
    try {
      const resp = await apiClient.getMetricLabels();
      setLabelNames(resp.data ?? []);
    } catch {
      setLabelNames([]);
    }
  };

  const retry = useCallback(() => {
    setAvailable(null);
    setError(null);
    setMetricNames([]);
    setLabelNames([]);
    setAttempt(a => a + 1);
  }, []);

  return { available, metricNames, labelNames, error, retry };
}

export default useMetricAvailability;
