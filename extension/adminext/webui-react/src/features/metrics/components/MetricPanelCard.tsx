/**
 * MetricPanelCard — Grafana Dashboard 风格的单面板
 *
 * 面板自带可折叠的查询编辑器（指标 / 标签 / 聚合 / 可视化 / 单位 / 阈值），
 * 图表复用已有的 Grafana-style TimeSeriesChart（图例统计、缩放、阈值、点击回调）。
 */

import { useState } from 'react';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import MetricNameCombobox from '@/features/metrics/components/MetricNameCombobox';
import { AGGREGATION_OPTIONS } from '@/types/metric';
import type { MetricPanelConfig, MetricPanelState } from '../hooks/useMetricPanels';

const UNITS = ['none', 'percent', 'seconds', 'bytes', 'ops'];
const inputClass = 'w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink outline-none focus:border-primary-500';

export interface MetricPanelCardProps {
  panel: MetricPanelConfig;
  state?: MetricPanelState;
  metricNames: string[];
  onChange: (changes: Partial<MetricPanelConfig>) => void;
  onRemove: () => void;
  onChartClick?: (params: { seriesName: string; time: number; value: number }) => void;
}

export function MetricPanelCard({
  panel, state, metricNames, onChange, onRemove, onChartClick,
}: MetricPanelCardProps) {
  const [editing, setEditing] = useState(!panel.metric);
  const thresholdValue = Number(panel.threshold);

  return (
    <section className="rounded-xl border border-line bg-surface shadow-sm" data-slot="metric-panel" data-panel-id={panel.id}>
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-line">
        <div className="min-w-0">
          <h4 className="truncate text-sm font-semibold text-ink-soft">{panel.title}</h4>
          <p className="truncate text-[11px] text-ink-faint" title={panel.metric}>
            {panel.metric || '未选择指标'}{panel.labels ? ` · ${panel.labels}` : ''}
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <button
            type="button"
            data-slot="metric-panel-edit"
            aria-expanded={editing}
            onClick={() => setEditing(v => !v)}
            className="rounded px-2 py-1 text-xs text-ink-muted hover:bg-canvas"
            title="编辑面板"
          >
            <i className="fas fa-sliders-h" />
          </button>
          <button
            type="button"
            data-slot="metric-panel-remove"
            onClick={onRemove}
            className="rounded px-2 py-1 text-xs text-ink-faint hover:bg-red-50 hover:text-red-600"
            title="删除面板"
          >
            <i className="fas fa-times" />
          </button>
        </div>
      </div>

      {editing && (
        <div className="grid grid-cols-1 gap-2 border-b border-line bg-canvas p-3 sm:grid-cols-2" data-slot="metric-panel-editor">
          <label className="text-[11px] text-ink-muted">标题
            <input value={panel.title} onChange={e => onChange({ title: e.target.value })} className={inputClass} />
          </label>
          <label className="text-[11px] text-ink-muted">指标
            <MetricNameCombobox
              value={panel.metric}
              onChange={v => onChange({ metric: v })}
              onSelect={() => {}}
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
          <label className="text-[11px] text-ink-muted">图表类型
            <select value={panel.chartType} onChange={e => onChange({ chartType: e.target.value as 'line' | 'area' })} className={inputClass}>
              <option value="line">Line</option>
              <option value="area">Area</option>
            </select>
          </label>
          <label className="text-[11px] text-ink-muted">单位
            <select value={panel.unit} onChange={e => onChange({ unit: e.target.value })} className={inputClass}>
              {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
          <label className="text-[11px] text-ink-muted">阈值线 (可选)
            <input type="number" value={panel.threshold} onChange={e => onChange({ threshold: e.target.value })} placeholder="例如 0.9" className={inputClass} />
          </label>
        </div>
      )}

      <div className="p-2">
        {panel.metric ? (
          <TimeSeriesChart
            series={state?.series ?? []}
            chartType={panel.chartType}
            unit={panel.unit}
            loading={state?.loading ?? false}
            height={220}
            showLegendStats
            threshold={panel.threshold !== '' && Number.isFinite(thresholdValue)
              ? { value: thresholdValue, label: 'Threshold' }
              : undefined}
            onChartClick={onChartClick}
          />
        ) : (
          <div className="flex h-[220px] items-center justify-center text-xs text-ink-faint" data-slot="metric-panel-needs-metric">
            在上方编辑器里选择一个指标
          </div>
        )}
        {state?.error && <p className="px-2 pb-2 text-xs text-red-600">{state.error}</p>}
      </div>
    </section>
  );
}

export default MetricPanelCard;
