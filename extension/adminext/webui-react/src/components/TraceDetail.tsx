/**
 * TraceDetail 组件 - Trace 调用链时间轴可视化
 *
 * 功能：
 * - 展示完整的 Span 树形结构（虚拟滚动）
 * - 时间轴 bar 可视化每个 Span 的相对起始时间和持续时长
 * - 展开/收起 Span 详情（Accordion 面板）
 * - 颜色按 Service 区分
 * - Span 搜索过滤（name、serviceName、attributes）
 * - 视图 Tab 切换预留（Timeline / Statistics / Table / Flamegraph / Graph）
 */

import { useState, useMemo, useRef, useCallback, useId, type ReactNode, type KeyboardEvent } from 'react';
import { copyText } from '@/utils/clipboard';
import { useToast } from '@/contexts/ToastContext';
import { useNavigate } from 'react-router-dom';
import { toMetrics, toTraces, currentReferer } from '@/lib/drilldown';
import { useVirtualizer } from '@tanstack/react-virtual';
import { TraceMinimap } from '@/features/traces/TraceMinimap';
import {
  buildSpanTree,
  formatDuration,
  formatRelativeOffset,
  formatTimestampPrecise,
  formatSpanKind,
  traceHeaderContext,
  getServiceColor,
  anyValueToDisplay,
} from '@/utils/trace';
import type { OTelTrace, OTelSpan, SpanTreeNode, KeyValue } from '@/types/trace';
import TraceStatisticsView from './TraceStatisticsView';
import TraceSpanTableView from './TraceSpanTableView';
import TraceFlamegraphView from './TraceFlamegraphView';
import TraceGraphView from './TraceGraphView';

// ============================================================================
// 类型定义
// ============================================================================

export type TraceDetailLayout = 'side' | 'bottom';

interface TraceDetailProps {
  trace: OTelTrace;
  onClose?: () => void;
  /** 详情容器布局：右侧沉浸式抽屉或底部可拖拽分栏 */
  layout?: TraceDetailLayout;
  onLayoutChange?: (layout: TraceDetailLayout) => void;
}

type ViewTab = 'timeline' | 'statistics' | 'table' | 'flamegraph' | 'graph' | 'json';

const VIEW_TABS: { key: ViewTab; label: string; icon: string }[] = [
  { key: 'timeline', label: 'Timeline', icon: 'fa-stream' },
  { key: 'statistics', label: 'Statistics', icon: 'fa-chart-bar' },
  { key: 'table', label: 'Table', icon: 'fa-table' },
  { key: 'flamegraph', label: 'Flamegraph', icon: 'fa-fire' },
  { key: 'graph', label: 'Graph', icon: 'fa-project-diagram' },
  { key: 'json', label: 'JSON', icon: 'fa-code' },
];

// ============================================================================
// 工具函数
// ============================================================================

/** 将树形 SpanTree 扁平化为一维数组（根据折叠状态过滤子节点） */
function flattenTree(nodes: SpanTreeNode[], collapsedIds: Set<string>): SpanTreeNode[] {
  const result: SpanTreeNode[] = [];
  function walk(nodeList: SpanTreeNode[]) {
    for (const node of nodeList) {
      result.push(node);
      if (!collapsedIds.has(node.span.spanId) && node.children.length > 0) {
        walk(node.children);
      }
    }
  }
  walk(nodes);
  return result;
}

/** 搜索匹配：检查 span 是否匹配搜索关键词 */
function spanMatchesSearch(node: SpanTreeNode, query: string): boolean {
  if (!query) return false;
  const q = query.toLowerCase();
  // 匹配 operation name
  if (node.span.name.toLowerCase().includes(q)) return true;
  // 匹配 serviceName
  if (node.span.serviceName.toLowerCase().includes(q)) return true;
  // 匹配 attributes 的 key 和 value
  if (node.span.attributes) {
    for (const attr of node.span.attributes) {
      if (attr.key.toLowerCase().includes(q)) return true;
      const val = String(anyValueToDisplay(attr.value));
      if (val.toLowerCase().includes(q)) return true;
    }
  }
  return false;
}

/** Grafana TraceView 的 Span Filters 口径：service / operation / duration / tag 的结构化匹配。 */
interface SpanFilterCriteria {
  query: string;
  service: string;
  operation: string;
  minMs: number | null;
  maxMs: number | null;
  tagKey: string;
  tagValue: string;
}

function spanMatchesFilters(node: SpanTreeNode, f: SpanFilterCriteria): boolean {
  if (!f.query && !f.service && !f.operation && f.minMs === null && f.maxMs === null && !(f.tagKey && f.tagValue)) {
    return false;
  }
  const span = node.span;
  if (f.query && !spanMatchesSearch(node, f.query)) return false;
  if (f.service && (span.serviceName || 'unknown') !== f.service) return false;
  if (f.operation && span.name !== f.operation) return false;
  if (f.minMs !== null || f.maxMs !== null) {
    const ms = (Number(span.durationNano) || (Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano))) / 1e6;
    if (f.minMs !== null && ms < f.minMs) return false;
    if (f.maxMs !== null && ms > f.maxMs) return false;
  }
  if (f.tagKey && f.tagValue) {
    const attr = (span.attributes ?? []).find(a => a.key === f.tagKey);
    if (!attr || String(anyValueToDisplay(attr.value)) !== f.tagValue) return false;
  }
  return true;
}

/** 判断 span 是否有错误 */
function isSpanError(span: OTelSpan): boolean {
  return span.status?.code === 'STATUS_CODE_ERROR';
}



// ============================================================================
// TraceDetail 主组件
// ============================================================================

export default function TraceDetail({ trace, onClose, layout = 'side', onLayoutChange }: TraceDetailProps) {
  const navigate = useNavigate();
  const spanTree = useMemo(() => buildSpanTree(trace), [trace]);

  // 视图 Tab 状态
  const [activeTab, setActiveTab] = useState<ViewTab>('timeline');

  // APG tabs：roving tabIndex + 方向键/Home/End 自动激活，与全站页签同一口径。
  const tabRefs = useRef<Partial<Record<ViewTab, HTMLButtonElement | null>>>({});
  const handleViewTabKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const index = VIEW_TABS.findIndex(t => t.key === activeTab);
    let next: number;
    switch (e.key) {
      case 'ArrowRight': next = (index + 1) % VIEW_TABS.length; break;
      case 'ArrowLeft': next = (index - 1 + VIEW_TABS.length) % VIEW_TABS.length; break;
      case 'Home': next = 0; break;
      case 'End': next = VIEW_TABS.length - 1; break;
      default: return;
    }
    e.preventDefault();
    const item = VIEW_TABS[next];
    if (!item) return;
    setActiveTab(item.key);
    requestAnimationFrame(() => tabRefs.current[item.key]?.focus());
  }, [activeTab]);

  // 树折叠状态：collapsedSpanIDs 里的 span 的子节点不显示
  const [collapsedSpanIDs, setCollapsedSpanIDs] = useState<Set<string>>(new Set());

  // Span 详情展开状态：expandedSpanIDs 里的 span 显示详情面板
  const [expandedSpanIDs, setExpandedSpanIDs] = useState<Set<string>>(new Set());

  // 搜索状态
  const [searchQuery, setSearchQuery] = useState('');
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  // Grafana 抽屉的 Span Filters：结构化条件与自由文本共用同一套匹配/Prev/Next 口径。
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [serviceFilter, setServiceFilter] = useState('');
  const [operationFilter, setOperationFilter] = useState('');
  const [minDuration, setMinDuration] = useState('');
  const [maxDuration, setMaxDuration] = useState('');
  const [tagKey, setTagKey] = useState('');
  const [tagValue, setTagValue] = useState('');
  const [matchesOnly, setMatchesOnly] = useState(false);

  // 虚拟滚动容器 ref
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // 计算 trace 总时长（纳秒）
  const traceDurationNano = useMemo(() => {
    let minStart = Infinity;
    let maxEnd = 0;
    for (const span of trace.spans) {
      const start = Number(span.startTimeUnixNano);
      const end = Number(span.endTimeUnixNano);
      minStart = Math.min(minStart, start);
      maxEnd = Math.max(maxEnd, end);
    }
    return maxEnd - minStart;
  }, [trace]);

  // trace 起始时间（纳秒）
  const traceStartNano = useMemo(
    () => trace.spans.reduce((min, s) => Math.min(min, Number(s.startTimeUnixNano)), Infinity),
    [trace],
  );

  // 统计 services
  const serviceStats = useMemo(() => {
    const map = new Map<string, number>();
    for (const span of trace.spans) {
      const svc = span.serviceName || 'unknown';
      map.set(svc, (map.get(svc) ?? 0) + 1);
    }
    return Array.from(map.entries()).map(([name, count]) => ({ name, count }));
  }, [trace]);

  const rootNode = spanTree[0] ?? null;
  const rootServiceName = trace.rootServiceName ?? rootNode?.span.serviceName ?? serviceStats[0]?.name ?? 'unknown';
  const rootOperationName = trace.rootSpanName ?? rootNode?.span.name ?? 'unknown';

  const errorSpanCount = useMemo(
    () => trace.spans.filter(span => isSpanError(span)).length,
    [trace],
  );
  /** Grafana 抽屉头部的 GET / 200 / Target 都来自根 span 的 OTel 语义属性。 */
  const header = useMemo(() => traceHeaderContext(rootNode?.span), [rootNode]);
  const statusKind = /^[23]\d\d$/.test(header.status) ? 'success'
    : /^[45]\d\d$/.test(header.status) ? 'error' : 'other';
  const { showToast } = useToast();
  const copyTraceLink = useCallback(() => {
    const link = `${window.location.origin}/ui/traces?traceID=${encodeURIComponent(trace.traceId)}`;
    void copyText(link).then(ok => showToast(ok ? '已复制 Trace 深链' : '复制 Trace 深链失败', ok ? 'success' : 'error'));
  }, [trace.traceId, showToast]);

  // 扁平化的 span 列表（考虑折叠状态）
  const flattenedSpans = useMemo(
    () => flattenTree(spanTree, collapsedSpanIDs),
    [spanTree, collapsedSpanIDs],
  );

  const serviceOptions = useMemo(
    () => [...new Set(trace.spans.map(s => s.serviceName || 'unknown'))].sort(), [trace]);
  const operationOptions = useMemo(
    () => [...new Set(trace.spans.map(s => s.name))].sort(), [trace]);
  const tagKeyOptions = useMemo(
    () => [...new Set(trace.spans.flatMap(s => (s.attributes ?? []).map(a => a.key)))].sort().slice(0, 60), [trace]);
  const tagValueOptions = useMemo(() => tagKey
    ? [...new Set(trace.spans.flatMap(s => (s.attributes ?? [])
      .filter(a => a.key === tagKey).map(a => String(anyValueToDisplay(a.value)))))].sort().slice(0, 60)
    : [], [trace, tagKey]);
  const minMs = minDuration.trim() !== '' && Number.isFinite(Number(minDuration)) ? Number(minDuration) : null;
  const maxMs = maxDuration.trim() !== '' && Number.isFinite(Number(maxDuration)) ? Number(maxDuration) : null;
  const hasFilters = !!(serviceFilter || operationFilter || minMs !== null || maxMs !== null || (tagKey && tagValue));
  const filterActive = !!(searchQuery.trim() || hasFilters);
  const criteria: SpanFilterCriteria = { query: searchQuery.trim(), service: serviceFilter,
    operation: operationFilter, minMs, maxMs, tagKey, tagValue };
  const matchesSpan = useCallback((node: SpanTreeNode) => spanMatchesFilters(node, criteria),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [criteria.query, criteria.service, criteria.operation, criteria.minMs, criteria.maxMs, criteria.tagKey, criteria.tagValue]);
  const allMatchedIndices = useMemo(() => filterActive
    ? flattenedSpans.map((node, index) => (matchesSpan(node) ? index : -1)).filter(i => i >= 0)
    : [], [flattenedSpans, matchesSpan, filterActive]);
  /** Show matches only 只改变可见集合；Prev/Next 的索引始终相对可见集合。 */
  const visibleSpans = useMemo(() => {
    if (!matchesOnly || !filterActive) return flattenedSpans;
    const keep = new Set(allMatchedIndices);
    return flattenedSpans.filter((_, i) => keep.has(i));
  }, [flattenedSpans, allMatchedIndices, matchesOnly, filterActive]);
  // 搜索 / 过滤匹配的 span 索引列表（相对 visibleSpans）
  const matchedIndices = useMemo(() => filterActive
    ? visibleSpans.map((node, index) => (matchesSpan(node) ? index : -1)).filter(i => i >= 0)
    : [], [visibleSpans, matchesSpan, filterActive]);

  // 虚拟滚动器
  const virtualizer = useVirtualizer({
    count: visibleSpans.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const node = visibleSpans[index];
      if (node && expandedSpanIDs.has(node.span.spanId)) {
        return 336; // SpanRow(36) + SpanDetail(~300)
      }
      return 36;
    },
    overscan: 10,
  });

  // 切换树节点折叠/展开
  const toggleCollapse = useCallback((spanId: string) => {
    setCollapsedSpanIDs(prev => {
      const next = new Set(prev);
      if (next.has(spanId)) {
        next.delete(spanId);
      } else {
        next.add(spanId);
      }
      return next;
    });
  }, []);

  // 切换 span 详情展开
  const toggleDetail = useCallback((spanId: string) => {
    setExpandedSpanIDs(prev => {
      const next = new Set(prev);
      if (next.has(spanId)) {
        next.delete(spanId);
      } else {
        next.add(spanId);
      }
      return next;
    });
  }, []);

  // 搜索导航：跳到上/下一个匹配项
  const navigateMatch = useCallback((direction: 'prev' | 'next') => {
    if (matchedIndices.length === 0) return;
    setCurrentMatchIndex(prev => {
      let next: number;
      if (direction === 'next') {
        next = (prev + 1) % matchedIndices.length;
      } else {
        next = (prev - 1 + matchedIndices.length) % matchedIndices.length;
      }
      const targetFlatIndex = matchedIndices[next];
      if (targetFlatIndex !== undefined) {
        virtualizer.scrollToIndex(targetFlatIndex, { align: 'center' });
      }
      return next;
    });
  }, [matchedIndices, virtualizer]);

  // 搜索变更时重置当前匹配索引，并跳到第一个匹配
  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    setCurrentMatchIndex(0);
  }, []);

  // 匹配的 span IDs 集合（用于高亮）
  const matchedSpanIDs = useMemo(() => {
    const set = new Set<string>();
    for (const idx of matchedIndices) {
      const node = visibleSpans[idx];
      if (node) set.add(node.span.spanId);
    }
    return set;
  }, [matchedIndices, visibleSpans]);

  // 当前聚焦的匹配 span ID
  const currentFocusedSpanID = useMemo(() => {
    if (matchedIndices.length === 0) return null;
    const idx = matchedIndices[currentMatchIndex];
    return idx !== undefined ? visibleSpans[idx]?.span.spanId ?? null : null;
  }, [matchedIndices, currentMatchIndex, visibleSpans]);

  const searchSummary = filterActive
    ? `${matchedIndices.length > 0 ? currentMatchIndex + 1 : 0}/${matchedIndices.length} matches`
    : `${visibleSpans.length} spans`;

  return (
    <div className="h-full flex flex-col bg-canvas text-ink">
      {/* 顶部摘要 + 操作 */}
      <div className="flex-shrink-0 border-b border-line bg-surface/95 backdrop-blur-sm shadow-sm">
        <div className="px-5 lg:px-6 pt-5 pb-4 flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-start xl:justify-between">
          <div className="min-w-0 w-full max-h-[160px] overflow-y-auto pr-1 xl:w-auto xl:flex-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-muted">
              <i className="fas fa-wave-square text-primary-500" />
              Trace Detail
            </div>
            <div className="mt-2 flex items-center gap-2 flex-wrap min-w-0">
              <h3 className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 text-lg lg:text-xl font-semibold text-ink">
                <span className="min-w-0 max-w-full basis-full truncate xl:basis-auto" title={rootServiceName}>{rootServiceName}</span>
                <span className="hidden flex-shrink-0 text-ink-muted xl:inline">/</span>
                <span className="min-w-0 max-w-full basis-full truncate text-ink-soft xl:basis-auto" title={rootOperationName}>{rootOperationName}</span>
              </h3>
              <span className="inline-flex items-center rounded-full bg-primary-50 px-2.5 py-1 text-[11px] font-semibold text-primary-700">
                {formatDuration(traceDurationNano)}
              </span>
              {header.method && (
                <span data-slot="trace-method" className="inline-flex items-center rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-soft">
                  {header.method}
                </span>
              )}
              {header.status && (
                <span data-slot="trace-status" data-status={statusKind}
                  className={`inline-flex items-center rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                    statusKind === 'success' ? 'bg-success-50 text-success-700 dark:bg-success-900/40 dark:text-success-200'
                      : statusKind === 'error' ? 'bg-danger-50 text-danger-700 dark:bg-danger-900/40 dark:text-danger-200'
                        : 'bg-canvas text-ink-soft'
                  }`}>
                  {header.status}
                </span>
              )}
              {errorSpanCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-danger-50 px-2.5 py-1 text-[11px] font-semibold text-danger-700 dark:bg-danger-900/40 dark:text-danger-300">
                  <i className="fas fa-exclamation-circle text-[10px]" />
                  {errorSpanCount} error spans
                </span>
              )}
            </div>
            <div className="mt-2 hidden items-center gap-2 lg:flex flex-nowrap overflow-x-auto pb-1 text-xs text-ink-muted">
              <span className="inline-flex shrink-0 items-center rounded-lg border border-line bg-canvas px-2.5 py-1 font-mono text-[11px] text-ink-soft max-w-full truncate whitespace-nowrap"
                data-slot="trace-id" title={`Trace ID ${trace.traceId}`}>
                {trace.traceId}
              </span>
              <button type="button" data-slot="trace-id-copy"
                aria-label={`复制 Trace ID ${trace.traceId}`} title="复制 Trace ID"
                onClick={() => void copyText(trace.traceId)}
                className="inline-flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-lg border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                <i aria-hidden="true" className="fas fa-copy text-[10px]" />
              </button>
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-canvas px-2 py-1">
                <i className="fas fa-bolt text-[10px] text-ink-muted" />
                {trace.spans.length} spans
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-canvas px-2 py-1">
                <i className="fas fa-cubes text-[10px] text-ink-muted" />
                {serviceStats.length} services
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-canvas px-2 py-1"
                data-slot="trace-start-time" title="Trace 开始的绝对时间（毫秒精度）">
                <i className="fas fa-clock text-[10px] text-ink-muted" />
                {formatTimestampPrecise(traceStartNano)}
              </span>
              {header.target && (
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-canvas px-2 py-1"
                  data-slot="trace-target" title={`Target ${header.target}（根 span 的请求目标）`}>
                  <i className="fas fa-bullseye text-[10px] text-ink-muted" />
                  <span className="max-w-[220px] truncate">Target {header.target}</span>
                </span>
              )}
            </div>
            {serviceStats.length > 0 && (
              <div className="mt-3 hidden items-center gap-2 lg:flex flex-nowrap overflow-x-auto pb-1">
                {serviceStats.slice(0, 6).map(svc => (
                  <span
                    key={svc.name}
                    className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] text-ink-soft shadow-sm"
                  >
                    <span
                      className="w-2 h-2 rounded-full flex-shrink-0"
                      style={{ backgroundColor: getServiceColor(svc.name) }}
                    />
                    <span className="truncate max-w-[180px]">{svc.name}</span>
                    <span className="text-ink-muted">{svc.count}</span>
                  </span>
                ))}
                {serviceStats.length > 6 && (
                  <span className="inline-flex items-center rounded-full bg-canvas px-2.5 py-1 text-[11px] text-ink-muted">
                    +{serviceStats.length - 6} more services
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 ml-2 lg:ml-4">
            {onLayoutChange && (
              <div
                data-slot="trace-layout-switch"
                className="inline-flex items-center rounded-lg border border-line bg-canvas p-0.5"
                role="group"
                aria-label="详情布局"
              >
                {(['side', 'bottom'] as const).map(option => (
                  <button
                    key={option}
                    type="button"
                    data-layout={option}
                    aria-pressed={layout === option}
                    title={option === 'side' ? '右侧抽屉' : '底部分栏'}
                    onClick={() => onLayoutChange(option)}
                    className={`px-2 py-1.5 rounded-md text-xs transition-colors ${
                      layout === option ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <i className={option === 'side' ? 'fas fa-columns' : 'fas fa-window-maximize fa-rotate-180'} />
                  </button>
                ))}
              </div>
            )}
            <button type="button" data-slot="trace-share" onClick={copyTraceLink}
              aria-label="Share trace link" title="复制当前 Trace 深链"
              className="px-3 py-2 text-xs bg-canvas text-ink-soft hover:bg-line rounded-xl transition flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
              <i aria-hidden="true" className="fas fa-share-nodes" />
              <span className="hidden sm:inline">Share</span>
            </button>
            {rootServiceName && (
              <button
                onClick={() => navigate(toMetrics(rootServiceName, currentReferer()))}
                className="px-3 py-2 text-xs bg-primary-50 text-primary-700 hover:bg-primary-100 rounded-xl transition flex items-center gap-1.5 shadow-sm"
                title="View Metrics for this Service"
                aria-label="View Metrics for this Service"
              >
                <i className="fas fa-chart-line" />
                <span className="hidden sm:inline">View Metrics</span>
              </button>
            )}
            <button
              onClick={() => navigate(toTraces({ service: rootServiceName, lookback: '1h' }, currentReferer()))}
              className="px-3 py-2 text-xs bg-canvas text-ink-soft hover:bg-line rounded-xl transition flex items-center gap-1.5"
              title="Search more Traces for this Service"
              aria-label="Search more Traces for this Service"
            >
              <i className="fas fa-search" />
              <span className="hidden sm:inline">More Traces</span>
            </button>
            <button
              onClick={onClose}
              className="w-10 h-10 inline-flex items-center justify-center rounded-xl text-ink-muted hover:text-ink-soft hover:bg-canvas transition"
              title="Close trace detail"
              aria-label="Close trace detail"
            >
              <i className="fas fa-times" />
            </button>
          </div>
        </div>

        {/* 工具栏：Tabs + Timeline 搜索 */}
        <div className="px-5 lg:px-6 pb-4 flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center rounded-2xl border border-line bg-canvas/80 p-1 shadow-sm overflow-x-auto"
            role="tablist" aria-label="Trace 分析视图页签" onKeyDown={handleViewTabKeyDown}>
            {VIEW_TABS.map(tab => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`trace-view-tab-${tab.key}`}
                ref={el => { tabRefs.current[tab.key] = el; }}
                aria-selected={activeTab === tab.key}
                aria-controls="trace-view-panel"
                aria-label={tab.label}
                tabIndex={activeTab === tab.key ? 0 : -1}
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                  activeTab === tab.key
                    ? 'bg-surface text-primary-700 dark:bg-primary-900/40 dark:text-primary-200 shadow-sm ring-1 ring-primary-100'
                    : 'text-ink-muted hover:text-ink-soft'
                }`}
              >
                <i aria-hidden="true" className={`fas ${tab.icon} text-[11px]`} />
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'timeline' ? (
            <div className="flex items-center gap-2 flex-1 min-w-[300px] max-w-[640px] ml-auto">
              <div className="relative flex-1">
                <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted text-xs" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => handleSearchChange(e.target.value)}
                  placeholder="Search service, operation, attributes..."
                  className="w-full pl-8 pr-3 py-2 text-sm border border-line rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-200 focus:border-primary-400 transition bg-surface"
                />
              </div>
              <span className="text-xs text-ink-muted tabular-nums whitespace-nowrap min-w-[64px] text-right">
                {searchSummary}
              </span>
              <button
                onClick={() => navigateMatch('prev')}
                disabled={matchedIndices.length === 0}
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-line bg-surface text-ink-muted hover:text-ink-soft hover:bg-canvas disabled:opacity-35 transition"
                title="Previous match"
                aria-label="Previous match"
              >
                <i className="fas fa-chevron-up text-[11px]" />
              </button>
              <button
                onClick={() => navigateMatch('next')}
                disabled={matchedIndices.length === 0}
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-line bg-surface text-ink-muted hover:text-ink-soft hover:bg-canvas disabled:opacity-35 transition"
                title="Next match"
                aria-label="Next match"
              >
                <i className="fas fa-chevron-down text-[11px]" />
              </button>
              {searchQuery.trim() && (
                <button
                  onClick={() => { setSearchQuery(''); setCurrentMatchIndex(0); }}
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-line bg-surface text-ink-muted hover:text-ink-soft hover:bg-canvas transition"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <i className="fas fa-times text-[11px]" />
                </button>
              )}
            </div>
          ) : (
            <div className="text-xs text-ink-muted ml-auto">
              Explore the selected trace using a different analytical view.
            </div>
          )}
        </div>
      </div>

      {/* Grafana TraceView 的 Span Filters：结构化条件与自由文本搜索共用 Prev/Next 结果集 */}
      {activeTab === 'timeline' && (
        <div className="flex-shrink-0 px-5 lg:px-6 pb-2" data-slot="trace-span-filters">
          <button type="button" data-slot="trace-span-filters-toggle" aria-expanded={filtersOpen}
            aria-controls="trace-span-filters-panel" onClick={() => setFiltersOpen(v => !v)}
            className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-soft hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
            <i aria-hidden="true" className={`fas fa-filter text-[11px] ${hasFilters ? 'text-primary-600' : 'text-ink-muted'}`} />
            Span Filters
            <span className="rounded-md bg-canvas px-1.5 py-0.5 text-[10px] tabular-nums text-ink-muted"
              data-slot="trace-span-filters-active" data-active={hasFilters ? 'true' : 'false'}>
              {hasFilters ? '已设置' : `${visibleSpans.length} spans`}
            </span>
            <i aria-hidden="true" className={`fas fa-chevron-${filtersOpen ? 'up' : 'down'} text-[10px] text-ink-muted`} />
          </button>
          {filtersOpen && (
            <div id="trace-span-filters-panel" role="group" aria-label="Span Filters"
              data-slot="trace-span-filters-panel"
              className="mt-2 grid grid-cols-1 gap-2 rounded-xl border border-line bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-[11px] text-ink-muted">Service name
                <select value={serviceFilter} data-slot="span-filter-service"
                  onChange={e => { setServiceFilter(e.target.value); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink">
                  <option value="">All service names</option>
                  {serviceOptions.map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-ink-muted">Span name
                <select value={operationFilter} data-slot="span-filter-operation"
                  onChange={e => { setOperationFilter(e.target.value); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink">
                  <option value="">All span names</option>
                  {operationOptions.map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-ink-muted">Duration &gt; (ms)
                <input type="number" min="0" step="0.001" value={minDuration} placeholder="e.g. 0.1"
                  data-slot="span-filter-min-duration"
                  onChange={e => { setMinDuration(e.target.value); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink" />
              </label>
              <label className="text-[11px] text-ink-muted">Duration &lt; (ms)
                <input type="number" min="0" step="0.001" value={maxDuration} placeholder="e.g. 100"
                  data-slot="span-filter-max-duration"
                  onChange={e => { setMaxDuration(e.target.value); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink" />
              </label>
              <label className="text-[11px] text-ink-muted">Tags · key
                <select value={tagKey} data-slot="span-filter-tag-key"
                  onChange={e => { setTagKey(e.target.value); setTagValue(''); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink">
                  <option value="">Select tag</option>
                  {tagKeyOptions.map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-ink-muted">Tags · value
                <select value={tagValue} data-slot="span-filter-tag-value" disabled={!tagKey}
                  onChange={e => { setTagValue(e.target.value); setCurrentMatchIndex(0); }}
                  className="mt-1 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink disabled:opacity-50">
                  <option value="">Select value</option>
                  {tagValueOptions.map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-2" data-slot="span-filter-actions">
                <button type="button" data-slot="span-filter-clear" aria-label="Clear filters button"
                  disabled={!hasFilters}
                  onClick={() => { setServiceFilter(''); setOperationFilter(''); setMinDuration(''); setMaxDuration(''); setTagKey(''); setTagValue(''); setMatchesOnly(false); setCurrentMatchIndex(0); }}
                  className="rounded-md border border-line bg-canvas px-2 py-1.5 text-[11px] text-ink-soft hover:bg-line disabled:opacity-40">
                  Clear
                </button>
                <label className="inline-flex min-h-[28px] items-center gap-1.5 pr-1 text-[11px] text-ink-muted">
                  <input type="checkbox" checked={matchesOnly} data-slot="span-filter-matches-only"
                    aria-label="Show matches only switch"
                    className="h-4 w-4"
                    onChange={e => { setMatchesOnly(e.target.checked); setCurrentMatchIndex(0); }} />
                  Show matches only
                </label>
                <span className="text-[11px] tabular-nums text-ink-muted" role="status"
                  data-slot="span-filter-summary" data-matches={matchedIndices.length}>
                  {filterActive ? `${matchedIndices.length} matches` : `${visibleSpans.length} spans`}
                </span>
                <div className="ml-auto inline-flex items-center gap-1">
                  <button type="button" data-slot="span-filter-prev" aria-label="Prev result button"
                    disabled={matchedIndices.length === 0} onClick={() => navigateMatch('prev')}
                    className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line disabled:opacity-40">Prev</button>
                  <button type="button" data-slot="span-filter-next" aria-label="Next result button"
                    disabled={matchedIndices.length === 0} onClick={() => navigateMatch('next')}
                    className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line disabled:opacity-40">Next</button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 内容区 */}
      {activeTab === 'timeline' ? (
        <div className="flex-1 min-h-0 p-4 lg:p-5" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <div className="h-full min-h-0 rounded-2xl border border-line bg-surface shadow-sm overflow-hidden flex flex-col">
            {/* 鸟瞰图：点击条目定位到虚拟列表对应 span 并展开详情；窄屏让位给列表本身 */}
            <div className="hidden lg:block">
              <TraceMinimap
                spans={visibleSpans}
                traceDurationNano={traceDurationNano}
                onPick={(index) => {
                  virtualizer.scrollToIndex(index, { align: 'start' });
                  const node = visibleSpans[index];
                  if (node) setExpandedSpanIDs(prev => new Set(prev).add(node.span.spanId));
                }}
              />
            </div>
            {/* Timeline Header */}
            <div className="flex-shrink-0 border-b border-line bg-canvas/85 px-4 lg:px-5 py-3 flex items-center text-[11px] font-medium text-ink-muted">
              <div className="w-[180px] sm:w-[260px] lg:w-[340px] xl:w-[380px] flex-shrink-0 pr-4">Service / Operation</div>
              <div className="flex-1 grid grid-cols-5 items-center text-right"
                data-slot="trace-timeline-ruler" title="刻度均为相对于 trace 起点的偏移">
                <span className="text-left">0</span>
                <span>{formatDuration(traceDurationNano / 4)}</span>
                <span>{formatDuration(traceDurationNano / 2)}</span>
                <span>{formatDuration(traceDurationNano * 3 / 4)}</span>
                <span>{formatDuration(traceDurationNano)}</span>
              </div>
            </div>

            {/* Virtual Scroll Span Rows */}
            <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
              <div
                style={{
                  height: `${virtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {virtualizer.getVirtualItems().map(virtualRow => {
                  const node = visibleSpans[virtualRow.index];
                  if (!node) return null;
                  const isDetailExpanded = expandedSpanIDs.has(node.span.spanId);
                  const isCollapsed = collapsedSpanIDs.has(node.span.spanId);
                  const isMatched = matchedSpanIDs.has(node.span.spanId);
                  const isFocused = currentFocusedSpanID === node.span.spanId;

                  return (
                    <div
                      key={node.span.spanId}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <VirtualSpanRow
                        node={node}
                        traceDurationNano={traceDurationNano}
                        traceStartNano={traceStartNano}
                        isDetailExpanded={isDetailExpanded}
                        isCollapsed={isCollapsed}
                        hasChildren={node.children.length > 0}
                        isMatched={isMatched}
                        isFocused={isFocused}
                        onToggleCollapse={toggleCollapse}
                        onToggleDetail={toggleDetail}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : activeTab === 'statistics' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-5" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <div className="rounded-2xl border border-line bg-surface shadow-sm p-4">
            <TraceStatisticsView trace={trace} />
          </div>
        </div>
      ) : activeTab === 'table' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-5" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <div className="rounded-2xl border border-line bg-surface shadow-sm p-4">
            <TraceSpanTableView trace={trace} />
          </div>
        </div>
      ) : activeTab === 'flamegraph' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-5" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <div className="rounded-2xl border border-line bg-surface shadow-sm p-4">
            <TraceFlamegraphView trace={trace} />
          </div>
        </div>
      ) : activeTab === 'graph' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-5" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <div className="rounded-2xl border border-line bg-surface shadow-sm p-4">
            <TraceGraphView trace={trace} />
          </div>
        </div>
      ) : activeTab === 'json' ? (
        <div className="flex min-h-0 flex-1 flex-col" role="tabpanel" id="trace-view-panel" aria-labelledby={`trace-view-tab-${activeTab}`}>
          <TraceJsonView trace={trace} />
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// VirtualSpanRow 组件 - 虚拟滚动中的单个 Span 行
// ============================================================================

interface VirtualSpanRowProps {
  node: SpanTreeNode;
  traceDurationNano: number;
  traceStartNano: number;
  isDetailExpanded: boolean;
  isCollapsed: boolean;
  hasChildren: boolean;
  isMatched: boolean;
  isFocused: boolean;
  onToggleCollapse: (spanId: string) => void;
  onToggleDetail: (spanId: string) => void;
}

function VirtualSpanRow({
  node,
  traceDurationNano,
  traceStartNano,
  isDetailExpanded,
  isCollapsed,
  hasChildren,
  isMatched,
  isFocused,
  onToggleCollapse,
  onToggleDetail,
}: VirtualSpanRowProps) {
  const { span, depth } = node;

  const serviceColor = getServiceColor(span.serviceName);
  const hasError = isSpanError(span);

  // 计算时间轴位置（纳秒）
  const spanStartNano = Number(span.startTimeUnixNano);
  const spanDurationNano = Number(span.durationNano) || (Number(span.endTimeUnixNano) - spanStartNano);

  const offsetPercent = traceDurationNano > 0
    ? ((spanStartNano - traceStartNano) / traceDurationNano) * 100
    : 0;
  const widthPercent = traceDurationNano > 0
    ? Math.max((spanDurationNano / traceDurationNano) * 100, 0.3)
    : 0;
  const showDurationLabel = widthPercent >= 8;

  // 构建行背景色
  let rowBgClass = 'bg-surface';
  if (isFocused) {
    rowBgClass = 'bg-warning-50 dark:bg-warning-900/30';
  } else if (isMatched) {
    rowBgClass = 'bg-warning-50/70 dark:bg-warning-900/20';
  } else if (hasError) {
    rowBgClass = 'bg-danger-50/30 dark:bg-danger-900/20';
  }

  return (
    <>
      {/* Span Bar Row */}
      <div
        className={`flex items-center border-b border-line hover:bg-canvas/80 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 ${rowBgClass}`}
        role="button"
        tabIndex={0}
        aria-expanded={isDetailExpanded}
        aria-label={`${span.serviceName} / ${span.name}${hasError ? '（错误 span）' : ''}`}
        onClick={() => onToggleDetail(span.spanId)}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return; // 内部折叠按钮有自己的键盘语义
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleDetail(span.spanId); }
        }}
      >
        {/* Left: Service / Operation */}
        <div
          className="w-[180px] sm:w-[260px] lg:w-[340px] xl:w-[380px] flex-shrink-0 px-4 py-2.5 flex items-center gap-2 text-sm truncate"
          style={{ paddingLeft: `${16 + depth * 16}px` }}
        >
          {hasChildren ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(span.spanId);
              }}
              className="w-6 h-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink-soft hover:bg-canvas flex-shrink-0 transition"
              aria-label={isCollapsed ? 'Expand span children' : 'Collapse span children'}
            >
              <i className={`fas fa-chevron-${isCollapsed ? 'right' : 'down'} text-[10px]`} />
            </button>
          ) : (
            <span className="w-6 h-6 flex-shrink-0" />
          )}
          <span
            className="w-2.5 h-2.5 rounded-full flex-shrink-0 shadow-[0_0_0_2px_rgba(255,255,255,0.9)]"
            style={{ backgroundColor: serviceColor }}
          />
          <div className="min-w-0 flex items-center gap-1.5 truncate">
            <span className="font-semibold text-ink-soft truncate max-w-[140px]" title={span.serviceName}>
              {span.serviceName}
            </span>
            <span className="text-ink-soft">/</span>
            <span className="text-ink-soft truncate" title={span.name}>
              {span.name}
            </span>
          </div>
          {hasError && (
            <i aria-hidden="true" className="fas fa-exclamation-circle text-danger-600 dark:text-danger-300 text-xs ml-1 flex-shrink-0" />
          )}
        </div>

        {/* Right: Timeline Bar */}
        <div className="flex-1 px-4 py-2.5 h-10">
          <div className="relative h-full">
            <div className="absolute inset-y-1 left-0 right-0 rounded-md bg-canvas" />
            <div className="absolute inset-y-1 left-0 right-0 bg-[linear-gradient(to_right,transparent_0%,transparent_calc(25%-1px),rgba(148,163,184,0.18)_calc(25%-1px),rgba(148,163,184,0.18)_25%,transparent_25%,transparent_calc(50%-1px),rgba(148,163,184,0.18)_calc(50%-1px),rgba(148,163,184,0.18)_50%,transparent_50%,transparent_calc(75%-1px),rgba(148,163,184,0.18)_calc(75%-1px),rgba(148,163,184,0.18)_75%,transparent_75%)] rounded-md pointer-events-none" />
            <div
              className="absolute top-1/2 -translate-y-1/2 rounded-md h-5 min-w-[4px] flex items-center justify-end px-1.5 shadow-sm ring-1 ring-black/5"
              style={{
                left: `${offsetPercent}%`,
                width: `${widthPercent}%`,
                backgroundColor: serviceColor,
                opacity: hasError ? 0.95 : 0.82,
              }}
            >
              {showDurationLabel ? (
                <span className="rounded bg-canvas px-1 text-[10px] font-medium whitespace-nowrap text-ink-soft">
                  {formatDuration(spanDurationNano)}
                </span>
              ) : (
                <span className="sr-only">{formatDuration(spanDurationNano)}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Expanded Detail */}
      {isDetailExpanded && (
        <div className="border-b border-line bg-canvas/70 px-4 lg:px-6 py-4">
          <SpanDetail span={span} traceStartNano={traceStartNano} />
        </div>
      )}
    </>
  );
}

// ============================================================================
// SpanDetail 组件 - Span 详情面板（内联展开）
// ============================================================================

interface SpanDetailProps {
  span: OTelSpan;
  traceStartNano: number;
}

function SpanDetail({ span, traceStartNano }: SpanDetailProps) {
  const serviceColor = getServiceColor(span.serviceName);
  const hasLinks = (span.links?.length ?? 0) > 0;
  const hasEvents = (span.events?.length ?? 0) > 0;
  const hasResource = (span.resource?.length ?? 0) > 0;
  const hasAttributes = (span.attributes?.length ?? 0) > 0;

  const spanStartNano = Number(span.startTimeUnixNano);
  const spanDurationNano = Number(span.durationNano) || (Number(span.endTimeUnixNano) - spanStartNano);
  const relativeStartNano = spanStartNano - traceStartNano;

  // 复制到剪贴板（兼容 HTTP）
  const copyToClipboard = (text: string) => {
    copyText(text);
  };

  return (
    <div className="space-y-3">
      {/* 顶部颜色条 + Overview */}
      <div
        className="rounded-lg border border-line overflow-hidden"
        style={{ borderTopWidth: '3px', borderTopColor: serviceColor }}
      >
        <div className="px-4 py-3 bg-surface">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-x-6 gap-y-2">
            <OverviewItem label="Service" value={span.serviceName} />
            <OverviewItem label="Duration" value={formatDuration(spanDurationNano)} bold />
            <OverviewItem label="Start Offset" value={formatRelativeOffset(relativeStartNano)}
              slot="span-start-offset" title="相对于 trace 起点的偏移（不是绝对时间）" />
            <OverviewItem label="Kind" value={formatSpanKind(span.kind)} />
            <OverviewItem label="Absolute Time" value={formatTimestampPrecise(spanStartNano)} small
              slot="span-absolute-time" title="Span 开始的绝对时间（毫秒精度）" />
          </div>
        </div>
      </div>

      {/* Status */}
      {span.status && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-ink-muted font-medium">Status:</span>
          <span className={`px-2 py-0.5 rounded-full font-semibold text-[10px] ${
            span.status.code === 'STATUS_CODE_ERROR'
              ? 'bg-danger-100 text-danger-700 dark:bg-danger-900/40 dark:text-danger-200'
              : span.status.code === 'STATUS_CODE_OK'
                ? 'bg-success-100 text-success-700 dark:bg-success-900/40 dark:text-success-200'
                : 'bg-canvas text-ink-soft'
          }`}>
            {span.status.code.replace('STATUS_CODE_', '')}
          </span>
          {span.status.message && (
            <span className="text-ink-muted truncate">{span.status.message}</span>
          )}
        </div>
      )}

      {/* Accordion 区域 */}
      <div className="space-y-2">
        {/* Attributes */}
        {hasAttributes && (
          <AccordionSection
            title="Attributes"
            icon="fa-tags"
            count={span.attributes!.length}
            defaultOpen={true}
            summary={<AttributesSummary attributes={span.attributes!} />}
          >
            <KeyValueTable items={span.attributes!} />
          </AccordionSection>
        )}

        {/* Events */}
        {hasEvents && (
          <AccordionSection
            title="Events"
            icon="fa-list-ol"
            count={span.events!.length}
            defaultOpen={false}
          >
            <EventsList events={span.events!} traceStartNano={traceStartNano} />
          </AccordionSection>
        )}

        {/* Resource */}
        {hasResource && (
          <AccordionSection
            title="Resource"
            icon="fa-server"
            count={span.resource!.length}
            defaultOpen={false}
            summary={<AttributesSummary attributes={span.resource!} maxItems={3} />}
          >
            <KeyValueTable items={span.resource!} />
          </AccordionSection>
        )}

        {/* Links */}
        {hasLinks && (
          <AccordionSection
            title="Links"
            icon="fa-link"
            count={span.links!.length}
            defaultOpen={false}
          >
            <div className="space-y-1.5">
              {span.links!.map((link, i) => (
                <div key={i} className="flex items-center gap-2 text-xs py-1">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-primary-50 text-primary-700 border border-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-700">
                    LINK
                  </span>
                  <span className="font-mono text-ink-muted truncate" title={`trace:${link.traceId} span:${link.spanId}`}>
                    {link.traceId.substring(0, 8)}...:{link.spanId.substring(0, 8)}...
                  </span>
                  {link.attributes && link.attributes.length > 0 && (
                    <span className="text-ink-muted text-[10px]">
                      ({link.attributes.length} attrs)
                    </span>
                  )}
                </div>
              ))}
            </div>
          </AccordionSection>
        )}
      </div>

      {/* Footer - Debug Info */}
      <div className="flex items-center justify-between px-1 pt-1">
        <div className="text-xs text-ink-muted flex items-center gap-1.5 min-w-0">
          <span className="text-ink-muted font-medium flex-shrink-0">SpanID:</span>
          <span className="font-mono truncate" title={span.spanId}>{span.spanId}</span>
          {span.parentSpanId && (
            <>
              <span className="text-ink-muted mx-1">|</span>
              <span className="text-ink-muted font-medium flex-shrink-0">Parent:</span>
              <span className="font-mono truncate" title={span.parentSpanId}>{span.parentSpanId.substring(0, 8)}...</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0 ml-3">
          <button
            onClick={(e) => { e.stopPropagation(); copyToClipboard(span.spanId); }}
            className="px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink bg-surface border border-line hover:border-line rounded-md transition flex items-center gap-1.5"
            title="Copy Span ID"
          >
            <i className="fas fa-copy text-[10px]" />
            Copy ID
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              const deepLink = `${window.location.origin}${window.location.pathname}?uiFind=${span.spanId}`;
              copyToClipboard(deepLink);
            }}
            className="px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink bg-surface border border-line hover:border-line rounded-md transition flex items-center gap-1.5"
            title="Copy deep link to this span"
          >
            <i className="fas fa-link text-[10px]" />
            Deep Link
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// OverviewItem - Overview 区域的单个信息项
// ============================================================================

function OverviewItem({
  label,
  value,
  bold = false,
  small = false,
  slot,
  title,
}: {
  label: string;
  value: string;
  bold?: boolean;
  small?: boolean;
  slot?: string;
  title?: string;
}) {
  return (
    <div>
      <div className="text-[10px] text-ink-muted uppercase tracking-wider mb-0.5">{label}</div>
      <div
        data-slot={slot}
        title={title}
        className={`${small ? 'text-xs' : 'text-sm'} ${
          bold ? 'font-bold text-ink' : 'text-ink-soft'
        } font-mono`}
      >
        {value}
      </div>
    </div>
  );
}

// ============================================================================
// AccordionSection - 可折叠的内容区域
// ============================================================================

interface AccordionSectionProps {
  title: string;
  icon: string;
  count?: number;
  defaultOpen?: boolean;
  variant?: 'default' | 'warning';
  /** 折叠时显示的摘要内容 */
  summary?: ReactNode;
  children: ReactNode;
}

function AccordionSection({
  title,
  icon,
  count,
  defaultOpen = false,
  variant = 'default',
  summary,
  children,
}: AccordionSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const panelId = useId();
  const headerId = `${panelId}-header`;

  const isWarning = variant === 'warning';
  const borderColor = isWarning ? 'border-warning-200 dark:border-warning-800' : 'border-line';
  const headerBg = isWarning
    ? 'bg-warning-50/80 hover:bg-warning-50 dark:bg-warning-900/20 dark:hover:bg-warning-900/30'
    : 'bg-canvas/50 hover:bg-canvas/60';
  const iconColor = isWarning ? 'text-warning-600 dark:text-warning-300' : 'text-ink-muted';
  const titleColor = isWarning ? 'text-warning-800 dark:text-warning-200' : 'text-ink-soft';

  return (
    <div className={`border rounded-xl overflow-hidden ${borderColor}`}>
      {/* Header */}
      <button
        id={headerId}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={(e) => { e.stopPropagation(); setIsOpen(!isOpen); }}
        className={`w-full flex items-center gap-2 px-3 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 ${headerBg}`}
      >
        <span className={`w-4 h-4 rounded-md inline-flex items-center justify-center flex-shrink-0 ${
          isWarning ? 'bg-warning-100 text-warning-800 dark:bg-warning-900/40 dark:text-warning-200' : 'bg-canvas text-ink-muted'
        }`}>
          <i aria-hidden="true" className={`fas ${isOpen ? 'fa-minus' : 'fa-plus'} text-[9px]`} />
        </span>
        <i aria-hidden="true" className={`fas ${icon} text-[10px] ${iconColor}`} />
        <span className={titleColor}>{title}</span>
        {count !== undefined && count > 0 && (
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
              isWarning
                ? 'bg-warning-100 text-warning-800 dark:bg-warning-900/40 dark:text-warning-200'
                : 'bg-canvas text-ink-muted'
            }`}
          >
            {count}
          </span>
        )}
      </button>

      {/* 面板常驻以便 aria-controls 始终有效；折叠且无摘要时隐藏 */}
      <div
        id={panelId}
        role="region"
        aria-labelledby={headerId}
        hidden={!isOpen && !summary}
        className={`border-t border-line bg-surface ${isOpen ? 'px-3 py-2.5' : 'px-3 py-1.5'}`}
      >
        {!isOpen && summary}
        {isOpen && children}
      </div>
    </div>
  );
}

// ============================================================================
// AttributesSummary - 折叠时的 Attributes 摘要
// ============================================================================

function AttributesSummary({
  attributes,
  maxItems = 5,
}: {
  attributes: KeyValue[];
  maxItems?: number;
}) {
  const displayAttrs = attributes.slice(0, maxItems);
  const remaining = attributes.length - maxItems;

  return (
    <div className="flex flex-wrap gap-1">
      {displayAttrs.map((attr, i) => {
        const displayVal = String(anyValueToDisplay(attr.value));
        return (
          <span
            key={i}
            className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] bg-canvas text-ink-soft font-mono max-w-[200px] truncate"
            title={`${attr.key}=${displayVal}`}
          >
            <span className="text-ink-muted">{attr.key}</span>
            <span className="text-ink-muted mx-0.5">=</span>
            <span className="truncate">{displayVal}</span>
          </span>
        );
      })}
      {remaining > 0 && (
        <span className="text-[10px] text-ink-muted self-center">
          +{remaining} more
        </span>
      )}
    </div>
  );
}

// ============================================================================
// KeyValueTable - 通用 key-value 表格（带 hover 复制按钮）
// ============================================================================

function KeyValueTable({ items }: { items: KeyValue[] }) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const handleCopy = useCallback((value: string, index: number) => {
    copyText(value);
    setCopiedIndex(index);
    setTimeout(() => setCopiedIndex(null), 1500);
  }, []);

  return (
    <div className="rounded border border-line overflow-hidden">
      <table aria-label="Span 键值明细" className="w-full text-xs">
        <tbody>
          {items.map((attr, i) => {
            const displayVal = String(anyValueToDisplay(attr.value));
            return (
              <tr
                key={i}
                className={`group ${i % 2 === 0 ? 'bg-canvas/50' : 'bg-surface'} hover:bg-primary-50/30 dark:hover:bg-primary-900/20 transition-colors`}
              >
                <td className="px-2.5 py-1.5 font-mono text-ink-muted w-2/5 align-top">
                  {attr.key}
                </td>
                <td className="px-2.5 py-1.5 text-ink align-top">
                  <div className="flex items-start justify-between gap-1">
                    <span className="break-all">
                      <AttributeValue attr={attr} />
                    </span>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleCopy(displayVal, i); }}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 p-0.5 text-ink-muted hover:text-ink-soft transition flex-shrink-0 rounded"
                      title="Copy value"
                      aria-label={`复制 ${attr.key} 的值`}
                    >
                      <i aria-hidden="true" className={`fas ${copiedIndex === i ? 'fa-check text-success-600 dark:text-success-300' : 'fa-copy'} text-[9px]`} />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ============================================================================
// AttributeValue - 格式化 Attribute 值显示
// ============================================================================

function AttributeValue({ attr }: { attr: KeyValue }) {
  const val = anyValueToDisplay(attr.value);
  const strVal = String(val);

  // 错误状态高亮
  if (attr.key === 'error' && attr.value.boolValue === true) {
    return <span className="text-danger-700 dark:text-danger-300 font-semibold">true</span>;
  }
  if (attr.key === 'otel.status_code' && attr.value.stringValue === 'ERROR') {
    return <span className="text-danger-700 dark:text-danger-300 font-semibold">ERROR</span>;
  }
  if (attr.key === 'http.status_code' || attr.key === 'http.response.status_code') {
    const code = Number(strVal);
    if (code >= 400) {
      return <span className="text-danger-700 dark:text-danger-300 font-semibold">{strVal}</span>;
    }
    if (code >= 300) {
      return <span className="text-warning-700 dark:text-warning-300">{strVal}</span>;
    }
    return <span className="text-success-700 dark:text-success-300">{strVal}</span>;
  }

  // 布尔值
  if (attr.value.boolValue !== undefined) {
    return <span className={attr.value.boolValue ? 'text-success-700 dark:text-success-300' : 'text-ink-muted'}>{strVal}</span>;
  }

  // 长文本尝试格式化
  if (typeof val === 'string' && val.length > 100) {
    return <LongValueDisplay value={val} />;
  }

  return <span className="break-all">{strVal}</span>;
}

// ============================================================================
// LongValueDisplay - 长文本值展示（可展开/折叠）
// ============================================================================

function LongValueDisplay({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false);
  const displayValue = expanded ? value : value.substring(0, 100) + '...';

  return (
    <div>
      <span className="break-all">{displayValue}</span>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setExpanded(!expanded);
        }}
        className="ml-1 text-primary-700 dark:text-primary-300 hover:text-primary-800 dark:hover:text-primary-200 text-[10px] font-medium"
      >
        {expanded ? 'Show less' : 'Show more'}
      </button>
    </div>
  );
}

// ============================================================================
// TraceJsonView - 原始 JSON 数据查看（方便 agent 分析和优化）
// ============================================================================

function TraceJsonView({ trace }: TraceDetailProps) {
  const [copied, setCopied] = useState(false);

  const jsonText = useMemo(() => {
    try {
      return JSON.stringify(trace, null, 2);
    } catch {
      return '{}';
    }
  }, [trace]);

  const lineCount = useMemo(() => jsonText.split('\n').length, [jsonText]);

  const handleCopy = useCallback(() => {
    copyText(jsonText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [jsonText]);

  const handleDownload = useCallback(() => {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trace-${trace.traceId.substring(0, 16)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [jsonText, trace.traceId]);

  return (
    <div className="flex-1 min-h-0 flex flex-col p-4 lg:p-5">
      {/* 工具栏 */}
      <div className="flex-shrink-0 flex items-center justify-between mb-3 px-2">
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <i className="fas fa-file-code text-ink-muted" />
            <span className="font-mono text-ink-soft">{trace.traceId}</span>
          </span>
          <span className="text-ink-muted">|</span>
          <span>{trace.spans.length} spans</span>
          <span className="text-ink-muted">|</span>
          <span>{lineCount} lines</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-line bg-surface text-ink-soft hover:bg-canvas hover:border-line transition shadow-sm"
          >
            <i className={`fas ${copied ? 'fa-check text-success-600 dark:text-success-300' : 'fa-copy'} text-[11px]`} />
            {copied ? 'Copied!' : 'Copy'}
          </button>
          <button
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-primary-50 text-primary-700 hover:bg-primary-100 transition shadow-sm"
          >
            <i className="fas fa-download text-[11px]" />
            Download .json
          </button>
        </div>
      </div>

      {/* JSON 内容区 — 代码风格展示 */}
      <div className="flex-1 min-h-0 rounded-2xl border border-line bg-[#1e293b] shadow-sm overflow-hidden">
        <pre className="h-full overflow-auto p-5 text-[13px] leading-relaxed font-mono text-ink-muted whitespace-pre">
          <code>{jsonText}</code>
        </pre>
      </div>
    </div>
  );
}

// ============================================================================
// EventsList - Events 列表
// ============================================================================

function EventsList({
  events,
  traceStartNano,
}: {
  events: OTelSpan['events'] & {};
  traceStartNano: number;
}) {
  const [expandedEvents, setExpandedEvents] = useState<Set<number>>(new Set());

  const toggleEvent = useCallback((index: number) => {
    setExpandedEvents(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  return (
    <div className="space-y-1.5">
      {events.map((event, i) => {
        const isExpanded = expandedEvents.has(i);
        const eventTimeNano = Number(event.timeUnixNano);
        const relativeNano = eventTimeNano - traceStartNano;

        return (
          <div
            key={i}
            className="rounded border border-line overflow-hidden"
          >
            {/* Event Header */}
            <button
              onClick={(e) => { e.stopPropagation(); toggleEvent(i); }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs bg-canvas/50 hover:bg-canvas/60 transition-colors"
            >
              <i
                className={`fas fa-chevron-right text-[8px] text-ink-muted transition-transform duration-150 ${
                  isExpanded ? 'rotate-90' : ''
                }`}
              />
              <span className="font-mono text-ink-muted" data-slot="span-event-offset"
                title="相对于 trace 起点的偏移">
                {formatRelativeOffset(relativeNano)}
              </span>
              <span className="text-ink-soft font-medium truncate">
                {event.name}
              </span>
              {event.attributes && event.attributes.length > 0 && (
                <span className="ml-auto text-[10px] text-ink-muted flex-shrink-0">
                  {event.attributes.length} attr{event.attributes.length !== 1 ? 's' : ''}
                </span>
              )}
            </button>

            {/* Event Attributes */}
            {isExpanded && event.attributes && event.attributes.length > 0 && (
              <div className="border-t border-line bg-surface">
                <table className="w-full text-xs">
                  <tbody>
                    {event.attributes.map((attr, j) => (
                      <tr key={j} className={j % 2 === 0 ? 'bg-canvas/30' : ''}>
                        <td className="px-2.5 py-1 font-mono text-ink-muted w-1/3 align-top">
                          {attr.key}
                        </td>
                        <td className="px-2.5 py-1 text-ink-soft break-all align-top">
                          {String(anyValueToDisplay(attr.value))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
