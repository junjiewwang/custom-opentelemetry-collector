/**
 * MetricDashboard — 变量栏 + 可配置面板网格
 *
 * 顶部是 dashboard 级操作（添加面板、列数、保存视图、重置、刷新），
 * 下面是按 localStorage 持久化列数排布的面板网格。
 */

import MetricPanelCard from './MetricPanelCard';
import type { UseMetricPanelsReturn } from '../hooks/useMetricPanels';

export interface MetricDashboardProps {
  panelsState: UseMetricPanelsReturn;
  metricNames: string[];
  onChartClick?: (params: { seriesName: string; time: number; value: number }) => void;
}

export function MetricDashboard({ panelsState, metricNames, onChartClick }: MetricDashboardProps) {
  const {
    panels, states, columns, setColumns, addPanel, removePanel, updatePanel,
    resetPanels, refresh, saved, save,
  } = panelsState;

  return (
    <div data-slot="metric-dashboard">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3" data-slot="metric-dashboard-toolbar">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-slot="metric-add-panel"
            onClick={() => addPanel()}
            className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700"
          >
            <i className="fas fa-plus mr-1.5" />Add panel
          </button>
          <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas p-0.5" data-slot="metric-layout">
            {([1, 2] as const).map(n => (
              <button
                key={n}
                type="button"
                data-columns={n}
                aria-pressed={columns === n}
                onClick={() => setColumns(n)}
                className={`rounded-md px-2 py-1 text-xs ${columns === n ? 'bg-surface text-primary-700 shadow-sm' : 'text-ink-muted'}`}
              >
                {n} col
              </button>
            ))}
          </div>
          <span className="text-xs text-ink-faint">{panels.length} panels</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" data-slot="metric-refresh-panels" onClick={refresh} className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong">
            <i className="fas fa-sync-alt mr-1.5" />Refresh
          </button>
          <button type="button" data-slot="metric-reset-panels" onClick={resetPanels} className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong">
            Reset
          </button>
          <button type="button" data-slot="metric-save-view" onClick={save} className="rounded-lg border border-primary-200 bg-primary-50 px-3 py-1.5 text-xs text-primary-700 hover:bg-primary-100">
            <i className="fas fa-save mr-1.5" />{saved ? 'Saved' : 'Save view'}
          </button>
        </div>
      </div>

      {panels.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-10 text-center text-sm text-ink-muted" data-slot="metric-dashboard-empty">
          还没有面板，点 Add panel 添加一个指标图表。
        </div>
      ) : (
        <div className={`grid grid-cols-1 gap-4 ${columns === 2 ? 'lg:grid-cols-2' : ''}`} data-slot="metric-panel-grid" data-columns={columns}>
          {panels.map(panel => (
            <MetricPanelCard
              key={panel.id}
              panel={panel}
              state={states[panel.id]}
              metricNames={metricNames}
              onChange={changes => updatePanel(panel.id, changes)}
              onRemove={() => removePanel(panel.id)}
              onChartClick={onChartClick}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default MetricDashboard;
