/**
 * useObservabilityOverview — Dashboard 概览区的数据层
 *
 * 「概览指标 → 图表 → Top5」信息层次的数据层，所有数字都来自真实后端：
 * - service 列表：getTraceServices
 * - 该服务的 traces：searchTraces（转成 TraceListItem 后由 UI 聚合）
 * - 日志信号分布：getLogStats
 *
 * 与 useAsync 同样的竞态序号/卸载保护；日志统计是可选能力，失败降级为 null
 * 不让整个概览区不可用。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { traceToListItem } from '@/utils/trace';
import { normalizeError } from '@/hooks/useAsync';
import type { ApiError } from '@/types/api';
import type { TraceListItem } from '@/types/trace';
import type { LogStats } from '@/types/log';
import type { TimeParams } from '@/features/metrics/hooks/useTimeRange';

export const OVERVIEW_TRACE_LIMIT = 1000;

export interface OverviewData {
  service: string;
  /** searchTraces 的真实总量；traces 只是采样结果，用于趋势/Top5 */
  traceTotal: number;
  traces: TraceListItem[];
  logStats: LogStats | null;
}

export interface UseObservabilityOverviewReturn {
  data: OverviewData | null;
  loading: boolean;
  error: ApiError | null;
  refresh: () => void;
}

export function useObservabilityOverview(time: TimeParams, appId = '', enabled = true): UseObservabilityOverviewReturn {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!enabled) return;
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const { start, end } = time;
      const svcResp = await apiClient.getTraceServices(String(start), String(end), appId || undefined);
      // 时间窗或 App 已变时，不再发出上一轮的 trace/log 请求，避免过期窗口
      // 的请求落在后面、让最后一次可见查询看起来还是旧范围。
      if (id !== seq.current) return;
      const service = svcResp.data?.[0]?.name ?? '';
      const [tracesResp, logStats] = await Promise.all([
        service
          ? apiClient.searchTraces({ app_id: appId || undefined, service, start, end, limit: OVERVIEW_TRACE_LIMIT })
          : Promise.resolve({ traces: [], total: 0 }),
        apiClient.getLogStats({ app_id: appId || undefined, start, end, groupBy: 'severity' }).catch(() => null),
      ]);
      if (id !== seq.current) return;
      setData({
        service,
        traceTotal: tracesResp.total ?? (tracesResp.traces ?? []).length,
        traces: (tracesResp.traces ?? []).map(traceToListItem),
        logStats,
      });
    } catch (e: unknown) {
      if (id === seq.current) setError(normalizeError(e));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [time.start, time.end, appId, enabled]);

  useEffect(() => {
    void load();
    return () => { seq.current += 1; };
  }, [load]);

  const refresh = useCallback(() => { void load(); }, [load]);
  return { data, loading, error, refresh };
}

export default useObservabilityOverview;
