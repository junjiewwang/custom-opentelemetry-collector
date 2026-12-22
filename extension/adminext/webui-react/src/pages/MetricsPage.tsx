/**
 * Metrics 页面 — 容器组件
 *
 * 功能：
 * - 指标名称查询（支持自定义 metric + 预设面板）
 * - 时间范围选择器
 *
 * 架构：页面仅负责编排 hooks 和子组件，业务逻辑和独立组件
 * 分别位于 features/metrics/hooks 和 features/metrics/components。
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTimeRange } from '@/features/metrics/hooks/useTimeRange';
import { useMetricQuery, type CommittedQuery } from '@/features/metrics/hooks/useMetricQuery';
import { useMetricAvailability } from '@/features/metrics/hooks/useMetricAvailability';
import { useAutoRefresh } from '@/features/metrics/hooks/useAutoRefresh';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import { LEGEND_MAX_SERIES } from '@/components/charts/chartTheme';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import { buildDrilldown, currentReferer, DRILLDOWN } from '@/lib/drilldown';import { useUrlState } from '@/hooks/useUrlState';
import { PageTimeControls } from '@/components/PageTimeControls';
import AppFilterSelect from '@/components/AppFilterSelect';
import { useAppFilter } from '@/hooks/useAppFilter';
import MetricQueryPanel, { type ChartViz, type ExploreOptions } from '@/features/metrics/components/MetricQueryPanel';
import QueryResultTable from '@/features/metrics/components/QueryResultTable';
import MetricDashboard from '@/features/metrics/components/MetricDashboard';
import MetricsBrowser from '@/features/metrics/components/MetricsBrowser';
import MetricBreakdown from '@/features/metrics/components/MetricBreakdown';
import MetricVariableBar from '@/features/metrics/components/MetricVariableBar';
import BucketHeatmap from '@/features/metrics/components/BucketHeatmap';
import { isBucketMetric } from '@/features/metrics/utils/heatmap';
import { useThemeContext } from '@/hooks/useTheme';
import { decodeFilters, encodeFilters, type AdHocFilter } from '@/features/metrics/utils/filters';
import { buildExpr, parseExpr } from '@/features/metrics/utils/expr';
import { useMetricPanels } from '@/features/metrics/hooks/useMetricPanels';
import { useQueryHistory, type QueryHistoryEntry } from '@/features/metrics/hooks/useQueryHistory';
import QueryHistoryDrawer from '@/features/metrics/components/QueryHistoryDrawer';
import MetricSplitPane, { SPLIT_REFRESH_EVENT } from '@/features/metrics/components/MetricSplitPane';
import { OPEN_QUERY_HISTORY_EVENT, consumeOpenQueryHistoryIntent } from '@/components/CommandPalette';
import { apiClient } from '@/api/client';
import { encodeCustomRange } from '@/utils/metric';
import { Tabs } from '@/components/ui/tabs';
import { PanelCard } from '@/components/ui/panel-card';

type TabType = 'dashboard' | 'query' | 'browser';

/** 结果图高度跟随视口：1000px 以上仍是 360 契约，矮视口/高缩放按比例收短。 */
const QUERY_CHART_HEIGHT = 'clamp(240px, 38vh, 360px)';

/** Grafana Metrics Drilldown 的 Sort by 默认 Outlying series，偏好存本地而不写 URL。 */
const BREAKDOWN_SORT_KEY = 'otel_admin_breakdown_sort';
type BreakdownSort = 'outlying' | 'name' | 'name-desc';
function readBreakdownSort(): BreakdownSort {
  try {
    const saved = localStorage.getItem(BREAKDOWN_SORT_KEY);
    if (saved === 'outlying' || saved === 'name' || saved === 'name-desc') return saved;
  } catch { /* 隐私模式下退到默认 */ }
  return 'outlying';
}

export default function MetricsPage() {
  const { theme } = useThemeContext();
  const dark = theme === 'dark';
  // -- Routing -----------------------------------------------------------
  const navigate = useNavigate();
  const urlState = useUrlState();
  const { searchParams, patch } = urlState;
  const urlTab = searchParams.get('tab');
  /** Grafana Explore 式 Split：第二查询面板独立持有查询口径与 URL 键。 */
  const splitOpen = searchParams.get('split') === '1';
  // 全站共享的单选应用筛选：页头操作区统一，且指标查询按同一 app_id 过滤。
  const { apps, appId, selectApp, loading: appsLoading, error: appsError, retry: retryApps } = useAppFilter();

  // -- Tab & Time Range --------------------------------------------------
  const [activeTab, setActiveTab] = useState<TabType>(
    urlTab === 'query' ? 'query' : urlTab === 'browser' ? 'browser' : 'dashboard');
  const { timeRange, setTimeRange, getParams, params } = useTimeRange(
    searchParams.get(DRILLDOWN.range) || '1h',
  );
  /** 与 Traces/Logs 一致：时间范围写回 URL，刷新后不退化。 */
  const changeTimeRange = useCallback((value: string) => {
    setTimeRange(value);
    patch({ [DRILLDOWN.range]: value });
  }, [patch]);

  // -- Dashboard 变量：Service 候选来自真实 label-values 端点 ---------------
  const [service, setService] = useState(searchParams.get('service') ?? '');
  const [serviceOptions, setServiceOptions] = useState<string[]>([]);
  // 指标预览网格的搜索与布局也落在 URL，刷新/分享可还原
  const [browserQuery, setBrowserQuery] = useState(searchParams.get('browserQ') ?? '');
  const [browserRefreshKey, setBrowserRefreshKey] = useState(0);
  const [browserLayout, setBrowserLayout] = useState<'grid' | 'rows'>(searchParams.get('browserLayout') === 'rows' ? 'rows' : 'grid');
  // Select 后的维度下钻也落在 URL：指标 / 按哪个 label 分组 / 布局可分享、可回退
  const breakdownMetric = searchParams.get('breakdown') ?? '';
  const breakdownBy = searchParams.get('byLabel') ?? 'all';
  const breakdownLayout: 'grid' | 'rows' | 'single' = (() => {
    const v = searchParams.get('bdLayout');
    return v === 'rows' || v === 'single' ? v : 'grid';
  })();
  // 点维度取值时的算子：包含（默认）或排除；同样落在 URL 上，分享链接能还原交互口径
  const breakdownOp: '=' | '!=' = searchParams.get('bdOp') === 'exclude' ? '!=' : '=';
  /** 直方图 Breakdown 顶图口径与 Grafana 单选组一致：heatmap 默认，percentiles 显式写回 URL */
  const breakdownStat: 'heatmap' | 'percentiles' = searchParams.get('bdStat') === 'percentiles' ? 'percentiles' : 'heatmap';
  /** 分组视图的取值搜索与排序（Grafana 的 Search label value / Sort by） */
  const breakdownSearch = searchParams.get('bdSearch') ?? '';
  const breakdownSort: BreakdownSort = (() => {
    const v = searchParams.get('bdSort');
    // URL 显式值 > 本地偏好 > Grafana 默认 Outlying series。
    return v === 'name-desc' || v === 'outlying' || v === 'name' ? v : readBreakdownSort();
  })();
  /** Grafana 三段页签（Breakdown / Related metrics / Related logs）同样落在 URL */
  const breakdownTab: 'breakdown' | 'related' | 'logs' = (() => {
    const v = searchParams.get('bdTab');
    return v === 'related' || v === 'logs' ? v : 'breakdown';
  })();
  // Grafana 式 ad hoc filter 变量：作用到整页所有查询
  const [adhocFilters, setAdhocFilters] = useState<AdHocFilter[]>(() => decodeFilters(searchParams.get('filters')));
  const filterKey = encodeFilters(adhocFilters);
  const changeFilters = useCallback((next: AdHocFilter[]) => {
    setAdhocFilters(next);
    patch({ filters: encodeFilters(next) || null });
  }, [patch]);
  // Grafana Explore 式查询选项（URL 即状态）
  const [queryMode, setQueryModeState] = useState<'builder' | 'code'>(searchParams.get('queryMode') === 'code' ? 'code' : 'builder');
  const urlQuery = searchParams.get('q') ?? '';
  // q 是单一事实源：Builder 也用等价表达式承载 labels / aggregation，Code 用原始等价表达式；
  // 解析出的 labels / aggregation 一起作为初值，避免刷新或分享后查询口径变化。
  const parsedQuery = parseExpr(urlQuery);
  // 解析失败的 q 不能被当成指标名发给后端：那会把分享链接里的坏值变成一条
  // 422/500 的技术错误文案。留空口径，让用户在编辑器里修正后再显式运行。
  const invalidDeepLinkQuery = Boolean(urlQuery) && 'error' in parsedQuery;
  const initialMetric = 'metric' in parsedQuery ? parsedQuery.metric : '';
  const initialLabels = 'metric' in parsedQuery ? parsedQuery.labels : '';
  const initialAggregation = 'metric' in parsedQuery ? parsedQuery.aggregation : 'avg';
  // Step / Service / GroupBy / Fill 不在表达式语法里，单独落在 URL；非法值按默认处理。
  const urlStep = searchParams.get('step') ?? '';
  const initialStep = (['15s', '1m', '5m'] as const).includes(urlStep as '15s' | '1m' | '5m') ? urlStep : '';
  const initialScope = (() => {
    const fill = searchParams.get('fill') ?? '';
    const by = searchParams.get('by') ?? '';
    return {
      service: (searchParams.get('svc') ?? '').trim().slice(0, 128),
      groupBy: by.split(',').map(s => s.trim())
        .filter(s => /^[a-zA-Z_:][a-zA-Z0-9_:.-]*$/.test(s)).slice(0, 8).join(','),
      fill: (['none', '0', 'previous', 'linear'] as const).includes(fill as 'none' | '0' | 'previous' | 'linear') ? fill : 'null',
    };
  })();
  const [queryExpr, setQueryExpr] = useState(queryMode === 'code' ? urlQuery : '');
  const [queryLegend, setQueryLegendState] = useState<'verbose' | 'hidden'>(searchParams.get('legend') === 'hidden' ? 'hidden' : 'verbose');
  const [queryFormat, setQueryFormatState] = useState<'timeseries' | 'table'>(searchParams.get('format') === 'table' ? 'table' : 'timeseries');
  const [queryViz, setQueryVizState] = useState<ChartViz>(() => {
    const v = searchParams.get('viz');
    return (['line','area','points','stacked-area','bar','stacked-bar'] as const).includes(v as ChartViz) ? v as ChartViz : 'line';
  });
  useEffect(() => {
    if (!appId) return; // 应用未解析出来时不取全局候选
    let cancelled = false;
    void apiClient.getMetricLabelValues('service_name', params.start, params.end, appId)
      .then(resp => { if (!cancelled) setServiceOptions(resp.data ?? []); })
      .catch(() => { if (!cancelled) setServiceOptions([]); });
    return () => { cancelled = true; };
  }, [appId, params.start, params.end]);
  const changeService = useCallback((value: string) => {
    setService(value);
    patch({ service: value || null });
  }, [patch]);
  const changeBrowserQuery = useCallback((value: string) => {
    setBrowserQuery(value);
    patch({ browserQ: value || null });
  }, [patch]);
  const changeBrowserLayout = useCallback((value: 'grid' | 'rows') => {
    setBrowserLayout(value);
    patch({ browserLayout: value === 'grid' ? null : value });
  }, [patch]);
  // -- Backend Availability ----------------------------------------------
  // FROM 名单与 GROUP BY 标签候选按当前 Application + 时间范围取，切 App 时竞态由 hook 内部序号保护。
  const { available, metricNames, metricNamesAppId, namesLoading, labelNames, labelNamesAppId, labelsLoading,
    error: availabilityError, retry: retryAvailability } =
    useMetricAvailability(appId, params);

  // -- Grafana Explore 式 Query history：只记当前 App 的显式查询 ---------
  const history = useQueryHistory(appId);
  const [historyOpen, setHistoryOpen] = useState(false);
  // -- Metric Query ------------------------------------------------------
  const commitQuery = useCallback((query: CommittedQuery) => {
    // raw 存在即 Code 口径：历史重跑时不必依赖尚未落地的 queryMode state。
    const mode: 'builder' | 'code' = query.raw ? 'code' : 'builder';
    const q = mode === 'code' ? query.raw! : buildExpr(query.metric, query.labels ?? '', query.aggregation ?? 'avg');
    patch({
      q: q || null,
      step: query.step || null,
      svc: query.service || null,
      by: query.groupBy || null,
      fill: query.fill && query.fill !== 'null' ? query.fill : null,
    });
    history.record({
      metric: query.metric, labels: query.labels ?? '', aggregation: query.aggregation ?? 'avg',
      step: query.step ?? '', service: query.service ?? '', groupBy: query.groupBy ?? '',
      fill: query.fill ?? 'null', mode, raw: mode === 'code' ? query.raw! : '',
    });
  }, [patch, history.record]);
  const metricQuery = useMetricQuery(getParams, appId, filterKey, timeRange,
    activeTab === 'query' && available === true, initialMetric, commitQuery,
    initialLabels, initialAggregation, initialStep, initialScope);
  /** 直方图桶指标在 Query 结果区也走热力图，与 Browser 预览 / Breakdown 同一口径。 */
  const isBucketQuery = isBucketMetric(metricQuery.metricInput);


  // -- Grafana 风格可配置面板网格（只在 Dashboard 视图发请求） ---------------
  const metricPanels = useMetricPanels(getParams, appId, service,
    activeTab === 'dashboard' && available === true, timeRange, filterKey);

  /** 从指标预览网格 Select：进入该指标的 Breakdown 下钻，而不是塞一张全序列面板。 */
  const selectBrowserMetric = useCallback((name: string) => {
    setActiveTab('browser');
    // 导航级动作入历史栈；搜索词与布局留在 URL，回来还能继续挑下一个指标。
    patch({ tab: 'browser', breakdown: name, byLabel: null, bdLayout: null, bdOp: null, bdStat: null,
      bdTab: null, bdSearch: null, bdSort: null }, { replace: false });
  }, [patch]);
  const changeBreakdownBy = useCallback((value: string) =>
    patch({ byLabel: value === 'all' ? null : value, bdSearch: null, bdSort: null }), [patch]);
  const changeBreakdownLayout = useCallback((value: 'grid' | 'rows' | 'single') =>
    // Single 隐藏 Search / Sort by，但保留 URL 里的搜索与排序：切回 Grid/Rows
    // 时 Grafana 会还原被过滤的多面板视图，不在切视图时悄悄丢掉筛选状态。
    patch({ bdLayout: value === 'grid' ? null : value }), [patch]);
  const changeBreakdownOp = useCallback((value: '=' | '!=') =>
    patch({ bdOp: value === '=' ? null : 'exclude' }), [patch]);
  const changeBreakdownStat = useCallback((value: 'heatmap' | 'percentiles') =>
    patch({ bdStat: value === 'heatmap' ? null : value }), [patch]);
  const changeBreakdownSearch = useCallback((value: string) => patch({ bdSearch: value || null }), [patch]);
  const changeBreakdownSort = useCallback((value: BreakdownSort) => {
    try { localStorage.setItem(BREAKDOWN_SORT_KEY, value); } catch { /* 退化为 URL 即状态 */ }
    patch({ bdSort: value === 'name' ? null : value });
  }, [patch]);
  const changeBreakdownTab = useCallback((value: 'breakdown' | 'related' | 'logs') =>
    patch({ bdTab: value === 'breakdown' ? null : value }), [patch]);
  /** 相关日志出路：带当前时间范围与 Service 筛选打开 Logs，不做假的标签关联。 */
  const openRelatedLogs = useCallback(() => {
    const { start, end } = getParams();
    navigate(buildDrilldown('/logs', {
      [DRILLDOWN.range]: encodeCustomRange(start, end),
      [DRILLDOWN.service]: service || undefined,
    }, currentReferer()));
  }, [navigate, getParams, service]);
  /** 点维度取值 = 追加一条 ad hoc filter，所有指标查询随之下钻；排除态写 labelNot。 */
  const pickBreakdownValue = useCallback((key: string, value: string, op: '=' | '!=') => {
    if (adhocFilters.some(f => f.key === key && f.op === op && f.value === value)) return;
    // 同一 key/value 已有相反算子时改算子而不是追加：否则 =v 与 !=v 同时存在，
    // 后端必然返回空序列，用户会以为筛选把数据弄丢了。
    const opposite = adhocFilters.findIndex(f => f.key === key && f.op !== op && f.value === value);
    if (opposite >= 0) {
      changeFilters(adhocFilters.map((f, i) => i === opposite ? { ...f, op } : f));
      return;
    }
    changeFilters([...adhocFilters, { key, op, value }]);
  }, [adhocFilters, changeFilters]);
  /** 分组取值面板的 Add to filters：与 Grafana 一样写入 filter 后回到全部维度卡。 */
  const addBreakdownFilter = useCallback((key: string, value: string, op: '=' | '!=') => {
    const next = (() => {
      if (adhocFilters.some(f => f.key === key && f.op === op && f.value === value)) return adhocFilters;
      const opposite = adhocFilters.findIndex(f => f.key === key && f.op !== op && f.value === value);
      return opposite >= 0
        ? adhocFilters.map((f, i) => i === opposite ? { ...f, op } : f)
        : [...adhocFilters, { key, op, value }];
    })();
    setAdhocFilters(next);
    patch({ filters: encodeFilters(next) || null, byLabel: null, bdSearch: null, bdSort: null });
  }, [adhocFilters, patch]);

  /** 切换 Applications：一次 patch 写入新 App 并清掉依赖旧 App 的筛选键。 */
  const changeApp = useCallback((id: string) => {
    if (id === appId) return;
    selectApp(id, { app_id: id, service: null, q: null, step: null, svc: null, by: null, fill: null });
    metricQuery.reset();
    setService('');
    defaultQueryRef.current = false;
  }, [appId, selectApp, metricQuery]);

  // 页面进入即带默认查询条件。候选指标按名称排序时第一个往往是高基数指标
  // （如 flag 有上百条序列），首屏会变成一团曲线；优先用 collector 自身的
  // 低基数运行态指标，缺失时再退回第一个候选项。
  const defaultQueryRef = useRef(false);
  useEffect(() => {
    if (available !== true || appsLoading || defaultQueryRef.current) return;
    if (activeTab !== 'query' || metricNames.length === 0) return;
    defaultQueryRef.current = true;
    // 非法深链不做默认查询，也不拿默认指标覆盖 URL 上的坏值
    if (invalidDeepLinkQuery) return;
    if (metricQuery.metricInput.trim()) { void metricQuery.executeQuery({ silent: true }); return; }
    void metricQuery.selectMetric(metricNames.find(name => name === 'go_goroutines') ?? metricNames[0]!);
  }, [available, appsLoading, activeTab, metricNames, metricQuery, invalidDeepLinkQuery]);

  // -- Auto Refresh ------------------------------------------------------
  const refreshCallback = useCallback(() => {
    if (activeTab === 'query' && metricQuery.metricInput.trim()) {
      metricQuery.executeQuery();
    }
    if (splitOpen) window.dispatchEvent(new CustomEvent(SPLIT_REFRESH_EVENT));
    if (activeTab === 'dashboard') {
      metricPanels.refresh();
    }
    if (activeTab === 'browser') {
      setBrowserRefreshKey(k => k + 1);
    }
  }, [activeTab, metricQuery.metricInput, metricQuery.executeQuery, metricPanels.refresh, splitOpen]);

  const { interval: refreshInterval, setInterval: setRefreshInterval } = useAutoRefresh(refreshCallback);

  /** 面板数据点 ±5 分钟窗口下钻到 Traces。 */
  const handleTraceClick = useCallback(
    ({ service: targetService, time }: { service: string; time: number }) => {
      navigate(buildDrilldown('/traces', {
        [DRILLDOWN.service]: targetService,
        [DRILLDOWN.start]: time - 5 * 60 * 1000,
        [DRILLDOWN.end]: time + 5 * 60 * 1000,
      }, currentReferer()));
    },
    [navigate],
  );

  // -- Apply URL tab on mount (once) -------------------------------------
  useEffect(() => {
    const next = urlTab === 'query' ? 'query' : urlTab === 'browser' ? 'browser' : 'dashboard';
    setActiveTab(next);
    // 已移除视图（如历史链接 tab=red）降级到 Dashboard 时，顺手清掉失效的 tab 键，
    // 避免 URL 上留下一个与页面不符的视图状态。
    if (urlTab && next === 'dashboard') patch({ tab: null });
  }, [urlTab, patch]);

  // 后退/前进时 URL 才是事实源：把视图与时间范围同步回界面状态。
  // effect 只由 URL 变化触发；若把 timeRange 放进依赖，主动改范围时 URL 尚未更新，
  // 会把 state 回退到旧值，形成「新→旧→新」的重复查询。
  const urlRange = searchParams.get(DRILLDOWN.range);
  const timeRangeRef = useRef(timeRange);
  timeRangeRef.current = timeRange;
  useEffect(() => {
    const next = urlRange || '1h';
    if (timeRangeRef.current !== next) setTimeRange(next);
  }, [urlRange, setTimeRange]);

  const setQueryMode = useCallback((v: 'builder' | 'code') => { setQueryModeState(v); patch({ queryMode: v === 'builder' ? null : v }); }, [patch]);
  const setQueryLegend = useCallback((v: 'verbose' | 'hidden') => { setQueryLegendState(v); patch({ legend: v === 'verbose' ? null : v }); }, [patch]);
  const setQueryFormat = useCallback((v: 'timeseries' | 'table') => { setQueryFormatState(v); patch({ format: v === 'timeseries' ? null : v }); }, [patch]);
  const setQueryViz = useCallback((v: ChartViz) => { setQueryVizState(v); patch({ viz: v === 'line' ? null : v }); }, [patch]);
  const explore: ExploreOptions = {
    mode: queryMode, setMode: setQueryMode, expr: queryExpr, setExpr: setQueryExpr,
    legend: queryLegend, setLegend: setQueryLegend,
    format: queryFormat, setFormat: setQueryFormat,
    viz: queryViz, setViz: setQueryViz,
  };
  const VIZ_OPTIONS: { value: ChartViz; label: string }[] = [
    { value: 'line', label: 'Lines' }, { value: 'area', label: 'Area' },
    { value: 'points', label: 'Points' }, { value: 'stacked-area', label: 'Stacked area' },
    { value: 'bar', label: 'Bars' }, { value: 'stacked-bar', label: 'Stacked bars' },
  ];

  /** ctrl+k 命令面板的 Open Query history：跨组件只传一个意图事件。 */
  useEffect(() => {
    const onOpen = () => setHistoryOpen(true);
    window.addEventListener(OPEN_QUERY_HISTORY_EVENT, onOpen);
    if (consumeOpenQueryHistoryIntent()) onOpen();
    return () => window.removeEventListener(OPEN_QUERY_HISTORY_EVENT, onOpen);
  }, []);

  /** 从历史重跑：编辑器模式、URL 与请求口径一次对齐，避免 setState/请求竞态。 */
  const runHistoryEntry = useCallback((e: QueryHistoryEntry) => {
    const raw = e.mode === 'code' ? e.raw : '';
    setQueryModeState(e.mode);
    setQueryExpr(raw);
    patch({ queryMode: e.mode === 'code' ? 'code' : null });
    void metricQuery.applyQuery({ metric: e.metric, raw: raw || undefined,
      labels: e.labels, aggregation: e.aggregation, step: e.step, service: e.service,
      groupBy: e.groupBy, fill: e.fill });
  }, [patch, metricQuery]);

  /** Split 打开时按 Grafana 口径把 A 栏当前查询复制到 B 栏作为起点。 */
  const openSplit = useCallback(() => {
    patch({ split: '1',
      q2: buildExpr(metricQuery.metricInput, metricQuery.labels, metricQuery.aggregation) || null,
      step2: metricQuery.step || null, svc2: metricQuery.serviceFilter || null,
      by2: metricQuery.groupBy || null,
      fill2: metricQuery.fill && metricQuery.fill !== 'null' ? metricQuery.fill : null,
      queryMode2: queryMode === 'code' ? 'code' : null }, { replace: false });
  }, [patch, metricQuery, queryMode]);
  const closeSplit = useCallback(() => {
    patch({ split: null, q2: null, step2: null, svc2: null, by2: null, fill2: null,
      queryMode2: null, legend2: null, format2: null, viz2: null }, { replace: false });
  }, [patch]);

  // ======================================================================
  // Render
  // ======================================================================

  return (
    <div className="fade-in">
      {/* Page Header + 统一操作区（时间范围 / 自动刷新） */}
      {/* 应用列表失败与指标后端可用性是两件事：此时也要露出内联重试，
          否则可用性探测在等 app_id 时会一直停在「Checking metric backend...」。 */}
      <PageHeader
        title="Metrics"
        icon="fas fa-chart-line"
        description="查询和可视化 OTel 指标数据"
        leading={<RefererBackLink />}
        className="flex-wrap"
        actions={(available === true || !!appsError) && (
          <PageTimeControls
            leading={
              <>
                <AppFilterSelect apps={apps} value={appId} loading={appsLoading} error={appsError} onRetry={retryApps} onChange={changeApp} />
                <select
                  data-slot="metric-service-variable"
                  aria-label="Service 变量"
                  value={service}
                  onChange={e => changeService(e.target.value)}
                  className="w-40 flex-shrink-0 rounded-lg border border-line bg-canvas px-2 py-2 text-xs text-ink-soft focus:ring-2 focus:ring-primary-500"
                >
                  <option value="">全部 Service</option>
                  {serviceOptions.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </>
            }
            value={timeRange}
            onChange={changeTimeRange}
            onRefresh={refreshCallback}
            refreshInterval={refreshInterval}
            onRefreshIntervalChange={setRefreshInterval}
          />
        )}
      />

      {/* Grafana 式变量栏：ad hoc filters 作用于整页 */}
      {available === true && (
        <MetricVariableBar filters={adhocFilters} onChange={changeFilters} labelNames={labelNames}
          appId={appId} start={params.start} end={params.end} />
      )}

      {/* -- Backend unavailable -- */}
      {available === false && (
        <div className="bg-surface rounded-xl shadow-sm border border-line p-12 text-center" data-slot="metric-unavailable">
          <div className="w-16 h-16 bg-yellow-50 rounded-full flex items-center justify-center mx-auto mb-4">
            <i className="fas fa-exclamation-triangle text-yellow-500 text-xl" />
          </div>
          <h3 className="text-lg font-semibold text-ink-soft mb-2">Metric Storage Not Available</h3>
          <p className="text-ink-muted text-sm max-w-md mx-auto">
            请在 Collector 配置中启用 Observability Storage Extension 以启用 Metric 查询功能。
          </p>
          {availabilityError && (
            <p className="mt-3 text-xs text-ink-faint" data-slot="metric-availability-error">
              检测失败：{availabilityError.message}
              {availabilityError.requestId && ` (${availabilityError.requestId})`}
            </p>
          )}
          <button
            type="button"
            data-slot="metric-availability-retry"
            onClick={retryAvailability}
            className="mt-4 px-4 py-2 bg-canvas text-ink-soft rounded-lg hover:bg-line-strong transition text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <i className="fas fa-sync-alt mr-2" />重试检测
          </button>
        </div>
      )}

      {/* -- Loading -- */}
      {available === null && (
        <div className="bg-surface rounded-xl shadow-sm border border-line p-12 text-center">
          <i className="fas fa-spinner fa-spin text-primary-400 text-2xl mb-4" />
          <p className="text-ink-muted">Checking metric backend...</p>
        </div>
      )}

      {/* -- Main Content (backend available) -- */}
      {available === true && (
        <>
          {/* 视图切换 */}
          <Tabs
            variant="segmented"
            className="mb-4 [@media(max-height:940px)]:mb-3"
            ariaLabel="Metrics views"
            items={[
              { id: 'dashboard', label: 'Dashboard', icon: 'fas fa-th-large' },
              { id: 'query', label: 'Metric Query', icon: 'fas fa-terminal' },
              { id: 'browser', label: 'Metrics Browser', icon: 'fas fa-grip-vertical' },
            ]}
            value={activeTab}
            onChange={(id) => {
              setActiveTab(id as TabType);
              // 切视图是导航级动作，入历史栈以便浏览器后退；筛选类调整仍用 replace。
              patch({ tab: id === 'dashboard' ? null : id, breakdown: null, byLabel: null, bdLayout: null, bdOp: null },
                { replace: false });
            }}
          />

          {/* Grafana Metrics Drilldown 风格：指标预览网格 / Select 后的维度下钻 */}
          {activeTab === 'browser' && (breakdownMetric ? (
            <MetricBreakdown
              metric={breakdownMetric}
              getTimeParams={getParams}
              appId={appId}
              service={service}
              filterKey={filterKey}
              enabled={!appsLoading && available === true}
              refreshKey={browserRefreshKey}
              groupBy={breakdownBy}
              layout={breakdownLayout}
              op={breakdownOp}
              stat={breakdownStat}
              step={getParams().step}
              search={breakdownSearch}
              sort={breakdownSort}
              onGroupBy={changeBreakdownBy}
              onLayout={changeBreakdownLayout}
              onOp={changeBreakdownOp}
              onStat={changeBreakdownStat}
              onSearch={changeBreakdownSearch}
              onSort={changeBreakdownSort}
              tab={breakdownTab}
              onTab={changeBreakdownTab}
              metricNames={metricNames}
              onSelectMetric={selectBrowserMetric}
              onOpenLogs={openRelatedLogs}
              onBack={() => patch({ breakdown: null, byLabel: null, bdLayout: null, bdOp: null, bdStat: null,
                bdTab: null, bdSearch: null, bdSort: null }, { replace: false })}
              onPickValue={pickBreakdownValue}
              onAddFilter={addBreakdownFilter}
              onTruncate={(depth) => changeFilters(adhocFilters.slice(0, depth))}
              apps={apps}
              onSwitchApp={changeApp}
            />
          ) : (
            <MetricsBrowser
              metricNames={metricNames}
              query={browserQuery}
              onQueryChange={changeBrowserQuery}
              layout={browserLayout}
              onLayoutChange={changeBrowserLayout}
              getTimeParams={getParams}
              appId={appId}
              service={service}
              filterKey={filterKey}
              enabled={!appsLoading && available === true}
              refreshKey={browserRefreshKey}
              onSelect={selectBrowserMetric}
            />
          ))}
          {/* Grafana 风格默认视图：变量栏 + 可配置面板网格 */}
          {activeTab === 'dashboard' && (
            <MetricDashboard
              panelsState={metricPanels}
              metricNames={metricNames}
              labelNames={labelNames}
              editorContext={{
                appId, service, filterKey, refreshKey: timeRange, getTimeParams: getParams,
                appScope: { appId, appName: apps.find(a => a.id === appId)?.name ?? '',
                  namesAppId: metricNamesAppId, loading: namesLoading },
              }}
              onChartClick={({ time }) => handleTraceClick({ service, time })}
            />
          )}

          {/* 顶部查询栏：query 视图的查询构造器整条常驻；Split 时与 B 栏并排 */}
          {activeTab === 'query' && (
            <div className={splitOpen ? 'grid gap-4 xl:grid-cols-2' : ''}
              data-slot={splitOpen ? 'metric-split-layout' : undefined}>
              <div className="min-w-0" data-slot={splitOpen ? 'metric-split-pane' : undefined}
                data-pane={splitOpen ? 'a' : undefined} aria-label={splitOpen ? 'Split query pane A' : undefined}>
                {splitOpen && (
                  <div className="mb-3 flex items-center justify-between gap-2" data-slot="metric-split-pane-header">
                    <span className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] font-medium text-ink-soft"
                      data-slot="metric-split-pane-label">A · 主查询</span>
                  </div>
                )}
            <div className="mb-6 [@media(max-height:940px)]:mb-4" data-slot="metric-query-bar">
              <MetricQueryPanel query={metricQuery} metricNames={metricNames} labelNames={labelNames} explore={explore}
                appScope={{ appId, appName: apps.find(a => a.id === appId)?.name ?? '', namesAppId: metricNamesAppId,
                  loading: namesLoading, labelsAppId: labelNamesAppId, labelsLoading, labelCount: labelNames.length }}
                headerActions={
                  <button type="button" data-slot="query-history-toggle" aria-label="Query history"
                    aria-haspopup="dialog" aria-expanded={historyOpen} onClick={() => setHistoryOpen(true)}
                    title="Query history（当前应用的查询记录）"
                    className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink-soft hover:bg-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                    <i aria-hidden="true" className="fas fa-history text-[11px]" />
                    <span className="hidden sm:inline">Query history</span>
                    <span className="rounded-md bg-surface px-1.5 py-0.5 text-[10px] tabular-nums text-ink-muted"
                      data-slot="query-history-count">{history.entries.length}</span>
                  </button>
                }
                splitAction={!splitOpen ? (
                  <button type="button" data-slot="metric-split-toggle" aria-label="Split the pane"
                    onClick={openSplit} title="Split（并排比较两个查询）"
                    className="inline-flex min-h-[28px] flex-shrink-0 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink-soft hover:bg-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                    <i aria-hidden="true" className="fas fa-columns text-[11px]" />
                    <span className="hidden sm:inline">Split</span>
                  </button>
                ) : null} />
            </div>

          {/* Query 结果区整宽：指标名只由 FROM 输入，不再叠一层重复的左栏候选列表 */}
          {activeTab === 'query' && <div className="min-w-0" data-slot="metric-query-result">

              {activeTab === 'query' && (
                <>
                  {metricQuery.chartSeries.length > 0 && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 [@media(max-height:940px)]:mb-3" data-slot="metric-result-toolbar">
                      <span className="text-sm font-medium text-ink-soft" role="status" aria-live="polite" aria-atomic="true">
                        {metricQuery.loading ? '正在更新…' : `Found ${metricQuery.chartSeries.length} series`}
                      </span>
                    </div>
                  )}
                  {/* 高基数结果：给出可执行的「查看全部统计」出路；桶指标说明热力图口径，不把 100 条长名字铺在图上 */}
                  {metricQuery.chartSeries.length > LEGEND_MAX_SERIES && queryFormat !== 'table' && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink-muted [@media(max-height:940px)]:mb-2"
                      role="status" data-slot="metric-query-high-cardinality" data-view={isBucketQuery ? 'heatmap' : 'lines'}>
                      <span>{metricQuery.chartSeries.length} 条序列，{isBucketQuery
                        ? '按 le 桶聚合成热力图，颜色表示每秒速率'
                        : '折线图例已折叠以免遮挡曲线'}；Table 可查看全部序列统计。</span>
                      <button type="button" data-slot="metric-query-to-table" onClick={() => setQueryFormat('table')}
                        className="rounded-lg border border-line bg-surface px-2 py-1 text-xs text-primary-700 hover:bg-line-strong dark:text-primary-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                        切换到统计表
                      </button>
                    </div>
                  )}
                  <PanelCard
                    title="Query Result"
                    description={invalidDeepLinkQuery
                      ? '当前链接中的查询无法解析，请在上方修正后再运行'
                      : metricQuery.loading
                      ? '正在按当前条件取数…'
                      : metricQuery.chartSeries.length === 0 && adhocFilters.length > 0
                        ? '当前 Filters 下没有匹配的序列'
                        : isBucketQuery && queryFormat !== 'table'
                          ? '直方图桶 × 时间热力图，颜色表示每秒速率'
                          : '所选时间范围内的指标序列'}
                    actions={metricQuery.chartSeries.length > 0 && (
                      <div className="flex max-w-full flex-wrap items-center justify-end gap-2" role="group" aria-label="结果展示"
                        data-slot="metric-viz-switch"
                        data-view={isBucketQuery && queryFormat !== 'table' ? 'heatmap' : queryFormat === 'table' ? 'table' : 'lines'}>
                        {metricQuery.loading
                          ? <span role="status" className="inline-flex items-center text-xs text-ink-muted">
                              <i aria-hidden="true" className="fas fa-sync-alt fa-spin" /><span className="sr-only">更新中</span>
                            </span>
                          : <span className="text-xs text-ink-muted">{metricQuery.chartSeries.length} series</span>}
                        {/* Viz 快捷切换只作用于折线类图表；Table 与 _bucket 热力图不展示这组无效按钮 */}
                        {queryFormat !== 'table' && (isBucketQuery
                          ? <span className="rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-primary-700 dark:text-primary-200"
                              role="status" data-slot="metric-query-view-kind">直方图热力图</span>
                          : <div className="flex max-w-full flex-wrap items-center rounded-lg border border-line bg-canvas p-0.5"
                            role="group" aria-label="图表类型">
                            {VIZ_OPTIONS.map(opt => (
                              <button key={opt.value} type="button" data-viz={opt.value}
                                aria-pressed={queryViz === opt.value}
                                onClick={() => setQueryViz(opt.value)}
                                className={`rounded-md px-2 py-1 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${queryViz === opt.value ? 'bg-surface text-primary-700 dark:text-primary-200 shadow-sm' : 'text-ink-muted'}`}>
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    className="mb-0"
                    busy={metricQuery.loading}
                  >
                    {!metricQuery.loading && metricQuery.chartSeries.length === 0 && adhocFilters.length > 0 && (
                      <div data-slot="metric-empty-hint" role="status"
                        className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                        <span>试试放宽顶部 Filters 或调整查询条件。</span>
                        <button type="button" onClick={() => changeFilters([])}
                          className="rounded px-1.5 py-0.5 font-medium text-primary-700 hover:text-primary-800 hover:underline dark:text-primary-300 dark:hover:text-primary-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                          清除 Filters
                        </button>
                      </div>
                    )}
                    {metricQuery.error ? (
                      <div style={{ height: QUERY_CHART_HEIGHT }} className="flex items-center justify-center" role="alert" data-slot="metric-query-error"
                        title={metricQuery.requestId ? `请求 ID: ${metricQuery.requestId}` : undefined}
                        data-request-id={metricQuery.requestId || undefined}>

                        <EmptyState
                          icon="fas fa-exclamation-circle" iconColor="text-danger-600" iconBg="bg-danger-50"
                          title="查询失败"
                          description={metricQuery.error} size="sm"
                          action={(
                            <button type="button" data-slot="metric-query-retry"
                              onClick={() => void metricQuery.executeQuery()}
                              className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2">
                              重试查询
                            </button>
                          )}
                        />
                      </div>
                    ) : queryFormat === 'table'
                      ? <QueryResultTable series={metricQuery.chartSeries} loading={metricQuery.loading} />
                      : isBucketQuery
                        /* 直方图桶指标与 Browser 预览 / Breakdown 共用热力图口径，不混用折线语义 */
                        ? <BucketHeatmap metric={metricQuery.metricInput} series={metricQuery.chartSeries}
                            step={getParams().step} dark={dark} />
                        : <TimeSeriesChart
                          series={metricQuery.chartSeries}
                          chartType={queryViz}
                          loading={metricQuery.loading}
                          height={QUERY_CHART_HEIGHT}
                          showLegendStats={queryLegend === 'verbose'}
                          legendPlacement="right"
                        />}
                  </PanelCard>
                </>
              )}

            </div>}
              </div>
              {splitOpen && (
                <MetricSplitPane url={urlState} getTimeParams={getParams} appId={appId}
                  filterKey={filterKey} refreshKey={timeRange} dark={dark}
                  enabled={!appsLoading && available === true}
                  metricNames={metricNames} labelNames={labelNames}
                  appScope={{ appId, appName: apps.find(a => a.id === appId)?.name ?? '',
                    namesAppId: metricNamesAppId, loading: namesLoading,
                    labelsAppId: labelNamesAppId, labelsLoading, labelCount: labelNames.length }}
                  onClose={closeSplit} />
              )}
            </div>
          )}

          {/* Grafana Explore 式查询历史抽屉：只在 Metric Query 视图出现 */}
          {activeTab === 'query' && (
            <QueryHistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)}
              entries={history.entries} appName={apps.find(a => a.id === appId)?.name ?? ''}
              onRun={runHistoryEntry} onToggleStar={history.toggleStar}
              onRemove={history.remove} onClear={history.clear} />
          )}
        </>
      )}
    </div>
  );
}
