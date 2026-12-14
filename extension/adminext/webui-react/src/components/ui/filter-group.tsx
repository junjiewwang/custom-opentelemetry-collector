/**
 * FilterGroup — 左侧筛选栏的可折叠分组
 *
 * 分区顺序固定，折叠状态由组件本地持有；内容由调用方传入，
 * 组件不改筛选条件的 DOM 标记与顺序。
 */

import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface FilterGroupProps {
  title: string;
  badge?: number;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

export function FilterGroup({ title, badge, defaultOpen = true, children, className }: FilterGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      data-slot="filter-group"
      className={cn('mt-3 border-t border-line pt-3 first:mt-0 first:border-t-0 first:pt-0', className)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="flex min-h-[28px] w-full items-center gap-2 rounded px-1 -mx-1 text-xs font-semibold uppercase tracking-wide text-ink-muted transition-colors hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
      >
        {title}
        {typeof badge === 'number' && badge > 0 && (
          <span className="rounded-full bg-canvas px-1.5 text-[10px] font-medium text-ink-soft">{badge}</span>
        )}
        <i className={`fas fa-chevron-${open ? 'up' : 'down'} ml-auto text-[10px] text-ink-faint`} />
      </button>
      {open && <div data-slot="filter-group-body" className="mt-3">{children}</div>}
    </section>
  );
}

export default FilterGroup;
