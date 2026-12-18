/**
 * TraceFacetGroup — 左侧筛选栏的单维度候选值列表
 *
 * 借鉴筛选面板的扁平维度设计：每个维度自己显示已选值，带键入即过滤的
 * 搜索框，点击候选项即写入条件（再点一次取消），不再需要单独的查询按钮，
 * 也不必再为同一维度另设「快捷筛选 / 属性维度」入口。
 */

import { useEffect, useMemo, useRef, useState } from 'react';

export interface TraceFacetGroupProps {
  facetKey: string;
  label: string;
  options: string[];
  selected: string;
  onSelect: (value: string | null) => void;
  emptyText?: string;
  loading?: boolean;
  /** 默认只渲染前 N 个候选，避免长列表成为键盘/滚动陷阱；搜索时显示全部匹配 */
  maxVisible?: number;
}

export function TraceFacetGroup({
  facetKey, label, options, selected, onSelect, emptyText = '暂无候选值', loading = false, maxVisible,
}: TraceFacetGroupProps) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter(o => o.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const limited = maxVisible !== undefined && !expanded && !query.trim();
  const top = limited ? filtered.slice(0, maxVisible!) : filtered;
  // 折叠状态下也要让用户看见勾中的那一项，否则「已选」只能靠顶部文字猜。
  const visible = selected && !top.includes(selected) && filtered.includes(selected)
    ? [...top, selected]
    : top;

  // 选中项落在滚动区之外时把列表滚到它，只滚动这个列表、不牵动页面。
  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector('[data-selected="true"]');
    if (!list || !el) return;
    const r = el.getBoundingClientRect();
    const lr = list.getBoundingClientRect();
    if (r.top < lr.top || r.bottom > lr.bottom) {
      list.scrollTop += r.top - lr.top - 4;
    }
  }, [selected, expanded, query, visible.length]);

  return (
    <div data-slot="trace-facet" data-facet-key={facetKey}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-soft">{label}</span>
        <span className="truncate text-[10px] text-ink-muted" data-slot="trace-facet-selected">
          已选：{selected || '全部'}
        </span>
      </div>
      <div className="relative mb-1">
        <i className="fas fa-search absolute left-2 top-1/2 -translate-y-1/2 text-[9px] text-ink-muted" />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label={`搜索${label}候选值`}
          data-slot="trace-facet-search"
          placeholder={`搜索${label}`}
          className="w-full rounded-md border border-line bg-canvas py-1 pl-6 pr-2 text-[11px] text-ink outline-none placeholder:text-ink-muted focus:border-primary-500"
        />
      </div>
      <div ref={listRef} className="max-h-32 space-y-0.5 overflow-y-auto rounded-md border border-line bg-canvas p-1 [@media(min-height:880px)]:max-h-48">
        {(loading || options.length === 0) && (
          <div className="px-1.5 py-1 text-[11px] text-ink-muted">{loading ? '加载候选值…' : emptyText}</div>
        )}
        {!loading && options.length > 0 && filtered.length === 0 && (
          <div className="px-1.5 py-1 text-[11px] text-ink-muted">没有匹配的候选值</div>
        )}
        {visible.map(option => {
          const isSelected = option === selected;
          return (
            <button
              key={option}
              type="button"
              data-slot="trace-facet-option"
              data-selected={isSelected}
              aria-pressed={isSelected}
              onClick={() => onSelect(isSelected ? null : option)}
              className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] transition-colors ${
                isSelected ? 'bg-primary-50 font-medium text-primary-700' : 'text-ink-soft hover:bg-surface'
              }`}
            >
              <i className={`far ${isSelected ? 'fa-check-square' : 'fa-square'} text-[10px]`} />
              <span className="min-w-0 truncate" title={option}>{option}</span>
            </button>
          );
        })}
      </div>
      {/* 出口放在滚动区外：列表再长也能一眼看见「还有多少」与展开入口，不会像内容被截断。 */}
      <div className="mt-1">
        {filtered.length > visible.length && (
          <button type="button" data-slot="trace-facet-more" onClick={() => setExpanded(true)}
            className="w-full rounded px-1.5 py-1 text-left text-[11px] text-primary-600 dark:text-primary-300 hover:bg-surface">
            显示更多（还有 {filtered.length - visible.length} 个）
          </button>
        )}
        {expanded && maxVisible !== undefined && !query.trim() && filtered.length > maxVisible && (
          <button type="button" data-slot="trace-facet-less" onClick={() => setExpanded(false)}
            className="w-full rounded px-1.5 py-1 text-left text-[11px] text-ink-muted hover:bg-surface">
            收起
          </button>
        )}
      </div>
    </div>
  );
}

export default TraceFacetGroup;
