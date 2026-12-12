import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import { statusToneBg, type StatusTone } from '@/lib/statusTone';
import { cn } from '@/lib/utils';

export interface StatCardProps {
  label: string;
  value: ReactNode;
  /** Semantic dot tone; the class mapping lives in statusToneBg. */
  dotTone?: StatusTone;
  className?: string;
}

/** Compact card with a label and a monospaced, tabular figure. */
export function StatCard({ label, value, dotTone, className }: StatCardProps) {
  return (
    <Card className={cn('px-4 py-3', className)}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {dotTone && <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', statusToneBg[dotTone])} />}
          <span className="text-xs font-medium text-ink-muted">{label}</span>
        </div>
        <span className="font-mono text-xl font-semibold tabular-nums text-ink">{value}</span>
      </div>
    </Card>
  );
}

export interface StatValueProps {
  label: string;
  value: ReactNode;
  className?: string;
}

/** Borderless label + figure pair for use inside an existing card/grid. */
export function StatValue({ label, value, className }: StatValueProps) {
  return (
    <div className={cn('text-center', className)}>
      <div className="text-[11px] uppercase tracking-wide text-ink-muted">{label}</div>
      <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">{value}</div>
    </div>
  );
}
