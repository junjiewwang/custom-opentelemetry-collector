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
  compact: 'flex border-b border-gray-100 bg-canvas/50',
};

const buttonClass: Record<TabsVariant, string> = {
  underline: '-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
  segmented: 'px-4 py-2 rounded-md text-sm font-medium transition',
  compact: 'flex items-center gap-2 px-4 py-3 text-xs font-medium border-b-2 transition',
};

const activeClass: Record<TabsVariant, string> = {
  underline: 'border-primary-600 text-primary-700',
  segmented: 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm',
  compact: 'border-blue-500 text-blue-700 bg-surface',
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

  return (
    <div role="tablist" aria-label={ariaLabel} className={cn(containerClass[variant], className)}>
      {items.map((item) => {
        const isActive = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(item.id)}
            className={cn(
              buttonClass[variant],
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
              isActive ? activeClass[variant] : inactiveClass[variant],
            )}
          >
            {item.icon && <i className={iconClass(item.icon)} />}
            {item.label}
            {typeof item.badge === 'number' && item.badge > 0 && (
              <span className={cn(
                'px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                isActive ? 'bg-blue-100 text-blue-700' : 'bg-line text-ink-soft',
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
