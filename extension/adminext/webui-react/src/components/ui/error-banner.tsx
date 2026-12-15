import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

export interface ErrorBannerProps {
  children: ReactNode;
  /** When provided, renders a dismiss control on the right. */
  onDismiss?: () => void;
  dismissLabel?: string;
}

/** Shared inline error strip for token-styled pages. */
export function ErrorBanner({ children, onDismiss, dismissLabel = '关闭' }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-ui border border-danger-100 bg-danger-50 px-4 py-3 text-sm text-danger-700 dark:border-danger-800 dark:bg-danger-900/30 dark:text-danger-300"
    >
      <span>{children}</span>
      {onDismiss && (
        <Button variant="ghost" size="sm" onClick={onDismiss}
          className="text-danger-700 hover:bg-danger-100 hover:text-danger-800 dark:text-danger-300 dark:hover:bg-danger-900/40 dark:hover:text-danger-200">
          {dismissLabel}
        </Button>
      )}
    </div>
  );
}
