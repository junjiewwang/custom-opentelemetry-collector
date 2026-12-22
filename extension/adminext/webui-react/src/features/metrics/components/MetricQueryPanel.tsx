/**
 * MetricQueryPanel — Metric 查询输入面板
 *
 * 对标 Grafana InfluxDB Query Builder：
 * - Metric name 搜索（Combobox）
 * - Aggregation 函数选择（下拉）
 * - Service / Group By / Fill 参数
 * - GROUP BY labels 多选标签下拉框
 * - 示例 metric 快捷按钮
 */

import { useState, useRef, useEffect, useCallback, useMemo, useId, type ReactNode } from 'react';
import MetricNameCombobox from '@/features/metrics/components/MetricNameCombobox';
import { AGGREGATION_OPTIONS, FILL_OPTIONS } from '@/types/metric';
import { buildExpr, parseExpr } from '../utils/expr';
import { isBucketMetric } from '../utils/heatmap';
import type { UseMetricQueryReturn } from '@/features/metrics/hooks/useMetricQuery';

export type ChartViz = 'line' | 'area' | 'points' | 'stacked-area' | 'bar' | 'stacked-bar';

export interface ExploreOptions {
  mode: 'builder' | 'code';
  setMode: (v: 'builder' | 'code') => void;
  expr: string;
  setExpr: (v: string) => void;
  legend: 'verbose' | 'hidden';
  setLegend: (v: 'verbose' | 'hidden') => void;
  format: 'timeseries' | 'table';
  setFormat: (v: 'timeseries' | 'table') => void;
  viz: ChartViz;
  setViz: (v: ChartViz) => void;
}

interface MetricQueryPanelProps {
  query: UseMetricQueryReturn;
  metricNames: string[];
  labelNames: string[];
  explore: ExploreOptions;
  /** 当前 FROM 名单与 GROUP BY 标签候选所属 Application；缺省时保持旧行为 */
  appScope?: { appId: string; appName: string; namesAppId: string; loading: boolean;
    labelsAppId?: string; labelsLoading?: boolean; labelCount?: number };
  /** 面板编辑抽屉复用同一组件时把提交语义换成「预览查询」 */
  submitLabel?: string;
  /** 查询页在 Builder/Code 工具条右侧挂的页级动作（如 Query history / Split） */
  headerActions?: ReactNode;
  splitAction?: ReactNode;
}

const EXAMPLE_METRICS = [
  { label: 'HTTP Duration', metric: 'http_server_request_duration_seconds' },
  { label: 'HTTP Count', metric: 'http_server_request_duration_seconds_count' },
  { label: 'CPU Usage', metric: 'process_cpu_seconds_total' },
  { label: 'Memory', metric: 'process_resident_memory_bytes' },
  { label: 'Goroutines', metric: 'go_goroutines' },
];

export default function MetricQueryPanel({ query, metricNames, labelNames, explore, appScope, submitLabel = 'Run Query', headerActions, splitAction }: MetricQueryPanelProps) {
  const {
    metricInput, setMetricInput,
    serviceFilter, setServiceFilter,
    labels, setLabels, step, setStep,
    aggregation, setAggregation,
    groupBy, setGroupBy,
    fill, setFill,
    loading, error, requestId, executeQuery,
  } = query;
  /** 直方图桶指标在 Query 结果区走热力图，Legend 是折线图专属的无效选项。 */
  const isBucketQuery = isBucketMetric(metricInput);

  // -- GROUP BY tag multi-select state ---------------------------------
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [codeError, setCodeError] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  // Parse current groupBy string into tag array
  const selectedTags = useMemo(
    () => groupBy ? groupBy.split(',').map(s => s.trim()).filter(Boolean) : [],
    [groupBy],
  );

  // Available labels not yet selected, filtered by typed text
  const availableLabels = useMemo(
    () => labelNames.filter(l => !selectedTags.includes(l) && l.toLowerCase().includes(filterText.toLowerCase())),
    [labelNames, selectedTags, filterText],
  );

  // Close dropdown when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setFilterText('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const addTag = useCallback((label: string) => {
    const newTags = [...selectedTags, label].filter((v, i, a) => a.indexOf(v) === i);
    setGroupBy(newTags.join(','));
    setFilterText('');
    inputRef.current?.focus();
  }, [selectedTags, setGroupBy]);

  const removeTag = useCallback((label: string) => {
    setGroupBy(selectedTags.filter(t => t !== label).join(','));
  }, [selectedTags, setGroupBy]);

  // 候选集或输入变化时清空高亮，避免 aria-activedescendant 指向过期项。
  useEffect(() => { setActiveIndex(-1); }, [filterText, groupBy]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setDropdownOpen(true);
      const max = availableLabels.length - 1;
      if (max < 0) return;
      setActiveIndex(i => e.key === 'ArrowDown'
        ? (i >= max ? 0 : i + 1)
        : (i <= 0 ? max : i - 1));
    } else if (e.key === 'Enter') {
      const highlighted = dropdownOpen && activeIndex >= 0 ? availableLabels[activeIndex] : undefined;
      if (highlighted) {
        e.preventDefault();
        addTag(highlighted);
      } else if (filterText.trim() && labelNames.includes(filterText.trim())) {
        e.preventDefault();
        addTag(filterText.trim());
      } else {
        setDropdownOpen(false);
        executeQuery();
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setDropdownOpen(false);
      setFilterText('');
      setActiveIndex(-1);
    } else if (e.key === 'Backspace' && filterText === '' && selectedTags.length > 0) {
      const lastTag = selectedTags[selectedTags.length - 1];
      if (lastTag) removeTag(lastTag);
    }
  }, [availableLabels, dropdownOpen, activeIndex, filterText, labelNames, addTag, removeTag, selectedTags, executeQuery]);

  const runCode = useCallback(() => {
    const parsed = parseExpr(explore.expr);
    if ('error' in parsed) { setCodeError(parsed.error); return; }
    setCodeError('');
    setMetricInput(parsed.metric);
    setLabels(parsed.labels);
    setAggregation(parsed.aggregation);
    void executeQuery({ metric: parsed.metric, labels: parsed.labels, aggregation: parsed.aggregation, raw: explore.expr });
  }, [explore.expr, setMetricInput, setLabels, setAggregation, executeQuery]);

  const switchMode = (v: 'builder' | 'code') => {
    if (v === 'code') explore.setExpr(buildExpr(metricInput, labels, aggregation));
    setCodeError('');
    explore.setMode(v);
  };

  return (
    <div className="bg-surface rounded-xl shadow-sm border border-line p-6 [@media(max-height:940px)]:p-4">
      {/* Grafana Explore 式 Builder / Code 切换 */}
      <div className="mb-3 flex items-center justify-between gap-2 [@media(max-height:940px)]:mb-2" data-slot="metric-query-mode">
        <div className="flex items-center rounded-lg border border-line bg-canvas p-0.5"
          role="group" aria-label="查询模式">
          {(['builder', 'code'] as const).map(v => (
            <button key={v} type="button" data-mode={v} aria-pressed={explore.mode === v}
              onClick={() => switchMode(v)}
              className={`rounded-md px-3 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${explore.mode === v ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}>
              {v === 'builder' ? 'Builder' : 'Code'}
            </button>
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden text-[11px] text-ink-muted sm:inline">自有 API 按 metric + labels 查询，Code 支持等价表达式</span>
          {headerActions}
          {splitAction}
        </div>
      </div>

{explore.mode === 'builder' ? (
        <>
      {/* Main Row: Metric + Aggregation + Query Button */}
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 sm:max-w-xl sm:flex-1" data-slot="metric-query-from">
          <label className="block text-sm font-medium text-ink-soft mb-1">FROM</label>
          <MetricNameCombobox
            value={metricInput}
            onChange={setMetricInput}
            onSelect={name => void executeQuery(name ? { metric: name } : undefined)}
            names={metricNames}
            placeholder="e.g. http_server_request_duration_seconds"
            readOnly={loading}
            aria-disabled={loading || undefined}
          />
          {appScope && (
            <p className="mt-1 text-[11px] leading-4 text-ink-muted [@media(max-height:940px)]:mt-0 [@media(max-height:940px)]:leading-[13px]"
              role="status" data-slot="metric-query-app-scope"
              data-app-id={appScope.namesAppId} data-loading={appScope.loading ? 'true' : 'false'}
              data-labels-app-id={appScope.labelsAppId ?? ''}
              data-labels-loading={appScope.labelsLoading ? 'true' : 'false'}
              data-label-count={appScope.labelCount ?? 0}>
              {appScope.loading || !appScope.appId || appScope.namesAppId !== appScope.appId
                ? '正在按当前应用加载指标名单…'
                : metricNames.length > 0
                  ? `FROM 名单按应用「${appScope.appName || appScope.appId}」隔离 · ${metricNames.length} 个指标`
                    + (appScope.labelsAppId === appScope.appId && !appScope.labelsLoading && (appScope.labelCount ?? 0) > 0
                      ? ` · GROUP BY 标签同应用（${appScope.labelCount} 个）` : '')
                  : `应用「${appScope.appName || appScope.appId}」在当前时间范围没有指标数据，可切换时间范围或应用`}
            </p>
          )}
        </div>

        <div className="w-full sm:w-36" data-slot="metric-query-select">
          <label className="block text-sm font-medium text-ink-muted mb-1">SELECT</label>
          <select
            aria-label="聚合函数"
            value={aggregation}
            onChange={(e) => setAggregation(e.target.value)}
            className="w-full px-3 py-2 border border-line rounded-lg text-sm bg-surface text-ink focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40"
          >
            {AGGREGATION_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        <button
          onClick={() => { if (!loading) void executeQuery(); }}
          disabled={!metricInput.trim()}
          aria-disabled={loading || undefined}
          className={`px-6 py-2 bg-primary-600 text-white rounded-lg transition flex flex-shrink-0 items-center justify-center gap-2 h-[42px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 ${
            loading ? 'opacity-50 cursor-not-allowed' : 'hover:bg-primary-700'
          }`}
        >
          {loading ? <i aria-hidden="true" className="fas fa-spinner fa-spin" /> : <i aria-hidden="true" className="fas fa-play" />}
          <span>{submitLabel}</span>
        </button>
      </div>

      {/* Advanced Row: Service / GroupBy / Fill */}
      <div className="flex flex-wrap items-end gap-3 mt-3 [@media(max-height:940px)]:mt-2">
        <div className="w-full min-w-0 sm:w-44">
          <label className="block text-xs font-medium text-ink-muted mb-1">WHERE service</label>
          <input
            type="text"
            value={serviceFilter}
            onChange={(e) => setServiceFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void executeQuery()}
            aria-label="服务过滤"
            placeholder="Service (optional)"
            className="w-full px-3 py-2 border border-line rounded-lg text-sm bg-canvas text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40"
          />
        </div>

        <div className="w-full min-w-0 sm:w-44">
          <label className="block text-xs font-medium text-ink-muted mb-1">标签过滤 (key:value,...)</label>
          <input type="text" value={labels} onChange={e => setLabels(e.target.value)}
            aria-label="标签过滤" placeholder="e.g. job:vm-self" data-slot="metric-query-labels"
            className="w-full px-3 py-2 border border-line rounded-lg text-sm bg-canvas text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40" />
        </div>

        <div className="w-full min-w-0 sm:max-w-xl sm:flex-1" ref={dropdownRef} data-slot="metric-query-groupby">
          <label className="block text-xs font-medium text-ink-muted mb-1">GROUP BY labels</label>
          <div
            className={`flex items-center flex-wrap gap-1 px-2 py-1.5 border rounded-lg text-sm cursor-text transition-colors ${
              dropdownOpen ? 'ring-2 ring-primary-500 border-primary-500' : 'border-line'
            }`}
            onClick={() => { setDropdownOpen(true); inputRef.current?.focus(); }}
          >
            {selectedTags.map(tag => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-primary-50 text-primary-700 text-xs rounded-full border border-primary-200 dark:bg-primary-900/30 dark:border-primary-700 dark:text-primary-200"
              >
                {tag}
                <button
                  type="button"
                  aria-label={`移除分组标签 ${tag}`}
                  onClick={(e) => { e.stopPropagation(); removeTag(tag); }}
                  className="flex h-6 w-6 items-center justify-center rounded leading-none text-primary-700 hover:bg-primary-100 hover:text-primary-900 dark:text-primary-200 dark:hover:bg-primary-900/60 dark:hover:text-primary-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </span>
            ))}
            <input
              ref={inputRef}
              type="text"
              value={filterText}
              role="combobox"
              aria-label="按标签分组"
              aria-expanded={dropdownOpen}
              aria-controls={dropdownOpen ? listboxId : undefined}
              aria-haspopup="listbox"
              aria-autocomplete="list"
              aria-activedescendant={dropdownOpen && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => { setFilterText(e.target.value); setDropdownOpen(true); }}
              onFocus={() => setDropdownOpen(true)}
              // Tab 离开输入框时收起下拉，否则候选项会悬浮遮住后续控件。
              onBlur={() => setDropdownOpen(false)}
              onKeyDown={handleKeyDown}
              placeholder={selectedTags.length === 0 ? 'Select labels to group by...' : ''}
              className="flex-1 min-w-[100px] bg-transparent outline-none text-sm py-0.5 text-ink placeholder:text-ink-muted"
            />
          </div>
          {dropdownOpen && labelNames.length > 0 && (
            <div className="relative">
              <ul id={listboxId} role="listbox" aria-label="可用分组标签" data-slot="metric-query-dropdown"
                className="absolute z-20 mt-1 w-full bg-surface border border-line rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {availableLabels.length > 0 ? (
                  availableLabels.map((label, i) => (
                    <li
                      key={label}
                      id={`${listboxId}-opt-${i}`}
                      role="option"
                      aria-selected={i === activeIndex}
                      data-slot="metric-query-option"
                      data-option-index={i}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => addTag(label)}
                      // 阻止 mousedown 让输入框失焦，onBlur 才不会先把下拉收掉。
                      onMouseDown={e => e.preventDefault()}
                      className={`px-3 py-2 text-sm cursor-pointer transition-colors ${
                        i === activeIndex
                          ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                          : 'text-ink-soft hover:bg-primary-50 dark:hover:bg-primary-900/30'
                      }`}
                    >
                      {label}
                    </li>
                  ))
                ) : (
                  <li role="presentation">
                    <div role="status" className="px-3 py-2 text-sm text-ink-muted">
                      {filterText ? 'No matching labels' : 'All labels selected'}
                    </div>
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>

        <div className="w-full min-w-0 sm:w-32" data-slot="metric-query-fill">
          <label className="block text-xs font-medium text-ink-muted mb-1">FILL</label>
          <select
            aria-label="填充策略"
            value={fill}
            onChange={(e) => setFill(e.target.value)}
            className="w-full px-3 py-2 border border-line rounded-lg text-sm bg-surface text-ink focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40"
          >
            {FILL_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </div>


        </>
      ) : (
        <div>
          <div className="mb-2 text-xs text-ink-muted">Kick start your query · 支持 [agg(]metric&#123;key="value",...&#125;[)]</div>
          <div className="flex items-start gap-2">
            <textarea
              value={explore.expr}
              onChange={e => explore.setExpr(e.target.value)}
              onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') runCode(); }}
              aria-label="MetricsQL 表达式"
              data-slot="metric-query-expr"
              rows={2}
              placeholder='avg(go_goroutines{job="vm-self"})'
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500/40"
            />
            <button type="button" onClick={() => { if (!loading) void runCode(); }} aria-disabled={loading || undefined}
              data-slot="metric-query-code-run"
              className={`flex-shrink-0 rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 ${
                loading ? 'opacity-50 cursor-not-allowed' : 'hover:bg-primary-700'
              }`}>
              <i aria-hidden="true" className="fas fa-play text-xs mr-1.5" />{submitLabel}
            </button>
          </div>
          {codeError && <p className="mt-2 text-xs text-danger-700 dark:text-danger-300" data-slot="metric-query-code-error" role="alert">{codeError}</p>}
        </div>
      )}

      {/* Options 行：Legend / Step / Format（与 Grafana Explore 的 Options 对齐）。
          Example 快捷入口并入同一行，少一整行纵向 chrome，矮视口下结果区更早可见。 */}
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3 text-xs text-ink-muted [@media(max-height:940px)]:mt-2 [@media(max-height:940px)]:pt-2" role="group" aria-label="查询选项" data-slot="metric-query-options">
        <span className="font-medium text-ink-muted">Options</span>
        {/* Legend 只作用于折线图统计：Table 与 _bucket 热力图模式下不展示这个无效选项 */}
        {explore.format !== 'table' && !isBucketQuery && (
          <label className="flex items-center gap-1.5">Legend:
            <select value={explore.legend} onChange={e => explore.setLegend(e.target.value as 'verbose' | 'hidden')}
              data-slot="metric-query-legend" className="rounded border border-line bg-canvas px-1.5 py-1 text-ink focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500">
              <option value="verbose">Verbose</option><option value="hidden">Hidden</option>
            </select>
          </label>
        )}
        <label className="flex items-center gap-1.5">Step:
          <select value={step} onChange={e => setStep(e.target.value)}
            data-slot="metric-query-step" className="rounded border border-line bg-canvas px-1.5 py-1 text-ink focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500">
            <option value="">auto</option><option value="15s">15s</option><option value="1m">1m</option><option value="5m">5m</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5">Format:
          <select value={explore.format} onChange={e => explore.setFormat(e.target.value as 'timeseries' | 'table')}
            data-slot="metric-query-format" className="rounded border border-line bg-canvas px-1.5 py-1 text-ink focus-visible:outline-none focus-visible:border-primary-400 focus-visible:ring-2 focus-visible:ring-primary-500">
            <option value="timeseries">Time series</option><option value="table">Table</option>
          </select>
        </label>
        {explore.mode === 'builder' && (
          <span className="flex flex-wrap items-center gap-2" role="group" aria-label="示例指标">
            <span className="text-xs text-ink-muted">Examples:</span>
            {EXAMPLE_METRICS.map(eq => (
              <button
                key={eq.label}
                onClick={() => setMetricInput(eq.metric)}
                className="px-2 py-1 bg-canvas text-ink-soft text-xs rounded hover:bg-line-strong transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                {eq.label}
              </button>
            ))}
          </span>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="mt-4 rounded-ui border border-danger-100 bg-danger-50 px-4 py-2 text-sm text-danger-700 dark:border-danger-800 dark:bg-danger-900/30 dark:text-danger-300" role="alert"
          title={requestId ? `请求 ID: ${requestId}` : undefined}
          data-request-id={requestId || undefined}>
          <i aria-hidden="true" className="fas fa-exclamation-circle mr-2" />
          {error}
        </div>
      )}
    </div>
  );
}
