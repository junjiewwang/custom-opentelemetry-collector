/**
 * PageHeader — 全站统一的页面头部契约
 *
 * 职责：把 title / subtitle / operation 的位置约定固定下来，
 * 把「标题 / 描述 / 图标 / 操作区」的位置固定下来，页面只负责内容。
 * 操作区（时间范围、自动刷新、全局筛选、帮助、导出）统一通过 actions 传入，
 * 保证用户在任何页面都能在相同位置找到这些控件。
 * 文字色统一使用上游语义令牌 ink / ink-muted，不随系统深色模式漂移。
 *
 * 三种形态：
 * - default：标准大标题页头，带 mb-6 间距
 * - token：设计令牌体系的页面头（h1 + eyebrow + text-ink 等），间距由父容器控制
 * - compact：紧凑工具栏中的标题片段（inline）；传入 actions 时升级为单行操作栏，
 *   由 PageHeader 承担左右分布，页面不再各自写 flex-1 占位
 * - spacing="none"：由外层容器（如 space-y-*）控制间距
 *
 * @example
 * <PageHeader title="Traces" icon="fas fa-route" description="Search traces"
 *   actions={<><TimeRangeControl ... /><RefreshButton /></>} />
 */

import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: string;
  /** 设计令牌体系页面头（h1 + eyebrow），用于已按新 UI 规范重做的页面 */
  variant?: 'default' | 'token';
  /** Small uppercase label above the title, used by the token variant */
  eyebrow?: string;
  /** Font Awesome class, e.g. "fas fa-route" */
  icon?: string;
  /** Controls rendered on the right side of the header */
  actions?: ReactNode;
  /** Content rendered before the title, e.g. a back link */
  leading?: ReactNode;
  /** Inline title fragment for single-row toolbars; keeps surrounding layout intact */
  compact?: boolean;
  /** Set to "none" when the parent container already provides spacing */
  spacing?: 'default' | 'none';
  className?: string;
}

export default function PageHeader({
  title,
  description,
  variant = 'default',
  eyebrow,
  icon,
  actions,
  leading,
  compact = false,
  spacing = 'default',
  className = '',
}: PageHeaderProps) {
  if (variant === 'token') {
    return (
      <header className={`flex flex-wrap items-end justify-between gap-4 ${className}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            {leading}
            <div>
              {eyebrow && (
                <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary-700 dark:text-primary-300">
                  {eyebrow}
                </div>
              )}
              <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">
                {icon && <i className={`${icon} mr-2`} />}
                {title}
              </h1>
            </div>
          </div>
          {description && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-muted">{description}</p>}
        </div>
        {actions && <div data-slot="actions" className="flex items-center gap-2">{actions}</div>}
      </header>
    );
  }

  const compactTitle = (
    <div className="flex min-w-0 items-center gap-3">
      {leading}
      <div className="min-w-0">
        <h2 className="text-base font-bold text-ink whitespace-nowrap flex items-center gap-2">
          {icon && <i className={icon} />}
          {title}
        </h2>
        {description && <p className="text-[11px] text-ink-muted mt-0.5">{description}</p>}
      </div>
    </div>
  );

  if (compact) {
    if (!actions) return <div className={`min-w-0 ${className}`}>{compactTitle}</div>;
    return (
      <div className={`flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:gap-4 ${className}`}>
        {compactTitle}
        <div data-slot="actions" className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-3">
          {actions}
        </div>
      </div>
    );
  }

  const margin = spacing === 'default' ? 'mb-6' : '';

  return (
    <div className={`flex items-start justify-between gap-4 ${margin} ${className}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-3">
          {leading}
          <h2 className="text-2xl font-bold text-ink flex items-center gap-3">
            {icon && <i className={`${icon} text-primary-600`} />}
            {title}
          </h2>
        </div>
        {description && <p className="text-ink-muted mt-1 text-sm">{description}</p>}
      </div>
      {actions && <div data-slot="actions" className="flex flex-wrap min-w-0 items-center justify-end gap-3 pt-1">{actions}</div>}
    </div>
  );
}
