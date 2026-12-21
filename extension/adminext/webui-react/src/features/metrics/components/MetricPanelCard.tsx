/**
 * MetricPanelCard — Grafana Dashboard 风格的单面板
 *
 * 面板自带可折叠的查询编辑器（指标 / 标签 / 聚合 / 可视化 / 单位 / 阈值），
 * 视图可以是 Time series / Stat / Table（对应 Grafana 的三种常用面板），
 * 图例支持底部/右侧与统计列，均由已有 Grafana-style 图表与统计工具提供。
 */

import { useEffect, useId, useMemo, useState } from 'react';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import EmptyState from '@/components/EmptyState';
import { useThemeContext } from '@/hooks/useTheme';
import { computeSeriesStats } from '@/components/charts/chartTheme';
import MetricNameCombobox from '@/features/metrics/components/MetricNameCombobox';
import BucketHeatmap from './BucketHeatmap';
import MetricPanelEditorDrawer from './MetricPanelEditorDrawer';
import { formatYAxisValue } from '@/utils/metric';
import { AGGREGATION_OPTIONS } from '@/types/metric';
import type { ChartSeries } from '@/types/metric';
import type { TimeParams } from '../hooks/useTimeRange';
import type { MetricPanelConfig, MetricPanelState } from '../hooks/useMetricPanels';
import { isBucketMetric } from '../utils/heatmap';
import { applyLegendTemplate } from '../utils/legend';

const UNITS = ['none', 'percent', 'seconds', 'bytes', 'ops'];
const inputClass = 'w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:border-primary-500 focus-visible:ring-2 focus-visible:ring-primary-500/40';

export interface MetricPanelCardProps {
  panel: MetricPanelConfig;
  state?: MetricPanelState;
  metricNames: string[];
  labelNames?: string[];
  onChange: (changes: Partial<MetricPanelConfig>) => void;
  onRemove: () => void;
  onRetry?: () => void;
  onChartClick?: (params: { seriesName: string; time: number; value: number }) => void;
  /** 抽屉式编辑器复用 Query 组件所需的整页上下文（不写 URL、不发全局请求） */
  editorContext?: {
    appId: string;
    service: string;
    filterKey: string;
    refreshKey: string;
    getTimeParams: () => TimeParams;
    appScope?: { appId: string; appName: string; namesAppId: string; loading: boolean };
  };
}

export function MetricPanelCard({
  panel, state, metricNames, labelNames = [], onChange, onRemove, onRetry, onChartClick, editorContext,
}: MetricPanelCardProps) {
  const [editing, setEditing] = useState(!panel.metric);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const editorId = useId();
  const editButtonId = useId();
  const titleId = useId();
  // 指标名先留在本卡片草稿里，选中候选项 / Enter / 点「应用」才提交；
  // 逐字输入不再让整页面板跟着每个字符重查一次。
  const [metricDraft, setMetricDraft] = useState(panel.metric);
  useEffect(() => { setMetricDraft(panel.metric); }, [panel.metric]);
  const metricDirty = metricDraft.trim() !== panel.metric;
  const thresholdValue = Number(panel.threshold);
  const view = panel.view ?? 'timeseries';
  const legendPlacement = panel.legendPlacement ?? 'bottom';
  const showLegendStats = panel.showLegendStats ?? true;
  const { theme } = useThemeContext();
  /** 与 Metrics Query / Browser 共用直方图桶判定，避免同类型指标混用折线语义。 */
  const isBucketPanel = isBucketMetric(panel.metric);
  const bucketView = isBucketPanel && view === 'timeseries';
  const heatmapStep = panel.step || editorContext?.getTimeParams().step || '';
  const series = state?.series ?? [];
  // 自定义 Display name 统一作用于图例、Stat 与 Table 首列，避免一处改名一处原名。
  const legendSeries = useMemo<ChartSeries[]>(
    () => applyLegendTemplate(series, panel.legendTemplate, panel.metric),
    [series, panel.legendTemplate, panel.metric],
  );
  const stats = useMemo(() => computeSeriesStats(legendSeries), [legendSeries]);
  const fmt = (v: number) => formatYAxisValue(v, panel.unit);

  const renderView = () => {
    if (state?.loading && series.length === 0) {
      return <div className="flex h-[220px] items-center justify-center text-xs text-ink-muted" role="status">加载中…</div>;
    }
    if (series.length === 0) {
      return <div className="flex h-[220px] items-center justify-center text-xs text-ink-muted" role="status">No data</div>;
    }
    if (view === 'stat') {
      return (
        <div className="flex min-h-[220px] flex-wrap items-center justify-around gap-3 p-3" data-slot="metric-stat-view"
          role="group" aria-label="指标单值视图">
          {stats.map(s => (
            <div key={s.name} className="min-w-0 text-center">
              <div className="truncate text-[11px] text-ink-muted" title={s.name}>{s.name}</div>
              <div className="mt-1 text-3xl font-semibold tabular-nums text-ink">{fmt(s.last)}</div>
              <div className="mt-1 text-[10px] text-ink-muted">last</div>
            </div>
          ))}
        </div>
      );
    }
    if (view === 'table') {
      return (
        <div className="min-h-[220px] overflow-x-auto p-2" data-slot="metric-table-view"
          role="region" aria-label="指标面板统计表">
          <table className="w-full text-xs">
            <caption className="sr-only">面板统计：min/max/avg/last</caption>
            <thead>
              <tr className="border-b border-line text-ink-muted">
                <th scope="col" className="px-2 py-1.5 text-left font-medium">Series</th>
                {(['min', 'max', 'avg', 'last'] as const).map(k => (
                  <th key={k} scope="col" className="px-2 py-1.5 text-right font-medium">{k}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {stats.map(s => (
                <tr key={s.name}>
                  <td className="max-w-[260px] truncate px-2 py-1.5 text-ink-soft" title={s.name}>{s.name}</td>
                  {(['min', 'max', 'avg', 'last'] as const).map(k => (
                    <td key={k} className="px-2 py-1.5 text-right tabular-nums text-ink-soft">{fmt(s[k])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (bucketView) {
      return <BucketHeatmap metric={panel.metric} series={legendSeries} step={heatmapStep} dark={theme === 'dark'} />;
    }
    return (
      <TimeSeriesChart
        series={legendSeries}
        chartType={panel.chartType}
        unit={panel.unit}
        loading={state?.loading ?? false}
        height={220}
        showLegendStats={showLegendStats}
        legendPlacement={legendPlacement}
        threshold={panel.threshold !== '' && Number.isFinite(thresholdValue)
          ? { value: thresholdValue, label: 'Threshold' }
          : undefined}
        onChartClick={onChartClick}
      />
    );
  };

  return (
    <section className="rounded-xl border border-line bg-surface shadow-sm" data-slot="metric-panel" data-panel-id={panel.id} data-view={view}
      data-legend-names={legendSeries.map(s => s.name).join('|')}
      aria-labelledby={titleId}>
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-line">
        <div className="min-w-0">
          <h4 id={titleId} className="truncate text-sm font-semibold text-ink-soft">{panel.title}</h4>
          <p className="truncate text-[11px] text-ink-muted" title={panel.metric}>
            {panel.metric || '未选择指标'}{panel.labels ? ` · ${panel.labels}` : ''}
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <span className="rounded bg-canvas px-1.5 py-0.5 text-[10px] text-ink-muted" data-slot="metric-panel-view-label">{view}</span>
          <button
            type="button"
            data-slot="metric-panel-open-editor"
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
            className="rounded px-2 py-1 text-xs text-ink-muted hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            aria-label="Edit panel（抽屉编辑）"
            title="Edit panel · 查询与选项"
          >
            <i aria-hidden="true" className="fas fa-edit" />
          </button>
          <button
            type="button"
            id={editButtonId}
            data-slot="metric-panel-edit"
            aria-expanded={editing}
            aria-controls={editing ? editorId : undefined}
            onClick={() => setEditing(v => !v)}
            className="rounded px-2 py-1 text-xs text-ink-muted hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            aria-label="编辑面板"
            title="编辑面板"
          >
            <i aria-hidden="true" className="fas fa-sliders-h" />
          </button>
          <button
            type="button"
            data-slot="metric-panel-remove"
            onClick={onRemove}
            className="rounded px-2 py-1 text-xs text-ink-muted hover:bg-danger-50 hover:text-danger-700 dark:hover:bg-danger-900/40 dark:hover:text-danger-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            aria-label="删除面板"
            title="删除面板"
          >
            <i aria-hidden="true" className="fas fa-times" />
          </button>
        </div>
      </div>

      {editing && (
        <div id={editorId} role="region" aria-labelledby={editButtonId}
          className="grid grid-cols-1 gap-2 border-b border-line bg-canvas p-3 sm:grid-cols-2" data-slot="metric-panel-editor">
          {metricDirty && (
            <div data-slot="metric-panel-metric-pending"
              className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary-200 bg-primary-50 px-2 py-1.5 text-[11px] text-primary-700 dark:border-primary-700 dark:bg-primary-900/30 dark:text-primary-200">
              <span>按 Enter 或选择候选项应用「{metricDraft.trim() || '（空）'}」</span>
              <button type="button" data-slot="metric-panel-metric-apply"
                onClick={() => onChange({ metric: metricDraft.trim() })}
                className="rounded bg-primary-600 px-2 py-0.5 text-[11px] text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                应用
              </button>
            </div>
          )}
          <label className="text-[11px] text-ink-muted">标题
            <input value={panel.title} onChange={e => onChange({ title: e.target.value })} className={inputClass} />
          </label>
          <label className="text-[11px] text-ink-muted">指标
            <MetricNameCombobox
              value={metricDraft}
              onChange={setMetricDraft}
              onCommit={name => onChange({ metric: name })}
              names={metricNames}
              placeholder="搜索指标..."
            />
          </label>
          <label className="text-[11px] text-ink-muted">标签过滤 (key:value,...)
            <input value={panel.labels} onChange={e => onChange({ labels: e.target.value })} placeholder="service_name:customcol" className={inputClass} />
          </label>
          <label className="text-[11px] text-ink-muted">聚合
            <select value={panel.aggregation} onChange={e => onChange({ aggregation: e.target.value })} className={inputClass}>
              {AGGREGATION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="text-[11px] text-ink-muted">面板视图
            <select
              value={view}
              onChange={e => onChange({ view: e.target.value as 'timeseries' | 'stat' | 'table' })}
              className={inputClass}
              data-slot="metric-panel-view-select"
            >
              <option value="timeseries">Time series</option>
              <option value="stat">Stat</option>
              <option value="table">Table</option>
            </select>
          </label>
          {bucketView ? (
            <p className="text-[11px] leading-4 text-ink-muted sm:col-span-2" role="status"
              data-slot="metric-panel-bucket-hint">
              _bucket 指标按 le 桶 × 时间渲染热力图，与 Metrics Query / Browser 同一口径；折线类型、图例统计、单位与阈值线在此视图不适用。
            </p>
          ) : (<>
            <label className="text-[11px] text-ink-muted">图表类型（Time series）
              <select value={panel.chartType} onChange={e => onChange({ chartType: e.target.value as 'line' | 'area' })} className={inputClass}>
                <option value="line">Line</option>
                <option value="area">Area</option>
              </select>
            </label>
            <label className="text-[11px] text-ink-muted">图例位置
              <select
                value={legendPlacement}
                onChange={e => onChange({ legendPlacement: e.target.value as 'bottom' | 'right' })}
                className={inputClass}
                data-slot="metric-panel-legend-placement"
              >
                <option value="bottom">Bottom (list)</option>
                <option value="right">Right (table)</option>
              </select>
            </label>
            <label className="text-[11px] text-ink-muted">图例统计 (min/max/avg/last)
              <select
                value={showLegendStats ? 'on' : 'off'}
                onChange={e => onChange({ showLegendStats: e.target.value === 'on' })}
                className={inputClass}
              >
                <option value="on">显示</option>
                <option value="off">隐藏</option>
              </select>
            </label>
          </>)}
          {!bucketView && (<>
            <label className="text-[11px] text-ink-muted">单位
              <select value={panel.unit} onChange={e => onChange({ unit: e.target.value })} className={inputClass}>
                {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-ink-muted">阈值线 (可选)
              <input type="number" value={panel.threshold} onChange={e => onChange({ threshold: e.target.value })} placeholder="例如 0.9" className={inputClass} />
            </label>
          </>)}
        </div>
      )}

      <div className="p-2" data-slot="metric-panel-view" data-view={view}>
        {state?.error ? (
          <div className="flex flex-col items-center justify-center" role="alert" data-slot="metric-panel-error">
            <EmptyState
              icon="fas fa-exclamation-circle" iconColor="text-danger-600" iconBg="bg-danger-50"
              title="查询失败" description={state.error} size="sm"
              action={onRetry && (
                <button type="button" data-slot="metric-panel-retry" onClick={onRetry}
                  className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                  重试该面板
                </button>
              )}
            />
          </div>
        ) : panel.metric ? renderView() : (
          <div className="flex h-[220px] items-center justify-center text-xs text-ink-muted" role="status"
            data-slot="metric-panel-needs-metric">
            在上方编辑器里选择一个指标
          </div>
        )}
      </div>

      {editorContext && (
        <MetricPanelEditorDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          panel={panel}
          onChange={onChange}
          metricNames={metricNames}
          labelNames={labelNames}
          appScope={editorContext.appScope}
          getTimeParams={editorContext.getTimeParams}
          appId={editorContext.appId}
          service={editorContext.service}
          filterKey={editorContext.filterKey}
          refreshKey={editorContext.refreshKey}
          previewSeries={legendSeries}
        />
      )}
    </section>
  );
}

export default MetricPanelCard;
