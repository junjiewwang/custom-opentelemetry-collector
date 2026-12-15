/**
 * FilterTags — 可单删的筛选条件回显
 *
 * 生效条件渲染成可单独删除的 Tag，用户不必回到表单里找对应输入框。
 *
 * 纯展示组件：删除后的 state 更新、URL 同步与重新查询都由调用方负责，
 * 组件本身不持有筛选状态，也不假定筛选条件来自 URL 还是本地 state。
 * 无条件时返回 null，不影响既有页面骨架与视觉基线。
 */

import { cn } from '@/lib/utils';

export interface FilterTagItem {
  /** 与 URL 参数名 / 调用方 state 对应的键 */
  key: string;
  label: string;
  value: string;
}

export interface FilterTagsProps {
  tags: FilterTagItem[];
  onRemove: (key: string) => void;
  onClear: () => void;
  className?: string;
  /** 汇总区标题；默认「筛选条件」，Traces 页用「生效条件」避免与左栏分组同名 */
  label?: string;
}

export function FilterTags({ tags, onRemove, onClear, className, label = '筛选条件' }: FilterTagsProps) {
  if (tags.length === 0) return null;
  return (
    <div
      data-slot="filter-tags"
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      <span className="text-xs text-ink-muted whitespace-nowrap">{label}</span>
      {tags.map(tag => (
        <span
          key={tag.key}
          data-slot="filter-tag"
          data-filter-key={tag.key}
          className="inline-flex max-w-[280px] items-center gap-1.5 rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft"
        >
          <span className="flex-shrink-0 text-ink-muted">{tag.label}:</span>
          <span className="truncate font-medium" title={tag.value}>{tag.value}</span>
          <button
            type="button"
            data-slot="filter-tag-remove"
            aria-label={`移除筛选 ${tag.label}`}
            onClick={() => onRemove(tag.key)}
            className="ml-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-ink-muted transition-colors hover:bg-line-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <i className="fas fa-times text-[10px]" />
          </button>
        </span>
      ))}
      {tags.length > 1 && (
        <button
          type="button"
          data-slot="filter-tags-clear"
          onClick={onClear}
          className="ml-1 min-h-[24px] px-1 text-xs text-primary-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:text-primary-200"
        >
          清空筛选
        </button>
      )}
    </div>
  );
}

export default FilterTags;
