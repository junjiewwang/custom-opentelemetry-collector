/**
 * Traces 页面 - Trace 数据查询与可视化
 *
 * 功能：
 * - 搜索面板（Service、Operation、Tags、时间范围、Duration）
 * - 结果列表（Trace ID、Duration、Spans 数量等）
 * - 点击展开 Trace Detail 时间轴
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import ReactECharts from 'echarts-for-react';
import { apiClient } from '@/api/client';
import { traceToListItem, formatDuration, formatTimestamp, getServiceColor } from '@/utils/trace';
import { timeRangeMs } from '@/utils/metric';
import { DRILLDOWN } from '@/lib/drilldown';
import { useUrlState } from '@/hooks/useUrlState';
import { normalizeError } from '@/hooks/useAsync';
import type { OTelTrace, TraceListItem, TraceSearchParams } from '@/types/trace';
import TraceDetail from '@/components/TraceDetail';
import DetailDrawer from '@/components/DetailDrawer';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import TimeRangePicker from '@/components/TimeRangePicker';
import { ErrorBanner } from '@/components/ui/error-banner';
import { FilterTags, type FilterTagItem } from '@/components/ui/filter-tags';

// ============================================================================
// 排序选项
// ============================================================================

type SortOrder = 'most-recent' | 'longest' | 'shortest' | 'most-spans' | 'least-spans';

function lookbackMs(lookback: string): number {
  return timeRangeMs(lookback);
}

function formatDateTime(date: Date): string {
  // datetime-local expects LOCAL time (no timezone marker).
  // Use local components, not toISOString() (which is UTC).
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' + pad(date.getMonth() + 1) +
    '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) +
    ':' + pad(date.getMinutes())
  );
}

function applyLookback(lb: string): [string, string] {
  const end = new Date();
  const start = new Date(end.getTime() - lookbackMs(lb));
  return [formatDateTime(start), formatDateTime(end)];
}

const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: 'most-recent', label: 'Most Recent' },
  { value: 'longest', label: 'Longest First' },
  { value: 'shortest', label: 'Shortest First' },
  { value: 'most-spans', label: 'Most Spans' },
  { value: 'least-spans', label: 'Least Spans' },
];

const SORT_COMPARATORS: Record<SortOrder, (a: TraceListItem, b: TraceListItem) => number> = {
  'most-recent': (a, b) => b.startTimeMs - a.startTimeMs,
  'longest': (a, b) => b.durationUs - a.durationUs,
  'shortest': (a, b) => a.durationUs - b.durationUs,
  'most-spans': (a, b) => b.spanCount - a.spanCount,
  'least-spans': (a, b) => a.spanCount - b.spanCount,
};

/** 保证当前选中值（通常来自深链）始终是可选项，避免回显与下拉框互相矛盾。 */
function mergeCurrentOption(options: string[], current: string): string[] {
  return Array.from(new Set(current ? [...options, current] : options)).sort();
}

export default function TracesPage() {
  // ========================================================================
  // URL 查询参数（支持从其他页面联动跳转）
  // 例如: /traces?service=my-svc&lookback=1h 或 /traces?traceID=...&referer=/logs?...
  const { searchParams, patch } = useUrlState();
  const traceIDFromURL = searchParams.get(DRILLDOWN.traceID);

  // 是否已从 URL 参数初始化过（防止重复触发搜索）
  const initializedFromURL = useRef(false);
  // URL 初始化后是否仍需自动执行一次搜索；用 state 让 effect 能按最新筛选条件触发
  const [pendingAutoSearch, setPendingAutoSearch] = useState(false);

  // ========================================================================
  // State
  // ========================================================================

  // 搜索面板
  const [services, setServices] = useState<string[]>([]);
  const [operations, setOperations] = useState<string[]>([]);
  const [selectedService, setSelectedService] = useState('');
  const [selectedOperation, setSelectedOperation] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [timeStart, setTimeStart] = useState(() => formatDateTime(new Date(Date.now() - 3600000)));
  const [timeEnd, setTimeEnd] = useState(() => formatDateTime(new Date()));
  const [minDuration, setMinDuration] = useState('');
  const [maxDuration, setMaxDuration] = useState('');
  const [limit, setLimit] = useState(20);

  // 异步接口回调可能晚于 URL 初始化，用 ref 读取最新选中值，避免把深链项覆盖掉。
  const selectedServiceRef = useRef('');
  selectedServiceRef.current = selectedService;
  const selectedOperationRef = useRef('');
  selectedOperationRef.current = selectedOperation;

  // 结果
  const [traces, setTraces] = useState<TraceListItem[]>([]);
  const [rawTraces, setRawTraces] = useState<OTelTrace[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 详情：列表选中 或 traceID 深链（跨信号下钻）直接打开
  const [selectedTraceID, setSelectedTraceID] = useState<string | null>(null);
  const [deeplinkTrace, setDeeplinkTrace] = useState<OTelTrace | null>(null);
  const [deeplinkError, setDeeplinkError] = useState('');
  const [deeplinkLoading, setDeeplinkLoading] = useState(false);
  const deeplinkSeq = useRef(0);

  // 排序
  const [sortOrder, setSortOrder] = useState<SortOrder>('most-recent');

  // ========================================================================
  // 加载 Service 列表
  // ========================================================================

  useEffect(() => {
    loadServices();
  }, [timeStart, timeEnd]);

  const loadServices = async () => {
    try {
      const resp = await apiClient.getTraceServices(
        String(new Date(timeStart).getTime()),
        String(new Date(timeEnd).getTime()),
      );
      const svcList = (resp.data ?? []).map(s => s.name);
      // 深链指定的 service 可能不在当前时间窗的服务列表里（无数据/接口不可用），
      // 仍保留为可选项，否则会出现「筛选 Tag 已显示选中、下拉框却显示未选」的矛盾。
      setServices(mergeCurrentOption(svcList, selectedServiceRef.current));
    } catch {
      // Storage backend 未配置或不可用，静默处理
      setServices(mergeCurrentOption([], selectedServiceRef.current));
    }
  };

  // ========================================================================
  // 从 URL 查询参数初始化搜索条件
  // 支持参数: service, operation, lookback, tags, minDuration, maxDuration, limit
  // ========================================================================

  useEffect(() => {
    if (initializedFromURL.current) return;
    initializedFromURL.current = true;

    const urlService = searchParams.get(DRILLDOWN.service);
    const urlOperation = searchParams.get('operation');
    const urlLookback = searchParams.get(DRILLDOWN.lookback);
    const urlTags = searchParams.get('tags');
    const urlMinDuration = searchParams.get('minDuration');
    const urlMaxDuration = searchParams.get('maxDuration');
    const urlLimit = searchParams.get('limit');

    // 如果 URL 中没有 service 参数，不做任何初始化
    if (!urlService) return;

    setSelectedService(urlService);
    if (urlOperation) setSelectedOperation(urlOperation);
    if (urlLookback) {
      const [s, e] = applyLookback(urlLookback);
      setTimeStart(s); setTimeEnd(e);
    }
    if (urlTags) setTagsInput(urlTags);
    if (urlMinDuration) setMinDuration(urlMinDuration);
    if (urlMaxDuration) setMaxDuration(urlMaxDuration);
    if (urlLimit) setLimit(Number(urlLimit));

    // 标记需要在筛选条件全部落位后自动执行搜索
    setPendingAutoSearch(true);

    // 保留 URL 参数：initializedFromURL 保证本次会话只初始化一次，
    // 同时让深链可分享、刷新后筛选条件不丢失。
  }, [searchParams]);

  // ========================================================================
  // 加载 Operations（当 Service 变更时）
  // ========================================================================

  useEffect(() => {
    if (!selectedService) {
      setOperations([]);
      return;
    }
    loadOperations(selectedService);
  }, [selectedService, timeStart, timeEnd]);

  // ========================================================================
  // traceID 深链：跨信号下钻（Logs / Metrics → 直接打开 Trace 详情）
  // ========================================================================

  useEffect(() => {
    const id = ++deeplinkSeq.current;
    if (!traceIDFromURL) {
      setDeeplinkTrace(null);
      setDeeplinkError('');
      setDeeplinkLoading(false);
      return;
    }
    setDeeplinkLoading(true);
    setDeeplinkError('');
    setSelectedTraceID(null);
    void apiClient.getTrace(traceIDFromURL)
      .then(trace => {
        if (id !== deeplinkSeq.current) return;
        setDeeplinkTrace(trace);
      })
      .catch((e: unknown) => {
        if (id !== deeplinkSeq.current) return;
        setDeeplinkTrace(null);
        setDeeplinkError(normalizeError(e).message);
      })
      .finally(() => {
        if (id === deeplinkSeq.current) setDeeplinkLoading(false);
      });
    // 卸载或换 traceID 时让在途请求的结果失效
    return () => { deeplinkSeq.current += 1; };
  }, [traceIDFromURL]);

  const loadOperations = async (service: string) => {
    try {
      const resp = await apiClient.getTraceOperations(
        service,
        String(new Date(timeStart).getTime()),
        String(new Date(timeEnd).getTime()),
      );
      const ops = (resp.data ?? []).map(op => op.name);
      setOperations(mergeCurrentOption(ops, selectedOperationRef.current));
    } catch {
      setOperations(mergeCurrentOption([], selectedOperationRef.current));
    }
  };

  // 深链初始化发生在首次 loadServices/loadOperations 之后，这里幂等补齐当前选中项，
  // 不额外发请求、也不依赖接口调用的时序。
  useEffect(() => {
    if (selectedService) setServices(prev => prev.includes(selectedService) ? prev : [...prev, selectedService].sort());
  }, [selectedService]);

  useEffect(() => {
    if (selectedOperation) setOperations(prev => prev.includes(selectedOperation) ? prev : [...prev, selectedOperation].sort());
  }, [selectedOperation]);

  // ========================================================================
  // 搜索 Traces
  // ========================================================================

  const searchTraces = useCallback(async () => {
    if (!selectedService) {
      setError('Please select a service');
      return;
    }

    setLoading(true);
    setError('');
    setSelectedTraceID(null);

    try {
      const params: TraceSearchParams = {
        service: selectedService,
        limit,
        end: new Date(timeEnd).getTime(),
        start: new Date(timeStart).getTime(),
      };
      if (selectedOperation) params.operation = selectedOperation;
      if (tagsInput.trim()) params.tags = tagsInput.trim();
      if (minDuration.trim()) params.minDuration = minDuration.trim();
      if (maxDuration.trim()) params.maxDuration = maxDuration.trim();

      const resp = await apiClient.searchTraces(params);
      const data = resp.traces ?? [];

      setRawTraces(data);
      setTraces(data.map(traceToListItem).sort((a, b) => b.startTimeMs - a.startTimeMs));

      // 筛选条件写回 URL（replace，不污染历史栈）；patch 只改这些键，
      // 保留 referer / traceID / lookback，避免下钻上下文与自定义范围被清掉。
      patch({
        [DRILLDOWN.service]: selectedService,
        operation: selectedOperation,
        tags: tagsInput.trim(),
        minDuration: minDuration.trim(),
        maxDuration: maxDuration.trim(),
        limit,
      });
    } catch (err: unknown) {
      setError(normalizeError(err).message);
      setTraces([]);
      setRawTraces([]);
    } finally {
      setLoading(false);
    }
  }, [selectedService, selectedOperation, tagsInput, timeStart, timeEnd, minDuration, maxDuration, limit, patch]);

  // URL 初始化后自动搜索：依赖 searchTraces（它本身依赖全部筛选 state），
  // 因此 React 会在同批 state 更新完成后给出最新的函数，无需 setTimeout 猜测时序。
  useEffect(() => {
    if (pendingAutoSearch && selectedService) {
      setPendingAutoSearch(false);
      void searchTraces();
    }
  }, [pendingAutoSearch, selectedService, searchTraces]);

  /** 关闭详情：深链场景同时清掉 traceID，但保留 referer 以便返回来源页。 */
  const closeDetail = useCallback(() => {
    setSelectedTraceID(null);
    setDeeplinkTrace(null);
    if (traceIDFromURL) patch({ [DRILLDOWN.traceID]: null });
  }, [traceIDFromURL, patch]);

  // ========================================================================
  // 筛选条件回显（参考 tapm-web SpanAdvancedSearchNew 的可单删 Tag）
  // ========================================================================

  const filterTags: FilterTagItem[] = useMemo(() => {
    const items: FilterTagItem[] = [];
    if (selectedService) items.push({ key: DRILLDOWN.service, label: 'Service', value: selectedService });
    if (selectedOperation) items.push({ key: 'operation', label: 'Operation', value: selectedOperation });
    if (tagsInput.trim()) items.push({ key: 'tags', label: 'Tags', value: tagsInput.trim() });
    if (minDuration.trim()) items.push({ key: 'minDuration', label: 'Min Duration', value: minDuration.trim() });
    if (maxDuration.trim()) items.push({ key: 'maxDuration', label: 'Max Duration', value: maxDuration.trim() });
    return items;
  }, [selectedService, selectedOperation, tagsInput, minDuration, maxDuration]);

  /** 单删一个条件：同步清 state + URL，再借自动搜索 effect 真实触发一次新查询。 */
  const removeFilter = useCallback((key: string) => {
    switch (key) {
      case DRILLDOWN.service: setSelectedService(''); setSelectedOperation(''); break;
      case 'operation': setSelectedOperation(''); break;
      case 'tags': setTagsInput(''); break;
      case 'minDuration': setMinDuration(''); break;
      case 'maxDuration': setMaxDuration(''); break;
    }
    patch({ [key]: null });
    setPendingAutoSearch(true);
  }, [patch]);

  const clearFilters = useCallback(() => {
    setSelectedService('');
    setSelectedOperation('');
    setTagsInput('');
    setMinDuration('');
    setMaxDuration('');
    patch({
      [DRILLDOWN.service]: null, operation: null, tags: null,
      minDuration: null, maxDuration: null,
    });
    setPendingAutoSearch(false);
    setTraces([]);
    setRawTraces([]);
    setError('');
    setLoading(false);
  }, [patch]);

  // ========================================================================
  // 排序后的 traces（根据 sortOrder 动态排序）
  // ========================================================================

  const sortedTraces = useMemo(
    () => [...traces].sort(SORT_COMPARATORS[sortOrder]),
    [traces, sortOrder],
  );

  // ========================================================================
  // 散点图 ECharts 配置
  // ========================================================================

  const scatterOption = useMemo(() => {
    if (traces.length === 0) return null;

    const data = traces.map(t => ({
      value: [
        t.startTimeMs,            // 毫秒（ECharts 时间轴用毫秒）
        t.durationUs / 1000,      // 微秒 → 毫秒显示
        Math.log2(t.spanCount + 1) * 5,
        t.hasError,
        t.traceId,
        t.rootServiceName,
        t.spanCount,
      ],
    }));

    return {
      tooltip: {
        trigger: 'item' as const,
        formatter: (params: { value: [number, number, number, boolean, string, string, number] }) => {
          const [, dur, , , traceID, svc, spans] = params.value;
          return [
            `<b>${traceID.substring(0, 8)}...</b>`,
            `Service: ${svc}`,
            `Duration: ${formatDuration(dur * 1_000_000)}`,
            `Spans: ${spans}`,
          ].join('<br/>');
        },
      },
      grid: { top: 20, right: 20, bottom: 40, left: 60 },
      xAxis: {
        type: 'time' as const,
        axisLabel: { fontSize: 11, color: '#6b7280' },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value' as const,
        name: 'Duration (ms)',
        nameTextStyle: { fontSize: 11, color: '#9ca3af' },
        axisLabel: { fontSize: 11, color: '#6b7280' },
        splitLine: { lineStyle: { color: '#f3f4f6' } },
      },
      series: [
        {
          type: 'scatter',
          data,
          symbolSize: (val: number[]) => Math.max(val[2] ?? 6, 6),
          itemStyle: {
            color: (params: { value: [number, number, number, boolean] }) =>
              params.value[3] ? '#ef4444' : '#17B8BE',
            opacity: 0.75,
          },
        },
      ],
    };
  }, [traces]);

  /** 散点图点击事件 → 选中对应 trace */
  const onScatterClick = useCallback(
    (params: { value?: [number, number, number, boolean, string] }) => {
      if (params.value) {
        const traceID = params.value[4];
        setSelectedTraceID(prev => (prev === traceID ? null : traceID));
      }
    },
    [],
  );

  // ========================================================================
  // 下载 JSON
  // ========================================================================

  const downloadJSON = useCallback(() => {
    if (rawTraces.length === 0) return;
    const json = JSON.stringify({ data: rawTraces }, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `traces-${selectedService || 'all'}-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [rawTraces, selectedService]);

  // ========================================================================
  // 获取选中的 Trace 原始数据
  // ========================================================================

  // 深链直接打开的 trace 优先于列表选中项
  const detailTrace = deeplinkTrace ?? rawTraces.find(t => t.traceId === selectedTraceID) ?? null;

  /** 列表行点击：若当前是深链详情，先退出深链再选中列表项。 */
  const openTraceFromList = useCallback((traceID: string) => {
    if (traceIDFromURL) patch({ [DRILLDOWN.traceID]: null });
    setDeeplinkTrace(null);
    setSelectedTraceID(prev => (prev === traceID ? null : traceID));
  }, [traceIDFromURL, patch]);

  // ========================================================================
  // 渲染
  // ========================================================================

  return (
    <div className="fade-in">
      {/* Page Header + Time Range + Refresh */}
      <PageHeader
        title="Traces"
        icon="fas fa-route"
        description="Search and explore distributed tracing data"
        leading={<RefererBackLink />}
        actions={
          <>
            <div className="w-56">
              <TimeRangePicker start={timeStart} end={timeEnd} onChange={(s, e) => { setTimeStart(s); setTimeEnd(e); }} />
            </div>
            <button
              onClick={() => { loadServices(); if (selectedService) loadOperations(selectedService); }}
              className="px-3 py-2 text-sm border border-line rounded-lg hover:bg-canvas transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <i className="fas fa-sync-alt text-ink-muted text-xs" />
              刷新
            </button>
          </>
        }
      />

      {/* Search Panel */}
      <div className="bg-surface rounded-xl shadow-sm border border-line p-6 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Service */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Service</label>
            <select
              value={selectedService}
              onChange={(e) => {
                setSelectedService(e.target.value);
                setSelectedOperation('');
              }}
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            >
              <option value="">Select a service...</option>
              {services.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          {/* Operation */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Operation</label>
            <select
              value={selectedOperation}
              onChange={(e) => setSelectedOperation(e.target.value)}
              disabled={!selectedService}
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-canvas"
            >
              <option value="">All operations</option>
              {operations.map(op => (
                <option key={op} value={op}>{op}</option>
              ))}
            </select>
          </div>

          {/* Limit */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Limit</label>
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>

        {/* Advanced: Tags, Duration — 与第一行保持 4 列对齐，Tags 占 2 列 */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
          {/* Tags (占 2 列) */}
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-ink-soft mb-1">
              Tags <span className="text-ink-faint font-normal">(JSON)</span>
            </label>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder='{"http.status_code":"500"}'
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>

          {/* Min Duration */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Min Duration</label>
            <input
              type="text"
              value={minDuration}
              onChange={(e) => setMinDuration(e.target.value)}
              placeholder="e.g. 100ms, 1.5s"
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>

          {/* Max Duration */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Max Duration</label>
            <input
              type="text"
              value={maxDuration}
              onChange={(e) => setMaxDuration(e.target.value)}
              placeholder="e.g. 5s, 10s"
              className="w-full px-3 py-2 border border-line rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>
        </div>

        {/* 生效条件回显：可单独删除，删除后自动重新查询 */}
        <FilterTags
          tags={filterTags}
          onRemove={removeFilter}
          onClear={clearFilters}
          className="mt-4"
        />

        {/* Search Button */}
        <div className="mt-4 flex items-center gap-4">
          <button
            onClick={searchTraces}
            disabled={loading || !selectedService}
            className="px-6 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition flex items-center gap-2 disabled:opacity-50"
          >
            {loading ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-search" />}
            <span>{loading ? 'Searching...' : 'Find Traces'}</span>
          </button>
        </div>

        {/* Error */}
        {error && (
          <div className="mt-4 px-4 py-2 bg-red-50 text-red-600 rounded-lg text-sm">
            <i className="fas fa-exclamation-circle mr-2" />
            {error}
          </div>
        )}
      </div>

      {/* Scatter Plot（搜索到结果后显示） */}
      {scatterOption && traces.length > 0 && (
        <div className="bg-surface rounded-xl shadow-sm border border-line p-4 mb-6">
          <ReactECharts
            option={scatterOption}
            style={{ height: 200 }}
            onEvents={{ click: onScatterClick }}
            opts={{ renderer: 'canvas' }}
          />
        </div>
      )}

      {/* Sort Toolbar */}
      {traces.length > 0 && (
        <div className="flex items-center justify-between mb-4">
          <span className="text-sm font-medium text-ink-soft">
            Found {traces.length} trace{traces.length !== 1 ? 's' : ''}
          </span>

          <div className="flex items-center gap-3">
            {/* Download JSON */}
            <button
              onClick={downloadJSON}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-ink-soft bg-surface border border-line rounded-lg hover:bg-canvas transition"
              title="Download traces as JSON"
            >
              <i className="fas fa-download text-xs" />
              <span>JSON</span>
            </button>

            {/* Sort Dropdown */}
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="px-3 py-1.5 text-sm border border-line rounded-lg bg-surface focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            >
              {SORT_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* 深链加载反馈（跨信号下钻） */}
      {deeplinkError && (
        <div className="mb-6" data-slot="trace-deeplink-error">
          <ErrorBanner onDismiss={() => setDeeplinkError('')}>Trace 详情加载失败：{deeplinkError}</ErrorBanner>
        </div>
      )}
      {deeplinkLoading && !detailTrace && (
        <div className="mb-6 text-sm text-ink-muted" data-slot="trace-deeplink-loading">
          <i className="fas fa-spinner fa-spin mr-2" />正在加载 Trace 详情…
        </div>
      )}

      {/* Trace Detail (右侧抽屉) */}
      <DetailDrawer
        open={detailTrace !== null}
        onClose={closeDetail}
        width="wide"
        hideHeader
        suppressShellFloatingUI
        bodyClassName="p-0 overflow-hidden bg-canvas"
      >
        {detailTrace && (
          <TraceDetail
            trace={detailTrace}
            onClose={closeDetail}
          />
        )}
      </DetailDrawer>

      {/* Results List */}
      {traces.length > 0 && (
        <div className="space-y-3">
          {sortedTraces.map((item) => (
            <TraceListRow
              key={item.traceId}
              item={item}
              isSelected={selectedTraceID === item.traceId}
              onClick={() => openTraceFromList(item.traceId)}
            />
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && traces.length === 0 && selectedService && !error && (
        <div className="bg-surface rounded-xl shadow-sm border border-line">
          <EmptyState
            icon="fas fa-search"
            title="No Traces Found"
            description="Try adjusting search parameters or selecting a different time range."
            size="lg"
          />
        </div>
      )}

      {/* Initial State */}
      {!selectedService && services.length === 0 && !loading && !traceIDFromURL && !deeplinkLoading && (
        <div className="bg-surface rounded-xl shadow-sm border border-line">
          <EmptyState
            icon="fas fa-exclamation-triangle"
            iconColor="text-yellow-500"
            iconBg="bg-yellow-50"
            title="Trace Storage Not Available"
            description={
              <span>
                Please configure <code className="bg-canvas px-1 rounded">observability_storage</code> extension to enable Trace querying.
              </span>
            }
            size="lg"
          />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Trace 列表行组件
// ============================================================================

interface TraceListRowProps {
  item: TraceListItem;
  isSelected: boolean;
  onClick: () => void;
}

function TraceListRow({ item, isSelected, onClick }: TraceListRowProps) {
  return (
    <div
      onClick={onClick}
      className={`bg-surface rounded-xl shadow-sm border cursor-pointer transition-all hover:shadow-md ${
        isSelected ? 'border-primary-400 ring-2 ring-primary-100' : 'border-line hover:border-line'
      }`}
    >
      <div className="p-4">
        <div className="flex items-center justify-between mb-3">
          {/* Left: Service + Operation */}
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-3 h-3 rounded-full flex-shrink-0"
              style={{ backgroundColor: getServiceColor(item.rootServiceName) }}
            />
            <div className="min-w-0">
              <span className="font-semibold text-ink">{item.rootServiceName}</span>
              <span className="text-ink-faint mx-2">::</span>
              <span className="text-ink-soft truncate">{item.rootSpanName}</span>
            </div>
          </div>

          {/* Right: Duration + Badge */}
          <div className="flex items-center gap-3 flex-shrink-0">
            {item.hasError && (
              <span className="px-2 py-0.5 bg-red-100 text-red-600 text-xs rounded-full font-medium">
                Error
              </span>
            )}
            <span className="text-lg font-bold text-ink">
              {formatDuration(item.durationUs * 1000)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between text-sm text-ink-muted">
          <div className="flex items-center gap-4">
            {/* Trace ID */}
            <span className="font-mono text-xs text-ink-faint" title={item.traceId}>
              {item.traceId.substring(0, 8)}...
            </span>
            {/* Timestamp */}
            <span>{formatTimestamp(item.startTimeMs * 1_000_000)}</span>
            {/* Span count */}
            <span>{item.spanCount} Spans</span>
            {/* Service count */}
            <span>{item.serviceCount} Services</span>
          </div>

          {/* Service Badges */}
          <div className="flex items-center gap-1 overflow-hidden">
            {item.services.slice(0, 5).map(svc => (
              <span
                key={svc.name}
                className="px-2 py-0.5 rounded-full text-xs text-white"
                style={{ backgroundColor: getServiceColor(svc.name) }}
                title={`${svc.name}: ${svc.count} spans`}
              >
                {svc.name} ({svc.count})
              </span>
            ))}
            {item.services.length > 5 && (
              <span className="text-xs text-ink-faint">
                +{item.services.length - 5} more
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
