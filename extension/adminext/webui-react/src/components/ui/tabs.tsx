import { useId, useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';

export interface TabItem {
  id: string;
  label: string;
  /** Optional Font Awesome icon class. */
  icon?: string;
  /** Optional numeric count rendered as a badge. */
  badge?: number;
}

/** 三种已存在的页面形态：下划线、分段控件、带图标/计数的紧凑下划线。 */
export type TabsVariant = 'underline' | 'segmented' | 'compact';

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name for the tablist; must describe the consuming screen. */
  ariaLabel?: string;
  variant?: TabsVariant;
  /** Extra classes for the tablist container (spacing, width, ...). */
  className?: string;
}

const containerClass: Record<TabsVariant, string> = {
  underline: 'flex gap-1 border-b border-line',
  segmented: 'flex items-center gap-1 bg-canvas rounded-lg p-1 w-fit',
  compact: 'flex overflow-x-auto border-b border-line bg-canvas/50',
};

const buttonClass: Record<TabsVariant, string> = {
  underline: '-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
  segmented: 'px-4 py-2 rounded-md text-sm font-medium transition',
  compact: 'flex items-center gap-2 px-4 py-3 text-xs font-medium border-b-2 transition',
};

const activeClass: Record<TabsVariant, string> = {
  underline: 'border-primary-600 text-primary-700 dark:border-primary-300 dark:text-primary-200',
  segmented: 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm',
  compact: 'border-primary-600 text-primary-700 bg-surface dark:border-primary-300 dark:text-primary-200',
};

const inactiveClass: Record<TabsVariant, string> = {
  underline: 'border-transparent text-ink-muted hover:text-ink',
  segmented: 'text-ink-muted hover:text-ink',
  compact: 'border-transparent text-ink-muted hover:text-ink hover:bg-canvas',
};

export function Tabs({
  items, value, onChange, ariaLabel = 'Sections', variant = 'underline', className,
}: TabsProps) {
  const iconClass = (icon: string): string =>
    cn(icon, variant === 'compact' ? 'text-[10px]' : 'mr-2');

  // APG tabs 的键盘子集：roving tabIndex + 方向键/Home/End 自动激活。
  // 起点取「当前聚焦的页签」而非选中项：非选中页签被程序聚焦时，
  // 方向键也应相对焦点移动，否则会按选中项索引跳错一格。
  const baseId = useId().replace(/:/g, '');
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (items.length === 0) return;
    const focused = (e.target as HTMLElement).closest('[role="tab"]');
    const focusedIndex = focused ? items.findIndex(item => item.id === focused.id.replace(`${baseId}-tab-`, '')) : -1;
    const index = focusedIndex >= 0 ? focusedIndex : items.findIndex(item => item.id === value);
    let next: number;
    switch (e.key) {
      case 'ArrowRight': next = (index + 1) % items.length; break;
      case 'ArrowLeft': next = (index - 1 + items.length) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    e.preventDefault();
    const item = items[next];
    if (!item) return;
    onChange(item.id);
    tabRefs.current[item.id]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(containerClass[variant], className)}
    >
      {items.map((item) => {
        const isActive = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${baseId}-tab-${item.id}`}
            ref={el => { tabRefs.current[item.id] = el; }}
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cn(
              buttonClass[variant],
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
              isActive ? activeClass[variant] : inactiveClass[variant],
            )}
          >
            {item.icon && <i aria-hidden="true" className={iconClass(item.icon)} />}
            {item.label}
            {typeof item.badge === 'number' && item.badge > 0 && (
              <span className={cn(
                'px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                isActive
                  ? 'bg-primary-100 text-primary-800 dark:bg-primary-900/40 dark:text-primary-200'
                  : 'bg-line text-ink-soft',
              )}>
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
