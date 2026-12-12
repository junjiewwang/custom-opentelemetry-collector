import type { HTMLAttributes } from 'react';

import { cn } from '@/lib/utils';

/**
 * 统一的加载占位。宽高、圆角、flex 行为由 className 提供；
 * 渐变与动画仍来自 index.css 的 .skeleton-shimmer（随 html.dark 切换语义色）。
 */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('skeleton-shimmer', className)} {...props} />;
}
