import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight',
  {
    variants: {
      tone: {
        neutral: 'border-line bg-canvas text-ink-muted dark:border-line-strong dark:bg-surface',
        blue: 'border-primary-200 bg-primary-50 text-primary-700 dark:border-primary-800 dark:bg-primary-900/40 dark:text-primary-200',
        amber: 'border-warning-100 bg-warning-50 text-warning-700 dark:border-warning-800 dark:bg-warning-900/40 dark:text-warning-200',
        green: 'border-success-100 bg-success-50 text-success-700 dark:border-success-800 dark:bg-success-900/40 dark:text-success-300',
        red: 'border-danger-100 bg-danger-50 text-danger-600 dark:border-danger-800 dark:bg-danger-900/40 dark:text-danger-300',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone, className }))} {...props} />;
}
