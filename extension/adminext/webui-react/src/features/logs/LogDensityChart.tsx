/**
 * LogDensityChart — 按当前结果集采样聚合的时间密度图
 *
 * 后端 /logs/stats 不返回 timeHistogram，因此用本页取回的日志按时间桶聚合，
 * 并在描述里明确「按当前结果采样」，不冒充全量直方图。
 */

import ReactECharts from 'echarts-for-react';
import { useMemo } from 'react';
import { PanelCard } from '@/components/ui/panel-card';
import type { LogRecord } from '@/types/log';

const BUCKETS = 24;

export interface LogDensityChartProps {
  logs: LogRecord[];
  start: number;
  end: number;
}

export function LogDensityChart({ logs, start, end }: LogDensityChartProps) {
  const option = useMemo(() => {
    const width = Math.max(1, Math.ceil((end - start) / BUCKETS));
    const counts = new Array<number>(BUCKETS).fill(0);
    for (const log of logs) {
      const ms = Number(log.timeUnixNano) / 1_000_000;
      const idx = Math.floor((ms - start) / width);
      if (idx >= 0 && idx < BUCKETS) counts[idx] = (counts[idx] ?? 0) + 1;
    }
    const labels = counts.map((_, i) => new Date(start + i * width).toLocaleTimeString('zh-CN', { hour12: false }));
    return {
      grid: { top: 16, right: 16, bottom: 28, left: 40 },
      tooltip: { trigger: 'axis' as const },
      xAxis: { type: 'category' as const, data: labels, axisLabel: { fontSize: 10, color: '#6b7280', interval: 'auto' as const, hideOverlap: true } },
      yAxis: { type: 'value' as const, minInterval: 1, axisLabel: { fontSize: 10, color: '#6b7280' }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
      series: [{ type: 'bar', data: counts, itemStyle: { color: '#17B8BE', opacity: 0.8 }, barMaxWidth: 18 }],
    };
  }, [logs, start, end]);

  return (
    <div data-slot="log-density">
      <PanelCard title="时间密度" description={`按当前结果采样（${logs.length} 条 / ${BUCKETS} 桶）`}>
        <ReactECharts option={option} style={{ height: 160 }} opts={{ renderer: 'canvas' }} />
      </PanelCard>
    </div>
  );
}

export default LogDensityChart;
