/**
 * PanelCard — 图表/结果区的统一卡壳
 *
 * 卡壳结构：标题 + 灰副标题在左，操作区在右，
 * 标题、副标题、右侧操作、内容区的位置固定下来，页面不再各写一次手写 div。
 *
 * 用 <section> 而非 <div>，避免与 tests/baseline.ts 采集「第一张 bg-surface div」的
 * 视觉基线选择器互相干扰；语义上也表明这是内容分区。
 */

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface PanelCardProps {
  title: string;
  description?: string;
  /** 右侧操作区（计数、排序、导出、全屏等） */
  actions?: ReactNode;
  children: ReactNode;
  /** 结果列表场景：内容贴边、分割线贯通，外框不加内边距 */
  flush?: boolean;
  /** 取数中：让辅助技术知道内容正在更新 */
  busy?: boolean;
  className?: string;
}

export function PanelCard({ title, description, actions, children, flush, busy, className }: PanelCardProps) {
  return (
    <section
      data-slot="panel-card"
      aria-busy={busy || undefined}
      className={cn('mb-6 rounded-xl border border-line bg-surface shadow-sm', flush ? 'overflow-hidden' : 'p-4', className)}
    >
      <div className={cn('flex flex-wrap items-center justify-between gap-3', flush ? 'px-4 py-3' : 'mb-3')}>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink-soft">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-ink-muted">{description}</p>}
        </div>
        {actions && (
          <div data-slot="panel-actions" className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            {actions}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

export default PanelCard;
