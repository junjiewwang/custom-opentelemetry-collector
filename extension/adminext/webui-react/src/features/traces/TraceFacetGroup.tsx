/**
 * TraceFacetGroup — 左侧筛选栏的单维度候选值列表
 *
 * 「选择了哪些值」直接体现在列表里：已选项高亮、勾选图标与顶部已选摘要，
 * 点击候选项即写入条件（再点一次取消），不再需要单独的查询按钮。
 */

export interface TraceFacetGroupProps {
  facetKey: string;
  label: string;
  options: string[];
  selected: string;
  onSelect: (value: string | null) => void;
  emptyText?: string;
}

export function TraceFacetGroup({
  facetKey, label, options, selected, onSelect, emptyText = '暂无候选值',
}: TraceFacetGroupProps) {
  return (
    <div data-slot="trace-facet" data-facet-key={facetKey}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-soft">{label}</span>
        <span className="truncate text-[10px] text-ink-faint" data-slot="trace-facet-selected">
          已选：{selected || '全部'}
        </span>
      </div>
      <div className="max-h-32 space-y-0.5 overflow-y-auto rounded-md border border-line bg-canvas p-1">
        {options.length === 0 && <div className="px-1.5 py-1 text-[11px] text-ink-faint">{emptyText}</div>}
        {options.map(option => {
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
                isSelected ? 'bg-primary-50 text-primary-700' : 'text-ink-soft hover:bg-surface'
              }`}
            >
              <i className={isSelected ? 'fas fa-check-square text-[10px]' : 'far fa-square text-[10px] text-ink-faint'} />
              <span className="min-w-0 flex-1 truncate" title={option}>{option}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default TraceFacetGroup;
