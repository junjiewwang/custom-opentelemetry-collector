import { forwardRef, useId, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: string;
  mono?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, error, mono, id, ...props }, ref) => {
    // 没传 id 时用 useId 兜底，错误文案仍然与 aria-describedby 稳定关联。
    const fallbackId = useId();
    const errorId = `${id ?? fallbackId}-error`;
    return (
      <div className="w-full">
        <input
          id={id}
          ref={ref}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(
            'flex h-10 w-full rounded-ui border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted',
            'focus-visible:border-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/40',
            'disabled:cursor-not-allowed disabled:bg-canvas disabled:text-ink-muted',
            mono && 'font-mono text-[13px]',
            error && 'border-danger-500 focus-visible:ring-danger-500/40',
            className,
          )}
          {...props}
        />
        {error && (
          <p id={errorId} className="mt-1.5 text-xs text-danger-700 dark:text-danger-300" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  },
);
Input.displayName = 'Input';
