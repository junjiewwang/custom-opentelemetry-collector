/**
 * MetricVariableBar — Grafana 式 ad hoc filter 变量栏
 *
 * 顶部变量（key = value / key != value）作用于整页：所有面板、Query 视图与
 * 指标预览网格的查询参数。key 来自 /metrics/labels，value 来自
 * /metrics/labels/{key}/values，与 Grafana 的 query 变量取值一致。
 */

import { useEffect, useState } from 'react';
import { apiClient } from '@/api/client';
import type { AdHocFilter } from '../utils/filters';

export interface MetricVariableBarProps {
  filters: AdHocFilter[];
  onChange: (filters: AdHocFilter[]) => void;
  labelNames: string[];
}

export function MetricVariableBar({ filters, onChange, labelNames }: MetricVariableBarProps) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [op, setOp] = useState<'=' | '!='>('=');
  const [value, setValue] = useState('');
  const [values, setValues] = useState<string[]>([]);

  useEffect(() => {
    if (!key) { setValues([]); setValue(''); return; }
    let cancelled = false;
    void apiClient.getMetricLabelValues(key)
      .then(resp => { if (!cancelled) setValues(resp.data ?? []); })
      .catch(() => { if (!cancelled) setValues([]); });
    return () => { cancelled = true; };
  }, [key]);

  const add = () => {
    if (!key || !value) return;
    onChange([...filters.filter(f => !(f.key === key && f.value === value && f.op === op)), { key, op, value }]);
    setOpen(false); setKey(''); setOp('='); setValue('');
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2" data-slot="metric-variable-bar">
      <span className="text-xs font-medium text-ink-muted">Filters</span>
      {filters.map((f, i) => (
        <span
          key={`${f.key}:${f.op}:${f.value}:${i}`}
          data-slot="metric-adhoc-chip"
          data-key={f.key}
          data-op={f.op}
          className="inline-flex items-center gap-1.5 rounded-md border border-primary-200 bg-primary-50 px-2 py-1 text-xs text-primary-700"
        >
          <span className="font-mono">{f.key} {f.op} {f.value}</span>
          <button type="button" data-slot="metric-adhoc-remove"
            onClick={() => onChange(filters.filter((_, j) => j !== i))}
            aria-label={`移除筛选 ${f.key}`}
            className="ml-0.5 text-primary-400 hover:text-primary-700"><i className="fas fa-times text-[10px]" />
          </button>
        </span>
      ))}
      <button type="button" data-slot="metric-adhoc-toggle" aria-expanded={open}
        onClick={() => { setOpen(v => !v); setKey(labelNames[0] ?? ''); }}
        className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft hover:bg-line-strong">
        <i className="fas fa-plus text-[10px] mr-1" />Add filter
      </button>

      {open && (
        <div className="flex flex-wrap items-center gap-2" data-slot="metric-adhoc-editor">
          <select aria-label="Filter label" value={key} onChange={e => { setKey(e.target.value); setValue(''); }}
            data-slot="metric-adhoc-key" className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft">
            <option value="">label...</option>
            {labelNames.map(k => <option key={k} value={k}>{k}</option>)}
          </select>
          <select aria-label="Filter operator" value={op} onChange={e => setOp(e.target.value as '=' | '!=')}
            data-slot="metric-adhoc-op" className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft">
            <option value="=">=</option><option value="!=">!=</option>
          </select>
          <select aria-label="Filter value" value={value} onChange={e => setValue(e.target.value)}
            data-slot="metric-adhoc-value" className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft">
            <option value="">value...</option>
            {values.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
          <button type="button" data-slot="metric-adhoc-add" onClick={add}
            className="rounded-md bg-primary-600 px-2 py-1 text-xs text-white hover:bg-primary-700">Add</button>
        </div>
      )}
    </div>
  );
}

export default MetricVariableBar;
