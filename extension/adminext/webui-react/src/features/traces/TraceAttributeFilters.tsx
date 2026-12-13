/**
 * TraceAttributeFilters — 左侧筛选栏的属性维度筛选
 *
 * 候选值来自自有 tag-values 端点（真实后端数据），点击某个值即生成
 * 对应的 TraceQL 语句并交给上层写入语句区触发重查，不需要手工拼条件。
 */

import { useEffect, useState } from 'react';
import { apiClient } from '@/api/client';

interface Dimension {
  tagKey: string;
  label: string;
  qlField: string;
  quote: boolean;
}

const DIMENSIONS: Dimension[] = [
  { tagKey: 'service.name', label: '服务', qlField: 'resource.service.name', quote: true },
  { tagKey: 'name', label: '接口名', qlField: 'name', quote: true },
  { tagKey: 'http.method', label: 'HTTP 方法', qlField: 'http.method', quote: true },
  { tagKey: 'status.code', label: '状态码', qlField: 'status.code', quote: true },
  { tagKey: 'span.kind', label: '调用角色', qlField: 'kind', quote: false },
];

export interface TraceAttributeFiltersProps {
  start: number;
  end: number;
  onPick: (statement: string) => void;
}

export function TraceAttributeFilters({ start, end, onPick }: TraceAttributeFiltersProps) {
  const [active, setActive] = useState<string | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setValues([]);
    void apiClient.getTraceTagValues(active, start, end)
      .then(resp => { if (!cancelled) setValues(resp.data ?? []); })
      .catch(() => { if (!cancelled) setError('候选值加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active, start, end]);

  const dimension = DIMENSIONS.find(d => d.tagKey === active);
  const pick = (value: string) => {
    if (!dimension) return;
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    onPick(`{ ${dimension.qlField} = ${dimension.quote ? `"${escaped}"` : escaped} }`);
  };

  return (
    <div data-slot="trace-attribute-filters" className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {DIMENSIONS.map(d => (
          <button
            key={d.tagKey}
            type="button"
            data-slot="trace-attribute-dimension"
            data-attribute-key={d.tagKey}
            aria-pressed={active === d.tagKey}
            onClick={() => setActive(prev => prev === d.tagKey ? null : d.tagKey)}
            className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
              active === d.tagKey
                ? 'border-primary-400 bg-primary-50 text-primary-700'
                : 'border-line bg-surface text-ink-soft hover:border-primary-400'
            }`}
          >
            {d.label}
          </button>
        ))}
      </div>
      {active && (
        <div className="rounded-md border border-line bg-canvas p-2" data-slot="trace-attribute-values">
          {loading && <div className="text-[11px] text-ink-muted">加载候选值…</div>}
          {error && <div className="text-[11px] text-danger-600">{error}</div>}
          {!loading && !error && values.length === 0 && (
            <div className="text-[11px] text-ink-faint">当前时间范围没有候选值</div>
          )}
          <div className="max-h-40 space-y-0.5 overflow-y-auto">
            {values.slice(0, 12).map(value => (
              <button
                key={value}
                type="button"
                data-slot="trace-attribute-value"
                data-value={value}
                onClick={() => pick(value)}
                title={`生成语句筛选 ${value}`}
                className="block w-full truncate rounded px-1.5 py-1 text-left text-[11px] text-primary-600 hover:bg-surface hover:underline"
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default TraceAttributeFilters;
