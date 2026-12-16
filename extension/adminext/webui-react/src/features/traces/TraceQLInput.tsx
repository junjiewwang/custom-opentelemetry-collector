/**
 * TraceQLInput — 带智能提示下拉与轻量语法校验的语句输入框
 *
 * 候选按输入上下文分三段：字段名 → 运算符 → 该字段的真实候选值。
 * 字段是 TraceQL 表达式名，不等于存储里的 tag key，因此每个字段声明
 * 取值方式：tagKey 走自有 tag-values 端点（当前时间范围的真实数据），
 * values 是内在字段（status/kind/duration）的内置枚举。
 * 下拉自带搜索框，键入即过滤候选；校验是即时的轻量检查，最终正确性
 * 仍由后端 TraceQL parser 保证。
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { apiClient } from '@/api/client';

interface FieldDef {
  key: string;
  label: string;
  /** 从 tag-values 端点取候选值时使用的存储 tag key */
  tagKey?: string;
  /** 内在字段的内置枚举（后端没有对应 tag） */
  values?: string[];
  /** 取值是否需要引号；耗时、状态码、枚举一律不加引号 */
  quote?: boolean;
}

const KINDS = ['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'];
const FIELDS: FieldDef[] = [
  { key: 'resource.service.name', label: '服务名', tagKey: 'service.name', quote: true },
  { key: 'name', label: '接口名', tagKey: 'name', quote: true },
  { key: 'status', label: '状态', values: ['unset', 'ok', 'error'] },
  { key: 'kind', label: '调用角色', values: KINDS },
  { key: 'duration', label: '耗时', values: ['1ms', '10ms', '100ms', '500ms', '1s', '5s'] },
  { key: 'http.method', label: 'HTTP 方法', tagKey: 'http.method', quote: true },
  { key: 'http.status_code', label: 'HTTP 状态码', tagKey: 'http.status_code' },
  { key: 'status.code', label: '状态码', values: ['STATUS_CODE_UNSET', 'STATUS_CODE_OK', 'STATUS_CODE_ERROR'] },
  { key: 'span.kind', label: 'Span Kind', values: KINDS },
];
const OPERATORS = ['=', '!=', '=~', '>', '<', '>=', '<='];
const FIELD_KEYS = FIELDS.map(f => f.key);

export interface ValidationResult {
  ok: boolean;
  message: string;
}

/** 轻量语法校验：不重复实现完整 parser，只拦截明显错误与自有 API 不支持的语法。 */
/** 语句写到一半（尚未闭合）：不应拿去发请求，交给提示下拉继续补全。 */
export function isTraceQLDraft(raw: string): boolean {
  const value = raw.trim();
  return value.length > 0 && !value.endsWith('}');
}

export function validateTraceQL(raw: string): ValidationResult {
  const value = raw.trim();
  if (!value) return { ok: true, message: '' };
  if (!value.startsWith('{')) {
    return { ok: false, message: '语句需要用 { 开始' };
  }
  // 正在输入且尚未闭合是正常状态，交给智能提示继续补全，不报红。
  if (!value.endsWith('}')) {
    return { ok: true, message: '语句未完成，可从下拉提示继续补全' };
  }
  if ((value.match(/{/g) ?? []).length !== (value.match(/}/g) ?? []).length) {
    return { ok: false, message: '花括号没有配对' };
  }
  if ((value.match(/"/g) ?? []).length % 2 !== 0) {
    return { ok: false, message: '引号没有闭合' };
  }
  if (/(>>|&>>|\|)/.test(value)) {
    return { ok: false, message: '结构运算符与 pipeline 在自有 API 不支持' };
  }
  if (/traceDuration/i.test(value)) {
    return { ok: false, message: 'traceDuration 在自有 API 不支持，请用 duration' };
  }
  const conditions = value.slice(1, -1).split(/&&|\|\|/).map(s => s.trim()).filter(Boolean);
  if (conditions.length === 0) return { ok: true, message: '' };
  for (const condition of conditions) {
    if (!OPERATORS.some(op => condition.includes(op))) {
      return { ok: false, message: `条件「${condition}」缺少运算符` };
    }
    const field = condition.split(/\s*[=!~><]+\s*/)[0]?.trim().replace(/^\./, '');
    if (field && !FIELD_KEYS.includes(field) && !/^(resource|span|event)\./.test(condition)) {
      return { ok: false, message: `未知字段「${field}」` };
    }
  }
  return { ok: true, message: '语法有效' };
}

type SuggestionKind = 'field' | 'operator' | 'value';
interface Suggestion { kind: SuggestionKind; text: string; label: string }

export interface TraceQLInputProps {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  loading?: boolean;
  start: number;
  end: number;
  appId?: string;
}

export function TraceQLInput({ value, onChange, onRun, loading, start, end, appId }: TraceQLInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const [valueOptions, setValueOptions] = useState<string[]>([]);
  const [valuesLoading, setValuesLoading] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const validation = useMemo(() => validateTraceQL(value), [value]);

  // 当前输入所处阶段：字段 → 运算符 → 值
  const stage: SuggestionKind = value.trim() === '' || /\{\s*$/.test(value)
    ? 'field'
    : FIELD_KEYS.some(f => new RegExp(`${f.replace(/\./g, '\\.')}\\s*$`).test(value))
      ? 'operator'
      : /(=~|!=|>=|<=|=|>|<)\s*"?[^"]*$/.test(value)
        ? 'value'
        : 'field';

  // 取最近一个条件里的字段，不用 includes 猜，避免 status / status.code 互相误匹配。
  const activeField = useMemo(
    () => FIELDS.find(f => new RegExp(`(?:^|[\\s{&|])${f.key.replace(/\./g, '\\.')}\\s*(?:=~|!=|>=|<=|=|>|<)`).test(value)),
    [value],
  );
  useEffect(() => {
    if (stage !== 'value' || !activeField) return;
    if (activeField.values) {
      setValueOptions(activeField.values);
      setValuesLoading(false);
      return;
    }
    if (!activeField.tagKey) return;
    const tagKey = activeField.tagKey;
    let cancelled = false;
    setValuesLoading(true);
    setValueOptions([]);
    void apiClient.getTraceTagValues(tagKey, start, end, appId)
      .then(resp => { if (!cancelled) setValueOptions(resp.data ?? []); })
      .catch(() => { if (!cancelled) setValueOptions([]); })
      .finally(() => { if (!cancelled) setValuesLoading(false); });
    return () => { cancelled = true; };
  }, [stage, activeField, start, end, appId]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (stage === 'field') return FIELDS.map(f => ({ kind: 'field', text: f.key, label: f.label }));
    if (stage === 'operator') return OPERATORS.map(op => ({ kind: 'operator', text: op, label: '运算符' }));
    return valueOptions.map(v => ({ kind: 'value', text: v, label: activeField?.label ?? '候选值' }));
  }, [stage, valueOptions, activeField]);

  // 输入框里正在敲的尾串也能过滤提示；下拉搜索框的 query 优先。
  const tail = stage === 'value'
    ? value.match(/(=~|!=|>=|<=|=|>|<)\s*"?([^"]*)$/)?.[2] ?? ''
    : value.split(/(?:&&|\|\||\{|\s+)/).pop() ?? '';
  const filterText = (query || tail).trim().toLowerCase();
  const filtered = filterText
    ? suggestions.filter(s => s.text.toLowerCase().includes(filterText))
    : suggestions;
  const activeId = filtered.length ? `${listboxId}-opt-${active}` : undefined;

  const accept = (suggestion: Suggestion) => {
    if (suggestion.kind === 'field') {
      onChange(value.trim() ? `${value.replace(/\s*$/, '')} ${suggestion.text} ` : `{ ${suggestion.text} `);
    } else if (suggestion.kind === 'operator') {
      onChange(`${value.replace(/\s*$/, '')} ${suggestion.text} `);
    } else {
      const text = activeField?.quote ? `"${suggestion.text}"` : suggestion.text;
      // 只替换最后一个运算符之后的输入尾串，保留已写好的字段与前缀。
      const operatorTail = value.match(/(=~|!=|>=|<=|=|>|<)\s*"?[^"]*$/);
      const prefix = operatorTail
        ? value.slice(0, value.length - operatorTail[0].length) + operatorTail[1] + ' '
        : value.replace(/\s*$/, '');
      onChange(`${prefix}${text} }`);
      setOpen(false);
      setQuery('');
      return;
    }
    setOpen(true);
    setActive(0);
    setQuery('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (open && filtered.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => (i + 1) % filtered.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i - 1 + filtered.length) % filtered.length); return; }
      if (e.key === 'Enter') { e.preventDefault(); const picked = filtered[active]; if (picked) accept(picked); return; }
    }
    if (e.key === 'Enter' && e.currentTarget.getAttribute('data-slot') === 'traceql-input') {
      e.preventDefault();
      onRun();
    }
  };

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const stageLabel = stage === 'field' ? '字段' : stage === 'operator' ? '运算符' : '候选值';
  const sourceLabel = stage === 'value'
    ? activeField?.tagKey ? '当前时间范围的真实数据' : '内置枚举'
    : '';

  return (
    <div className="relative min-w-0 flex-1" ref={ref} data-slot="traceql-input-wrap">
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          onChange={e => { onChange(e.target.value); setOpen(true); setActive(0); setQuery(''); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder='{ resource.service.name = "customcol" && duration > 1ms }'
          aria-label="TraceQL 语句"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          aria-activedescendant={open ? activeId : undefined}
          aria-describedby="traceql-validation"
          autoComplete="off"
          spellCheck={false}
          data-slot="traceql-input"
          aria-invalid={!validation.ok}
          className={`min-w-0 flex-1 rounded-lg border bg-canvas px-3 py-2 font-mono text-sm text-ink focus:ring-2 focus:ring-primary-500 ${
            validation.ok ? 'border-line focus:border-primary-500' : 'border-danger-100'
          }`}
        />
        <button
          type="button"
          data-slot="traceql-run"
          onClick={() => { if (!loading) onRun(); }}
          aria-disabled={loading || undefined}
          className={`flex-shrink-0 rounded-lg bg-primary-600 px-5 py-2 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 ${
            loading ? 'opacity-50 cursor-not-allowed' : 'hover:bg-primary-700'
          }`}
        >
          <i className="fas fa-play text-xs mr-1.5" />Run
        </button>
      </div>
      <div
        id="traceql-validation"
        data-slot="traceql-validation"
        role={validation.ok ? 'status' : 'alert'}
        data-valid={validation.ok}
        className={`mt-1 text-xs ${validation.ok ? 'text-ink-muted' : 'text-danger-600 dark:text-danger-300'}`}
      >
        {validation.message || (value ? '语法有效' : '输入 { 开始编写语句，或用左侧筛选条件')}
      </div>
      {open && (
        <div
          data-slot="traceql-suggestions"
          aria-busy={valuesLoading || undefined}
          className="absolute left-0 right-14 top-full z-30 mt-1 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
        >
          <div className="flex items-center gap-2 border-b border-line px-2 py-1.5">
            <i aria-hidden="true" className="fas fa-search text-[10px] text-ink-muted" />
            <input
              type="text"
              value={query}
              onChange={e => { setQuery(e.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
              aria-label="搜索语句候选"
              aria-controls={listboxId}
              aria-activedescendant={activeId}
              data-slot="traceql-suggestion-search"
              placeholder={`搜索${stageLabel}（键入即过滤）`}
              className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-ink-muted"
            />
            <span className="whitespace-nowrap font-sans text-[10px] text-ink-muted" data-slot="traceql-suggestion-meta">
              {stageLabel}{sourceLabel ? ` · ${sourceLabel}` : ''} · {filtered.length}
            </span>
          </div>
          <div id={listboxId} role="listbox" aria-label={`${stageLabel}候选`} aria-busy={valuesLoading || undefined} className="max-h-52 overflow-y-auto p-1">
            {valuesLoading && stage === 'value' && (
              <div className="px-2 py-1.5 text-[11px] text-ink-muted">加载候选值…</div>
            )}
            {!valuesLoading && filtered.length === 0 && (
              <div className="px-2 py-1.5 text-[11px] text-ink-muted">
                {stage === 'value' && !query && !tail ? '当前时间范围没有候选值' : '没有匹配的候选项'}
              </div>
            )}
            {filtered.slice(0, 12).map((s, i) => (
              <button
                key={`${s.kind}:${s.text}`}
                type="button"
                id={`${listboxId}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                data-slot="traceql-suggestion"
                data-suggest-kind={s.kind}
                onMouseDown={e => e.preventDefault()}
                onClick={() => accept(s)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs ${
                  i === active ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200' : 'text-ink-soft hover:bg-canvas'
                }`}
              >
                <span>{s.text}</span>
                <span className={`ml-auto font-sans text-[10px] ${i === active ? 'text-primary-800 dark:text-primary-200' : 'text-ink-soft'}`}>{s.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default TraceQLInput;
