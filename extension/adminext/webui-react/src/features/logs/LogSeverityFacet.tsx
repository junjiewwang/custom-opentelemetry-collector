/**
 * LogSeverityFacet — 左栏多选 Severity 维度
 *
 * 与 Service/Operation facet 同构：自己显示已选值、可键入搜索、点击即写即查。
 * Severity 天生多选，因此用 string[] 而非单选值。
 */

import { useId, useMemo, useState } from 'react';
import { SEVERITY_COLORS } from '@/types/log';

export interface LogSeverityFacetProps {
  options: string[];
  selected: string[];
  onToggle: (value: string) => void;
  /** 各 severity 在当前 App/时间窗的真实条数（来自 /logs/stats） */
  counts?: Record<string, number>;
}

export function LogSeverityFacet({ options, selected, onToggle, counts = {} }: LogSeverityFacetProps) {
  const [query, setQuery] = useState('');
  const selectedId = useId();
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter(o => o.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const maxCount = Math.max(1, ...options.map(o => counts[o] ?? 0));

  return (
    <div data-slot="log-severity-facet" role="group" aria-label="Severity 维度筛选"
      aria-describedby={selectedId}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-soft">Severity</span>
        <span id={selectedId} aria-live="polite"
          className="truncate text-[10px] text-ink-muted" data-slot="log-severity-selected">
          已选：{selected.length ? selected.join(', ') : '全部'}
        </span>
      </div>
      <div className="relative mb-1">
        <i aria-hidden="true" className="fas fa-search absolute left-2 top-1/2 -translate-y-1/2 text-[9px] text-ink-muted" />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label="搜索Severity候选值"
          aria-describedby={selectedId}
          autoComplete="off"
          spellCheck={false}
          data-slot="log-severity-search"
          placeholder="搜索Severity"
          className="w-full rounded-md border border-line bg-canvas py-1 pl-6 pr-2 text-[11px] text-ink outline-none placeholder:text-ink-muted focus:border-primary-500 focus:ring-2 focus:ring-primary-500/40"
        />
      </div>
      <div className="space-y-0.5 rounded-md border border-line bg-canvas p-1">
        {filtered.length === 0 && (
          <div role="status" className="px-1.5 py-1 text-[11px] text-ink-muted">没有匹配的候选值</div>
        )}
        {filtered.map(option => {
          const isSelected = selected.includes(option);
          return (
            <button
              key={option}
              type="button"
              data-slot="log-severity-option"
              data-selected={isSelected}
              aria-pressed={isSelected}
              onClick={() => onToggle(option)}
              className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] transition-colors ${
                isSelected
                  ? 'bg-primary-50 font-medium text-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                  : 'text-ink-soft hover:bg-surface'
              }`}
            >
              <i aria-hidden="true" className={`far ${isSelected ? 'fa-check-square' : 'fa-square'} text-[10px]`} />
              <span aria-hidden="true" className="h-2 w-2 rounded-full"
                style={{ backgroundColor: SEVERITY_COLORS[option] || '#6b7280' }} />
              <span>{option}</span>
              {(counts[option] ?? 0) > 0 && (
                <span className="ml-auto flex flex-shrink-0 items-center gap-1.5"
                  data-slot="log-severity-count" data-severity={option}>
                  <span aria-hidden="true" className="h-1 w-10 overflow-hidden rounded-full bg-line">
                    <span
                      className="block h-full rounded-full"
                      style={{ width: `${Math.max(4, ((counts[option] ?? 0) / maxCount) * 100)}%`, backgroundColor: SEVERITY_COLORS[option] || '#6b7280' }}
                    />
                  </span>
                  <span className={`w-8 text-right text-[10px] tabular-nums ${
                    isSelected ? 'text-primary-700 dark:text-primary-200' : 'text-ink-muted'
                  }`}>{counts[option]?.toLocaleString()}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default LogSeverityFacet;
