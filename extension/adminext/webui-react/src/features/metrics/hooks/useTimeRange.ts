/**
 * useTimeRange — 时间范围管理 hook
 *
 * 职责：
 * - 管理当前选中的时间范围预设值
 * - 提供当前时间范围的 start/end/step 参数（供 API 调用）
 * - 解耦时间计算逻辑和视图
 */

import { useState, useCallback, useMemo } from 'react';
import { calculateStep, TIME_RANGE_PRESETS, parseCustomRange } from '@/utils/metric';

export interface TimeParams {
  start: number;   // Unix ms
  end: number;     // Unix ms
  step: string;    // e.g. "15s"
  seconds: number; // total range in seconds
}

export interface UseTimeRangeReturn {
  timeRange: string;
  setTimeRange: (value: string) => void;
  getParams: () => TimeParams;
  /** Current time params for reactive use (derived from timeRange) */
  params: TimeParams;
}

export function useTimeRange(initialValue = '1h'): UseTimeRangeReturn {
  const [timeRange, setTimeRange] = useState(initialValue);

  const getParams = useCallback((): TimeParams => {
    // 自定义范围编码了绝对起止时间，不能再退化为「最近 1 小时」。
    const custom = parseCustomRange(timeRange);
    if (custom) {
      const seconds = Math.round((custom.end - custom.start) / 1000);
      return { start: custom.start, end: custom.end, step: calculateStep(seconds), seconds };
    }
    const preset = TIME_RANGE_PRESETS.find(p => p.value === timeRange);
    const seconds = preset?.seconds ?? 3600;
    const step = calculateStep(seconds);
    // 相对范围的 end 对齐到采样步长：同一时刻各视图/各面板拿到同一个窗口，
    // 统计值可复现；跨过一个 step 才自然前移，保证数据仍然新鲜。
    const stepMs = (Number.parseInt(step, 10) || 1) * 1000;
    const end = Math.floor(Date.now() / stepMs) * stepMs;
    const start = end - seconds * 1000;
    return { start, end, step, seconds };
  }, [timeRange]);

  // Derived reactive params (recomputed when timeRange changes)
  const params = useMemo(() => getParams(), [getParams]);

  return { timeRange, setTimeRange, getParams, params };
}

export default useTimeRange;
