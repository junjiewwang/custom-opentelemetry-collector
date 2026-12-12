import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * 表格操作区约定：结果集的统计/操作信息固定在表格卡片之上，
 * 不承载页头级控件，也不承载导出等结果集之外的能力。
 */
export interface TableActionPanelProps {
  actions?: ReactNode;
  className?: string;
}

export function TableActionPanel({ actions, className }: TableActionPanelProps) {
  return (
    <div data-slot="table-action-panel" className={cn('border-b border-line bg-surface px-4 py-3', className)}>
      {actions && (
        <div data-slot="table-actions" className="flex flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}
