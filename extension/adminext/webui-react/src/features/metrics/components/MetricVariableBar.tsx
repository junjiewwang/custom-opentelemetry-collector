/**
 * MetricVariableBar — Grafana 式 ad hoc filter 变量栏
 *
 * 顶部变量（key = value / key != value）作用于整页：所有面板、Query 视图与
 * 指标预览网格的查询参数。key 来自 /metrics/labels，value 来自
 * /metrics/labels/{key}/values，与 Grafana 的 query 变量取值一致。
 */

import { useEffect, useState, useRef, useId, type KeyboardEvent } from 'react';
import { apiClient } from '@/api/client';
import type { AdHocFilter } from '../utils/filters';

export interface MetricVariableBarProps {
  filters: AdHocFilter[];
  onChange: (filters: AdHocFilter[]) => void;
  labelNames: string[];
  /** 候选值按当前 Application + 时间窗隔离（可选，缺省保持旧口径） */
  appId?: string;
  start?: number;
  end?: number;
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

export function MetricVariableBar({ filters, onChange, labelNames, appId, start, end }: MetricVariableBarProps) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [op, setOp] = useState<'=' | '!='>('=');
  const [value, setValue] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [valuesLoading, setValuesLoading] = useState(false);
  const editorId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!key) { setValues([]); setValue(''); setValuesLoading(false); return; }
    let cancelled = false;
    setValuesLoading(true);
    void apiClient.getMetricLabelValues(key, start, end, appId)
      .then(resp => { if (!cancelled) setValues(resp.data ?? []); })
      .catch(() => { if (!cancelled) setValues([]); })
      .finally(() => { if (!cancelled) setValuesLoading(false); });
    return () => { cancelled = true; };
  }, [key, appId, start, end]);

  // 关闭编辑器/删除 chip 后把焦点放回触发按钮，键盘用户不必从头 Tab。
  const closeEditor = (returnFocus = false) => {
    setOpen(false); setKey(''); setOp('='); setValue('');
    if (returnFocus) requestAnimationFrame(() => toggleRef.current?.focus());
  };

  const add = () => {
    if (!key || !value || valuesLoading) return;
    onChange([...filters.filter(f => !(f.key === key && f.value === value && f.op === op)), { key, op, value }]);
    closeEditor(true);
  };

  const onEditorKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeEditor(true);
    }
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 [@media(max-height:940px)]:mb-3"
      data-slot="metric-variable-bar" role="group" aria-label="指标临时筛选"
      onKeyDown={onEditorKeyDown}>
      <span className="text-xs font-medium text-ink-muted">Filters</span>
      {filters.map((f, i) => (
        <span
          key={`${f.key}:${f.op}:${f.value}:${i}`}
          data-slot="metric-adhoc-chip"
          data-key={f.key}
          data-op={f.op}
          className="inline-flex items-center gap-1.5 rounded-md border border-primary-200 bg-primary-50 px-2 py-1 text-xs text-primary-700 dark:border-primary-700 dark:bg-primary-900/30 dark:text-primary-200"
        >
          <span className="font-mono">{f.key} {f.op} {f.value}</span>
          <button type="button" data-slot="metric-adhoc-remove"
            onClick={() => {
              onChange(filters.filter((_, j) => j !== i));
              requestAnimationFrame(() => toggleRef.current?.focus());
            }}
            aria-label={`移除筛选 ${f.key}`}
            className={`ml-0.5 text-primary-700 hover:text-primary-900 dark:text-primary-200 dark:hover:text-primary-100 ${FOCUS_RING}`}>
            <i aria-hidden="true" className="fas fa-times text-[10px]" />
          </button>
        </span>
      ))}
      <button type="button" ref={toggleRef} data-slot="metric-adhoc-toggle" aria-expanded={open}
        aria-controls={open ? editorId : undefined}
        onClick={() => {
          if (open) { closeEditor(); return; }
          setOpen(true); setKey(labelNames[0] ?? '');
        }}
        className={`rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft hover:bg-line-strong ${FOCUS_RING}`}>
        <i aria-hidden="true" className="fas fa-plus text-[10px] mr-1" />Add filter
      </button>

      {open && (
        <div className="flex flex-wrap items-center gap-2" data-slot="metric-adhoc-editor"
          id={editorId} role="group" aria-label="添加临时筛选"
          aria-busy={valuesLoading || undefined}>
          <select aria-label="Filter label" value={key} onChange={e => { setKey(e.target.value); setValue(''); }}
            data-slot="metric-adhoc-key" className={`rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft ${FOCUS_RING}`}>
            <option value="">label...</option>
            {labelNames.map(k => <option key={k} value={k}>{k}</option>)}
          </select>
          <select aria-label="Filter operator" value={op} onChange={e => setOp(e.target.value as '=' | '!=')}
            data-slot="metric-adhoc-op" className={`rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft ${FOCUS_RING}`}>
            <option value="=">=</option><option value="!=">!=</option>
          </select>
          <select aria-label="Filter value" value={value} onChange={e => setValue(e.target.value)}
            data-slot="metric-adhoc-value" aria-busy={valuesLoading || undefined}
            className={`rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink-soft ${FOCUS_RING}`}>
            <option value="">{valuesLoading ? '加载候选值…' : 'value...'}</option>
            {values.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
          <button type="button" data-slot="metric-adhoc-add" onClick={add}
            disabled={!key || !value || valuesLoading}
            className={`rounded-md bg-primary-600 px-2 py-1 text-xs text-white hover:bg-primary-700 disabled:opacity-50 ${FOCUS_RING}`}
          >Add</button>
        </div>
      )}
    </div>
  );
}

export default MetricVariableBar;
