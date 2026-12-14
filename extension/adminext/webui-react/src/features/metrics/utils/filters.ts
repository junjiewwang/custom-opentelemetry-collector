/**
 * Ad hoc filter 变量：Grafana 的 query 变量 / Filters 栏（key = value、key != value）
 *
 * 编码写进 URL：filters=key=value,key!=value2（value 用 encodeURIComponent），
 * 再拆成自有 /metrics/query_range 的 labels（精确）与 labelNot（不等）参数，
 * 作用到整页所有面板、Query 视图与指标预览网格。
 */

export interface AdHocFilter {
  key: string;
  op: '=' | '!=';
  value: string;
}

export function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function decodeFilters(raw: string | null): AdHocFilter[] {
  if (!raw) return [];
  return raw.split(',').map(part => part.trim()).filter(Boolean).flatMap(part => {
    const m = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(!?=)(.*)$/);
    if (!m) return [];
    return [{ key: m[1] ?? '', op: (m[2] === '!=' ? '!=' : '=') as '=' | '!=',
      value: safeDecode(m[3] ?? '') }];
  });
}

export function encodeFilters(filters: AdHocFilter[]): string {
  return filters
    .filter(f => f.key && f.value)
    .map(f => `${f.key}${f.op === '!=' ? '!=' : '='}${encodeURIComponent(f.value)}`)
    .join(',');
}

export function filterParams(filters: AdHocFilter[]): { labels?: string; labelNot?: string } {
  const eq = filters.filter(f => f.op === '=' && f.key && f.value).map(f => `${f.key}:${f.value}`);
  const ne = filters.filter(f => f.op === '!=' && f.key && f.value).map(f => `${f.key}:${f.value}`);
  return { labels: eq.length ? eq.join(',') : undefined, labelNot: ne.length ? ne.join(',') : undefined };
}

/** 变量与面板/查询自带的 labels 合并，变量优先作用于整页。 */
export function mergeLabels(base: string | undefined, filters: AdHocFilter[]): { labels?: string; labelNot?: string } {
  const scoped = filterParams(filters);
  const labels = [base?.trim(), scoped.labels].filter(Boolean).join(',') || undefined;
  return { labels, labelNot: scoped.labelNot };
}
