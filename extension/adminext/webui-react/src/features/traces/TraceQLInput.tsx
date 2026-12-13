/**
 * TraceQLInput — 带智能提示下拉与轻量语法校验的语句输入框
 *
 * 候选按输入上下文分三段：字段名 → 运算符 → 该字段的真实候选值（来自 tag-values 端点）。
 * 校验是即时的轻量检查（括号/引号/字段/运算符/不支持的语法），最终正确性仍由后端
 * 的 TraceQL parser 保证；校验失败时 Run 仍可点击，后端会返回明确错误。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { apiClient } from '@/api/client';

const FIELDS = [
  { key: 'resource.service.name', label: '服务名' },
  { key: 'name', label: '接口名' },
  { key: 'status', label: '状态' },
  { key: 'kind', label: '调用角色' },
  { key: 'duration', label: '耗时' },
  { key: 'http.method', label: 'HTTP 方法' },
  { key: 'http.status_code', label: 'HTTP 状态码' },
  { key: 'status.code', label: '状态码' },
  { key: 'span.kind', label: 'Span Kind' },
];
const OPERATORS = ['=', '!=', '=~', '>', '<', '>=', '<='];
const FIELD_KEYS = FIELDS.map(f => f.key);

export interface ValidationResult {
  ok: boolean;
  message: string;
}

/** 轻量语法校验：不重复实现完整 parser，只拦截明显错误与自有 API 不支持的语法。 */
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
}

export function TraceQLInput({ value, onChange, onRun, loading, start, end }: TraceQLInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [valueOptions, setValueOptions] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const validation = useMemo(() => validateTraceQL(value), [value]);

  // 当前输入所处阶段：字段 → 运算符 → 值
  const stage: SuggestionKind = value.trim() === '' || /\{\s*$/.test(value)
    ? 'field'
    : FIELD_KEYS.some(f => new RegExp(`${f.replace(/\./g, '\\.')}\\s*$`).test(value))
      ? 'operator'
      : /(=~|!=|>=|<=|=|>|<)\s*"?[^"]*$/.test(value)
        ? 'value'
        : 'field';

  const activeField = FIELD_KEYS.find(f => value.includes(f));
  useEffect(() => {
    if (stage !== 'value' || !activeField) return;
    let cancelled = false;
    void apiClient.getTraceTagValues(activeField, start, end)
      .then(resp => { if (!cancelled) setValueOptions(resp.data ?? []); })
      .catch(() => { if (!cancelled) setValueOptions([]); });
    return () => { cancelled = true; };
  }, [stage, activeField, start, end]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (stage === 'field') return FIELDS.map(f => ({ kind: 'field', text: f.key, label: f.label }));
    if (stage === 'operator') return OPERATORS.map(op => ({ kind: 'operator', text: op, label: '运算符' }));
    return valueOptions.map(v => ({ kind: 'value', text: v, label: '候选值' }));
  }, [stage, valueOptions]);

  const tail = value.match(/(=~|!=|>=|<=|=|>|<)\s*"?([^"]*)$/)?.[2] ?? '';
  const filtered = stage === 'value' && tail
    ? suggestions.filter(s => s.text.toLowerCase().includes(tail.toLowerCase()))
    : suggestions;

  const accept = (suggestion: Suggestion) => {
    if (suggestion.kind === 'field') {
      onChange(value.trim() ? `${value.replace(/\s*$/, '')} ${suggestion.text} ` : `{ ${suggestion.text} `);
    } else if (suggestion.kind === 'operator') {
      onChange(`${value.replace(/\s*$/, '')} ${suggestion.text} `);
    } else {
      const withQuote = /^[{a-zA-Z]/.test(suggestion.text) ? `"${suggestion.text}"` : suggestion.text;
      onChange(value.replace(/("?[^"]*)$/, withQuote + ' }'));
      setOpen(false);
      return;
    }
    setOpen(true);
    setActive(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (open && filtered.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => (i + 1) % filtered.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i - 1 + filtered.length) % filtered.length); return; }
      if (e.key === 'Enter') { e.preventDefault(); const picked = filtered[active]; if (picked) accept(picked); return; }
    }
    if (e.key === 'Enter') { e.preventDefault(); onRun(); }
  };

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  return (
    <div className="relative min-w-0 flex-1" ref={ref} data-slot="traceql-input-wrap">
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          onChange={e => { onChange(e.target.value); setOpen(true); setActive(0); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder='{ resource.service.name = "customcol" && duration > 1ms }'
          aria-label="TraceQL 语句"
          data-slot="traceql-input"
          aria-invalid={!validation.ok}
          className={`min-w-0 flex-1 rounded-lg border bg-canvas px-3 py-2 font-mono text-sm text-ink focus:ring-2 focus:ring-primary-500 ${
            validation.ok ? 'border-line focus:border-primary-500' : 'border-danger-100'
          }`}
        />
        <button
          type="button"
          data-slot="traceql-run"
          onClick={onRun}
          disabled={loading}
          className="flex-shrink-0 rounded-lg bg-primary-600 px-5 py-2 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
        >
          <i className="fas fa-play text-xs mr-1.5" />Run
        </button>
      </div>
      <div
        data-slot="traceql-validation"
        data-valid={validation.ok}
        className={`mt-1 text-xs ${validation.ok ? 'text-ink-faint' : 'text-danger-600'}`}
      >
        {validation.message || (value ? '语法有效' : '输入 { 开始编写语句，或用左侧筛选条件')}
      </div>
      {open && filtered.length > 0 && (
        <div
          data-slot="traceql-suggestions"
          className="absolute left-0 right-14 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg"
        >
          {filtered.slice(0, 12).map((s, i) => (
            <button
              key={`${s.kind}:${s.text}`}
              type="button"
              data-slot="traceql-suggestion"
              data-suggest-kind={s.kind}
              onMouseDown={e => e.preventDefault()}
              onClick={() => accept(s)}
              className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs ${
                i === active ? 'bg-primary-50 text-primary-700' : 'text-ink-soft hover:bg-canvas'
              }`}
            >
              <span>{s.text}</span>
              <span className="ml-auto font-sans text-[10px] text-ink-faint">{s.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default TraceQLInput;
