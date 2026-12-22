/**
 * Trace Data Utilities — OTel Standard
 *
 * Converts OTel standard trace data into frontend display structures.
 */

import type {
  OTelTrace,
  OTelSpan,
  TraceListItem,
  SpanTreeNode,
  KeyValue,
  AnyValue,
} from '@/types/trace';

// ============================================================================
// Nanosecond Helpers
// ============================================================================

/** Convert nanosecond string to milliseconds number */
export function nanoToMs(nanoStr: string): number {
  if (!nanoStr) return 0;
  const nano = Number(nanoStr);
  return nano / 1_000_000;
}

/** Convert nanosecond string to microseconds number */
export function nanoToUs(nanoStr: string): number {
  if (!nanoStr) return 0;
  const nano = Number(nanoStr);
  return nano / 1_000;
}

// ============================================================================
// KeyValue Helpers
// ============================================================================

/** Extract the display value from an AnyValue */
export function anyValueToDisplay(v: AnyValue): string | number | boolean {
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return v.intValue;
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.bytesValue !== undefined) return v.bytesValue;
  if (v.arrayValue) return JSON.stringify(v.arrayValue.values.map(anyValueToDisplay));
  if (v.kvlistValue) return JSON.stringify(
    Object.fromEntries(v.kvlistValue.values.map(kv => [kv.key, anyValueToDisplay(kv.value)])),
  );
  return '';
}

/** Convert KeyValue[] to a flat Record for easy display */
export function keyValuesToRecord(kvs?: KeyValue[]): Record<string, string | number | boolean> {
  if (!kvs || kvs.length === 0) return {};
  const result: Record<string, string | number | boolean> = {};
  for (const kv of kvs) {
    result[kv.key] = anyValueToDisplay(kv.value);
  }
  return result;
}

/**
 * Grafana Tempo trace drawer header context: method/status badges and target.
 * Derived from the root span's OTel semantic attributes only — no backend changes.
 */
export function traceHeaderContext(rootSpan?: OTelSpan): {
  method: string; status: string; target: string;
} {
  const attrs = keyValuesToRecord(rootSpan?.attributes);
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = attrs[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
    }
    return '';
  };
  return {
    method: pick('http.request.method', 'http.method'),
    status: pick('http.response.status_code', 'http.status_code'),
    target: pick('http.target', 'url.path', 'http.route'),
  };
}

/** Find a specific key's value in a KeyValue array */
export function findKeyValue(kvs: KeyValue[] | undefined, key: string): string | number | boolean | undefined {
  if (!kvs) return undefined;
  const kv = kvs.find(k => k.key === key);
  if (!kv) return undefined;
  return anyValueToDisplay(kv.value);
}

// ============================================================================
// Trace → List Item Conversion
// ============================================================================

/**
 * Convert an OTelTrace to a list display item.
 */
export function traceToListItem(trace: OTelTrace): TraceListItem {
  const { spans } = trace;

  // Root span = no parentSpanId, or a parent outside this trace (remote
  // parent, e.g. an instrumented upstream client not stored here). This is
  // the same rule as buildSpanTree; pick the earliest root so the list label
  // matches the detail header instead of falling back to "unknown".
  const spanIds = new Set(spans.map(s => s.spanId));
  const earlierNano = (a: string, b: string) =>
    a.length === b.length ? a < b : a.length < b.length;
  const rootSpan = spans
    .filter(s => !s.parentSpanId || !spanIds.has(s.parentSpanId))
    .reduce<OTelSpan | undefined>(
      (earliest, s) => !earliest || earlierNano(s.startTimeUnixNano, earliest.startTimeUnixNano) ? s : earliest,
      undefined,
    );

  // Determine start time from the earliest span
  let minStartNano = Infinity;
  for (const span of spans) {
    const startNano = Number(span.startTimeUnixNano);
    if (startNano < minStartNano) minStartNano = startNano;
  }

  // Check for errors
  let hasError = false;
  const serviceMap = new Map<string, number>();

  for (const span of spans) {
    // Count services
    if (span.serviceName) {
      serviceMap.set(span.serviceName, (serviceMap.get(span.serviceName) ?? 0) + 1);
    }
    // Check error status
    if (!hasError && span.status?.code === 'STATUS_CODE_ERROR') {
      hasError = true;
    }
    // Also check error attribute
    if (!hasError && span.attributes) {
      const errorAttr = span.attributes.find(a => a.key === 'error');
      if (errorAttr?.value?.boolValue === true) hasError = true;
    }
  }

  const services = Array.from(serviceMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return {
    traceId: trace.traceId,
    rootServiceName: trace.rootServiceName ?? rootSpan?.serviceName ?? 'unknown',
    rootSpanName: trace.rootSpanName ?? rootSpan?.name ?? 'unknown',
    startTimeMs: nanoToMs(minStartNano === Infinity ? '0' : String(minStartNano)),
    durationUs: nanoToUs(trace.durationNano),
    spanCount: trace.spanCount || spans.length,
    serviceCount: trace.serviceCount || serviceMap.size,
    hasError,
    services,
  };
}

// ============================================================================
// Span Tree Building
// ============================================================================

/**
 * Build a span tree from an OTelTrace for timeline rendering.
 */
export function buildSpanTree(trace: OTelTrace): SpanTreeNode[] {
  const { spans } = trace;
  if (spans.length === 0) return [];

  // Calculate trace boundaries
  let traceStartNano = Infinity;
  let traceEndNano = 0;
  for (const span of spans) {
    const start = Number(span.startTimeUnixNano);
    const end = Number(span.endTimeUnixNano);
    if (start < traceStartNano) traceStartNano = start;
    if (end > traceEndNano) traceEndNano = end;
  }
  const traceDurationNano = traceEndNano - traceStartNano;

  // Build spanId → span map
  const spanMap = new Map<string, OTelSpan>();
  for (const span of spans) {
    spanMap.set(span.spanId, span);
  }

  // Build parentId → children map
  const childrenMap = new Map<string, string[]>();
  const rootSpanIds: string[] = [];

  for (const span of spans) {
    if (span.parentSpanId && spanMap.has(span.parentSpanId)) {
      const children = childrenMap.get(span.parentSpanId) ?? [];
      children.push(span.spanId);
      childrenMap.set(span.parentSpanId, children);
    } else {
      rootSpanIds.push(span.spanId);
    }
  }

  // Recursively build tree nodes
  function buildNode(spanId: string, depth: number): SpanTreeNode | null {
    const span = spanMap.get(spanId);
    if (!span) return null;

    const childIds = childrenMap.get(spanId) ?? [];
    const children = childIds
      .map(id => buildNode(id, depth + 1))
      .filter((n): n is SpanTreeNode => n !== null)
      .sort((a, b) => Number(a.span.startTimeUnixNano) - Number(b.span.startTimeUnixNano));

    const spanStartNano = Number(span.startTimeUnixNano);
    const spanDurationNano = Number(span.durationNano) || (Number(span.endTimeUnixNano) - spanStartNano);

    return {
      span,
      children,
      depth,
      relativeStartNano: spanStartNano - traceStartNano,
      percentOfTrace: traceDurationNano > 0 ? (spanDurationNano / traceDurationNano) * 100 : 0,
    };
  }

  return rootSpanIds
    .map(id => buildNode(id, 0))
    .filter((n): n is SpanTreeNode => n !== null)
    .sort((a, b) => Number(a.span.startTimeUnixNano) - Number(b.span.startTimeUnixNano));
}

// ============================================================================
// Formatting
// ============================================================================

/**
 * Format nanosecond duration to human-readable string.
 */
export function formatDuration(nanoStr: string | number): string {
  const nanos = typeof nanoStr === 'string' ? Number(nanoStr) : nanoStr;
  if (nanos <= 0) return '0μs';

  const us = nanos / 1_000;
  if (us < 1000) {
    return `${us.toFixed(us < 10 ? 1 : 0)}μs`;
  }
  const ms = us / 1000;
  if (ms < 1000) {
    return `${ms.toFixed(2)}ms`;
  }
  const s = ms / 1000;
  return `${s.toFixed(2)}s`;
}

/**
 * Format nanosecond timestamp to readable date-time string.
 */
export function formatTimestamp(nanoStr: string | number): string {
  const nanos = typeof nanoStr === 'string' ? Number(nanoStr) : nanoStr;
  const ms = nanos / 1_000_000;
  const date = new Date(ms);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Format a nanosecond offset relative to the trace start.
 * Offsets are durations, not wall-clock times: the '+' makes that explicit.
 */
export function formatRelativeOffset(nanoStr: string | number): string {
  const nanos = typeof nanoStr === 'string' ? Number(nanoStr) : nanoStr;
  return `+${formatDuration(Number.isFinite(nanos) ? Math.max(0, nanos) : 0)}`;
}

/**
 * Format a nanosecond timestamp with millisecond precision.
 * Grafana's trace drawer shows e.g. `2026-12-19 03:50:11.035`, so a
 * second-precision stamp cannot be reconciled with a μs waterfall ruler.
 */
export function formatTimestampPrecise(nanoStr: string | number): string {
  const nanos = typeof nanoStr === 'string' ? Number(nanoStr) : nanoStr;
  if (!Number.isFinite(nanos) || nanos <= 0) return '-';
  const ms = nanos / 1_000_000;
  const date = new Date(ms);
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(Math.floor(ms % 1000), 3)}`;
}

/**
 * Format SpanKind for display.
 */
export function formatSpanKind(kind: string): string {
  const map: Record<string, string> = {
    'SPAN_KIND_UNSPECIFIED': 'unspecified',
    'SPAN_KIND_INTERNAL': 'internal',
    'SPAN_KIND_SERVER': 'server',
    'SPAN_KIND_CLIENT': 'client',
    'SPAN_KIND_PRODUCER': 'producer',
    'SPAN_KIND_CONSUMER': 'consumer',
  };
  return map[kind] ?? kind;
}

// ============================================================================
// Service Colors
// ============================================================================

const SERVICE_COLORS = [
  '#17B8BE', '#F8DCA1', '#B7885E', '#FFCB99', '#F89570',
  '#829AE3', '#E79FD5', '#1E96BE', '#89DAC1', '#B3AD9E',
  '#12939A', '#DDB27C', '#88572C', '#FF9833', '#EF5D28',
  '#162A65', '#DA70BF', '#125C77', '#4DC19C', '#776E57',
];

const luminance = (hex: string): number => {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
};

/**
 * Generate a stable color for a service name.
 */
export function getServiceColor(serviceName: string): string {
  let hash = 0;
  for (let i = 0; i < serviceName.length; i++) {
    hash = ((hash << 5) - hash + serviceName.charCodeAt(i)) | 0;
  }
  return SERVICE_COLORS[Math.abs(hash) % SERVICE_COLORS.length]!;
}

/** 与服务色配对的文字色：在深墨/纯白里选对比度更高的一项，保证小字 ≥4.5。 */
export function getServiceTextColor(serviceName: string): string {
  const bg = luminance(getServiceColor(serviceName));
  const dark = luminance('#0f172a');
  const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return contrast(bg, dark) >= contrast(bg, 1) ? '#0f172a' : '#ffffff';
}
