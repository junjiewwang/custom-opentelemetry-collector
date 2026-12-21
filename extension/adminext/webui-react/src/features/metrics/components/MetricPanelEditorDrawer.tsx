/**
 * MetricPanelEditorDrawer — Grafana "Edit panel" 式面板编辑抽屉
 *
 * 与 Metrics Query 页相互独立：这里直接复用 MetricQueryPanel 组件和
 * useMetricQuery hook，但 onCommit 缺省、enabled=false，因此不写 URL、
 * 不自动重查、不改查询页的任何状态。抽屉内先形成草稿，Apply 才落到面板配置。
 * 左侧 Queries 复用查询构造器 + 实时预览，右侧 Options 提供
 * Grafana Standard options 的 Display name（自定义 Legend 模板）等配置。
 */

import { useCallback, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import DetailDrawer from '@/components/DetailDrawer';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import { useThemeContext } from '@/hooks/useTheme';
import BucketHeatmap from './BucketHeatmap';
import MetricQueryPanel, { type ExploreOptions, type ChartViz } from './MetricQueryPanel';
import useMetricQuery from '@/features/metrics/hooks/useMetricQuery';
import { AGGREGATION_OPTIONS } from '@/types/metric';
import type { ChartSeries } from '@/types/metric';
import type { MetricPanelConfig } from '@/features/metrics/hooks/useMetricPanels';
import type { TimeParams } from '@/features/metrics/hooks/useTimeRange';
import { isBucketMetric } from '@/features/metrics/utils/heatmap';
import { applyLegendTemplate, LEGEND_TEMPLATE_TOKENS } from '@/features/metrics/utils/legend';

const UNITS = ['none', 'percent', 'seconds', 'bytes', 'ops'];
const inputClass = 'w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:border-primary-500 focus-visible:ring-2 focus-visible:ring-primary-500/40';

export interface MetricPanelEditorDrawerProps {
  open: boolean;
  onClose: () => void;
  panel: MetricPanelConfig;
  onChange: (changes: Partial<MetricPanelConfig>) => void;
  metricNames: string[];
  labelNames: string[];
  appScope?: { appId: string; appName: string; namesAppId: string; loading: boolean };
  getTimeParams: () => TimeParams;
  appId: string;
  service: string;
  filterKey: string;
  refreshKey: string;
  /** 面板当前序列：未预览查询时也能实时看到自定义图例名的效果 */
  previewSeries?: ChartSeries[];
}

type ExploreState = {
  mode: 'builder' | 'code';
  expr: string;
  legend: 'verbose' | 'hidden';
  format: 'timeseries' | 'table';
  viz: ChartViz;
};

function EditorBody({ panel, onChange, onClose, metricNames, labelNames, appScope,
  getTimeParams, appId, service, filterKey, refreshKey, previewSeries, applyRef,
}: Omit<MetricPanelEditorDrawerProps, 'open'> & { applyRef: MutableRefObject<() => void> }) {
  const [draft, setDraft] = useState<MetricPanelConfig>(() => ({ ...panel }));
  const [tab, setTab] = useState<'queries' | 'options'>('queries');
  const [exploreState, setExploreState] = useState<ExploreState>({
    mode: 'builder', expr: '', legend: 'verbose', format: 'timeseries', viz: 'line',
  });
  const queriesTabId = useId();
  const optionsTabId = useId();
  const queriesPanelId = useId();
  const optionsPanelId = useId();

  // 独立实例：不传 onCommit（不写 URL）、enabled=false（不自动重查）。
  const query = useMetricQuery(getTimeParams, appId, filterKey, refreshKey, false,
    draft.metric, undefined, draft.labels, draft.aggregation, draft.step ?? '',
    { service, groupBy: draft.groupBy ?? '', fill: draft.fill ?? 'null' });

  const explore: ExploreOptions = useMemo(() => ({
    ...exploreState,
    setMode: v => setExploreState(s => ({ ...s, mode: v })),
    setExpr: v => setExploreState(s => ({ ...s, expr: v })),
    setLegend: v => setExploreState(s => ({ ...s, legend: v })),
    setFormat: v => setExploreState(s => ({ ...s, format: v })),
    setViz: v => setExploreState(s => ({ ...s, viz: v })),
  }), [exploreState]);

  const patch = useCallback((changes: Partial<MetricPanelConfig>) =>
    setDraft(prev => ({ ...prev, ...changes })), []);

  const metricForLegend = query.metricInput.trim() || draft.metric;
  // 预览优先用抽屉内刚查到的序列；还没点预览时沿用面板已有序列。
  const baseSeries = query.chartSeries.length > 0 ? query.chartSeries : (previewSeries ?? []);
  const previewWithLegend = useMemo(
    () => applyLegendTemplate(baseSeries, draft.legendTemplate, metricForLegend),
    [baseSeries, draft.legendTemplate, metricForLegend],
  );
  const legendNames = previewWithLegend.map(s => s.name);
  const { theme } = useThemeContext();
  /** 抽屉预览与卡片、Query 页共用 _bucket 热力图口径；Stat/Table 仍是原来的视图。 */
  const isBucketDraft = isBucketMetric(metricForLegend);
  const heatmapStep = query.step || getTimeParams().step;

  const apply = () => {
    onChange({
      ...draft,
      metric: query.metricInput.trim(),
      labels: query.labels,
      aggregation: query.aggregation,
      groupBy: query.groupBy,
      step: query.step,
      fill: query.fill,
    });
    onClose();
  };
  // 页脚在 DetailDrawer 里，草稿状态在这里；用 ref 传回调，不改变组件复用口径。
  applyRef.current = apply;

  const view = draft.view ?? 'timeseries';
  const thresholdValue = Number(draft.threshold);
  const bucketView = isBucketDraft && view === 'timeseries';
  const previewVisualization = (height: number) => bucketView
    ? <BucketHeatmap metric={metricForLegend} series={previewWithLegend} step={heatmapStep} dark={theme === 'dark'} />
    : isBucketDraft
      ? <div className="flex h-[220px] items-center justify-center px-3 text-center text-xs text-ink-muted"
          role="status" data-slot="metric-panel-editor-alt-view-hint">
          Stat / Table 视图以面板实际呈现为准，不把直方图桶序列画成折线。
        </div>
      : <TimeSeriesChart
        series={previewWithLegend}
        chartType={draft.chartType}
        unit={draft.unit}
        loading={query.loading}
        height={height}
        showLegendStats={draft.showLegendStats ?? true}
        legendPlacement={draft.legendPlacement ?? 'bottom'}
        threshold={draft.threshold !== '' && Number.isFinite(thresholdValue)
          ? { value: thresholdValue, label: 'Threshold' } : undefined}
      />;

  return (
    <div data-slot="metric-panel-editor-drawer" className="flex min-h-full flex-col gap-3">
      <div role="tablist" aria-label="面板编辑分区" data-slot="metric-panel-editor-tablist"
        className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5">
        {(['queries', 'options'] as const).map(v => (
          <button key={v} type="button" role="tab" id={v === 'queries' ? queriesTabId : optionsTabId}
            aria-selected={tab === v} aria-controls={v === 'queries' ? queriesPanelId : optionsPanelId}
            data-slot={`metric-panel-editor-tab-${v}`}
            onClick={() => setTab(v)}
            className={`rounded-md px-3 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${tab === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}>
            {v === 'queries' ? 'Queries' : 'Options'}
            {v === 'queries' && <span className="ml-1.5 text-[10px] text-ink-muted">1</span>}
          </button>
        ))}
        <span className="ml-auto hidden pr-2 text-[11px] text-ink-muted sm:inline">独立草稿 · Apply 后才写入面板</span>
      </div>

      {tab === 'queries' && (
        <div id={queriesPanelId} role="tabpanel" aria-labelledby={queriesTabId}
          data-slot="metric-panel-editor-queries" className="flex flex-col gap-3">
          <div data-slot="metric-panel-editor-query">
            <MetricQueryPanel query={query} metricNames={metricNames} labelNames={labelNames}
              explore={explore} appScope={appScope} submitLabel="预览查询" />
          </div>
          <div className="rounded-xl border border-line bg-surface p-3" data-slot="metric-panel-editor-preview"
            data-legend-names={legendNames.join('|')}>
            <p className="mb-2 text-xs font-medium text-ink-soft">Preview · 与面板同一套图例口径</p>
            {previewVisualization(220)}
          </div>
        </div>
      )}

      {tab === 'options' && (
        <div id={optionsPanelId} role="tabpanel" aria-labelledby={optionsTabId}
          data-slot="metric-panel-editor-tabpanel-options"
          className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div data-slot="metric-panel-editor-options"
            className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2">
          <label className="text-xs text-ink-muted">Title
            <input value={draft.title} onChange={e => patch({ title: e.target.value })}
              data-slot="metric-panel-editor-title" className={inputClass} />
          </label>
          <label className="text-xs text-ink-muted">Visualization
            <select value={view} onChange={e => patch({ view: e.target.value as 'timeseries' | 'stat' | 'table' })}
              data-slot="metric-panel-editor-view" className={inputClass}>
              <option value="timeseries">Time series</option><option value="stat">Stat</option><option value="table">Table</option>
            </select>
          </label>
          {bucketView ? (
            <p className="text-[11px] leading-4 text-ink-muted sm:col-span-2" role="status"
              data-slot="metric-panel-editor-bucket-hint">
              _bucket 指标统一按 le 桶 × 时间渲染热力图（与 Metrics Query / Browser 同一口径）；折线类型、图例模板/统计、单位与阈值线在此视图不适用。
            </p>
          ) : (<>
            <label className="text-xs text-ink-muted">Graph style (Time series)
              <select value={draft.chartType} onChange={e => patch({ chartType: e.target.value as 'line' | 'area' })}
                data-slot="metric-panel-editor-chart-type" className={inputClass}>
                <option value="line">Line</option><option value="area">Area</option>
              </select>
            </label>
            <label className="text-xs text-ink-muted sm:col-span-2">Display name (自定义 Legend 模板)
              <input value={draft.legendTemplate ?? ''} onChange={e => patch({ legendTemplate: e.target.value })}
                placeholder="{{metric}} · {{job}}" data-slot="metric-panel-editor-legend-template" className={inputClass} />
            </label>
            <p className="-mt-1 text-[11px] leading-4 text-ink-muted sm:col-span-2"
              data-slot="metric-panel-editor-legend-hint">
              支持 {LEGEND_TEMPLATE_TOKENS.join(' / ')}；留空用后端生成的序列名，未知标签留空。
            </p>
            <div className="rounded-md border border-line bg-canvas px-2 py-1.5 text-[11px] text-ink-soft sm:col-span-2"
              data-slot="metric-panel-editor-legend-preview" data-legend-names={legendNames.join('|')}>
              <span className="mr-2 text-ink-muted">Legend 预览：</span>
              {legendNames.length > 0 ? legendNames.join(' | ') : '当前无序列，点 Queries → 预览查询'}
            </div>
            <label className="text-xs text-ink-muted">Legend placement
              <select value={draft.legendPlacement ?? 'bottom'}
                onChange={e => patch({ legendPlacement: e.target.value as 'bottom' | 'right' })}
                data-slot="metric-panel-editor-legend-placement" className={inputClass}>
                <option value="bottom">Bottom (list)</option><option value="right">Right (table)</option>
              </select>
            </label>
            <label className="text-xs text-ink-muted">Legend values (min/max/avg/last)
              <select value={draft.showLegendStats ?? true ? 'on' : 'off'}
                onChange={e => patch({ showLegendStats: e.target.value === 'on' })}
                data-slot="metric-panel-editor-legend-stats" className={inputClass}>
                <option value="on">显示</option><option value="off">隐藏</option>
              </select>
            </label>
          </>)}
          {!bucketView && (<>
            <label className="text-xs text-ink-muted">Unit
              <select value={draft.unit} onChange={e => patch({ unit: e.target.value })}
                data-slot="metric-panel-editor-unit" className={inputClass}>
                {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </label>
            <label className="text-xs text-ink-muted">Threshold
              <input type="number" value={draft.threshold} onChange={e => patch({ threshold: e.target.value })}
                placeholder="例如 0.9" data-slot="metric-panel-editor-threshold" className={inputClass} />
            </label>
          </>)}
          <label className="text-xs text-ink-muted">Aggregation
            <select value={query.aggregation} onChange={e => query.setAggregation(e.target.value)}
              data-slot="metric-panel-editor-aggregation" className={inputClass}>
              {AGGREGATION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          </div>
          {/* Grafana 编辑面板始终保留可视化预览；宽屏与选项并排，窄屏顺延在下方。 */}
          <div className="rounded-xl border border-line bg-surface p-3"
            data-slot="metric-panel-editor-options-preview" data-legend-names={legendNames.join('|')}>
            <p className="mb-2 text-xs font-medium text-ink-soft">Visualization preview</p>
            {previewVisualization(260)}
            {bucketView
              ? <p className="mt-2 text-[11px] text-ink-muted" role="status"
                  data-slot="metric-panel-editor-heatmap-caption">每秒速率 · le 桶 × 时间（与 Metrics Query 同一热力图口径）</p>
              : <p className="mt-2 truncate text-[11px] text-ink-muted" title={legendNames.join(' | ')}>
                  Legend 名称：{legendNames.length > 0 ? legendNames.join(' | ') : '当前无序列，点 Queries → 预览查询'}
                </p>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function MetricPanelEditorDrawer({ open, onClose, ...body }: MetricPanelEditorDrawerProps) {
  const applyRef = useRef<() => void>(() => {});
  return (
    <DetailDrawer open={open} onClose={onClose} title="Edit panel" subtitle={body.panel.title || '未命名面板'}
      width="wide" backdropClassName="bg-black/40" dataSlot="metric-panel-editor-dialog"
      bodyClassName="px-4 py-3"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="hidden text-[11px] text-ink-muted sm:inline">草稿与 Metrics Query 页完全独立，不影响 URL 与其它面板</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} data-slot="metric-panel-editor-cancel"
              className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
              Cancel
            </button>
            <button type="button" onClick={() => applyRef.current()}
              data-slot="metric-panel-editor-apply"
              className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
              Apply
            </button>
          </div>
        </div>
      }>
      {open ? <EditorBody {...body} onClose={onClose} applyRef={applyRef} /> : null}
    </DetailDrawer>
  );
}
