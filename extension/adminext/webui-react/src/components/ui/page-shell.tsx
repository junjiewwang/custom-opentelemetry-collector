import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** Shared page frame for token-styled surfaces: canvas background + centered column. */
export function PageShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="min-h-full bg-canvas p-6 lg:p-8">
      <div className={cn('mx-auto max-w-6xl space-y-5', className)}>{children}</div>
    </div>
  );
}
