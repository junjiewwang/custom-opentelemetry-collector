/**
 * MetricDashboard — 变量栏 + 可配置面板网格
 *
 * 顶部是 dashboard 级操作（添加面板、列数、保存视图、重置、刷新），
 * 下面是按 localStorage 持久化列数排布的面板网格。
 */

import { useState } from 'react';
import MetricPanelCard from './MetricPanelCard';
import type { UseMetricPanelsReturn } from '../hooks/useMetricPanels';
import type { TimeParams } from '../hooks/useTimeRange';

export interface MetricDashboardProps {
  panelsState: UseMetricPanelsReturn;
  metricNames: string[];
  labelNames?: string[];
  onChartClick?: (params: { seriesName: string; time: number; value: number }) => void;
  /** 面板编辑抽屉的整页上下文；缺省时卡片保持原来的快速设置编辑器 */
  editorContext?: {
    appId: string;
    service: string;
    filterKey: string;
    refreshKey: string;
    getTimeParams: () => TimeParams;
    appScope?: { appId: string; appName: string; namesAppId: string; loading: boolean };
  };
}

export function MetricDashboard({ panelsState, metricNames, labelNames = [], onChartClick, editorContext }: MetricDashboardProps) {
  const {
    panels, states, columns, setColumns, addPanel, removePanel, updatePanel,
    resetPanels, refresh, refreshPanel,
  } = panelsState;
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <div data-slot="metric-dashboard">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3" data-slot="metric-dashboard-toolbar">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-slot="metric-add-panel"
            onClick={() => addPanel()}
            className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2"
          >
            <i aria-hidden="true" className="fas fa-plus mr-1.5" />Add panel
          </button>
          <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5"
            role="group" aria-label="面板列数" data-slot="metric-layout">
            {([1, 2] as const).map(n => (
              <button
                key={n}
                type="button"
                data-columns={n}
                aria-pressed={columns === n}
                onClick={() => setColumns(n)}
                className={`rounded-md px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${columns === n ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}
              >
                {n} col
              </button>
            ))}
          </div>
          <span className="text-xs text-ink-muted" role="status" aria-live="polite" aria-atomic="true">{panels.length} panels</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" data-slot="metric-refresh-panels" onClick={refresh}
            className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
            <i aria-hidden="true" className="fas fa-sync-alt mr-1.5" />Refresh
          </button>
          <button type="button" data-slot="metric-reset-panels"
            title="恢复默认 3 个面板，会清除自定义面板"
            aria-live="polite"
            onClick={() => { if (confirmReset) { resetPanels(); setConfirmReset(false); } else setConfirmReset(true); }}
            onBlur={() => setConfirmReset(false)}
            className={`rounded-lg border px-3 py-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
              confirmReset ? 'border-danger-200 bg-danger-50 text-danger-700 dark:border-danger-800 dark:bg-danger-900/40 dark:text-danger-300' : 'border-line bg-canvas text-ink-soft hover:bg-line-strong'
            }`}>
            <i aria-hidden="true" className={`fas ${confirmReset ? 'fa-exclamation-triangle' : 'fa-undo'} mr-1.5`} />
            {confirmReset ? '确认重置？' : 'Reset'}
          </button>
          <span data-slot="metric-save-view" title="面板配置随编辑自动保存，刷新后仍在，无需手动保存"
            role="status"
            className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-muted">
            <i aria-hidden="true" className="fas fa-check mr-1.5 text-primary-700 dark:text-primary-200" />已自动保存
          </span>
        </div>
      </div>

      {panels.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center text-sm text-ink-muted" role="status" data-slot="metric-dashboard-empty">
          还没有面板，点 Add panel 添加一个指标图表。
        </div>
      ) : (
        <div className={`grid grid-cols-1 gap-4 ${columns === 2 ? 'lg:grid-cols-2' : ''}`}
          role="group" aria-label="指标面板网格" aria-busy={Object.values(states).some(s => s.loading) || undefined}
          data-slot="metric-panel-grid" data-columns={columns}>
          {panels.map(panel => (
            <MetricPanelCard
              key={panel.id}
              panel={panel}
              state={states[panel.id]}
              metricNames={metricNames}
              labelNames={labelNames}
              editorContext={editorContext}
              onChange={changes => updatePanel(panel.id, changes)}
              onRemove={() => removePanel(panel.id)}
              onRetry={() => refreshPanel(panel.id)}
              onChartClick={onChartClick}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default MetricDashboard;
