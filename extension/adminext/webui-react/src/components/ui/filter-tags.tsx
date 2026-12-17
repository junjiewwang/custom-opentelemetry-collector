/**
 * FilterTags — 可单删的筛选条件回显
 *
 * 生效条件渲染成可单独删除的 Tag，用户不必回到表单里找对应输入框。
 *
 * 纯展示组件：删除后的 state 更新、URL 同步与重新查询都由调用方负责，
 * 组件本身不持有筛选状态，也不假定筛选条件来自 URL 还是本地 state。
 * 无条件时返回 null，不影响既有页面骨架与视觉基线。
 */

import { useEffect, useRef } from 'react';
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
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);

  // 等调用方提交新的 tags 后再找目标按钮，避免在旧 DOM 上聚焦一个随即被卸载的节点。
  useEffect(() => {
    if (pendingFocus.current === null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    const root = rootRef.current;
    if (!root) return;
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-slot="filter-tag-remove"]')];
    const next = buttons[Math.min(index, buttons.length - 1)]
      ?? root.querySelector<HTMLButtonElement>('[data-slot="filter-tags-clear"]');
    next?.focus();
  }, [tags]);

  if (tags.length === 0) return null;

  // 单删后该按钮自身消失，把焦点交给同位置的下一个 chip（或最后一个），
  // 键盘用户不必从页面开头重新 Tab。清空后整个汇总区消失，按既有边界交给调用方。
  const removeAt = (key: string, index: number) => {
    pendingFocus.current = index;
    onRemove(key);
  };

  return (
    <div
      ref={rootRef}
      data-slot="filter-tags"
      role="group"
      aria-label={label}
      aria-live="polite"
      aria-atomic="false"
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      <span className="text-xs text-ink-muted whitespace-nowrap">{label}</span>
      {tags.map((tag, index) => (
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
            onClick={() => removeAt(tag.key, index)}
            className="ml-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-ink-muted transition-colors hover:bg-line-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <i aria-hidden="true" className="fas fa-times text-[10px]" />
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
