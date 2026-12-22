/**
 * Traces 页面 - Trace 数据查询与可视化
 *
 * 功能：
 * - 搜索面板（Service、Operation、Tags、时间范围、Duration）
 * - 结果列表（Trace ID、Duration、Spans 数量等）
 * - 点击展开 Trace Detail 时间轴
 */

import { useState, useEffect, useCallback, useRef, useMemo, type PointerEvent as ReactPointerEvent } from 'react';
import ReactECharts from 'echarts-for-react';
import { apiClient } from '@/api/client';
import { traceToListItem, formatDuration, formatTimestamp, getServiceColor, getServiceTextColor } from '@/utils/trace';
import { useTimeRange } from '@/features/metrics/hooks/useTimeRange';
import { useAutoRefresh } from '@/features/metrics/hooks/useAutoRefresh';
import { DRILLDOWN, customRangeFromParams } from '@/lib/drilldown';
import { useUrlState } from '@/hooks/useUrlState';
import { normalizeError } from '@/hooks/useAsync';
import type { OTelTrace, OTelSpan, TraceListItem, TraceSearchParams, TraceSearchResult } from '@/types/trace';
import TraceDetail, { type TraceDetailLayout } from '@/components/TraceDetail';
import DetailDrawer from '@/components/DetailDrawer';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import PageTimeControls from '@/components/PageTimeControls';
import AppFilterSelect from '@/components/AppFilterSelect';
import DrilldownContext from '@/components/DrilldownContext';
import { useAppFilter } from '@/hooks/useAppFilter';
import { ErrorBanner } from '@/components/ui/error-banner';
import { FilterTags, type FilterTagItem } from '@/components/ui/filter-tags';
import { PanelCard } from '@/components/ui/panel-card';
import { ColumnSetting, type ColumnOption } from '@/components/ui/column-setting';
import { FilterGroup } from '@/components/ui/filter-group';
import { TraceQLInput, isTraceQLDraft } from '@/features/traces/TraceQLInput';
import { TraceFacetGroup } from '@/features/traces/TraceFacetGroup';
import SpanResultTable, { ALL_SPAN_COLUMN_KEYS, SPAN_COLUMNS_STORAGE_KEY, parseSpanColumns } from '@/features/traces/SpanResultTable';

// ============================================================================
// 排序选项
// ============================================================================

type SortOrder = 'most-recent' | 'longest' | 'shortest' | 'most-spans' | 'least-spans';

/** 结果行可显示列：必选列是行的标识，不可取消。 */
const TRACE_COLUMNS: ColumnOption[] = [
  { key: 'traceId', label: 'Trace ID', required: true },
  { key: 'timestamp', label: 'Timestamp' },
  { key: 'spanCount', label: 'Spans' },
  { key: 'serviceCount', label: 'Services' },
  { key: 'services', label: 'Service Tags' },
];
const ALL_COLUMN_KEYS = TRACE_COLUMNS.map(c => c.key);

function parseColumns(value: string | null): string[] {
  if (!value) return ALL_COLUMN_KEYS;
  const allowed = value.split(',').filter(k => ALL_COLUMN_KEYS.includes(k));
  return Array.from(new Set([...allowed, 'traceId']));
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

/**
 * 左栏除 Service/Operation 外的维度：候选值来自自有 tag-values 端点，
 * 选中值生成一条 TraceQL 语句写进 q，和语句框共用同一套后端查询路径。
 */
const STATEMENT_FACETS = [
  { facetKey: 'http.method', label: 'HTTP 方法', tagKey: 'http.method', field: 'http.method', quote: true },
  { facetKey: 'http.status_code', label: 'HTTP 状态码', tagKey: 'http.status_code', field: 'http.status_code', quote: false },
] as const;

/** 从语句里读出某个字段的已选值，让 facet 与语句框的回显保持一致。 */
function statementValue(statement: string, field: string): string {
  const match = statement.match(new RegExp(`${field.replace(/\./g, '\\.')}\\s*=\\s*"?([^"&}\\s]+)"?`));
  return match?.[1] ?? '';
}

function buildStatement(field: string, value: string, quote: boolean): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `{ ${field} = ${quote ? `"${escaped}"` : escaped} }`;
}

export default function TracesPage() {
  // ========================================================================
  // URL 查询参数（支持从其他页面联动跳转）
  // 例如: /traces?service=my-svc&lookback=1h 或 /traces?traceID=...&referer=/logs?...
  const { searchParams, patch } = useUrlState();
  const traceIDFromURL = searchParams.get(DRILLDOWN.traceID);
  // 全站共享的单选应用筛选：默认第一个 Applications，选择写 localStorage 与 URL。
  const { apps, appId, selectApp, loading: appsLoading, error: appsError, retry: retryApps } = useAppFilter();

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
  // 「生效条件」只回显上一次查询成功的高级条件；输入草稿不算生效。
  const [appliedAdvanced, setAppliedAdvanced] = useState({ tags: '', minDuration: '', maxDuration: '' });
  // range 精确到自定义范围，优先于图表点下钻的 start/end，再优先于下钻 lookback。
  const { timeRange, setTimeRange, params: timeParams } = useTimeRange(
    searchParams.get(DRILLDOWN.range)
      || customRangeFromParams(searchParams)
      || searchParams.get(DRILLDOWN.lookback)
      || '1h',
  );
  const [minDuration, setMinDuration] = useState('');
  const [maxDuration, setMaxDuration] = useState('');
  const [limit, setLimit] = useState(20);
  // 顶部查询栏：应用选择与常驻 TraceQL 语句，q 落在 URL 上可分享/刷新还原。
  const [traceQL, setTraceQL] = useState(() => searchParams.get('q') ?? '');
  // 左栏语句维度的候选值：与语句提示共用同一个真实数据端点。
  const [facetValues, setFacetValues] = useState<Record<string, string[]>>({});
  const [facetLoading, setFacetLoading] = useState(false);
  // 候选接口失败 != 该维度没有候选值：分开记录，避免把故障误报成「暂无候选值」。
  const [facetUnavailable, setFacetUnavailable] = useState<Record<string, boolean>>({});
  const [operationsUnavailable, setOperationsUnavailable] = useState(false);
  // 候选接口失败才是「存储不可用」；app-scoped 返回空列表只是该应用无数据。
  const [servicesUnavailable, setServicesUnavailable] = useState(false);
  const appIdRef = useRef(appId);
  appIdRef.current = appId;
  const defaultQueryApplied = useRef(false);

  // 异步接口回调可能晚于 URL 初始化，用 ref 读取最新选中值，避免把深链项覆盖掉。
  const selectedServiceRef = useRef('');
  selectedServiceRef.current = selectedService;
  const selectedOperationRef = useRef('');
  selectedOperationRef.current = selectedOperation;

  // 结果
  const [traces, setTraces] = useState<TraceListItem[]>([]);
  const [rawTraces, setRawTraces] = useState<OTelTrace[]>([]);
  // 后端按生效条件算出的命中 span；详情/JSON 仍用完整的 rawTraces。
  const [matchedSpanIds, setMatchedSpanIds] = useState<TraceSearchResult['matchedSpanIds']>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 详情：列表选中 或 traceID 深链（跨信号下钻）直接打开
  const [selectedTraceID, setSelectedTraceID] = useState<string | null>(null);
  const [deeplinkTrace, setDeeplinkTrace] = useState<OTelTrace | null>(null);
  const [deeplinkError, setDeeplinkError] = useState('');
  const [deeplinkLoading, setDeeplinkLoading] = useState(false);
  // 详情容器布局偏好：写入 localStorage 且首屏读回，避免偏好只写不读。
  const [detailLayout, setDetailLayout] = useState<TraceDetailLayout>(() => {
    try { return window.localStorage.getItem('otel_admin_trace_detail_layout') === 'bottom' ? 'bottom' : 'side'; }
    catch { return 'side'; }
  });
  // 窄屏底部分栏的默认高度按视口给足列表空间；桌面沿用既有 360 契约。
  const [bottomPaneHeight, setBottomPaneHeight] = useState(() =>
    window.innerWidth < 640 ? Math.min(640, Math.round(window.innerHeight * 0.8)) : 360);

  // 其它标签改了 Span 列 / 详情布局偏好时同步过来（URL 上的 spanColumns 仍优先）。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if ((e.key === SPAN_COLUMNS_STORAGE_KEY || e.key === null) && !searchParams.get('spanColumns')) {
        try { setVisibleSpanColumns(parseSpanColumns(window.localStorage.getItem(SPAN_COLUMNS_STORAGE_KEY))); }
        catch { /* 退化为当前内存态 */ }
      }
      if (e.key === 'otel_admin_trace_detail_layout' || e.key === null) {
        try {
          setDetailLayout(window.localStorage.getItem('otel_admin_trace_detail_layout') === 'bottom' ? 'bottom' : 'side');
        } catch { /* 退化为当前内存态 */ }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [searchParams]);
  const deeplinkSeq = useRef(0);
  // 只有最后一次提交的搜索可以写回结果/URL，慢请求回来时不能覆盖较新的条件。
  const searchSeqRef = useRef(0);

  // 排序
  // 排序与列设置都落在 URL 上，刷新/分享后结果集视图不丢失。
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => {
    const fromURL = searchParams.get('sort');
    return SORT_COMPARATORS[fromURL as SortOrder] ? fromURL as SortOrder : 'most-recent';
  });
  const [visibleColumns, setVisibleColumns] = useState<string[]>(
    () => parseColumns(searchParams.get('columns')),
  );
  // Span 表格列集合独立持久化：URL spanColumns 优先，其次 localStorage 偏好。
  const [visibleSpanColumns, setVisibleSpanColumns] = useState<string[]>(
    () => {
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(SPAN_COLUMNS_STORAGE_KEY); } catch { /* 退化为默认列 */ }
      return parseSpanColumns(searchParams.get('spanColumns') ?? stored);
    },
  );
  // 右侧结果区可在 Trace 列表与 Span 平铺列表之间切换，共用同一批真实数据。
  const [resultView, setResultView] = useState<'traces' | 'spans'>(() =>
    searchParams.get('view') === 'spans' ? 'spans' : 'traces',
  );

  // ========================================================================
  // 加载 Service 列表
  // ========================================================================

  useEffect(() => {
    // 等共享 App 筛选落位再取候选，避免首屏先发一批无 app_id 的全局请求。
    if (appsLoading) return;
    loadServices();
  }, [timeParams.start, timeParams.end, appId, appsLoading]);

  // 语句维度的候选值随时间窗刷新；接口失败与无值分别回显不同文案。
  useEffect(() => {
    if (appsLoading) return;
    let cancelled = false;
    setFacetLoading(true);
    void Promise.all(STATEMENT_FACETS.map(async facet => {
      try {
        const resp = await apiClient.getTraceTagValues(facet.tagKey, timeParams.start, timeParams.end, appId);
        return [facet.facetKey, resp.data ?? [], false] as const;
      } catch {
        return [facet.facetKey, [], true] as const;
      }
    })).then(entries => {
      if (cancelled) return;
      setFacetValues(Object.fromEntries(entries.map(([key, values]) => [key, [...values]])) as Record<string, string[]>);
      setFacetUnavailable(Object.fromEntries(entries.map(([key, , failed]) => [key, failed])));
    }).finally(() => { if (!cancelled) setFacetLoading(false); });
    return () => { cancelled = true; };
  }, [timeParams.start, timeParams.end, appId, appsLoading]);

  const loadServices = async () => {
    const requestApp = appIdRef.current;
    try {
      const resp = await apiClient.getTraceServices(
        String(timeParams.start),
        String(timeParams.end),
        requestApp,
      );
      if (requestApp !== appIdRef.current) return; // 旧 App 的响应不能覆盖新 App 候选
      setServicesUnavailable(false);
      const svcList = (resp.data ?? []).map(s => s.name);
      // 深链指定的 service 可能不在当前时间窗的服务列表里（无数据/接口不可用），
      // 仍保留为可选项，否则会出现「筛选 Tag 已显示选中、下拉框却显示未选」的矛盾。
      setServices(mergeCurrentOption(svcList, selectedServiceRef.current));
    } catch {
      if (requestApp !== appIdRef.current) return;
      // 只有接口失败才是存储不可用；返回 200 空列表表示该应用无数据。
      setServicesUnavailable(true);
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
    const urlTags = searchParams.get('tags');
    const urlMinDuration = searchParams.get('minDuration');
    const urlMaxDuration = searchParams.get('maxDuration');
    const urlLimit = searchParams.get('limit');
    const urlQ = searchParams.get('q');

    // 既没有表单 service 也没有语句时不自动搜索；语句查询允许不指定 service。
    if (!urlService && !urlQ) return;

    if (urlService) setSelectedService(urlService);
    if (urlOperation) setSelectedOperation(urlOperation);
    if (urlTags) setTagsInput(urlTags);
    if (urlMinDuration) setMinDuration(urlMinDuration);
    if (urlMaxDuration) setMaxDuration(urlMaxDuration);
    // 非法/越界的 limit 只回落默认，不能把 NaN 写回 URL。
    const parsedLimit = Number(urlLimit);
    if (urlLimit && [10, 20, 50, 100].includes(parsedLimit)) setLimit(parsedLimit);

    // 标记需要在筛选条件全部落位后自动执行搜索
    setPendingAutoSearch(true);

    // 保留 URL 参数：initializedFromURL 保证本次会话只初始化一次，
    // 同时让深链可分享、刷新后筛选条件不丢失。
  }, [searchParams]);

  // ========================================================================
  // 加载 Operations（当 Service 变更时）
  // ========================================================================

  useEffect(() => {
    if (appsLoading) return;
    if (!selectedService) {
      setOperations([]);
      return;
    }
    loadOperations(selectedService);
  }, [selectedService, timeParams.start, timeParams.end, appId, appsLoading]);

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
    const requestApp = appIdRef.current;
    try {
      const resp = await apiClient.getTraceOperations(
        service,
        String(timeParams.start),
        String(timeParams.end),
        requestApp,
      );
      if (requestApp !== appIdRef.current) return;
      const ops = (resp.data ?? []).map(op => op.name);
      setOperationsUnavailable(false);
      setOperations(mergeCurrentOption(ops, selectedOperationRef.current));
    } catch {
      if (requestApp !== appIdRef.current) return;
      setOperationsUnavailable(true);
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
    // 应用是检索口径的单点事实源：候选未收敛时绝不发不带 app_id 的全局查询。
    // 否则首屏显示全局结果，应用加载后点 Run 又会切到应用作用域，结果凭空消失。
    if (appsLoading) return;
    const seq = ++searchSeqRef.current;
    const statement = traceQL.trim();
    const advanced = { tags: tagsInput.trim(), minDuration: minDuration.trim(), maxDuration: maxDuration.trim() };
    const hasCondition = Boolean(selectedService || statement || advanced.tags || advanced.minDuration || advanced.maxDuration);
    if (!hasCondition) {
      // 条件被清空时同步清掉结果与 URL 上的残留参数，不留旧数据误导用户。
      setTraces([]); setRawTraces([]); setMatchedSpanIds(undefined); setError(''); setSelectedTraceID(null);
      patch({
        [DRILLDOWN.service]: null, operation: null, tags: null,
        minDuration: null, maxDuration: null, q: null,
      });
      setAppliedAdvanced(advanced);
      setLoading(false); // 取消条件也要让上一次取数留下的 busy 状态收敛
      return;
    }
    // 未闭合的语句只是输入中间态，不发给后端产生 400。
    if (isTraceQLDraft(statement)) {
      setError('TraceQL 语句尚未写完，请补全后再查询');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    setSelectedTraceID(null);

    try {
      const params: TraceSearchParams = {
        limit,
        end: timeParams.end,
        start: timeParams.start,
      };
      if (statement) params.q = statement;
      if (selectedService) params.service = selectedService;
      if (appId) params.app_id = appId;
      if (selectedOperation) params.operation = selectedOperation;
      if (tagsInput.trim()) params.tags = tagsInput.trim();
      if (minDuration.trim()) params.minDuration = minDuration.trim();
      if (maxDuration.trim()) params.maxDuration = maxDuration.trim();

      const resp = await apiClient.searchTraces(params);
      const data = resp.traces ?? [];
      if (seq !== searchSeqRef.current) return; // 已有更新的查询提交

      setRawTraces(data);
      setMatchedSpanIds(resp.matchedSpanIds);
      setTraces(data.map(traceToListItem).sort((a, b) => b.startTimeMs - a.startTimeMs));
      setAppliedAdvanced(advanced);

      // 筛选条件写回 URL（replace，不污染历史栈）；patch 只改这些键，
      // 保留 referer / traceID / lookback，避免下钻上下文与自定义范围被清掉。
      patch({
        [DRILLDOWN.service]: selectedService,
        operation: selectedOperation,
        tags: advanced.tags,
        minDuration: advanced.minDuration,
        maxDuration: advanced.maxDuration,
        limit,
        q: statement || null,
      });
    } catch (err: unknown) {
      if (seq === searchSeqRef.current) {
        // 只有后端错误信封的可读 message 才能外显；客户端解析/网络异常与
        // 客户端生成的 Request failed 兜底都不把技术细节推给用户。
        const e = err as { status?: number; message?: string };
        const readable = typeof e.status === 'number' && e.message && e.message !== 'Request failed';
        setError(readable && e.message ? e.message
          : (e.message === '请求超时，请重试' ? e.message : '链路查询失败，请重试'));
        setTraces([]);
        setRawTraces([]);
        setMatchedSpanIds(undefined);
      }
    } finally {
      if (seq === searchSeqRef.current) setLoading(false);
    }
  }, [selectedService, selectedOperation, tagsInput, timeParams.start, timeParams.end, minDuration, maxDuration, limit, traceQL, appId, appsLoading, patch]);

  // URL 初始化后自动搜索：依赖 searchTraces（它本身依赖全部筛选 state），
  // 因此 React 会在同批 state 更新完成后给出最新的函数，无需 setTimeout 猜测时序。
  useEffect(() => {
    if (!pendingAutoSearch || appsLoading) return;
    setPendingAutoSearch(false);
    void searchTraces();
  }, [pendingAutoSearch, searchTraces, appsLoading]);

  // 页面进入即带默认查询条件：无深链时用服务列表的第一个服务自动查一次，
  // 不让用户面对空白结果区再手动点查询。
  useEffect(() => {
    if (defaultQueryApplied.current || services.length === 0) return;
    const hasDeepLink = Boolean(traceIDFromURL || searchParams.get('q') || searchParams.get('service'));
    defaultQueryApplied.current = true;
    if (hasDeepLink || selectedService || traceQL.trim()) return;
    const firstService = services[0];
    if (!firstService) return;
    setSelectedService(firstService);
    setPendingAutoSearch(true);
  }, [services, selectedService, traceQL, searchParams, traceIDFromURL]);

  /**
   * 切换顶部 Applications：候选值会按新 App 重取，旧的 service/operation/语句/
   * 高级条件全部作废并写回 URL，避免「已选的 service 在新 App 里根本不存在」。
   * referer / traceID / lookback / range 等上下文保留。
   */
  const changeApp = useCallback((id: string) => {
    if (id === appId) return;
    searchSeqRef.current += 1; // 旧 App 的在途请求不能写回新 App 的结果
    // 一次 patch 完成 App 写入与旧条件清理，避免两个 useUrlState 实例互相覆盖
    selectApp(id, {
      [DRILLDOWN.service]: null,
      operation: null,
      q: null,
      tags: null,
      minDuration: null,
      maxDuration: null,
      app_id: id,
    });
    setSelectedService('');
    setSelectedOperation('');
    setTraceQL('');
    setTagsInput('');
    setMinDuration('');
    setMaxDuration('');
    setAppliedAdvanced({ tags: '', minDuration: '', maxDuration: '' });
    setServices([]);
    setOperations([]);
    setFacetValues({});
    setFacetUnavailable({});
    setOperationsUnavailable(false);
    setSelectedTraceID(null);
    setTraces([]);
    setRawTraces([]);
    setMatchedSpanIds(undefined);
    setError('');
    setLoading(false);
    setPendingAutoSearch(false);
    defaultQueryApplied.current = false; // 新 App 的候选回来后重新带默认条件查一次
  }, [appId, selectApp]);

  /** 关闭详情：深链场景同时清掉 traceID，但保留 referer 以便返回来源页。 */
  const closeDetail = useCallback(() => {
    setSelectedTraceID(null);
    setDeeplinkTrace(null);
    if (traceIDFromURL) patch({ [DRILLDOWN.traceID]: null });
  }, [traceIDFromURL, patch]);

  /** 时间范围写回 URL，自定义范围不再在刷新后退化为默认 1h。 */
  const changeTimeRange = useCallback((value: string) => {
    setTimeRange(value);
    patch({ [DRILLDOWN.range]: value });
    setPendingAutoSearch(true);
  }, [patch]);

  const changeSortOrder = useCallback((value: SortOrder) => {
    setSortOrder(value);
    patch({ sort: value === 'most-recent' ? null : value });
  }, [patch]);

  const changeColumns = useCallback((keys: string[]) => {
    setVisibleColumns(keys);
    patch({ columns: keys.length === ALL_COLUMN_KEYS.length ? null : keys.join(',') });
  }, [patch]);

  const changeSpanColumns = useCallback((keys: string[]) => {
    setVisibleSpanColumns(keys);
    try { window.localStorage.setItem(SPAN_COLUMNS_STORAGE_KEY, keys.join(',')); } catch { /* 退化为 URL 状态 */ }
    patch({ spanColumns: keys.length === ALL_SPAN_COLUMN_KEYS.length ? null : keys.join(',') });
  }, [patch]);

  const changeDetailLayout = useCallback((value: TraceDetailLayout) => {
    setDetailLayout(value);
    try { window.localStorage.setItem('otel_admin_trace_detail_layout', value); } catch { /* 退化为内存态 */ }
  }, []);

  /** 底部分栏的拖拽调高柄：范围 240–640px，与分栏布局的常见约束一致。 */
  const startBottomResize = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = bottomPaneHeight;
    const onMove = (event: PointerEvent) => {
      setBottomPaneHeight(Math.max(240, Math.min(640, startHeight + startY - event.clientY)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [bottomPaneHeight]);

  /** 语句维度：选中值生成一条语句并立刻重查；取消选中则清空语句。 */
  const applyFacetStatement = useCallback((statement: string) => {
    setTraceQL(statement);
    setPendingAutoSearch(true);
  }, []);

  /** 手动刷新与自动刷新共用一个 trigger，避免两套重取时序。 */
  const refreshNow = useCallback(() => {
    loadServices();
    if (selectedService) {
      loadOperations(selectedService);
      void searchTraces();
    }
  }, [selectedService, searchTraces]);
  const { interval: refreshInterval, setInterval: setRefreshInterval } = useAutoRefresh(refreshNow, 'off');

  // ========================================================================
  // 筛选条件回显：生效条件渲染成可单删 Tag
  // ========================================================================

  const filterTags: FilterTagItem[] = useMemo(() => {
    const items: FilterTagItem[] = [];
    if (selectedService) items.push({ key: DRILLDOWN.service, label: 'Service', value: selectedService });
    if (selectedOperation) items.push({ key: 'operation', label: 'Operation', value: selectedOperation });
    if (appliedAdvanced.tags) items.push({ key: 'tags', label: 'Tags', value: appliedAdvanced.tags });
    if (appliedAdvanced.minDuration) items.push({ key: 'minDuration', label: 'Min Duration', value: appliedAdvanced.minDuration });
    if (appliedAdvanced.maxDuration) items.push({ key: 'maxDuration', label: 'Max Duration', value: appliedAdvanced.maxDuration });
    return items;
  }, [selectedService, selectedOperation, appliedAdvanced]);

  /** 高级条件草稿与已生效条件不同时，明确告诉用户怎么让输入生效。 */
  const pendingAdvanced = tagsInput.trim() !== appliedAdvanced.tags
    || minDuration.trim() !== appliedAdvanced.minDuration
    || maxDuration.trim() !== appliedAdvanced.maxDuration;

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
    setAppliedAdvanced({ tags: '', minDuration: '', maxDuration: '' });
    patch({
      [DRILLDOWN.service]: null, operation: null, tags: null,
      minDuration: null, maxDuration: null,
    });
    setPendingAutoSearch(false);
    setTraces([]);
    setRawTraces([]);
    setMatchedSpanIds(undefined);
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

  /**
   * Span 视图只列命中生效条件的 span（由后端用同一检索条件给出），点击行仍
   * 打开完整 Trace 详情：瀑布图必须保留跨服务上下文，不能跟着列表一起被裁掉。
   * 后端未提供命中集合时（旧版本/无条件的 mock）沿用完整 trace 平铺口径。
   */
  const spanRows = useMemo(() => {
    const rows: { traceId: string; span: OTelSpan }[] = [];
    for (const trace of rawTraces) {
      const matched = matchedSpanIds?.[trace.traceId];
      const matchedSet = matched ? new Set(matched) : null;
      for (const span of trace.spans ?? []) {
        if (matchedSet && !matchedSet.has(span.spanId)) continue;
        rows.push({ traceId: trace.traceId, span });
      }
    }
    return rows;
  }, [rawTraces, matchedSpanIds]);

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
          <PageTimeControls
            leading={
              <AppFilterSelect
                apps={apps}
                value={appId}
                loading={appsLoading}
                error={appsError}
                onRetry={retryApps}
                onChange={changeApp}
              />
            }
            value={timeRange}
            onChange={changeTimeRange}
            onRefresh={refreshNow}
            refreshInterval={refreshInterval}
            onRefreshIntervalChange={setRefreshInterval}
          />
        }
      />

      <DrilldownContext />

      {/* 顶部查询栏：一长条常驻 TraceQL 语句；生效条件放在标题行，不被提示下拉遮挡 */}
      <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-slot="trace-query-bar" aria-busy={loading || undefined}>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-ink-soft">TraceQL 语句</label>
          {pendingAdvanced && (
            <span className="text-[11px] text-ink-muted" data-slot="trace-query-pending">
              高级条件尚未生效，点 Run 应用
            </span>
          )}
          <FilterTags
            tags={filterTags}
            onRemove={removeFilter}
            onClear={clearFilters}
            label="生效条件"
          />
        </div>
        <TraceQLInput
          value={traceQL}
          onChange={setTraceQL}
          onRun={() => void searchTraces()}
          loading={loading}
          start={timeParams.start}
          end={timeParams.end}
          appId={appId}
        />
        {error && (
          <div className="mt-3" data-slot="trace-query-error">
            <ErrorBanner>{error}</ErrorBanner>
          </div>
        )}
      </div>

      {/* 左侧筛选栏：一个扁平维度列表，每个维度自带已选值与搜索，不重复设入口 */}
      <div className="flex flex-col lg:flex-row items-start gap-6">
        <div
          className="w-full lg:w-[300px] lg:flex-shrink-0 lg:sticky lg:top-6 lg:max-h-[calc(100vh-260px)] lg:overflow-y-auto lg:pr-1"
          data-slot="trace-filter-sidebar"
        >
      {/* Search Panel */}
      <div className="bg-surface rounded-xl shadow-sm border border-line p-6 mb-6">
        <FilterGroup title="筛选条件">
        <div className="grid grid-cols-1 gap-3">
          <TraceFacetGroup
            facetKey="service"
            label="Service"
            options={services}
            selected={selectedService}
            onSelect={value => {
              setSelectedService(value ?? '');
              setSelectedOperation('');
              setPendingAutoSearch(true);
            }}
          />
          <TraceFacetGroup
            facetKey="operation"
            label="Operation"
            options={operations}
            selected={selectedOperation}
            onSelect={value => {
              setSelectedOperation(value ?? '');
              setPendingAutoSearch(true);
            }}
            emptyText={operationsUnavailable ? '候选值接口不可用' : selectedService ? '暂无候选值' : '先选择 Service'}
          />
          {STATEMENT_FACETS.map(facet => (
            <TraceFacetGroup
              key={facet.facetKey}
              facetKey={facet.facetKey}
              label={facet.label}
              options={mergeCurrentOption(facetValues[facet.facetKey] ?? [], statementValue(traceQL, facet.field))}
              selected={statementValue(traceQL, facet.field)}
              loading={facetLoading}
              emptyText={facetUnavailable[facet.facetKey] ? '候选值接口不可用' : '暂无候选值'}
              onSelect={value => applyFacetStatement(value ? buildStatement(facet.field, value, facet.quote) : '')}
            />
          ))}

          {/* 结果条数：不是筛选条件，保留下拉但不参与 facet 交互 */}
          <div>
            <label className="block text-xs font-medium text-ink-soft mb-1">结果条数 Limit</label>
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

        </FilterGroup>
        <FilterGroup title="高级条件" defaultOpen={false}>
        {/* Advanced: Tags, Duration — 左栏单列排布 */}
        <div className="grid grid-cols-1 gap-3">
          {/* Tags */}
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">
              Tags <span className="text-ink-muted font-normal">(JSON)</span>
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

        </FilterGroup>
      </div>
        </div>

        {/* 右侧结果区 */}
        {/* 右侧结果区：窄屏是 flex-col + items-start，需显式 w-full 才不会被长名称撑宽 */}
        <div className="min-w-0 w-full flex-1">

      {/* 结果区首屏加载态：避免只有 aria-busy 而没有任何可见反馈 */}
      {loading && traces.length === 0 && !deeplinkLoading && (
        <div className="mb-6 bg-surface rounded-xl shadow-sm border border-line" data-slot="trace-search-loading" role="status" aria-live="polite">
          <EmptyState icon="fas fa-spinner fa-spin" title="正在搜索…" size="md" />
        </div>
      )}

      {/* Scatter Plot（搜索到结果后显示） */}
      {scatterOption && traces.length > 0 && (
        <PanelCard title="Duration 分布" description="点击散点可查看对应 Trace 详情">
          <ReactECharts
            option={scatterOption}
            style={{ height: 200 }}
            onEvents={{ click: onScatterClick }}
            opts={{ renderer: 'canvas' }}
          />
        </PanelCard>
      )}

      {/* 结果集工具栏：采样上限提示 + 列设置 / 下载 / 排序 */}
      {traces.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4" data-slot="trace-result-toolbar">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-medium text-ink-soft" role="status">
              {loading ? '正在搜索…' : `Showing ${traces.length} trace${traces.length !== 1 ? 's' : ''}`}
            </span>
            <span className="text-xs text-ink-muted" data-slot="trace-sample-hint">
              最多返回 {limit} 条（当前条件的检索上限）
            </span>
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <div data-slot="trace-result-view" className="flex items-center rounded-lg border border-line bg-canvas p-0.5">
              {(['traces', 'spans'] as const).map(view => (
                <button
                  key={view}
                  type="button"
                  data-view={view}
                  aria-pressed={resultView === view}
                  onClick={() => { setResultView(view); patch({ view: view === 'traces' ? null : view }); }}
                  className={`rounded-md px-2 py-1 text-xs transition-colors ${
                    resultView === view ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {view === 'traces' ? 'Traces' : 'Spans'}
                </button>
              ))}
            </div>
            {resultView === 'traces' && (
              <ColumnSetting
                options={TRACE_COLUMNS}
                selected={visibleColumns}
                onChange={changeColumns}
              />
            )}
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
              onChange={(e) => changeSortOrder(e.target.value as SortOrder)}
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

      {/* Trace Detail：右侧沉浸式抽屉 或 底部可拖拽分栏（偏好持久化） */}
      {detailLayout === 'side' ? (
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
              layout="side"
              onLayoutChange={changeDetailLayout}
            />
          )}
        </DetailDrawer>
      ) : detailTrace && (
        <div
          data-slot="trace-bottom-pane"
          className="fixed bottom-0 left-0 right-0 z-[70] flex flex-col border-t border-line bg-canvas shadow-2xl"
          style={{ height: `${bottomPaneHeight}px` }}
        >
          <div
            data-slot="trace-bottom-resize"
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖拽或按上下方向键调整分栏高度"
            aria-valuemin={240}
            aria-valuemax={640}
            aria-valuenow={bottomPaneHeight}
            tabIndex={0}
            onPointerDown={startBottomResize}
            onKeyDown={e => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const delta = e.key === 'ArrowUp' ? 20 : -20;
              setBottomPaneHeight(prev => Math.max(240, Math.min(640, prev + delta)));
            }}
            className="h-2 flex-shrink-0 cursor-ns-resize bg-line hover:bg-primary-400 focus-visible:bg-primary-400 focus-visible:outline-none transition-colors"
            title="拖拽调整分栏高度"
          />
          <div className="min-h-0 flex-1">
            <TraceDetail
              trace={detailTrace}
              onClose={closeDetail}
              layout="bottom"
              onLayoutChange={changeDetailLayout}
            />
          </div>
        </div>
      )}

      {/* Results List */}
      {resultView === 'spans' && (
        <SpanResultTable
          rows={spanRows}
          columns={visibleSpanColumns}
          matchedOnly={Boolean(matchedSpanIds)}
          onColumnsChange={changeSpanColumns}
          onPick={(traceId) => {
            if (traceIDFromURL) patch({ [DRILLDOWN.traceID]: null });
            setDeeplinkTrace(null);
            setSelectedTraceID(traceId);
          }}
        />
      )}
      {resultView === 'traces' && traces.length > 0 && (
        <div className="space-y-3">
          {sortedTraces.map((item) => (
            <TraceListRow
              key={item.traceId}
              item={item}
              columns={visibleColumns}
              isSelected={selectedTraceID === item.traceId}
              onClick={() => openTraceFromList(item.traceId)}
            />
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && traces.length === 0 && (selectedService || traceQL.trim()) && !error && (
        <div className="bg-surface rounded-xl shadow-sm border border-line">
          <EmptyState
            icon="fas fa-search"
            title="No Traces Found"
            description="Try adjusting search parameters or selecting a different time range."
            size="lg"
          />
        </div>
      )}

      {/* 无候选服务：区分「存储接口失败」与「当前应用/时间窗没有数据」 */}
      {!selectedService && services.length === 0 && !loading && !appsLoading && !facetLoading &&
        !traceIDFromURL && !deeplinkLoading && !traceQL.trim() && !error && (
        <div className="bg-surface rounded-xl shadow-sm border border-line">
          {servicesUnavailable ? (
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
          ) : (
            <EmptyState
              icon="fas fa-database"
              iconColor="text-ink-muted"
              iconBg="bg-canvas"
              title="当前应用暂无 Trace 数据"
              description={
                <span>
                  应用「{apps.find(a => a.id === appId)?.name ?? (appId || '当前应用')}」在当前时间范围没有可用的服务与 Trace，
                  可切换顶部应用或调整时间范围。
                </span>
              }
              size="lg"
            />
          )}
        </div>
      )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Trace 列表行组件
// ============================================================================

interface TraceListRowProps {
  item: TraceListItem;
  columns: string[];
  isSelected: boolean;
  onClick: () => void;
}

function TraceListRow({ item, columns, isSelected, onClick }: TraceListRowProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      data-slot="trace-list-row"
      onClick={onClick}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
      }}
      className={`bg-surface rounded-xl shadow-sm border cursor-pointer transition-all hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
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
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate font-semibold text-ink" title={item.rootServiceName}>{item.rootServiceName}</span>
              <span className="flex-shrink-0 text-ink-muted">::</span>
              <span className="min-w-0 truncate text-ink-soft" title={item.rootSpanName}>{item.rootSpanName}</span>
            </div>
          </div>

          {/* Right: Duration + Badge */}
          <div className="flex items-center gap-3 flex-shrink-0">
            {item.hasError && (
              <span className="px-2 py-0.5 bg-danger-50 text-danger-700 text-xs rounded-full font-medium dark:bg-danger-900/40 dark:text-danger-300">
                Error
              </span>
            )}
            <span className="text-lg font-bold text-ink">
              {formatDuration(item.durationUs * 1000)}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1" data-slot="trace-row-meta">
            {columns.includes('traceId') && (
              <span className="font-mono text-xs text-ink-muted" title={item.traceId}>
                {item.traceId.substring(0, 8)}...
              </span>
            )}
            {columns.includes('timestamp') && <span>{formatTimestamp(item.startTimeMs * 1_000_000)}</span>}
            {columns.includes('spanCount') && <span>{item.spanCount} Spans</span>}
            {columns.includes('serviceCount') && <span>{item.serviceCount} Services</span>}
          </div>

          {/* Service Badges */}
          {columns.includes('services') && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {item.services.slice(0, 5).map(svc => (
              <span
                key={svc.name}
                className="min-w-0 max-w-[12rem] truncate px-2 py-0.5 rounded-full text-xs"
                style={{ backgroundColor: getServiceColor(svc.name), color: getServiceTextColor(svc.name) }}
                title={`${svc.name}: ${svc.count} spans`}
              >
                {svc.name} ({svc.count})
              </span>
            ))}
            {item.services.length > 5 && (
              <span className="text-xs text-ink-muted">
                +{item.services.length - 5} more
              </span>
            )}
          </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Span 平铺结果表格见 features/traces/SpanResultTable.tsx
// ============================================================================
