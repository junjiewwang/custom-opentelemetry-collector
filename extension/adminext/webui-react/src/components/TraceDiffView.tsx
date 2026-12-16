/**
 * TraceDiffView — Trace 比较视图组件
 *
 * 功能：
 * - 双列对比布局：左右各占 50%，分别显示 Trace A / B 的 span 瀑布图
 * - Diff Header：展示两侧 Trace 概要 + 差异摘要
 * - Service 差异高亮：新增(绿)/删除(红)/不变(普通)
 * - Span 匹配算法：按 name + serviceName 匹配，显示 duration diff
 * - 统计面板：Duration Diff、Span Count Diff、Per-Service duration comparison
 */

import { useMemo } from 'react';
import type { OTelTrace, OTelSpan, SpanTreeNode } from '@/types/trace';
import { buildSpanTree, formatDuration, getServiceColor } from '@/utils/trace';

// ============================================================================
// Types
// ============================================================================

interface TraceDiffViewProps {
  traceA: OTelTrace;
  traceB: OTelTrace;
  onClose: () => void;
}

/** 匹配后的 span 对 */
interface MatchedSpanPair {
  key: string; // serviceName::spanName
  spanA: OTelSpan | null;
  spanB: OTelSpan | null;
  serviceNameA: string;
  serviceNameB: string;
  durationDiffNano: number; // B - A (nanoseconds)
  status: 'matched' | 'added' | 'removed';
}

/** 每个 service 的聚合统计 */
interface ServiceDiffStat {
  serviceName: string;
  durationNanoA: number;
  durationNanoB: number;
  spanCountA: number;
  spanCountB: number;
  status: 'both' | 'only-a' | 'only-b';
}

// ============================================================================
// Helpers
// ============================================================================

/** 获取 span 的 duration（纳秒） */
function getSpanDurationNano(span: OTelSpan): number {
  if (span.durationNano) return Number(span.durationNano);
  return Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano);
}

/** 计算 trace 总时长（纳秒） */
function calcTraceDurationNano(trace: OTelTrace): number {
  let minStart = Infinity;
  let maxEnd = 0;
  for (const span of trace.spans) {
    const start = Number(span.startTimeUnixNano);
    const end = Number(span.endTimeUnixNano);
    if (start < minStart) minStart = start;
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd - minStart;
}

/** 生成 span 匹配 key: serviceName::name */
function spanMatchKey(span: OTelSpan): string {
  return `${span.serviceName || 'unknown'}::${span.name}`;
}

/** 匹配两个 trace 的 span 列表 */
function matchSpans(traceA: OTelTrace, traceB: OTelTrace): MatchedSpanPair[] {
  // 按 key 分组 A 侧 spans
  const mapA = new Map<string, OTelSpan[]>();
  for (const span of traceA.spans) {
    const key = spanMatchKey(span);
    const arr = mapA.get(key) ?? [];
    arr.push(span);
    mapA.set(key, arr);
  }

  const mapB = new Map<string, OTelSpan[]>();
  for (const span of traceB.spans) {
    const key = spanMatchKey(span);
    const arr = mapB.get(key) ?? [];
    arr.push(span);
    mapB.set(key, arr);
  }

  const results: MatchedSpanPair[] = [];
  const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);

  for (const key of allKeys) {
    const spansA = mapA.get(key) ?? [];
    const spansB = mapB.get(key) ?? [];
    const maxLen = Math.max(spansA.length, spansB.length);

    for (let i = 0; i < maxLen; i++) {
      const sA = spansA[i] ?? null;
      const sB = spansB[i] ?? null;

      const serviceA = sA?.serviceName || '';
      const serviceB = sB?.serviceName || '';

      let status: MatchedSpanPair['status'] = 'matched';
      if (!sA) status = 'added';
      else if (!sB) status = 'removed';

      const durationA = sA ? getSpanDurationNano(sA) : 0;
      const durationB = sB ? getSpanDurationNano(sB) : 0;

      results.push({
        key: `${key}#${i}`,
        spanA: sA,
        spanB: sB,
        serviceNameA: serviceA,
        serviceNameB: serviceB,
        durationDiffNano: durationB - durationA,
        status,
      });
    }
  }

  // 排序：matched → removed → added，同类按 key 排
  const order = { matched: 0, removed: 1, added: 2 };
  results.sort((a, b) => order[a.status] - order[b.status] || a.key.localeCompare(b.key));

  return results;
}

/** 计算 per-service 差异统计 */
function calcServiceDiffStats(traceA: OTelTrace, traceB: OTelTrace): ServiceDiffStat[] {
  const statsA = new Map<string, { durationNano: number; count: number }>();
  for (const span of traceA.spans) {
    const svc = span.serviceName || 'unknown';
    const prev = statsA.get(svc) ?? { durationNano: 0, count: 0 };
    prev.durationNano += getSpanDurationNano(span);
    prev.count += 1;
    statsA.set(svc, prev);
  }

  const statsB = new Map<string, { durationNano: number; count: number }>();
  for (const span of traceB.spans) {
    const svc = span.serviceName || 'unknown';
    const prev = statsB.get(svc) ?? { durationNano: 0, count: 0 };
    prev.durationNano += getSpanDurationNano(span);
    prev.count += 1;
    statsB.set(svc, prev);
  }

  const allServices = new Set([...statsA.keys(), ...statsB.keys()]);
  const results: ServiceDiffStat[] = [];

  for (const svc of allServices) {
    const a = statsA.get(svc);
    const b = statsB.get(svc);
    results.push({
      serviceName: svc,
      durationNanoA: a?.durationNano ?? 0,
      durationNanoB: b?.durationNano ?? 0,
      spanCountA: a?.count ?? 0,
      spanCountB: b?.count ?? 0,
      status: a && b ? 'both' : a ? 'only-a' : 'only-b',
    });
  }

  // 按总 duration 降序
  results.sort((a, b) => Math.max(b.durationNanoA, b.durationNanoB) - Math.max(a.durationNanoA, a.durationNanoB));
  return results;
}

// ============================================================================
// Main Component
// ============================================================================

export default function TraceDiffView({ traceA, traceB, onClose }: TraceDiffViewProps) {
  const durationNanoA = useMemo(() => calcTraceDurationNano(traceA), [traceA]);
  const durationNanoB = useMemo(() => calcTraceDurationNano(traceB), [traceB]);
  const durationDiffNano = durationNanoB - durationNanoA;

  const spanTreeA = useMemo(() => buildSpanTree(traceA), [traceA]);
  const spanTreeB = useMemo(() => buildSpanTree(traceB), [traceB]);

  const matchedPairs = useMemo(() => matchSpans(traceA, traceB), [traceA, traceB]);
  const serviceDiffStats = useMemo(() => calcServiceDiffStats(traceA, traceB), [traceA, traceB]);

  // 差异摘要
  const diffSummary = useMemo(() => {
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (const pair of matchedPairs) {
      if (pair.status === 'added') added++;
      else if (pair.status === 'removed') removed++;
      else if (pair.durationDiffNano !== 0) changed++;
    }
    return { added, removed, changed };
  }, [matchedPairs]);

  // service 差异集合
  const servicesOnlyA = useMemo(
    () => new Set(serviceDiffStats.filter(s => s.status === 'only-a').map(s => s.serviceName)),
    [serviceDiffStats],
  );
  const servicesOnlyB = useMemo(
    () => new Set(serviceDiffStats.filter(s => s.status === 'only-b').map(s => s.serviceName)),
    [serviceDiffStats],
  );

  return (
    <div role="region" aria-labelledby="trace-comparison-title" className="bg-surface rounded-xl shadow-sm border border-line overflow-hidden">
      {/* ================================================================ */}
      {/* Diff Header */}
      {/* ================================================================ */}
      <div className="px-6 py-4 border-b border-line bg-canvas">
        <div className="flex items-center justify-between mb-3">
          <h3 id="trace-comparison-title" className="text-lg font-bold text-ink flex items-center gap-2">
            <i className="fas fa-columns text-primary-600" />
            Trace Comparison
          </h3>
          <button
            onClick={onClose}
            aria-label="Close comparison"
            title="Close comparison"
            className="p-2 text-ink-muted hover:text-ink hover:bg-line-strong rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <i className="fas fa-times" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
          {/* Trace A info */}
          <div className="bg-primary-50 dark:bg-primary-900/30 rounded-lg px-4 py-3">
            <div className="text-xs text-primary-700 dark:text-primary-300 font-semibold mb-1">Trace A</div>
            <div className="font-mono text-primary-800 dark:text-primary-200 text-xs truncate" title={traceA.traceId}>
              {traceA.traceId.substring(0, 8)}…
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-primary-700 dark:text-primary-300">
              <span>{formatDuration(durationNanoA)}</span>
              <span>{traceA.spans.length} spans</span>
            </div>
          </div>

          {/* Diff Summary */}
          <div className="flex flex-col items-center justify-center text-xs">
            <div className="flex items-center gap-2 flex-wrap justify-center">
              {diffSummary.added > 0 && (
                <span className="px-2 py-0.5 bg-success-100 dark:bg-success-900/40 text-success-800 dark:text-success-200 rounded-full">
                  +{diffSummary.added} span{diffSummary.added > 1 ? 's' : ''}
                </span>
              )}
              {diffSummary.removed > 0 && (
                <span className="px-2 py-0.5 bg-danger-100 dark:bg-danger-900/40 text-danger-800 dark:text-danger-200 rounded-full">
                  -{diffSummary.removed} span{diffSummary.removed > 1 ? 's' : ''}
                </span>
              )}
              {diffSummary.changed > 0 && (
                <span className="px-2 py-0.5 bg-warning-100 dark:bg-warning-900/40 text-warning-800 dark:text-warning-200 rounded-full">
                  {diffSummary.changed} changed
                </span>
              )}
              {diffSummary.added === 0 && diffSummary.removed === 0 && diffSummary.changed === 0 && (
                <span className="px-2 py-0.5 bg-canvas text-ink-muted rounded-full">
                  No differences
                </span>
              )}
            </div>
            <div className={`mt-1 font-semibold ${durationDiffNano < 0 ? 'text-success-700 dark:text-success-300' : durationDiffNano > 0 ? 'text-danger-700 dark:text-danger-300' : 'text-ink-muted'}`}>
              {durationDiffNano < 0 ? '' : durationDiffNano > 0 ? '+' : '±'}{formatDuration(Math.abs(durationDiffNano))}
            </div>
          </div>

          {/* Trace B info */}
          <div className="bg-secondary-50 dark:bg-secondary-900/30 rounded-lg px-4 py-3">
            <div className="text-xs text-secondary-800 dark:text-secondary-300 font-semibold mb-1">Trace B</div>
            <div className="font-mono text-secondary-800 dark:text-secondary-200 text-xs truncate" title={traceB.traceId}>
              {traceB.traceId.substring(0, 8)}…
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-secondary-800 dark:text-secondary-300">
              <span>{formatDuration(durationNanoB)}</span>
              <span>{traceB.spans.length} spans</span>
            </div>
          </div>
        </div>

        {/* Service Legend with diff markers */}
        <div role="list" aria-label="服务差异图例" className="flex items-center gap-3 mt-3 flex-wrap">
          {serviceDiffStats.map(svc => {
            const isOnlyA = svc.status === 'only-a';
            const isOnlyB = svc.status === 'only-b';
            const label = isOnlyA
              ? `${svc.serviceName}（仅 Trace A）`
              : isOnlyB
                ? `${svc.serviceName}（仅 Trace B）`
                : svc.serviceName;
            return (
              <span
                key={svc.serviceName}
                role="listitem"
                aria-label={label}
                title={label}
                className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-full min-w-0 max-w-full ${
                  isOnlyA
                    ? 'bg-danger-100 dark:bg-danger-900/40 text-danger-800 dark:text-danger-200'
                    : isOnlyB
                      ? 'bg-success-100 dark:bg-success-900/40 text-success-800 dark:text-success-200'
                      : 'text-ink-soft'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-sm flex-shrink-0"
                  style={{ backgroundColor: getServiceColor(svc.serviceName) }}
                />
                <span className="min-w-0 truncate">{svc.serviceName}</span>
                {isOnlyA && <span aria-hidden="true" className="ml-1 font-semibold flex-shrink-0">(-)</span>}
                {isOnlyB && <span aria-hidden="true" className="ml-1 font-semibold flex-shrink-0">(+)</span>}
              </span>
            );
          })}
        </div>
      </div>

      {/* ================================================================ */}
      {/* Dual-Column Span Waterfall */}
      {/* ================================================================ */}
      <div className="grid grid-cols-1 divide-y divide-line lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {/* Trace A Column */}
        <div>
          <div id="trace-diff-column-a-title" className="px-4 py-2 bg-primary-50/50 dark:bg-primary-900/20 border-b border-line text-xs font-semibold text-primary-700 dark:text-primary-300">
            Trace A — {traceA.traceId.substring(0, 8)}
          </div>
          <div
            role="region"
            aria-labelledby="trace-diff-column-a-title"
            tabIndex={0}
            className="max-h-[400px] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
          >
            {spanTreeA.length > 0 ? (
              spanTreeA.map(node => (
                <DiffSpanRow
                  key={node.span.spanId}
                  node={node}
                  traceDurationNano={durationNanoA}
                  traceStartNano={traceA.spans.reduce((min, s) => Math.min(min, Number(s.startTimeUnixNano)), Infinity)}
                  side="a"
                  servicesOnlyThis={servicesOnlyA}
                  servicesOnlyOther={servicesOnlyB}
                  matchedPairs={matchedPairs}
                />
              ))
            ) : (
              <div className="p-8 text-center text-ink-muted text-sm">No spans</div>
            )}
          </div>
        </div>

        {/* Trace B Column */}
        <div>
          <div id="trace-diff-column-b-title" className="px-4 py-2 bg-secondary-50/50 dark:bg-secondary-900/20 border-b border-line text-xs font-semibold text-secondary-800 dark:text-secondary-300">
            Trace B — {traceB.traceId.substring(0, 8)}
          </div>
          <div
            role="region"
            aria-labelledby="trace-diff-column-b-title"
            tabIndex={0}
            className="max-h-[400px] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
          >
            {spanTreeB.length > 0 ? (
              spanTreeB.map(node => (
                <DiffSpanRow
                  key={node.span.spanId}
                  node={node}
                  traceDurationNano={durationNanoB}
                  traceStartNano={traceB.spans.reduce((min, s) => Math.min(min, Number(s.startTimeUnixNano)), Infinity)}
                  side="b"
                  servicesOnlyThis={servicesOnlyB}
                  servicesOnlyOther={servicesOnlyA}
                  matchedPairs={matchedPairs}
                />
              ))
            ) : (
              <div className="p-8 text-center text-ink-muted text-sm">No spans</div>
            )}
          </div>
        </div>
      </div>

      {/* ================================================================ */}
      {/* Matched Span Pairs Table */}
      {/* ================================================================ */}
      <div className="border-t border-line">
        <div className="px-6 py-3 bg-canvas border-b border-line">
          <h4 id="span-matching-title" className="text-sm font-semibold text-ink-soft flex items-center gap-2">
            <i aria-hidden="true" className="fas fa-exchange-alt text-ink-muted" />
            Span Matching ({matchedPairs.length} pairs)
          </h4>
        </div>
        <div
          role="region"
          aria-labelledby="span-matching-title"
          tabIndex={0}
          className="max-h-[300px] overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
        >
          <table aria-labelledby="span-matching-title" className="w-full text-xs">
            <thead className="bg-canvas sticky top-0">
              <tr>
                <th className="px-4 py-2 text-left text-ink-muted font-medium">Service :: Operation</th>
                <th className="px-4 py-2 text-right text-ink-muted font-medium">Duration A</th>
                <th className="px-4 py-2 text-right text-ink-muted font-medium">Duration B</th>
                <th className="px-4 py-2 text-right text-ink-muted font-medium">Diff</th>
                <th className="px-4 py-2 text-center text-ink-muted font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {matchedPairs.map(pair => {
                const svc = pair.serviceNameA || pair.serviceNameB;
                const op = pair.spanA?.name ?? pair.spanB?.name ?? '';
                const durationNanoA = pair.spanA ? getSpanDurationNano(pair.spanA) : 0;
                const durationNanoB = pair.spanB ? getSpanDurationNano(pair.spanB) : 0;
                return (
                  <tr
                    key={pair.key}
                    className={`border-b border-line ${
                      pair.status === 'added'
                        ? 'bg-success-50/50 dark:bg-success-900/20'
                        : pair.status === 'removed'
                          ? 'bg-danger-50/50 dark:bg-danger-900/20'
                          : pair.durationDiffNano !== 0
                            ? 'bg-warning-50/30 dark:bg-warning-900/20'
                            : ''
                    }`}
                  >
                    <td className="px-4 py-2 text-ink-soft">
                      <span className="font-medium">{svc}</span>
                      <span className="text-ink-soft">::</span>
                      <span className="inline-block max-w-[16rem] truncate align-bottom">{op}</span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-ink-soft">
                      {pair.spanA ? formatDuration(durationNanoA) : '—'}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-ink-soft">
                      {pair.spanB ? formatDuration(durationNanoB) : '—'}
                    </td>
                    <td className={`px-4 py-2 text-right font-mono font-semibold ${
                      pair.status !== 'matched'
                        ? 'text-ink-soft'
                        : pair.durationDiffNano < 0
                          ? 'text-success-700 dark:text-success-300'
                          : pair.durationDiffNano > 0
                            ? 'text-danger-700 dark:text-danger-300'
                            : 'text-ink-soft'
                    }`}>
                      {pair.status === 'matched'
                        ? `${pair.durationDiffNano >= 0 ? '+' : ''}${formatDuration(Math.abs(pair.durationDiffNano))}`
                        : '—'}
                    </td>
                    <td className="px-4 py-2 text-center">
                      {pair.status === 'added' && (
                        <span className="px-2 py-0.5 bg-success-100 dark:bg-success-900/40 text-success-800 dark:text-success-200 rounded-full text-[10px] font-semibold">
                          NEW
                        </span>
                      )}
                      {pair.status === 'removed' && (
                        <span className="px-2 py-0.5 bg-danger-100 dark:bg-danger-900/40 text-danger-800 dark:text-danger-200 rounded-full text-[10px] font-semibold">
                          DEL
                        </span>
                      )}
                      {pair.status === 'matched' && pair.durationDiffNano !== 0 && (
                        <span className="px-2 py-0.5 bg-warning-100 dark:bg-warning-900/40 text-warning-800 dark:text-warning-200 rounded-full text-[10px] font-semibold">
                          CHG
                        </span>
                      )}
                      {pair.status === 'matched' && pair.durationDiffNano === 0 && (
                        <span className="px-2 py-0.5 bg-canvas text-ink-muted rounded-full text-[10px]">
                          OK
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ================================================================ */}
      {/* Statistics Panel */}
      {/* ================================================================ */}
      <div role="group" aria-labelledby="comparison-statistics-title" className="border-t border-line px-6 py-4 bg-canvas">
        <h4 id="comparison-statistics-title" className="text-sm font-semibold text-ink-soft mb-3 flex items-center gap-2">
          <i aria-hidden="true" className="fas fa-chart-bar text-ink-muted" />
          Statistics
        </h4>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
          {/* Duration Diff */}
          <div className="bg-surface rounded-lg border border-line p-4">
            <div className="text-xs text-ink-muted mb-1">Total Duration Diff</div>
            <div className={`text-xl font-bold ${
              durationDiffNano < 0 ? 'text-success-700 dark:text-success-300' : durationDiffNano > 0 ? 'text-danger-700 dark:text-danger-300' : 'text-ink-muted'
            }`}>
              {durationDiffNano < 0 ? '' : durationDiffNano > 0 ? '+' : '±'}
              {formatDuration(Math.abs(durationDiffNano))}
            </div>
            <div className="text-xs text-ink-muted mt-1">
              {durationDiffNano < 0 ? 'B is faster' : durationDiffNano > 0 ? 'B is slower' : 'Same duration'}
            </div>
          </div>

          {/* Span Count Diff */}
          <div className="bg-surface rounded-lg border border-line p-4">
            <div className="text-xs text-ink-muted mb-1">Span Count Diff</div>
            <div className="text-xl font-bold text-ink">
              {traceA.spans.length} → {traceB.spans.length}
            </div>
            <div className="text-xs text-ink-muted mt-1">
              {traceB.spans.length - traceA.spans.length > 0
                ? `+${traceB.spans.length - traceA.spans.length}`
                : traceB.spans.length - traceA.spans.length < 0
                  ? `${traceB.spans.length - traceA.spans.length}`
                  : '±0'}
              {' '}spans
            </div>
          </div>

          {/* Service Count Diff */}
          <div className="bg-surface rounded-lg border border-line p-4">
            <div className="text-xs text-ink-muted mb-1">Service Count Diff</div>
            <div className="text-xl font-bold text-ink">
              {new Set(traceA.spans.map(s => s.serviceName || 'unknown')).size}
              {' → '}
              {new Set(traceB.spans.map(s => s.serviceName || 'unknown')).size}
            </div>
            <div className="text-xs text-ink-muted mt-1">
              {servicesOnlyB.size > 0 && <span className="text-success-700 dark:text-success-300">+{servicesOnlyB.size} new </span>}
              {servicesOnlyA.size > 0 && <span className="text-danger-700 dark:text-danger-300">-{servicesOnlyA.size} removed</span>}
              {servicesOnlyA.size === 0 && servicesOnlyB.size === 0 && <span>Same services</span>}
            </div>
          </div>
        </div>

        {/* Per-Service Duration Comparison Bar Chart */}
        <div role="group" aria-labelledby="per-service-duration-title" className="bg-surface rounded-lg border border-line p-4">
          <h5 id="per-service-duration-title" className="text-xs text-ink-muted font-semibold mb-3">Per-Service Duration Comparison</h5>
          <div className="space-y-2">
            {serviceDiffStats.map(svc => {
              const maxDuration = Math.max(
                ...serviceDiffStats.map(s => Math.max(s.durationNanoA, s.durationNanoB)),
                1,
              );
              const widthA = (svc.durationNanoA / maxDuration) * 100;
              const widthB = (svc.durationNanoB / maxDuration) * 100;

              return (
                <div key={svc.serviceName} className="flex items-center gap-3">
                  <div className="w-28 text-xs text-ink-soft truncate flex-shrink-0 flex items-center gap-1">
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-sm flex-shrink-0"
                      style={{ backgroundColor: getServiceColor(svc.serviceName) }}
                    />
                    {svc.serviceName}
                  </div>
                  <div className="flex-1 space-y-0.5">
                    {/* A bar */}
                    <div className="flex items-center gap-1">
                      <span title="Trace A" className="text-[10px] text-primary-700 dark:text-primary-300 w-4 flex-shrink-0">A</span>
                      <div className="flex-1 bg-canvas rounded-full h-2.5 overflow-hidden">
                        <div
                          className="h-full bg-primary-400 rounded-full transition-all"
                          style={{ width: `${Math.max(widthA, 0.5)}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-ink-muted w-16 text-right flex-shrink-0">
                        {formatDuration(svc.durationNanoA)}
                      </span>
                    </div>
                    {/* B bar */}
                    <div className="flex items-center gap-1">
                      <span title="Trace B" className="text-[10px] text-secondary-800 dark:text-secondary-300 w-4 flex-shrink-0">B</span>
                      <div className="flex-1 bg-canvas rounded-full h-2.5 overflow-hidden">
                        <div
                          className="h-full bg-secondary-400 rounded-full transition-all"
                          style={{ width: `${Math.max(widthB, 0.5)}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-ink-muted w-16 text-right flex-shrink-0">
                        {formatDuration(svc.durationNanoB)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// DiffSpanRow — 带 diff 标记的 span 行（递归）
// ============================================================================

interface DiffSpanRowProps {
  node: SpanTreeNode;
  traceDurationNano: number;
  traceStartNano: number;
  side: 'a' | 'b';
  servicesOnlyThis: Set<string>;
  servicesOnlyOther: Set<string>;
  matchedPairs: MatchedSpanPair[];
}

function DiffSpanRow({
  node,
  traceDurationNano,
  traceStartNano,
  side,
  servicesOnlyThis,
  servicesOnlyOther,
  matchedPairs,
}: DiffSpanRowProps) {
  const { span, children, depth } = node;
  const serviceName = span.serviceName || 'unknown';
  const serviceColor = getServiceColor(serviceName);
  const isOnlyThis = servicesOnlyThis.has(serviceName);

  // 找到此 span 的匹配对
  const pair = matchedPairs.find(p => {
    if (side === 'a') return p.spanA?.spanId === span.spanId;
    return p.spanB?.spanId === span.spanId;
  });

  // 确定 diff 背景
  let bgClass = '';
  if (isOnlyThis) {
    bgClass = side === 'b' ? 'bg-success-50 dark:bg-success-900/20' : 'bg-danger-50 dark:bg-danger-900/20';
  } else if (pair?.status === 'added') {
    bgClass = 'bg-success-50 dark:bg-success-900/20';
  } else if (pair?.status === 'removed') {
    bgClass = 'bg-danger-50 dark:bg-danger-900/20';
  }

  // 时间轴位置
  const spanStartNano = Number(span.startTimeUnixNano);
  const spanDurationNano = getSpanDurationNano(span);
  const offsetPercent = traceDurationNano > 0
    ? ((spanStartNano - traceStartNano) / traceDurationNano) * 100
    : 0;
  const widthPercent = traceDurationNano > 0
    ? Math.max((spanDurationNano / traceDurationNano) * 100, 0.5)
    : 0;

  return (
    <>
      <div className={`flex items-center border-b border-line hover:bg-canvas/50 text-xs ${bgClass}`}>
        {/* Service :: Operation */}
        <div
          className="w-2/5 flex-shrink-0 px-3 py-1.5 flex items-center gap-1 truncate"
          style={{ paddingLeft: `${12 + depth * 14}px` }}
        >
          <span
            className="w-2 h-2 rounded-full flex-shrink-0"
            style={{ backgroundColor: serviceColor }}
          />
          <span className="truncate text-ink-soft" title={`${serviceName}::${span.name}`}>
            <span className="font-medium">{serviceName}</span>
            <span className="text-ink-soft">::</span>
            {span.name}
          </span>
        </div>

        {/* Timeline Bar */}
        <div className="flex-1 px-2 py-1.5 relative h-6">
          <div
            className="absolute top-1/2 -translate-y-1/2 rounded-sm h-4 min-w-[2px]"
            style={{
              left: `${offsetPercent}%`,
              width: `${widthPercent}%`,
              backgroundColor: serviceColor,
              opacity: 0.8,
            }}
          />
        </div>

        {/* Duration + Diff */}
        <div className="w-20 flex-shrink-0 px-2 py-1.5 text-right text-ink-soft">
          {formatDuration(spanDurationNano)}
          {pair?.status === 'matched' && pair.durationDiffNano !== 0 && (
            <div className={`text-[9px] ${pair.durationDiffNano < 0 ? 'text-success-700 dark:text-success-300' : 'text-danger-700 dark:text-danger-300'}`}>
              {side === 'b'
                ? `${pair.durationDiffNano >= 0 ? '+' : ''}${formatDuration(Math.abs(pair.durationDiffNano))}`
                : ''}
            </div>
          )}
        </div>
      </div>

      {/* Children */}
      {children.map(child => (
        <DiffSpanRow
          key={child.span.spanId}
          node={child}
          traceDurationNano={traceDurationNano}
          traceStartNano={traceStartNano}
          side={side}
          servicesOnlyThis={servicesOnlyThis}
          servicesOnlyOther={servicesOnlyOther}
          matchedPairs={matchedPairs}
        />
      ))}
    </>
  );
}
