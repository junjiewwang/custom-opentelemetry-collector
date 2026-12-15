/**
 * Logs 页面 — 借鉴链路追踪页已验证的三段式布局
 *
 * 页头操作区（Applications + 时间控件）→ 顶部查询栏（全文条件 + 生效条件）
 * → 左筛选栏（Service / Severity / Trace ID）+ 右结果区（分布、密度、结果列表）。
 * 页面进入即带默认查询条件，切换 Applications 会清掉依赖旧 App 的筛选条件。
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiClient } from '@/api/client';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import PageTimeControls from '@/components/PageTimeControls';
import AppFilterSelect from '@/components/AppFilterSelect';
import DrilldownContext from '@/components/DrilldownContext';
import { FilterTags, type FilterTagItem } from '@/components/ui/filter-tags';
import { PanelCard } from '@/components/ui/panel-card';
import { ErrorBanner } from '@/components/ui/error-banner';
import { FilterGroup } from '@/components/ui/filter-group';
import { TraceFacetGroup } from '@/features/traces/TraceFacetGroup';
import { LogSeverityFacet } from '@/features/logs/LogSeverityFacet';
import { LogDensityChart } from '@/features/logs/LogDensityChart';
import { LogRow } from '@/features/logs/LogRow';
import { useAppFilter } from '@/hooks/useAppFilter';
import { useUrlState } from '@/hooks/useUrlState';
import { useTimeRange } from '@/features/metrics/hooks/useTimeRange';
import { useAutoRefresh } from '@/features/metrics/hooks/useAutoRefresh';
import { DRILLDOWN } from '@/lib/drilldown';
import type { LogSearchResult, LogSearchParams, LogStats } from '@/types/log';

const SEVERITY_OPTIONS = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];
const PAGE_SIZE = 50;

export default function LogsPage() {
  const [searchParams] = useSearchParams();
  const { patch } = useUrlState();
  const { apps, appId, selectApp, loading: appsLoading, error: appsError, retry: retryApps } = useAppFilter();
  const appIdRef = useRef(appId);
  appIdRef.current = appId;

  // 筛选条件（与 URL 即状态契约保持一致）
  const [queryInput, setQueryInput] = useState(searchParams.get('query') || '');
  const [selectedService, setSelectedService] = useState(searchParams.get('service') || '');
  const [selectedSeverities, setSelectedSeverities] = useState<string[]>(
    () => (searchParams.get('severity') ?? '').split(',')
      .map(v => v.trim().toUpperCase())
      .filter(v => SEVERITY_OPTIONS.includes(v)),
  );
  const [traceIdInput, setTraceIdInput] = useState(searchParams.get('traceId') || '');
  const { timeRange, setTimeRange, params: timeParams } = useTimeRange(
    searchParams.get(DRILLDOWN.range) || '1h',
  );

  const [result, setResult] = useState<LogSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [stats, setStats] = useState<LogStats | null>(null);
  // 「生效条件」只回显上一次真正查询成功的条件；输入框里的草稿不算生效。
  const [applied, setApplied] = useState<{ query: string; service: string; severity: string; traceId: string } | null>(null);

  const [services, setServices] = useState<string[]>(() => {
    const fromURL = searchParams.get('service');
    return fromURL ? [fromURL] : [];
  });
  // 只有候选接口失败才是「存储不可用」；app-scoped 返回空列表只是该应用无数据。
  const [servicesUnavailable, setServicesUnavailable] = useState(false);
  const [pendingTagSearch, setPendingTagSearch] = useState(false);
  const searchTriggeredRef = useRef(false);
  // 只有最后一次提交的查询可以写回结果/URL，慢请求回来时不能覆盖较新的条件。
  const searchSeqRef = useRef(0);

  // ========================================================================
  // 候选 Service 列表（按共享 App 与时间窗）
  // ========================================================================

  useEffect(() => {
    if (appsLoading) return;
    const requestApp = appIdRef.current;
    let cancelled = false;
    void apiClient.getTraceServices(String(timeParams.start), String(timeParams.end), requestApp)
      .then(res => {
        if (cancelled || requestApp !== appIdRef.current) return;
        setServicesUnavailable(false);
        const fromURL = searchParams.get('service');
        setServices(prev => Array.from(new Set([
          ...prev.filter(v => v !== fromURL),
          ...(res.data ?? []).map(s => s.name),
          ...(fromURL ? [fromURL] : []),
        ])).sort());
      })
      .catch(() => {
        if (cancelled || requestApp !== appIdRef.current) return;
        setServicesUnavailable(true);
      });
    return () => { cancelled = true; };
  }, [timeParams.start, timeParams.end, appId, appsLoading, searchParams]);

  // ========================================================================
  // 查询
  // ========================================================================

  const doSearch = useCallback(async (page: number = 0) => {
    const seq = ++searchSeqRef.current;
    setLoading(true);
    setError('');

    const params: LogSearchParams = {
      app_id: appId || undefined,
      query: queryInput || undefined,
      service: selectedService || undefined,
      // 后端 ES 的 severityText 是小写（warn/error/info），查询值必须小写化；
      // URL 与 UI 契约仍保留大写（severity=WARN、chip 显示 WARN）。
      severity: selectedSeverities.length > 0 ? selectedSeverities.map(v => v.toLowerCase()).join(',') : undefined,
      traceId: traceIdInput || undefined,
      start: timeParams.start,
      end: timeParams.end,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    };

    try {
      const [searchResult, statsResult] = await Promise.all([
        apiClient.searchLogs(params),
        apiClient.getLogStats({
          app_id: appId || undefined,
          service: selectedService || undefined,
          start: timeParams.start,
          end: timeParams.end,
          groupBy: 'severity',
        }),
      ]);
      if (seq !== searchSeqRef.current) return; // 已有更新的查询提交
      setResult(searchResult);
      setStats(statsResult);
      setApplied({
        query: queryInput, service: selectedService,
        severity: selectedSeverities.join(','), traceId: traceIdInput,
      });
      setCurrentPage(page);
      setExpandedLogId(null);

      // 只改筛选条件相关的键，保留 referer 等下钻上下文（整体覆盖会清掉它们）
      patch({
        query: queryInput || null,
        service: selectedService || null,
        severity: selectedSeverities.length ? selectedSeverities.join(',') : null,
        traceId: traceIdInput || null,
        [DRILLDOWN.range]: timeRange,
      });
    } catch (err: unknown) {
      if (seq === searchSeqRef.current) {
        const e = err as { status?: number; message?: string };
        if (e.status === 503) setServicesUnavailable(true);
        else {
          // 只有后端错误信封的可读 message 才能外显；客户端解析/网络异常与
          // 客户端生成的 Request failed 兜底都不把技术细节推给用户。
          const readable = typeof e.status === 'number' && e.message && e.message !== 'Request failed';
          setError(readable && e.message ? e.message : '日志查询失败，请重试');
        }
      }
    } finally {
      if (seq === searchSeqRef.current) setLoading(false);
    }
  }, [queryInput, selectedService, selectedSeverities, traceIdInput, timeRange,
    timeParams.start, timeParams.end, patch, appId]);

  // 页面进入即带默认查询条件：当前 App + 默认时间窗，深链条件由 state 初值带进来。
  useEffect(() => {
    if (appsLoading || searchTriggeredRef.current) return;
    searchTriggeredRef.current = true;
    void doSearch();
  }, [appsLoading, doSearch]);

  // 单删 Tag / 时间范围 / App 切换后按最新条件真实重查一次。
  useEffect(() => {
    if (pendingTagSearch) {
      setPendingTagSearch(false);
      void doSearch(0);
    }
  }, [pendingTagSearch, doSearch]);

  const { interval: refreshInterval, setInterval: setRefreshInterval } = useAutoRefresh(
    useCallback(() => { void doSearch(currentPage); }, [doSearch, currentPage]),
    'off',
  );

  // ========================================================================
  // 生效条件回显与单删
  // ========================================================================

  const filterTags: FilterTagItem[] = useMemo(() => {
    const items: FilterTagItem[] = [];
    if (!applied) return items;
    if (applied.query) items.push({ key: 'query', label: '全文搜索', value: applied.query });
    if (applied.service) items.push({ key: 'service', label: 'Service', value: applied.service });
    if (applied.severity) items.push({ key: 'severity', label: 'Severity', value: applied.severity.split(',').join(', ') });
    if (applied.traceId) items.push({ key: 'traceId', label: 'Trace ID', value: applied.traceId });
    return items;
  }, [applied]);
  /** 输入框草稿与已生效条件不同时，明确告诉用户怎么让输入生效。 */
  const pendingInput = !!applied && (queryInput !== applied.query || traceIdInput !== applied.traceId);

  const removeFilter = useCallback((key: string) => {
    switch (key) {
      case 'query': setQueryInput(''); break;
      case 'service': setSelectedService(''); break;
      case 'severity': setSelectedSeverities([]); break;
      case 'traceId': setTraceIdInput(''); break;
    }
    patch({ [key]: null });
    setPendingTagSearch(true);
  }, [patch]);

  const clearFilters = useCallback(() => {
    setQueryInput('');
    setSelectedService('');
    setSelectedSeverities([]);
    setTraceIdInput('');
    patch({ query: null, service: null, severity: null, traceId: null });
    setPendingTagSearch(true);
  }, [patch]);

  const handleTimeRangeChange = useCallback((value: string) => {
    setTimeRange(value);
    setPendingTagSearch(true);
  }, []);

  const toggleSeverity = useCallback((severity: string) => {
    setSelectedSeverities(prev =>
      prev.includes(severity) ? prev.filter(s => s !== severity) : [...prev, severity],
    );
    setPendingTagSearch(true);
  }, []);

  /** 切换 Applications：一次 patch 写入新 App 并清掉依赖旧 App 的筛选键。 */
  const changeApp = useCallback((id: string) => {
    if (id === appId) return;
    selectApp(id, {
      app_id: id,
      query: null,
      service: null,
      severity: null,
      traceId: null,
    });
    setQueryInput('');
    setSelectedService('');
    setSelectedSeverities([]);
    setTraceIdInput('');
    setServices([]);
    setResult(null);
    setStats(null);
    setError('');
    setPendingTagSearch(true);
  }, [appId, selectApp]);

  // 分布直接体现在左栏 Severity facet 的每个候选项上，不再另设右侧分布卡
  const severityCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [sev, count] of Object.entries(stats?.severityCounts ?? {})) {
      out[sev.toUpperCase()] = count;
    }
    return out;
  }, [stats]);

  const noDataForApp = !servicesUnavailable && services.length === 0 && !appsLoading;

  return (
    <div className="p-6 space-y-4">
      <PageHeader
        title="日志查询"
        icon="fas fa-file-alt"
        spacing="none"
        leading={<RefererBackLink />}
        actions={
          <PageTimeControls
            value={timeRange}
            onChange={handleTimeRangeChange}
            onRefresh={() => void doSearch(currentPage)}
            refreshInterval={refreshInterval}
            onRefreshIntervalChange={setRefreshInterval}
            leading={
              <>
                <AppFilterSelect
                  apps={apps}
                  value={appId}
                  loading={appsLoading}
                  error={appsError}
                  onRetry={retryApps}
                  onChange={changeApp}
                />
                {result && (
                  <span className="text-sm text-ink-muted whitespace-nowrap">
                    共 {result.total.toLocaleString()} 条日志
                  </span>
                )}
              </>
            }
          />
        }
      />

      <DrilldownContext />

      {/* 顶部查询栏：整条条件输入 + 生效条件汇总（放在标题行，不被浮层遮挡） */}
      <div className="rounded-lg shadow-sm border border-line bg-surface p-4" data-slot="log-query-bar">
        <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="text-xs font-medium text-ink-soft" htmlFor="log-query-input">日志查询</label>
          {pendingInput && (
            <span className="text-[11px] text-ink-muted" data-slot="log-query-pending">
              输入尚未生效，按 Enter 或点「搜索」应用
            </span>
          )}
          <div className="ml-auto"><FilterTags tags={filterTags} onRemove={removeFilter} onClear={clearFilters} label="生效条件" /></div>
        </div>
        <div className="flex gap-2">
          <input
            id="log-query-input"
            type="text"
            value={queryInput}
            onChange={e => setQueryInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && void doSearch()}
            placeholder="输入关键词搜索日志内容..."
            aria-label="日志查询条件"
            data-slot="log-query-input"
            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-primary-500 focus:ring-2 focus:ring-primary-500"
          />
          <button
            type="button"
            data-slot="log-query-run"
            onClick={() => { if (!loading) void doSearch(); }}
            aria-disabled={loading || undefined}
            className={`flex-shrink-0 rounded-lg bg-primary-600 px-5 py-2 text-sm font-medium text-white ${
              loading ? 'opacity-50 cursor-not-allowed' : 'hover:bg-primary-700'
            }`}
          >
            <i className="fas fa-play text-xs mr-1.5" />搜索
          </button>
        </div>
        {error && (
          <div className="mt-3" data-slot="log-query-error"><ErrorBanner>{error}</ErrorBanner></div>
        )}
      </div>

      <div className="flex flex-col lg:flex-row items-start gap-6">
        {/* 左侧筛选栏：扁平维度，每个维度自带已选值与搜索 */}
        <div
          className="w-full lg:w-[300px] lg:flex-shrink-0 lg:sticky lg:top-6 lg:max-h-[calc(100vh-260px)] lg:overflow-y-auto lg:pr-1"
          data-slot="log-filter-sidebar"
        >
          <div className="bg-surface rounded-xl shadow-sm border border-line p-6 mb-6">
            <FilterGroup title="筛选条件">
              <div className="grid grid-cols-1 gap-3">
                <TraceFacetGroup
                  facetKey="service"
                  label="Service"
                  options={services}
                  selected={selectedService}
                  onSelect={value => { setSelectedService(value ?? ''); setPendingTagSearch(true); }}
                  emptyText={servicesUnavailable ? '服务接口不可用' : '暂无候选值'}
                />
                <LogSeverityFacet
                  options={SEVERITY_OPTIONS}
                  selected={selectedSeverities}
                  onToggle={toggleSeverity}
                  counts={severityCounts}
                />
                <div>
                  <label className="block text-xs font-medium text-ink-soft mb-1" htmlFor="log-traceid-input">Trace ID</label>
                  <input
                    id="log-traceid-input"
                    type="text"
                    value={traceIdInput}
                    onChange={e => setTraceIdInput(e.target.value)}
                    placeholder="按 Trace ID 关联..."
                    data-slot="log-traceid-input"
                    className="w-full px-3 py-2 border border-line rounded-lg text-sm bg-canvas text-ink placeholder:text-ink-muted focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                  />
                </div>
              </div>
            </FilterGroup>
          </div>
        </div>

        {/* 右侧结果区：窄屏是 flex-col + items-start，需显式 w-full 才不会被内容撑宽 */}
        <div className="min-w-0 w-full flex-1">
          {loading && !result && (
            <div className="bg-surface rounded-lg shadow-sm border border-line" data-slot="log-search-loading" role="status" aria-live="polite">
              <EmptyState icon="fas fa-spinner fa-spin" title="正在搜索…" size="lg" />
            </div>
          )}

          {result && result.logs.length > 0 && (
            <LogDensityChart logs={result.logs} start={timeParams.start} end={timeParams.end} />
          )}

          {result && result.logs.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2" data-slot="log-result-toolbar">
              <span className="text-sm font-medium text-ink-soft" role="status">
                {loading ? '正在搜索…' : `Found ${result.total.toLocaleString()} log${result.total !== 1 ? 's' : ''}`}
              </span>
            </div>
          )}

          {result && result.logs.length > 0 ? (
            <PanelCard title="日志结果" description={`共 ${result.total.toLocaleString()} 条`} flush busy={loading}>
              <div className="divide-y divide-line">
                {result.logs.map(log => (
                  <LogRow
                    key={log.id}
                    log={log}
                    expanded={expandedLogId === log.id}
                    onToggle={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)}
                  />
                ))}
              </div>
              {result.total > PAGE_SIZE && (
                <div className="px-4 py-3 border-t border-line flex items-center justify-between">
                  <span className="text-sm text-ink-muted">
                    第 {currentPage * PAGE_SIZE + 1} - {Math.min((currentPage + 1) * PAGE_SIZE, result.total)} 条，
                    共 {result.total.toLocaleString()} 条
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void doSearch(currentPage - 1)}
                      disabled={currentPage === 0 || loading}
                      className="px-3 py-1 text-sm border border-line rounded disabled:opacity-50 hover:bg-canvas"
                    >上一页</button>
                    <button
                      onClick={() => void doSearch(currentPage + 1)}
                      disabled={(currentPage + 1) * PAGE_SIZE >= result.total || loading}
                      className="px-3 py-1 text-sm border border-line rounded disabled:opacity-50 hover:bg-canvas"
                    >下一页</button>
                  </div>
                </div>
              )}
            </PanelCard>
          ) : result && result.logs.length === 0 && !loading ? (
            <div className="bg-surface rounded-lg shadow-sm border border-line">
              <EmptyState
                icon="fas fa-search"
                title={noDataForApp ? '当前应用暂无日志数据' : '未找到日志'}
                description={noDataForApp
                  ? `应用「${apps.find(a => a.id === appId)?.name ?? (appId || '当前应用')}」在当前时间范围没有日志，可切换顶部应用或调整时间范围。`
                  : '调整搜索条件或时间范围后重试'}
                size="lg"
              />
            </div>
          ) : servicesUnavailable && !loading && !result ? (
            <div className="bg-surface rounded-lg shadow-sm border border-line">
              <EmptyState
                icon="fas fa-exclamation-triangle"
                iconColor="text-yellow-500"
                iconBg="bg-yellow-50"
                title="日志存储不可用"
                description="日志查询需要配置 observability_storage 扩展，或服务接口当前不可用。"
                size="lg"
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
