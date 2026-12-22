/**
 * SpanResultTable — Span 平铺结果的表格形态
 *
 * 借鉴筛选页的 SpanTable / SpanColumnSetting：多列表格、必选列、列显示设置。
 * 列值全部来自真实 OTelSpan 字段（含 attributes / resource / status / kind），
 * 不做额外的后端请求。列集合由调用方持久化到 URL + localStorage。
 */

import type { ReactNode } from 'react';
import { ColumnSetting, type ColumnOption } from '@/components/ui/column-setting';
import { PanelCard } from '@/components/ui/panel-card';
import { formatDuration, formatTimestamp, getServiceColor } from '@/utils/trace';
import type { OTelSpan } from '@/types/trace';

export interface SpanRow {
  traceId: string;
  span: OTelSpan;
}

interface SpanColumn extends ColumnOption {
  /** 表头/单元格的额外宽度类 */
  width?: string;
  render: (row: SpanRow) => ReactNode;
}

/** 与 OTelSpan 可用字段对齐的 12 列；name 是行的标识，不可取消。 */
export const SPAN_COLUMNS: ColumnOption[] = [
  { key: 'name', label: '接口 / Span 名', required: true },
  { key: 'service', label: '服务' },
  { key: 'duration', label: '耗时' },
  { key: 'startTime', label: '开始时间' },
  { key: 'endTime', label: '结束时间' },
  { key: 'status', label: '状态' },
  { key: 'kind', label: '调用角色' },
  { key: 'traceId', label: 'Trace ID' },
  { key: 'spanId', label: 'Span ID' },
  { key: 'httpMethod', label: 'HTTP 方法' },
  { key: 'httpStatus', label: 'HTTP 状态码' },
  { key: 'instance', label: '实例' },
];
export const ALL_SPAN_COLUMN_KEYS = SPAN_COLUMNS.map(c => c.key);
export const SPAN_COLUMNS_STORAGE_KEY = 'otel_admin_span_columns';

/** URL/localStorage 里读回列集合；必选列始终保留，未知键被丢弃。 */
export function parseSpanColumns(value: string | null): string[] {
  if (!value) return ALL_SPAN_COLUMN_KEYS;
  const allowed = value.split(',').filter(k => ALL_SPAN_COLUMN_KEYS.includes(k));
  return Array.from(new Set([...allowed, 'name']));
}

function attribute(span: OTelSpan, keys: string[], scope: 'span' | 'resource' = 'span'): string {
  const source = scope === 'resource' ? span.resource : span.attributes;
  for (const key of keys) {
    const kv = source?.find(a => a.key === key);
    if (!kv) continue;
    const v = kv.value;
    const text = v.stringValue ?? v.intValue
      ?? (v.doubleValue !== undefined ? String(v.doubleValue) : undefined)
      ?? (v.boolValue !== undefined ? String(v.boolValue) : undefined);
    if (text !== undefined && text !== '') return text;
  }
  return '';
}

const COLUMNS: SpanColumn[] = [
  {
    key: 'name', label: '接口 / Span 名', required: true, width: 'min-w-[220px]',
    render: ({ span }) => (
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: getServiceColor(span.serviceName || span.name) }} />
        <span className="truncate font-medium text-ink-soft" title={span.name}>{span.name}</span>
      </div>
    ),
  },
  { key: 'service', label: '服务', width: 'min-w-[110px]', render: ({ span }) => <span className="text-ink-muted">{span.serviceName || '—'}</span> },
  { key: 'duration', label: '耗时', width: 'min-w-[90px]', render: ({ span }) => <span className="tabular-nums text-ink-soft">{formatDuration(Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano))}</span> },
  { key: 'startTime', label: '开始时间', width: 'min-w-[160px]', render: ({ span }) => <span className="font-mono text-[11px] text-ink-muted">{formatTimestamp(span.startTimeUnixNano)}</span> },
  { key: 'endTime', label: '结束时间', width: 'min-w-[160px]', render: ({ span }) => <span className="font-mono text-[11px] text-ink-muted">{formatTimestamp(span.endTimeUnixNano)}</span> },
  {
    key: 'status', label: '状态', width: 'min-w-[80px]',
    render: ({ span }) => {
      const code = span.status?.code ?? 'STATUS_CODE_UNSET';
      const label = code.replace('STATUS_CODE_', '');
      const color = code === 'STATUS_CODE_ERROR' ? 'text-danger-700 dark:text-danger-300' : code === 'STATUS_CODE_OK' ? 'text-success-700 dark:text-success-300' : 'text-ink-muted';
      return <span className={`text-xs font-medium ${color}`} title={span.status?.message}>{label}</span>;
    },
  },
  { key: 'kind', label: '调用角色', width: 'min-w-[90px]', render: ({ span }) => <span className="text-ink-muted">{String(span.kind ?? '').replace('SPAN_KIND_', '').toLowerCase() || '—'}</span> },
  { key: 'traceId', label: 'Trace ID', width: 'min-w-[110px]', render: ({ traceId }) => <span className="font-mono text-[11px] text-ink-muted" title={traceId}>{traceId.substring(0, 12)}</span> },
  { key: 'spanId', label: 'Span ID', width: 'min-w-[110px]', render: ({ span }) => <span className="font-mono text-[11px] text-ink-muted" title={span.spanId}>{span.spanId}</span> },
  { key: 'httpMethod', label: 'HTTP 方法', width: 'min-w-[90px]', render: ({ span }) => <span className="text-ink-muted">{attribute(span, ['http.method', 'http.request.method']) || '—'}</span> },
  { key: 'httpStatus', label: 'HTTP 状态码', width: 'min-w-[100px]', render: ({ span }) => <span className="tabular-nums text-ink-muted">{attribute(span, ['http.status_code', 'http.response.status_code']) || '—'}</span> },
  { key: 'instance', label: '实例', width: 'min-w-[120px]', render: ({ span }) => <span className="text-ink-muted">{attribute(span, ['service.instance.id', 'host.name'], 'resource') || '—'}</span> },
];

export interface SpanResultTableProps {
  rows: SpanRow[];
  columns: string[];
  /** 行已按生效条件裁剪：描述里说清「命中」与完整 Trace 详情的关系 */
  matchedOnly?: boolean;
  onColumnsChange: (keys: string[]) => void;
  onPick: (traceId: string) => void;
}

export function SpanResultTable({ rows, columns, matchedOnly = false, onColumnsChange, onPick }: SpanResultTableProps) {
  const visible = COLUMNS.filter(c => columns.includes(c.key));
  const traceCount = new Set(rows.map(r => r.traceId)).size;
  const description = matchedOnly
    ? `命中 ${rows.length} spans · 来自 ${traceCount} traces · 点击行打开完整 Trace`
    : `${rows.length} spans · 点击行打开所属 Trace`;
  return (
    <PanelCard
      title="Span 列表"
      description={description}
      actions={<ColumnSetting options={SPAN_COLUMNS} selected={columns} onChange={onColumnsChange} placement="bottom" />}
      flush
    >
      <div
        data-slot="span-result-table"
        role="region"
        aria-label="Span 结果表格（可横向滚动）"
        tabIndex={0}
        className="overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
      >
        {rows.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-ink-muted">暂无 Span 数据</div>
        ) : (
          <table aria-label="Span 查询结果" className="w-full border-collapse text-xs">
            <thead data-slot="span-result-head">
              <tr className="border-b border-line bg-canvas">
                {visible.map(col => (
                  <th key={col.key} data-column-key={col.key} scope="col"
                    className={`px-3 py-2 text-left font-medium text-ink-muted whitespace-nowrap ${col.width ?? ''}`}>
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.slice(0, 100).map((row, index) => (
                <tr
                  key={`${row.traceId}:${row.span.spanId}:${index}`}
                  data-slot="span-result-row"
                  role="button"
                  tabIndex={0}
                  aria-label={`打开 Trace ${row.traceId} 的详情`}
                  onClick={() => onPick(row.traceId)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(row.traceId); }
                  }}
                  className="cursor-pointer transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  {visible.map(col => (
                    <td key={col.key} data-column-key={col.key} className={`px-3 py-2 whitespace-nowrap ${col.width ?? ''}`}>
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </PanelCard>
  );
}

export default SpanResultTable;
