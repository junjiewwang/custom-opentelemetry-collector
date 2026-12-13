/**
 * TraceQuickFilters — 从当前真实结果聚合的快捷筛选
 *
 * 「点击即写筛选」：每个候选项本身就是一个筛选入口，点选后由调用方写入
 * 条件并触发重查，不需要再回表单里找对应输入框、也不需要点确认。
 */

import type { TraceListItem } from '@/types/trace';

export type QuickFilterKind = 'service' | 'operation';

export interface TraceQuickFiltersProps {
  traces: TraceListItem[];
  onPick: (kind: QuickFilterKind, value: string) => void;
}

function topBy(traces: TraceListItem[], key: 'rootSpanName' | 'rootServiceName', limit: number) {
  const counts = new Map<string, number>();
  for (const trace of traces) {
    const name = trace[key] || '(unknown)';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export function TraceQuickFilters({ traces, onPick }: TraceQuickFiltersProps) {
  if (traces.length === 0) {
    return (
      <p data-slot="trace-quick-filters" className="text-xs text-ink-faint">
        搜索结果出来后，这里会显示可点击的高频服务与接口。
      </p>
    );
  }
  const operations = topBy(traces, 'rootSpanName', 4);
  const services = topBy(traces, 'rootServiceName', 3);
  const errors = traces.filter(t => t.hasError).length;
  const max = Math.max(1, ...operations.map(o => o.count), ...services.map(s => s.count));

  const item = (kind: QuickFilterKind, name: string, count: number) => (
    <button
      key={kind + ':' + name}
      type="button"
      data-slot="trace-quick-filter"
      data-quick-kind={kind}
      title={`按 ${kind === 'service' ? '服务' : '接口'}筛选 ${name}`}
      onClick={() => onPick(kind, name)}
      className="group w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate text-primary-600 group-hover:underline">{name}</span>
        <span className="flex-shrink-0 font-medium text-ink-muted">{count}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-canvas">
        <div className="h-full rounded-full bg-primary-600" style={{ width: `${Math.max(4, (count / max) * 100)}%` }} />
      </div>
    </button>
  );

  return (
    <div data-slot="trace-quick-filters" className="space-y-3">
      <div>
        <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-ink-faint">接口</div>
        <div className="space-y-0.5">{operations.map(o => item('operation', o.name, o.count))}</div>
      </div>
      <div>
        <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-ink-faint">服务</div>
        <div className="space-y-0.5">{services.map(s => item('service', s.name, s.count))}</div>
      </div>
      {errors > 0 && (
        <div className="text-xs text-danger-600" data-slot="trace-quick-errors">
          结果中有 {errors} 条异常 Trace
        </div>
      )}
    </div>
  );
}

export default TraceQuickFilters;
