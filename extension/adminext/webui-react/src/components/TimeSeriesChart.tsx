/**
 * TimeSeriesChart 组件 - Grafana-style ECharts 时间序列图
 *
 * 基于 echarts-for-react 封装，参考 Grafana Time Series Panel 设计：
 * - DataZoom 框选缩放 + 底部滑块
 * - Cross-hair tooltip（按值降序排列）
 * - Legend 统计表（min/max/avg/last）
 * - 阈值线（SLO / alert level）
 * - 渐变面积图（可选）
 * - 自适应 Y 轴格式化（按 unit 类型）
 * - 响应式尺寸
 * - 图表点击回调（跨信号联动）
 */

import { useMemo, useCallback } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import {
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
  MarkLineComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import EmptyState from '@/components/EmptyState';
import { useThemeContext } from '@/hooks/useTheme';
import type { ChartSeries } from '@/types/metric';
import { formatYAxisValue } from '@/utils/metric';
import {
  buildTimeSeriesOption, computeSeriesStats, LEGEND_MAX_SERIES,
  GRAFANA_COLORS as GRAFANA_STATS_COLORS,
} from '@/components/charts/chartTheme';

// 注册 ECharts 组件（Tree-shaking 按需加载）
echarts.use([
  LineChart,
  BarChart,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
  MarkLineComponent,
  CanvasRenderer,
]);

interface TimeSeriesChartProps {
  series: ChartSeries[];
  chartType?: 'line' | 'area' | 'points' | 'stacked-area' | 'bar' | 'stacked-bar';
  unit?: string;
  /** 数字按 px；字符串交给 CSS（矮视口用 clamp 收短，结果区不必整页滚动才看全）。 */
  height?: number | string;
  loading?: boolean;
  showDataZoom?: boolean;
  legendPlacement?: 'bottom' | 'right';
  /** Show min/max/avg/last in legend (default false) */
  showLegendStats?: boolean;
  /** Horizontal threshold line (SLO / alert) */
  threshold?: { value: number; label: string; color?: string };
  /** Callback when user clicks a data point on the chart */
  onChartClick?: (params: { seriesName: string; time: number; value: number }) => void;
  /** 紧凑小卡：稀疏 X 轴刻度并抑制重叠标签 */
  compactAxis?: boolean;
}

export default function TimeSeriesChart({
  series,
  chartType = 'line',
  unit,
  height = 280,
  loading = false,
  showDataZoom = true,
  legendPlacement = 'bottom',
  showLegendStats = false,
  threshold,
  onChartClick,
  compactAxis = false,
}: TimeSeriesChartProps) {
  const { theme } = useThemeContext();
  const dark = theme === 'dark';
  const yAxisFormatter = useMemo(
    () => (value: number) => formatYAxisValue(value, unit),
    [unit],
  );

  const option = useMemo(() => {
    if (series.length === 0) return {};
    return buildTimeSeriesOption({
      series,
      chartType,
      yAxisFormatter,
      showDataZoom,
      legendPlacement,
      showLegendStats,
      threshold,
      dark,
      compactAxis,
    });
  }, [series, chartType, yAxisFormatter, showDataZoom, legendPlacement, showLegendStats, threshold, dark, compactAxis]);

  // Stats for potential external use (e.g. PanelCard footer)
  const stats = useMemo(
    () => (showLegendStats ? computeSeriesStats(series) : undefined),
    [series, yAxisFormatter, showLegendStats],
  );

  // ECharts click event handler
  const handleChartClick = useCallback(
    (params: unknown) => {
      if (!onChartClick) return;
      const p = params as { seriesName?: string; value?: [number, number] };
      if (p.seriesName && p.value?.[0]) {
        onChartClick({ seriesName: p.seriesName, time: p.value[0], value: p.value[1] });
      }
    },
    [onChartClick],
  );

  const onEvents = onChartClick ? { click: handleChartClick } : undefined;

  // -- Loading State ----------------------------------------------------
  if (loading) {
    return (
      <div style={{ height }} className="bg-canvas rounded-lg" role="status" aria-live="polite"
        data-slot="chart-loading">
        <EmptyState
          icon="fas fa-spinner fa-spin"
          iconColor="text-primary-600 dark:text-primary-200"
          iconBg="bg-primary-50 dark:bg-primary-900/30"
          title="Loading..."
          size="sm"
        />
      </div>
    );
  }

  // -- Empty State ------------------------------------------------------
  if (series.length === 0) {
    return (
      <div style={{ height }} className="bg-canvas rounded-lg" role="status" data-slot="chart-empty">
        <EmptyState icon="fas fa-chart-line" title="No data" size="sm" />
      </div>
    );
  }

  // -- Chart Render -----------------------------------------------------
  return (
    <div>
      <div role="img" aria-label="时间序列图" data-slot="chart-canvas"
        data-legend={showLegendStats && legendPlacement === 'right'
          ? (series.length > LEGEND_MAX_SERIES ? 'hidden' : 'scroll') : undefined}>
        <ReactEChartsCore
          echarts={echarts}
          option={option}
          style={{ height, width: '100%' }}
          notMerge={true}
          lazyUpdate={true}
          onEvents={onEvents}
        />
      </div>
      {/* Legend Stats Footer (below chart, Grafana-style) */}
      {stats && stats.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted"
          role="group" aria-label="序列统计" data-slot="chart-legend-stats">
          {stats.slice(0, 8).map((s, i) => (
            <div key={s.name} className="flex min-w-0 flex-wrap items-center gap-2" title={s.name}>
              <span
                aria-hidden="true"
                className="inline-block w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{
                  backgroundColor: GRAFANA_STATS_COLORS[i % GRAFANA_STATS_COLORS.length],
                }}
              />
              <span className="min-w-0 truncate max-w-[220px] text-ink-soft">{s.name}</span>
              <span className="flex flex-wrap gap-x-2 gap-y-1 tabular-nums text-ink-muted">
                <span>min:{yAxisFormatter(s.min)}</span>
                <span>max:{yAxisFormatter(s.max)}</span>
                <span>avg:{yAxisFormatter(s.avg)}</span>
                <span>last:{yAxisFormatter(s.last)}</span>
              </span>
            </div>
          ))}
          {stats.length > 8 && (
            <span className="text-[11px] text-ink-muted" data-slot="chart-legend-stats-summary">
              仅显示前 8 条，还有 {stats.length - 8} 条序列…（可在查询选项切到 Table 查看全部统计）
            </span>
          )}
        </div>
      )}
    </div>
  );
}
