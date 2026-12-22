/**
 * MetricSplitPane — Grafana Explore「Split the pane」的第二查询面板
 *
 * 真实 Grafana 12.2 证据（/tmp/b175-grafana-split.log、
 * grafana-shots/b175-grafana-split.png）：`Split` 的
 * `aria-label="Split the pane"` 打开后 URL 的 panes 变成两份独立
 * queries/range，左右各一套查询编辑器与结果，右栏有
 * `aria-label="Close split pane"`。这里让 B 栏拥有自己的
 * useMetricQuery 实例、Builder/Code 与可视化选项，URL 用 `q2`/`step2`/
 * `svc2`/`by2`/`fill2`/`queryMode2` 等键独立保存，A 栏原有 314 个用例
 * 依赖的 DOM 与 URL 口径完全不变。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { PanelCard } from '@/components/ui/panel-card';
import EmptyState from '@/components/EmptyState';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import MetricQueryPanel, { type ChartViz, type ExploreOptions } from './MetricQueryPanel';
import QueryResultTable from './QueryResultTable';
import BucketHeatmap from './BucketHeatmap';
import { isBucketMetric } from '../utils/heatmap';
import { buildExpr, parseExpr } from '../utils/expr';
import { useMetricQuery, type CommittedQuery } from '../hooks/useMetricQuery';
import type { TimeParams } from '../hooks/useTimeRange';
import type { UseUrlStateReturn } from '@/hooks/useUrlState';
interface AppScope { appId: string; appName: string; namesAppId: string; loading: boolean;
  labelsAppId?: string; labelsLoading?: boolean; labelCount?: number }

export const SPLIT_REFRESH_EVENT = 'metric-split:refresh';
const QUERY_CHART_HEIGHT = 'clamp(240px, 38vh, 360px)';
const VIZ_OPTIONS: { value: ChartViz; label: string }[] = [
  { value: 'line', label: 'Lines' }, { value: 'area', label: 'Area' },
  { value: 'points', label: 'Points' }, { value: 'stacked-area', label: 'Stacked area' },
  { value: 'bar', label: 'Bars' }, { value: 'stacked-bar', label: 'Stacked bars' },
];

export interface MetricSplitPaneProps {
  url: UseUrlStateReturn;
  getTimeParams: () => TimeParams;
  appId: string;
  filterKey: string;
  refreshKey: string;
  enabled: boolean;
  metricNames: string[];
  labelNames: string[];
  appScope: AppScope;
  dark: boolean;
  onClose: () => void;
}

export default function MetricSplitPane({ url, getTimeParams, appId, filterKey, refreshKey,
  enabled, metricNames, labelNames, appScope, dark, onClose }: MetricSplitPaneProps) {
  const { searchParams, patch } = url;
  const parsed = parseExpr(searchParams.get('q2') ?? '');
  const initialMetric = 'metric' in parsed ? parsed.metric : '';
  const initialLabels = 'metric' in parsed ? parsed.labels : '';
  const initialAggregation = 'metric' in parsed ? parsed.aggregation : 'avg';
  const initialStep = (['15s', '1m', '5m'] as const).includes(searchParams.get('step2') as '15s')
    ? searchParams.get('step2') ?? '' : '';
  const initialScope = useMemo(() => ({
    service: (searchParams.get('svc2') ?? '').trim().slice(0, 128),
    groupBy: (searchParams.get('by2') ?? '').split(',').map(s => s.trim()).join(','),
    fill: (['none', '0', 'previous', 'linear'] as const).includes(searchParams.get('fill2') as 'none')
      ? searchParams.get('fill2') ?? 'null' : 'null',
  }), [searchParams]);
  const [mode, setMode] = useState<'builder' | 'code'>(searchParams.get('queryMode2') === 'code' ? 'code' : 'builder');
  const [expr, setExpr] = useState(mode === 'code' ? searchParams.get('q2') ?? '' : '');
  const [legend, setLegend] = useState<'verbose' | 'hidden'>(searchParams.get('legend2') === 'hidden' ? 'hidden' : 'verbose');
  const [format, setFormat] = useState<'timeseries' | 'table'>(searchParams.get('format2') === 'table' ? 'table' : 'timeseries');
  const [viz, setViz] = useState<ChartViz>(() => {
    const v = searchParams.get('viz2');
    return (['line', 'area', 'points', 'stacked-area', 'bar', 'stacked-bar'] as const).includes(v as ChartViz)
      ? v as ChartViz : 'line';
  });
  const setModeAndUrl = useCallback((v: 'builder' | 'code') => {
    setMode(v); patch({ queryMode2: v === 'code' ? v : null });
  }, [patch]);
  const setFormatAndUrl = useCallback((v: 'timeseries' | 'table') => {
    setFormat(v); patch({ format2: v === 'timeseries' ? null : v });
  }, [patch]);
  const setVizAndUrl = useCallback((v: ChartViz) => {
    setViz(v); patch({ viz2: v === 'line' ? null : v });
  }, [patch]);
  const setLegendAndUrl = useCallback((v: 'verbose' | 'hidden') => {
    setLegend(v); patch({ legend2: v === 'verbose' ? null : v });
  }, [patch]);

  /** B 栏提交只写 B 栏 URL 键，不碰 A 栏 q/step/svc/by/fill。 */
  const commit = useCallback((q: CommittedQuery) => {
    const mode2 = q.raw ? 'code' : 'builder';
    const q2 = mode2 === 'code' ? q.raw! : buildExpr(q.metric, q.labels ?? '', q.aggregation ?? 'avg');
    patch({
      q2: q2 || null, step2: q.step || null, svc2: q.service || null,
      by2: q.groupBy || null, fill2: q.fill && q.fill !== 'null' ? q.fill : null,
      queryMode2: mode2 === 'code' ? mode2 : null,
    });
  }, [patch]);
  const query = useMetricQuery(getTimeParams, appId, filterKey, refreshKey, enabled,
    initialMetric, commit, initialLabels, initialAggregation, initialStep, initialScope);

  /** 页头 Refresh 是导航级动作：A 栏之外也让 B 栏跟着重取。 */
  useEffect(() => {
    const onRefresh = () => { void query.executeQuery(); };
    window.addEventListener(SPLIT_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(SPLIT_REFRESH_EVENT, onRefresh);
  }, [query]);

  const explore: ExploreOptions = {
    mode, setMode: setModeAndUrl, expr, setExpr, legend, setLegend: setLegendAndUrl,
    format, setFormat: setFormatAndUrl, viz, setViz: setVizAndUrl,
  };
  const isBucket = isBucketMetric(query.metricInput);
  return (
    <section className="min-w-0" data-slot="metric-split-pane" data-pane="b"
      aria-label="Split query pane B">
      <div className="mb-3 flex items-center justify-between gap-2" data-slot="metric-split-pane-header">
        <span className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] font-medium text-ink-soft"
          data-slot="metric-split-pane-label">B · 独立查询</span>
        <button type="button" data-slot="metric-split-close" aria-label="Close split pane"
          onClick={onClose}
          className="inline-flex min-h-[28px] items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink-soft hover:bg-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
          <i aria-hidden="true" className="fas fa-times text-[11px]" />Close
        </button>
      </div>
      <div className="mb-6 [@media(max-height:940px)]:mb-4" data-slot="metric-split-query-bar">
        <MetricQueryPanel query={query} metricNames={metricNames} labelNames={labelNames}
          explore={explore} appScope={appScope} />
      </div>
      <div className="min-w-0" data-slot="metric-split-result">
        {query.chartSeries.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 [@media(max-height:940px)]:mb-3"
            data-slot="metric-split-result-toolbar">
            <span className="text-sm font-medium text-ink-soft" role="status" aria-live="polite" aria-atomic="true">
              {query.loading ? '正在更新…' : `Found ${query.chartSeries.length} series`}
            </span>
          </div>
        )}
        <PanelCard title="Query Result · B"
          description={query.loading ? '正在按当前条件取数…'
            : isBucket && format !== 'table' ? '直方图桶 × 时间热力图，颜色表示每秒速率'
              : '所选时间范围内的指标序列'}
          className="mb-0" busy={query.loading}
          actions={query.chartSeries.length > 0 && (
            <div className="flex max-w-full flex-wrap items-center justify-end gap-2" role="group" aria-label="结果展示 B"
              data-slot="metric-split-viz-switch"
              data-view={isBucket && format !== 'table' ? 'heatmap' : format === 'table' ? 'table' : 'lines'}>
              <span className="text-xs text-ink-muted">{query.chartSeries.length} series</span>
              {format !== 'table' && (isBucket
                ? <span className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-primary-700 dark:text-primary-200"
                    role="status" data-slot="metric-split-view-kind">直方图热力图</span>
                : <div className="flex max-w-full flex-wrap items-center rounded-lg border border-line bg-canvas p-0.5"
                  role="group" aria-label="图表类型 B">
                  {VIZ_OPTIONS.map(opt => (
                    <button key={opt.value} type="button" data-viz={opt.value} aria-pressed={viz === opt.value}
                      onClick={() => setVizAndUrl(opt.value)}
                      className={`rounded-md px-2 py-1 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${viz === opt.value ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}>
                      {opt.label}
                    </button>
                  ))}
                </div>)}
            </div>
          )}>
          {query.error ? (
            <div style={{ height: QUERY_CHART_HEIGHT }} className="flex items-center justify-center"
              role="alert" data-slot="metric-split-error" title={query.requestId ? `请求 ID: ${query.requestId}` : undefined}>
              <EmptyState icon="fas fa-exclamation-circle" iconColor="text-danger-600" iconBg="bg-danger-50"
                title="查询失败" description={query.error} size="sm"
                action={<button type="button" data-slot="metric-split-retry"
                  onClick={() => void query.executeQuery()}
                  className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2">
                  重试查询
                </button>} />
            </div>
          ) : format === 'table'
            ? <QueryResultTable series={query.chartSeries} loading={query.loading} />
            : isBucket
              /* 与 A 栏 / Browser / Breakdown 共用同一热力图语义 */
              ? <BucketHeatmap metric={query.metricInput} series={query.chartSeries}
                  step={query.step || getTimeParams().step} dark={dark} />
              : <TimeSeriesChart series={query.chartSeries} chartType={viz} loading={query.loading}
                  height={QUERY_CHART_HEIGHT} showLegendStats={legend === 'verbose'} legendPlacement="right" />}
        </PanelCard>
      </div>
    </section>
  );
}
