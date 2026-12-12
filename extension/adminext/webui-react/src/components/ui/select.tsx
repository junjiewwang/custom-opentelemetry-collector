import { forwardRef } from 'react';
import type { SelectHTMLAttributes } from 'react';

import { cn } from '@/lib/utils';

/** Shared select styling; consumers override size/layout through className. */
export const selectClass =
  'rounded-ui border border-line bg-surface px-3 text-sm text-ink ' +
  'focus-visible:border-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-100';

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement>;

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, ...props }, ref) => (
    <select ref={ref} className={cn(selectClass, 'h-9', className)} {...props} />
  ),
);
Select.displayName = 'Select';
