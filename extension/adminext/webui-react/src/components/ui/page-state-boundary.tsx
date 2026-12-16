import type { ReactNode } from 'react';

import EmptyState from '@/components/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * 两态页面边界：只负责 loading / empty，error 仍由数据层的 showToast / ErrorBanner 处理。
 * 边界只管 loading / empty 两态；空态通过 emptyState 内嵌下一步动作。
 */
export interface PageStateBoundaryProps {
  loading?: boolean;
  empty?: boolean;
  /** 自定义骨架，缺省为 3 行通用占位 */
  skeleton?: ReactNode;
  /** 自定义空态（建议传 <EmptyState action={...} />） */
  emptyState?: ReactNode;
  children: ReactNode;
  className?: string;
}

function DefaultSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="flex items-center gap-2.5 rounded-lg border border-line bg-canvas p-3">
          <Skeleton className="w-7 h-7 rounded-md flex-shrink-0" />
          <div className="flex-1 min-w-0 space-y-1.5">
            <Skeleton className="h-3 rounded w-24" />
            <Skeleton className="h-2 rounded w-40" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PageStateBoundary({
  loading, empty, skeleton, emptyState, children, className,
}: PageStateBoundaryProps) {
  if (loading) {
    return <div data-slot="page-state-loading" aria-busy="true" className={className}>{skeleton ?? <DefaultSkeleton />}</div>;
  }
  if (empty) {
    return (
      <div data-slot="page-state-empty" className={cn('p-4', className)}>
        {emptyState ?? <EmptyState title="暂无数据" size="md" />}
      </div>
    );
  }
  return <>{children}</>;
}
