/**
 * MetricBreakdown — 指标 Select 后的 Grafana 式维度下钻
 *
 * 顶部一条 avg 聚合曲线；下面按每个 label 维度给出该维度「取值」的曲线与
 * 可点击取值芯片。点维度 Select 收敛到单一维度，点取值写入 ad hoc filter
 * 继续下钻。所有序列都由 useMetricBreakdown 从同一次 query_range 派生，
 * 不新增后端接口，也不改变既有 Dashboard / Query / Tempo 查询。
 */

import { useId, useEffect, useMemo, useState } from 'react';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import BucketHeatmap from './BucketHeatmap';
import MetricBucketPreview from './MetricBucketPreview';
import { useThemeContext } from '@/hooks/useTheme';
import { GRAFANA_COLORS } from '@/components/charts/chartTheme';
import { PanelCard } from '@/components/ui/panel-card';
import { useMetricBreakdown, probeMetricApps, type BreakdownDimension } from '../hooks/useMetricBreakdown';
import { decodeFilters, type AdHocFilter } from '../utils/filters';
import { isBucketMetric } from '../utils/heatmap';
import { buildPercentileSeries, percentileSummary } from '../utils/percentiles';
import { sortByOutlying } from '../utils/outlying';
import { BreakdownTabs, RelatedMetricsPanel, RelatedLogsPanel, type BreakdownTab } from './MetricRelatedPanels';
import type { TimeParams } from '../hooks/useTimeRange';
import type { ChartSeries } from '@/types/metric';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

export interface MetricBreakdownProps {
  metric: string;
  getTimeParams: () => TimeParams;
  appId: string;
  service: string;
  filterKey?: string;
  enabled: boolean;
  refreshKey?: number;
  /** 'all' 或某个 label 名 */
  groupBy: string;
  layout: 'grid' | 'rows' | 'single';
  /** 点维度取值写入的算子：'=' 包含、'!=' 排除 */
  op: '=' | '!=';
  /** 直方图顶图显式口径：heatmap 默认，percentiles 是 Grafana 单选组里的分位数折线 */
  stat: 'heatmap' | 'percentiles';
  /** query_range 的采样步长，用来把累计计数换成每秒速率 */
  step: string;
  /** 分组取值面板的搜索词与排序口径（URL 即状态） */
  search: string;
  sort: 'name' | 'name-desc' | 'outlying';
  onSearch: (value: string) => void;
  onSort: (value: 'name' | 'name-desc' | 'outlying') => void;
  onGroupBy: (value: string) => void;
  onLayout: (value: 'grid' | 'rows' | 'single') => void;
  onOp: (value: '=' | '!=') => void;
  onBack: () => void;
  onPickValue: (key: string, value: string, op: '=' | '!=') => void;
  /** 分组视图里 Add to filters：写入筛选并回到全部维度（Grafana var-groupby=$__all） */
  onAddFilter: (key: string, value: string, op: '=' | '!=') => void;
  /** 回退到第 depth 级下钻（0 = 指标本身，保留前 depth 条筛选） */
  onTruncate: (depth: number) => void;
  /** 直方图口径切换写回 URL，刷新/分享可还原 */
  onStat: (value: 'heatmap' | 'percentiles') => void;
  /** 空结果时切到拥有数据的应用 */
  apps: { id: string; name: string }[];
  onSwitchApp: (id: string) => void;
  /** Grafana 三段页签：顶图常驻，下方内容随 tab 切换，状态写回 URL */
  tab: BreakdownTab;
  onTab: (value: BreakdownTab) => void;
  metricNames: string[];
  onSelectMetric: (name: string) => void;
  onOpenLogs: () => void;
}

function DrillPath({ metric, steps, onTruncate }: {
  metric: string;
  steps: AdHocFilter[];
  onTruncate: (depth: number) => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2"
      role="group" aria-label="下钻路径" data-slot="metric-breakdown-path" data-depth={steps.length}>
      <span className="mr-1 text-xs text-ink-muted">下钻路径</span>
      <button type="button" data-slot="metric-breakdown-path-step" data-depth="0"
        aria-current={steps.length === 0 ? 'step' : undefined}
        title={`回到 ${metric} 根级`}
        onClick={() => onTruncate(0)}
        className={`rounded px-1.5 py-0.5 text-xs ${RING} ${
          steps.length === 0 ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200' : 'text-ink-soft hover:bg-line-strong'
        }`}>
        {metric}
      </button>
      {steps.map((f, i) => (
        <span key={`${f.key}${f.op}${f.value}${i}`} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="text-xs text-ink-muted">›</span>
          <button type="button" data-slot="metric-breakdown-path-step" data-depth={i + 1}
            data-op={f.op}
            aria-current={i === steps.length - 1 ? 'step' : undefined}
            title={`停在第 ${i + 1} 级：${f.key}${f.op}${f.value}`}
            onClick={() => onTruncate(i + 1)}
            className={`rounded px-1.5 py-0.5 text-xs ${RING} ${
              i === steps.length - 1
                ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                : 'text-ink-soft hover:bg-line-strong'
            }`}>
            <span className={f.op === '!='
              ? 'text-danger-700 dark:text-danger-300'
              : 'text-primary-800 dark:text-primary-200'}>{f.key}{f.op}</span>{f.value}
          </button>
          <button type="button" data-slot="metric-breakdown-path-remove" data-depth={i}
            aria-label={`撤销第 ${i + 1} 级及之后筛选 ${f.key}${f.op}${f.value}`}
            title={`撤销第 ${i + 1} 级及之后筛选`}
            onClick={() => onTruncate(i)}
            className={`rounded px-1 py-0.5 text-[11px] text-ink-muted hover:bg-line-strong hover:text-ink-soft ${RING}`}>
            <i aria-hidden="true" className="fas fa-times text-[10px]" />
          </button>
        </span>
      ))}
      <span className="ml-1 text-[11px] text-ink-muted" role="status" aria-live="polite" aria-atomic="true">
        第 {steps.length} 级
      </span>
    </div>
  );
}

function DimensionCard({ dim, layout, groupBy, steps, op, onGroupBy, onPickValue, onTruncate }: {
  dim: BreakdownDimension;
  layout: 'grid' | 'rows';
  groupBy: string;
  steps: AdHocFilter[];
  op: '=' | '!=';
  onGroupBy: (value: string) => void;
  onPickValue: (key: string, value: string, op: '=' | '!=') => void;
  onTruncate: (depth: number) => void;
}) {
  const titleId = useId();
  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-3 shadow-sm"
      role="region" aria-labelledby={titleId} data-slot="metric-breakdown-card" data-label={dim.key}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 id={titleId} className="min-w-0 truncate text-xs font-semibold text-ink-soft" title={dim.key}>
          {dim.key} ({dim.series.length})
        </h4>
        <button type="button" data-slot="metric-breakdown-select"
          aria-label={`按 ${dim.key} 分组下钻`}
          aria-pressed={groupBy === dim.key}
          onClick={() => onGroupBy(groupBy === dim.key ? 'all' : dim.key)}
          className={`flex-shrink-0 rounded border px-2 py-1 text-[11px] ${RING} ${
            groupBy === dim.key
              ? 'border-primary-200 bg-primary-50 text-primary-700 dark:border-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
              : 'border-line bg-canvas text-primary-700 hover:bg-line-strong dark:text-primary-300 dark:hover:text-primary-100'
          }`}>
          Select
        </button>
      </div>
      <TimeSeriesChart series={dim.series} height={layout === 'grid' ? 138 : 180}
        showLegendStats={false} showDataZoom={false} legendPlacement="bottom" compactAxis />
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={`${dim.key} 取值`}
        data-slot="metric-breakdown-values">
        {dim.series.map((s, i) => {
          const unspecified = s.name.startsWith('<unspecified ');
          const applied = steps.findIndex(f => f.key === dim.key && f.op === op && f.value === s.name);
          const otherOp = steps.findIndex(f => f.key === dim.key && f.op !== op && f.value === s.name);
          const dot = <span aria-hidden="true" className="inline-block h-2.5 w-2.5 flex-shrink-0 rounded-full"
            data-slot="metric-breakdown-dot" data-series-color={GRAFANA_COLORS[i % GRAFANA_COLORS.length]}
            style={{ backgroundColor: GRAFANA_COLORS[i % GRAFANA_COLORS.length] }} />;
          const body = <><span className="min-w-0 max-w-[180px] truncate">{s.name}</span>{dot}</>;
          return unspecified
            ? <span key={s.name} title={s.name} data-slot="metric-breakdown-value" data-unspecified="true"
                className="flex max-w-full items-center gap-1.5 rounded border border-line bg-canvas px-1.5 py-0.5 text-[11px] text-ink-muted">
                {body}
              </span>
            : <button key={s.name} type="button" title={`${dim.key}${op}${s.name}`}
                aria-label={applied >= 0
                  ? `撤销第 ${applied + 1} 级筛选 ${dim.key}${op}${s.name}`
                  : otherOp >= 0
                    ? `改为${op === '=' ? '包含' : '排除'} ${dim.key}${op}${s.name}`
                    : op === '=' ? `筛选 ${dim.key}=${s.name}` : `排除 ${dim.key}!=${s.name}`}
                aria-pressed={applied >= 0 || otherOp >= 0}
                data-slot="metric-breakdown-value" data-value={s.name} data-op={op}
                data-applied={applied >= 0 ? 'true' : undefined}
                data-other-op={otherOp >= 0 ? 'true' : undefined}
                onClick={() => applied >= 0 ? onTruncate(applied) : onPickValue(dim.key, s.name, op)}
                className={`flex max-w-full items-center gap-1.5 rounded border px-1.5 py-0.5 text-[11px] ${RING} ${
                  applied >= 0
                    ? 'border-primary-200 bg-primary-50 text-primary-700 hover:bg-line-strong dark:border-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                    : otherOp >= 0
                      ? 'border-primary-300 bg-canvas text-primary-800 hover:bg-line-strong dark:border-primary-500 dark:text-primary-100'
                      : 'border-line bg-canvas text-ink-soft hover:bg-line-strong'
                }`}>
                {body}
              </button>;
        })}
      </div>
    </section>
  );
}

/**
 * Grafana 的第二次下钻：By label / Select 选中一个维度后，不是把多个取值压进
 * 一张图，而是「一个取值一张图」展开 N 个面板，每个面板有 Add to filters 出路。
 * 直方图指标沿用顶图口径（heatmap 给预览热力图、percentiles 给派生分位数折线），
 * 保证同一类型指标不在下钻里混用图表语义。
 */
function GroupedValuePanels({ dim, values, series, isBucket, stat, step, layout, steps, op,
  search, sort, onSearch, onSort, onAddFilter, onTruncate, onGroupBy }: {
  dim: BreakdownDimension;
  /** 按 URL 上的搜索词与排序口径过滤后的取值序列 */
  values: ChartSeries[];
  series: ChartSeries[];
  isBucket: boolean;
  stat: 'heatmap' | 'percentiles';
  step: string;
  layout: 'grid' | 'rows';
  steps: AdHocFilter[];
  op: '=' | '!=';
  search: string;
  sort: 'name' | 'name-desc' | 'outlying';
  onSearch: (value: string) => void;
  onSort: (value: 'name' | 'name-desc' | 'outlying') => void;
  onAddFilter: (key: string, value: string, op: '=' | '!=') => void;
  onTruncate: (depth: number) => void;
  onGroupBy: (value: string) => void;
}) {
  const height = layout === 'grid' ? 138 : 180;
  return (
    <div data-slot="metric-breakdown-values-region" data-label={dim.key}
      data-count={values.length} data-total={dim.series.length}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted" role="status" data-slot="metric-breakdown-grouped-hint">
          按 {dim.key} 展开 {dim.series.length} 个取值面板 · 每个面板独立成图
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <i aria-hidden="true" className="fas fa-search absolute left-2 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted" />
            <input type="text" value={search} onChange={e => onSearch(e.target.value)}
              placeholder="Search label value" aria-label="Search label value" autoComplete="off" spellCheck={false}
              data-slot="metric-breakdown-value-search"
              className={`w-[190px] rounded-lg border border-line bg-canvas py-1 pl-7 pr-7 text-xs text-ink focus-visible:outline-none focus-visible:border-primary-500 focus-visible:ring-2 focus-visible:ring-primary-500/40 ${RING}`} />
            {search && (
              <button type="button" data-slot="metric-breakdown-value-search-clear"
                aria-label="Clear search" title="清除取值搜索" onClick={() => onSearch('')}
                className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1 text-[11px] text-ink-muted hover:text-ink-soft ${RING}`}>
                <i aria-hidden="true" className="fas fa-times text-[10px]" />
              </button>
            )}
          </div>
          <span className="text-[11px] tabular-nums text-ink-muted" role="status"
            data-slot="metric-breakdown-value-search-count">
            Search {values.length}/{dim.series.length}
          </span>
          <label htmlFor={`${dim.key}-value-sort`} className="text-[11px] text-ink-muted">Sort by</label>
          <select id={`${dim.key}-value-sort`} value={sort}
            onChange={e => onSort(e.target.value === 'name-desc' ? 'name-desc'
              : e.target.value === 'outlying' ? 'outlying' : 'name')}
            aria-label="Sort by" data-slot="metric-breakdown-value-sort"
            data-sort-options="outlying,name,name-desc"
            title="Outlying series 按时序偏离度近似排序；Name [A-Z] / [Z-A] 按取值名称排序"
            className={`rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink-soft ${RING}`}>
            <option value="outlying">Outlying series</option>
            <option value="name">Name [A-Z]</option>
            <option value="name-desc">Name [Z-A]</option>
          </select>
          <button type="button" data-slot="metric-breakdown-clear-group" onClick={() => onGroupBy('all')}
            className={`rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line-strong ${RING}`}>
            返回全部维度
          </button>
        </div>
      </div>
      <p className="mb-3 text-[11px] text-ink-muted" role="status" data-slot="metric-breakdown-sort-hint">
        Outlying series 按时序偏离度近似排序（本地近似，不宣称复刻 Grafana 的 WASM DBSCAN）；
        无离群区间时保持名称序。默认选中 Outlying series，偏好本地保存，URL 显式值优先
      </p>
      <div className={layout === 'grid' ? 'grid grid-cols-1 gap-4 lg:grid-cols-3' : 'flex flex-col gap-4'}
        role="group" aria-label={`${dim.key} 取值面板`} data-slot="metric-breakdown-value-grid"
        data-label={dim.key} data-count={values.length} data-total={dim.series.length}
        data-search={search} data-sort={sort} data-layout={layout}>
        {values.map(v => {
          const unspecified = v.name.startsWith('<unspecified ');
          const applied = steps.findIndex(f => f.key === dim.key && f.op === op && f.value === v.name);
          const raw = isBucket ? series.filter(s => (s.labels?.[dim.key] ?? '') === (unspecified ? '' : v.name)) : [];
          const pct = isBucket && stat === 'percentiles' ? buildPercentileSeries(raw, step) : [];
          return (
            <section key={v.name} className="min-w-0 rounded-xl border border-line bg-surface p-3 shadow-sm"
              role="region" aria-label={`${dim.key} = ${v.name}`}
              data-slot="metric-breakdown-value-panel" data-value={v.name}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h4 className="min-w-0 truncate text-xs font-semibold text-ink-soft" title={v.name}>{v.name}</h4>
                {unspecified ? (
                  <span className="flex-shrink-0 text-[11px] text-ink-muted">无取值，不可筛选</span>
                ) : (
                  <button type="button" data-slot="metric-breakdown-value-filter"
                    data-value={v.name} data-op={op} aria-pressed={applied >= 0}
                    aria-label={applied >= 0
                      ? `撤销第 ${applied + 1} 级筛选 ${dim.key}${op}${v.name}`
                      : op === '=' ? `筛选 ${dim.key}=${v.name}` : `排除 ${dim.key}!=${v.name}`}
                    onClick={() => applied >= 0 ? onTruncate(applied) : onAddFilter(dim.key, v.name, op)}
                    className={`flex-shrink-0 rounded border px-2 py-1 text-[11px] ${RING} ${
                      applied >= 0
                        ? 'border-primary-200 bg-primary-50 text-primary-700 dark:border-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                        : 'border-primary-200 bg-primary-50 text-primary-700 hover:bg-primary-100 dark:border-primary-700 dark:bg-primary-900/30 dark:text-primary-200'
                    }`}>
                    {applied >= 0 ? '已加入筛选' : 'Add to filters'}
                  </button>
                )}
              </div>
              {isBucket
                ? (stat === 'percentiles'
                  ? <TimeSeriesChart series={pct} height={height} showLegendStats={false}
                      showDataZoom={false} legendPlacement="bottom" compactAxis />
                  : <MetricBucketPreview series={raw} step={step} height={height} />)
                : <TimeSeriesChart series={[v]} height={height} showLegendStats={false}
                    showDataZoom={false} legendPlacement="bottom" compactAxis />}
            </section>
          );
        })}
      </div>
      {values.length === 0 && (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-xs text-ink-muted"
          role="status" data-slot="metric-breakdown-value-empty">
          没有匹配「{search.trim()}」的取值
          <button type="button" onClick={() => onSearch('')} data-slot="metric-breakdown-value-empty-clear"
            className={`mt-2 block w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong ${RING}`}>
            清除搜索
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Grafana 的 View Single：分组视图显式切到单面板时，所有取值叠进一张折线图。
 * 直方图指标也画折线（每取值一条 +Inf 累计计数序列），不是热力图，
 * 也不随顶图的 heatmap/percentiles 单选改变；顶图口径另算。
 * 不是把 148 批已修的多面板默认态倒退回去。
 */
function buildSingleLines(series: ChartSeries[], dimKey: string, values: ChartSeries[]): ChartSeries[] {
  const names = new Set(values.map(v => v.name));
  const valueOf = (s: ChartSeries) => s.labels?.[dimKey] || `<unspecified ${dimKey}>`;
  const pool = series.filter(s => names.has(valueOf(s)) && s.labels?.le);
  const les = [...new Set(pool.map(s => s.labels!.le!))];
  const totalLe = les.includes('+Inf') ? '+Inf'
    : les.sort((a, b) => (Number(b) || 0) - (Number(a) || 0))[0];
  const sums = new Map<string, Map<number, number>>();
  for (const s of pool) {
    if (s.labels?.le !== totalLe) continue;
    const name = valueOf(s);
    const perTime = sums.get(name) ?? new Map<number, number>();
    for (const d of s.data) perTime.set(d.time, (perTime.get(d.time) ?? 0) + d.value);
    sums.set(name, perTime);
  }
  return values.map(v => ({ name: v.name, labels: { [dimKey]: v.name },
    data: [...(sums.get(v.name) ?? new Map<number, number>()).entries()]
      .sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value })) }));
}

function SingleValuePanel({ dim, values, series, isBucket, onGroupBy }: {
  dim: BreakdownDimension;
  values: ChartSeries[];
  series: ChartSeries[];
  isBucket: boolean;
  onGroupBy: (value: string) => void;
}) {
  const lines = isBucket ? buildSingleLines(series, dim.key, values) : values;
  return (
    <div data-slot="metric-breakdown-single" data-label={dim.key}
      data-values={values.length} data-view="line">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted" role="status" data-slot="metric-breakdown-single-hint">
          单面板视图 · {dim.key} 的 {values.length} 个取值叠在一张图里 · 不给 Add to filters
        </p>
        <button type="button" data-slot="metric-breakdown-single-back" onClick={() => onGroupBy('all')}
          className={`rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line-strong ${RING}`}>
          返回全部维度
        </button>
      </div>
      <section className="rounded-xl border border-line bg-surface p-3 shadow-sm"
        role="region" aria-label={`${dim.key} 单面板视图`}>
        <h4 className="mb-2 text-xs font-semibold text-ink-soft">{dim.key} ({values.length})</h4>
        <TimeSeriesChart series={lines} height={220} showLegendStats={false} showDataZoom={false} />
      </section>
    </div>
  );
}

/** 直方图指标的 label 收窄板：只给取值芯片，不画累计计数折线。 */
function BucketLabelBoard({ dimensions, steps, op, layout, stat, onPickValue, onTruncate }: {
  dimensions: BreakdownDimension[];
  steps: AdHocFilter[];
  op: '=' | '!=';
  layout: 'grid' | 'rows';
  stat: 'heatmap' | 'percentiles';
  onPickValue: (key: string, value: string, op: '=' | '!=') => void;
  onTruncate: (depth: number) => void;
}) {
  const titleId = useId();
  return (
    <section className="rounded-xl border border-line bg-surface p-3 shadow-sm"
      role="region" aria-labelledby={titleId} data-slot="bucket-label-board">
      <h3 id={titleId} className="mb-1 text-sm font-semibold text-ink-soft">按 label 收窄</h3>
      <p className="mb-3 text-xs text-ink-muted" role="status" data-slot="bucket-label-hint">
        {stat === 'percentiles'
          ? '直方图指标以 le 派生分位数折线；点取值继续收窄，已应用的取值可撤销该级'
          : '直方图指标以 le × 时间热力图呈现；点取值继续收窄，已应用的取值可撤销该级'}
      </p>
      <div className={layout === 'grid' ? 'grid grid-cols-1 gap-3 lg:grid-cols-3' : 'flex flex-col gap-3'}
        role="group" aria-label="直方图 label 分组" data-slot="bucket-label-groups" data-layout={layout}>
        {dimensions.map(dim => (
          <div key={dim.key} className="min-w-0 rounded-lg border border-line bg-canvas p-2"
            role="group" aria-label={`${dim.key} 取值`} data-slot="bucket-label-group" data-label={dim.key}>
            <h4 className="mb-2 text-xs font-semibold text-ink-soft">{dim.key} ({dim.series.length})</h4>
            <div className="flex flex-wrap gap-1">
              {dim.series.map((v, i) => {
                const unspecified = v.name.startsWith('<unspecified ');
                const applied = steps.findIndex(f => f.key === dim.key && f.op === op && f.value === v.name);
                const dot = <span aria-hidden="true" data-slot="bucket-label-dot"
                  data-series-color={GRAFANA_COLORS[i % GRAFANA_COLORS.length]}
                  className="inline-block h-2.5 w-2.5 flex-shrink-0 rounded-full"
                  style={{ backgroundColor: GRAFANA_COLORS[i % GRAFANA_COLORS.length] }} />;
                const body = <><span className="min-w-0 max-w-[180px] truncate">{v.name}</span>{dot}</>;
                return unspecified
                  ? <span key={v.name} title={v.name} data-slot="bucket-label-value" data-unspecified="true"
                      className="flex max-w-full items-center gap-1.5 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink-muted">{body}</span>
                  : <button key={v.name} type="button" title={`${dim.key}${op}${v.name}`}
                      data-slot="bucket-label-value" data-value={v.name} data-op={op}
                      data-applied={applied >= 0 ? 'true' : undefined}
                      aria-pressed={applied >= 0}
                      aria-label={applied >= 0
                        ? `撤销第 ${applied + 1} 级筛选 ${dim.key}${op}${v.name}`
                        : op === '=' ? `筛选 ${dim.key}=${v.name}` : `排除 ${dim.key}!=${v.name}`}
                      onClick={() => applied >= 0 ? onTruncate(applied) : onPickValue(dim.key, v.name, op)}
                      className={`flex max-w-full items-center gap-1.5 rounded border px-1.5 py-0.5 text-[11px] ${RING} ${
                        applied >= 0
                          ? 'border-primary-200 bg-primary-50 text-primary-700 hover:bg-line-strong dark:border-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                          : 'border-line bg-surface text-ink-soft hover:bg-line-strong'
                      }`}>{body}</button>;
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function MetricBreakdown({
  metric, getTimeParams, appId, service, filterKey = '', enabled, refreshKey = 0,
  groupBy, layout, op, stat, step, tab, onTab, search, sort, onSearch, onSort,
  onGroupBy, onLayout, onOp, onStat, onBack, onPickValue, onAddFilter, onTruncate,
  apps, onSwitchApp, metricNames, onSelectMetric, onOpenLogs,
}: MetricBreakdownProps) {
  const { data, series, loading, error, retry } = useMetricBreakdown(
    metric, getTimeParams, appId, service, enabled, filterKey, refreshKey);
  const steps = useMemo(() => decodeFilters(filterKey), [filterKey]);
  // 分组键可能因下钻筛选而消失（例如筛 status=200 后 db_system 不再有取值）。
  // 不把过期的 groupBy 渲染成「0 个维度 + 一个没有选中项的 Select」，
  // 先按 all 渲染并写回 URL，让 URL 与画面始终一致。
  const { theme } = useThemeContext();
  const dark = theme === 'dark';
  // 直方图指标整页只用热力图口径：le 是 Y 轴，不再作为普通维度出现在 By label 里，
  // 也不画累计计数折线；其它 label 通过取值芯片收窄（见 BucketLabelBoard）。
  const isBucket = isBucketMetric(metric) && data.dimensions.some(d => d.key === 'le');
  /** 只在显式选 percentiles 时派生分位数；默认 heatmap 路径不做这份计算。 */
  const percentileSeries = useMemo(
    () => isBucket && stat === 'percentiles' ? buildPercentileSeries(series, step) : [],
    [isBucket, stat, series, step]);
  const pctSummary = useMemo(() => percentileSummary(percentileSeries), [percentileSeries]);
  const byOptions = isBucket ? data.dimensions.filter(d => d.key !== 'le') : data.dimensions;
  const hasGroup = groupBy === 'all' || byOptions.some(d => d.key === groupBy);
  const effectiveGroupBy = hasGroup ? groupBy : 'all';
  const staleGroupBy = !loading && !error && data.total > 0 && byOptions.length > 0
    && groupBy !== 'all' && !hasGroup;
  useEffect(() => {
    if (staleGroupBy) onGroupBy('all');
  }, [staleGroupBy, onGroupBy]);
  const dimensions = byOptions.filter(d => effectiveGroupBy === 'all' || d.key === effectiveGroupBy);
  /** Grafana 只在分组视图给 View Single；全部维度卡时只有 Grid / Rows。 */
  const layoutOptions: ('grid' | 'rows' | 'single')[] = effectiveGroupBy === 'all'
    ? ['grid', 'rows'] : ['single', 'grid', 'rows'];
  // 单面板视图只在分组态有效：回到全部维度时写回 Grid，避免 URL 与画面不一致。
  // 取数期间 byOptions 还是空的，必须等数据落盘才判定，否则深链刷新会被误清。
  const staleLayout = !loading && !error && data.total > 0
    && effectiveGroupBy === 'all' && layout === 'single';
  const effectiveLayout = staleLayout ? 'grid' : layout;
  const panelLayout: 'grid' | 'rows' = effectiveLayout === 'single' ? 'grid' : effectiveLayout;
  useEffect(() => {
    if (staleLayout) onLayout('grid');
  }, [staleLayout, onLayout]);
  /** 分组维度的全部取值：Single 视图不受 Search / Sort by 影响（Grafana 口径）。 */
  const allGroupValues = dimensions[0]?.series ?? [];
  /** Grafana 的 Search label value / Sort by 只作用于分组取值面板，不改 query_range 口径。 */
  const groupedValues = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matched = needle ? allGroupValues.filter(s => s.name.toLowerCase().includes(needle)) : [...allGroupValues];
    // buildBreakdown 已按取值名升序；倒序只是反转，Outlying 是本地时序偏离度近似。
    return sort === 'name-desc' ? matched.reverse()
      : sort === 'outlying' ? sortByOutlying(matched)
      : matched;
  }, [dimensions, search, sort]);
  const byId = useId();
  const [otherApps, setOtherApps] = useState<{ id: string; name: string; count: number }[]>([]);
  const isEmpty = !loading && !error && data.total === 0 && enabled && steps.length === 0;
  useEffect(() => {
    if (!isEmpty) { setOtherApps([]); return; }
    let cancelled = false;
    void probeMetricApps(metric, apps, appId, getTimeParams, filterKey)
      .then(found => { if (!cancelled) setOtherApps(found); });
    return () => { cancelled = true; };
  }, [isEmpty, metric, apps, appId, getTimeParams, filterKey]);

  return (
    <div data-slot="metric-breakdown" data-metric={metric} data-groupby={effectiveGroupBy} data-op={op}
      data-view={isBucket ? stat : 'line'} data-total={data.total} data-tab={tab}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3"
        data-slot="metric-breakdown-toolbar">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button type="button" data-slot="metric-breakdown-back" onClick={onBack}
            className={`rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink-soft hover:bg-line-strong ${RING}`}>
            <i aria-hidden="true" className="fas fa-arrow-left mr-1.5" />Select new metric
          </button>
          <span className="min-w-0 truncate text-xs text-ink-muted" aria-current="page"
            data-slot="metric-breakdown-crumb">Metrics Browser › {metric} › Breakdown</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={byId} className="text-xs text-ink-muted">By label</label>
          <select id={byId} data-slot="metric-breakdown-by" aria-label="按标签分组"
            value={effectiveGroupBy} onChange={e => onGroupBy(e.target.value)}
            className={`rounded border border-line bg-canvas px-2 py-1 text-xs text-ink ${RING}`}>
            <option value="all">All</option>
            {byOptions.map(d => <option key={d.key} value={d.key}>{d.key} ({d.series.length})</option>)}
          </select>
          {isBucket && (
            <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5"
              role="radiogroup" aria-label="直方图顶图口径" data-slot="metric-breakdown-stat" data-stat={stat}>
              {([['heatmap', 'Heatmap'], ['percentiles', 'Percentiles']] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={stat === v} data-stat={v}
                  data-slot="metric-breakdown-stat-button" onClick={() => onStat(v)}
                  title={v === 'heatmap' ? '桶 × 时间热力图（默认）' : 'histogram_quantile p50 / p90 / p99 分位数'}
                  className={`rounded-md px-2 py-1 text-xs ${RING} ${
                    stat === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'
                  }`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5"
            role="group" aria-label="维度值下钻方式" data-slot="metric-breakdown-op">
            {([['=', '包含 (=)'], ['!=', '排除 (!=)']] as const).map(([v, label]) => (
              <button key={v} type="button" data-op={v} data-slot="metric-breakdown-op-button"
                aria-pressed={op === v} onClick={() => onOp(v)}
                title={v === '=' ? '点维度取值：只包含该取值' : '点维度取值：排除该取值'}
                className={`rounded-md px-2 py-1 text-xs ${RING} ${
                  op === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'
                }`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5"
            role="group" aria-label="Breakdown 布局" data-slot="metric-breakdown-layout"
            data-view-options={layoutOptions.join(',')}>
            {layoutOptions.map(v => (
              <button key={v} type="button" data-layout={v} aria-pressed={effectiveLayout === v}
                onClick={() => onLayout(v)}
                title={v === 'single' ? '单面板视图：所有取值叠在一张图里（Grafana View Single 口径）' : undefined}
                className={`rounded-md px-2 py-1 text-xs ${RING} ${
                  effectiveLayout === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'
                }`}>
                {v === 'single' ? 'Single' : v === 'grid' ? 'Grid' : 'Rows'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <DrillPath metric={metric} steps={steps} onTruncate={onTruncate} />

      {loading ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center text-sm text-ink-muted"
          role="status" aria-live="polite" data-slot="metric-breakdown-loading">正在按维度取数…</div>
      ) : error ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center" role="alert"
          data-slot="metric-breakdown-error">
          <i aria-hidden="true" className="fas fa-exclamation-circle mr-1.5 text-danger-700 dark:text-danger-300" />
          <span className="text-sm text-ink-soft">查询失败：{error}</span>
          <button type="button" onClick={retry} data-slot="metric-breakdown-retry"
            className={`ml-3 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 ${RING} focus-visible:ring-offset-2`}>
            重试
          </button>
        </div>
      ) : data.total === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center"
          role="status" data-slot="metric-breakdown-empty">
          <p className="text-sm text-ink-soft">当前筛选下没有匹配的序列</p>
          <p className="mt-1 text-xs text-ink-muted">
            {steps.length > 0 ? '可在「下钻路径」里点台阶停在某级，或点该级的 × 撤销它及之后的筛选'
              : '该指标可能属于其它应用，试试切换应用筛选'}
          </p>
          {otherApps.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2"
              role="group" aria-label="切换到有数据的应用" data-slot="metric-breakdown-app-hint">
              {otherApps.map(a => (
                <button key={a.id} type="button" onClick={() => onSwitchApp(a.id)}
                  aria-label={`切换到应用 ${a.name}，有 ${a.count} 条序列`}
                  data-slot="metric-breakdown-app-switch" data-app-id={a.id}
                  className={`rounded-lg border border-primary-200 bg-primary-50 px-3 py-1.5 text-xs text-primary-700 hover:bg-line-strong dark:border-primary-700 dark:bg-primary-900/40 dark:text-primary-200 ${RING}`}>
                  切换到 {a.name}（{a.count} 条序列）
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div data-slot="metric-breakdown-top">
            {isBucket ? (stat === 'percentiles' ? (
              <div data-slot="metric-breakdown-percentiles" data-series={pctSummary.count}
                data-points={pctSummary.points} data-monotonic={pctSummary.monotonic ? 'true' : 'false'}>
                <PanelCard title={metric}
                  description="histogram_quantile · p50 / p90 / p99（由累计桶的每秒速率派生）"
                  actions={<span className="text-xs text-ink-muted" role="status">percentiles</span>}
                  className="mb-4">
                  <TimeSeriesChart series={percentileSeries} height={220} showLegendStats={false} showDataZoom={false} />
                </PanelCard>
              </div>
            ) : (
              <BucketHeatmap metric={metric} series={series} step={step} dark={dark} />
            )) : (
              <PanelCard title={metric} description={`avg · 共 ${data.total} 条原始序列`}
                actions={<span className="text-xs text-ink-muted" role="status">avg</span>} className="mb-4">
                <TimeSeriesChart series={data.aggregate} height={220} showLegendStats={false} showDataZoom={false} />
              </PanelCard>
            )}
          </div>
          <BreakdownTabs tab={tab} onTab={onTab} />
          {tab === 'breakdown' ? (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink-soft">By label</h3>
            {isBucket && <span className="text-xs text-ink-muted" role="status"
              data-slot="bucket-heatmap-le-hint">{stat === 'percentiles'
                ? 'le 已用于分位数计算'
                : 'le 已作为热力图 Y 轴'}</span>}
            <span className="text-xs text-ink-muted" role="status" aria-live="polite" aria-atomic="true"
              data-slot="metric-breakdown-dim-count">
              {effectiveGroupBy === 'all'
                ? `${dimensions.length} 个维度`
                : effectiveLayout === 'single'
                  ? `单面板视图 · ${allGroupValues.length} 个取值`
                  : `${groupedValues.length} 个取值面板`}
            </span>
          </div>
          {staleGroupBy && (
            <p className="mb-2 text-xs text-ink-muted" role="status" aria-live="polite"
              data-slot="metric-breakdown-stale-hint">
              分组 {groupBy} 在当前筛选下已无取值，已显示全部维度
            </p>
          )}
          {effectiveGroupBy !== 'all' && dimensions[0] ? (
            effectiveLayout === 'single'
              ? <SingleValuePanel dim={dimensions[0]} values={allGroupValues} series={series}
                  isBucket={isBucket} onGroupBy={onGroupBy} />
              : <GroupedValuePanels dim={dimensions[0]} values={groupedValues} series={series}
                  isBucket={isBucket} stat={stat} step={step} layout={panelLayout} steps={steps} op={op}
                  search={search} sort={sort} onSearch={onSearch} onSort={onSort}
                  onAddFilter={onAddFilter} onTruncate={onTruncate} onGroupBy={onGroupBy} />
          ) : isBucket ? (
            <BucketLabelBoard dimensions={dimensions} steps={steps} op={op} layout={panelLayout} stat={stat}
              onPickValue={onPickValue} onTruncate={onTruncate} />
          ) : (
            <div className={panelLayout === 'grid' ? 'grid grid-cols-1 gap-4 lg:grid-cols-3' : 'flex flex-col gap-4'}
              role="group" aria-label="指标维度分组" data-slot="metric-breakdown-grid" data-layout={panelLayout}>
              {dimensions.map(dim => (
                <DimensionCard key={dim.key} dim={dim} layout={panelLayout} groupBy={effectiveGroupBy} steps={steps} op={op}
                  onGroupBy={onGroupBy} onPickValue={onPickValue} onTruncate={onTruncate} />
              ))}
            </div>
          )}
            </>
          ) : tab === 'related' ? (
            <RelatedMetricsPanel metric={metric} metricNames={metricNames} onSelectMetric={onSelectMetric} />
          ) : (
            <RelatedLogsPanel onOpenLogs={onOpenLogs} />
          )}
        </>
      )}
    </div>
  );
}

export default MetricBreakdown;
