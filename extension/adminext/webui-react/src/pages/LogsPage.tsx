/**
 * Logs 页面 - 日志查询与可视化
 *
 * 功能：
 * - 搜索面板（全文搜索、Service、Severity、时间范围、TraceID）
 * - 日志列表（Timestamp、Severity、Service、Body）
 * - 日志详情展开（Attributes、Resource、Context）
 * - 统计面板（Severity 分布、时间直方图）
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { apiClient } from '@/api/client';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import PageTimeControls from '@/components/PageTimeControls';
import AppFilterSelect from '@/components/AppFilterSelect';
import { useAppFilter } from '@/hooks/useAppFilter';
import { FilterTags, type FilterTagItem } from '@/components/ui/filter-tags';
import { PanelCard } from '@/components/ui/panel-card';
import { toTraceDetail, currentReferer, DRILLDOWN } from '@/lib/drilldown';
import { useUrlState } from '@/hooks/useUrlState';
import { useTimeRange } from '@/features/metrics/hooks/useTimeRange';
import { useAutoRefresh } from '@/features/metrics/hooks/useAutoRefresh';
import type {
  LogRecord,
  LogSearchResult,
  LogSearchParams,
  LogStats,
} from '@/types/log';
import { SEVERITY_COLORS } from '@/types/log';
import { formatTimestamp, anyValueToDisplay } from '@/utils/trace';

// ============================================================================
// 常量
// ============================================================================

const SEVERITY_OPTIONS = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];

const PAGE_SIZE = 50;

// ============================================================================
// Component
// ============================================================================

export default function LogsPage() {
  const [searchParams] = useSearchParams();
  const { patch } = useUrlState();
  // 全站共享的单选应用筛选：页头操作区统一，日志查询与统计按同一 app_id 过滤。
  const { apps, appId, selectApp, loading: appsLoading } = useAppFilter();

  // ========================================================================
  // State
  // ========================================================================

  // Search form
  const [queryInput, setQueryInput] = useState(searchParams.get('query') || '');
  const [selectedService, setSelectedService] = useState(searchParams.get('service') || '');
  const [selectedSeverities, setSelectedSeverities] = useState<string[]>(
    searchParams.get('severity')?.split(',').filter(Boolean) || [],
  );
  const [traceIdInput, setTraceIdInput] = useState(searchParams.get('traceId') || '');
  // 时间范围与 Traces/Metrics 共用单一事实源（预设 + custom_ 绝对范围编码）
  const { timeRange, setTimeRange, params: timeParams } = useTimeRange(
    searchParams.get(DRILLDOWN.range) || '1h',
  );

  // Results
  const [result, setResult] = useState<LogSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(0);

  // Detail
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  // Stats
  const [stats, setStats] = useState<LogStats | null>(null);

  // Available services (from trace services endpoint or log fields)
  // 深链里的 service 先作为可选项，避免「筛选 Tag 已选中、下拉框显示全部」的矛盾。
  const [services, setServices] = useState<string[]>(() => {
    const fromURL = searchParams.get('service');
    return fromURL ? [fromURL] : [];
  });

  // Availability check
  const [logsAvailable, setLogsAvailable] = useState<boolean | null>(null);

  const searchTriggeredRef = useRef(false);

  // ========================================================================
  // Load services on mount
  // ========================================================================

  useEffect(() => {
    // 尝试获取 log services（复用 trace services 接口）
    apiClient.getTraceServices(undefined, undefined, appId)
      .then(res => {
        if (res.data) {
          // 合并而非覆盖：接口响应可能晚于深链初始化，且不一定包含深链的 service。
          setServices(prev => Array.from(new Set([
            ...prev, ...res.data.map(s => s.name),
          ])).sort());
        }
        setLogsAvailable(true);
      })
      .catch(() => {
        // Fallback: try log fields
        setLogsAvailable(true);
      });
  }, [appId]);

  // ========================================================================
  // Search
  // ========================================================================

  const doSearch = useCallback(async (page: number = 0) => {
    setLoading(true);
    setError('');

    const start = timeParams.start;
    const end = timeParams.end;

    const params: LogSearchParams = {
      app_id: appId || undefined,
      query: queryInput || undefined,
      service: selectedService || undefined,
      severity: selectedSeverities.length > 0 ? selectedSeverities.join(',') : undefined,
      traceId: traceIdInput || undefined,
      start,
      end,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    };

    try {
      const [searchResult, statsResult] = await Promise.all([
        apiClient.searchLogs(params),
        apiClient.getLogStats({
          app_id: appId || undefined,
          service: selectedService || undefined,
          start,
          end,
          groupBy: 'severity',
        }),
      ]);
      setResult(searchResult);
      setStats(statsResult);
      setCurrentPage(page);
      setLogsAvailable(true);

      // 只改筛选条件相关的键，保留 referer 等下钻上下文（原实现用整体覆盖会清掉它们）
      patch({
        query: queryInput || null,
        service: selectedService || null,
        severity: selectedSeverities.length ? selectedSeverities.join(',') : null,
        traceId: traceIdInput || null,
        [DRILLDOWN.range]: timeRange,
      });
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status === 503) {
        setLogsAvailable(false);
      } else {
        setError(e.message || 'Failed to search logs');
      }
    } finally {
      setLoading(false);
    }
  }, [queryInput, selectedService, selectedSeverities, traceIdInput, timeRange, timeParams.start, timeParams.end, patch, appId]);

  // Auto-search on initial load if URL has params
  useEffect(() => {
    if (!searchTriggeredRef.current && searchParams.has('service')) {
      searchTriggeredRef.current = true;
      doSearch();
    }
  }, [searchParams, doSearch]);

  // ========================================================================
  // 筛选条件回显与单删
  // ========================================================================

  const [pendingTagSearch, setPendingTagSearch] = useState(false);

  // 依赖 doSearch（它本身依赖全部筛选 state），保证 state 落位后才发起新查询，
  // 不用 setTimeout 猜测时序；doSearch 内部会把生效条件写回 URL。
  useEffect(() => {
    if (pendingTagSearch) {
      setPendingTagSearch(false);
      void doSearch(0);
    }
  }, [pendingTagSearch, doSearch]);

  const filterTags: FilterTagItem[] = useMemo(() => {
    const items: FilterTagItem[] = [];
    if (queryInput) items.push({ key: 'query', label: '全文搜索', value: queryInput });
    if (selectedService) items.push({ key: 'service', label: 'Service', value: selectedService });
    if (selectedSeverities.length) items.push({ key: 'severity', label: 'Severity', value: selectedSeverities.join(', ') });
    if (traceIdInput) items.push({ key: 'traceId', label: 'Trace ID', value: traceIdInput });
    return items;
  }, [queryInput, selectedService, selectedSeverities, traceIdInput]);

  /** 时间范围变化后按最新 timeParams 真实重查一次（与单删 Tag 复用同一机制）。 */
  const handleTimeRangeChange = useCallback((value: string) => {
    setTimeRange(value);
    setPendingTagSearch(true);
  }, []);

  /** 手动刷新与自动刷新共用同一条重查链。 */
  const refreshCallback = useCallback(() => { void doSearch(0); }, [doSearch]);
  const { interval: refreshInterval, setInterval: setRefreshInterval } = useAutoRefresh(refreshCallback, 'off');

  const removeLogFilter = useCallback((key: string) => {
    switch (key) {
      case 'query': setQueryInput(''); break;
      case 'service': setSelectedService(''); break;
      case 'severity': setSelectedSeverities([]); break;
      case 'traceId': setTraceIdInput(''); break;
    }
    setPendingTagSearch(true);
  }, []);

  const clearLogFilters = useCallback(() => {
    setQueryInput('');
    setSelectedService('');
    setSelectedSeverities([]);
    setTraceIdInput('');
    setPendingTagSearch(true);
  }, []);

  // ========================================================================
  // Severity toggle
  // ========================================================================

  const toggleSeverity = (severity: string) => {
    setSelectedSeverities(prev =>
      prev.includes(severity)
        ? prev.filter(s => s !== severity)
        : [...prev, severity],
    );
  };

  // ========================================================================
  // Render: Not Available
  // ========================================================================

  if (logsAvailable === false) {
    return (
      <div className="p-6">
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 text-yellow-800">
          <h3 className="font-semibold text-lg mb-2">日志查询不可用</h3>
          <p className="text-sm">
            日志查询需要配置 <code className="bg-yellow-100 px-1 rounded">observability.storage_extension</code>。
            请确保 observabilitystorageext 扩展已启用并正确配置。
          </p>
        </div>
      </div>
    );
  }

  // ========================================================================
  // Render
  // ========================================================================

  return (
    <div className="p-6 space-y-4">
      {/* Page Header */}
      <PageHeader
        title="日志查询"
        icon="fas fa-file-alt"
        spacing="none"
        leading={<RefererBackLink />}
        actions={
          <PageTimeControls
            value={timeRange}
            onChange={handleTimeRangeChange}
            onRefresh={refreshCallback}
            refreshInterval={refreshInterval}
            onRefreshIntervalChange={setRefreshInterval}
            leading={
              <>
                <AppFilterSelect
                  apps={apps}
                  value={appId}
                  loading={appsLoading}
                  onChange={id => { selectApp(id); setPendingTagSearch(true); }}
                />
                {stats && (
                  <span className="text-sm text-ink-muted whitespace-nowrap">
                    共 {stats.totalCount.toLocaleString()} 条日志
                  </span>
                )}
              </>
            }
          />
        }
      />

      {/* Search Panel */}
      <div className="bg-surface rounded-lg shadow-sm border border-line p-4 space-y-3">
        {/* Row 1: Query + Service */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink-soft mb-1">
              全文搜索
            </label>
            <input
              type="text"
              value={queryInput}
              onChange={e => setQueryInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doSearch()}
              placeholder="输入关键词搜索日志内容..."
              className="w-full px-3 py-2 border border-line rounded-md
                bg-surface text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-soft mb-1">
              Service
            </label>
            <select
              value={selectedService}
              onChange={e => setSelectedService(e.target.value)}
              className="w-full px-3 py-2 border border-line rounded-md
                bg-surface text-sm"
            >
              <option value="">全部 Service</option>
              {services.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: Severity + TraceID（时间范围统一在页头右上角） */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-ink-soft mb-1">
              Severity
            </label>
            <div className="flex flex-wrap gap-1">
              {SEVERITY_OPTIONS.map(sev => (
                <button
                  key={sev}
                  onClick={() => toggleSeverity(sev)}
                  className={`px-2 py-0.5 text-xs rounded-full border transition-colors ${
                    selectedSeverities.includes(sev)
                      ? 'text-white border-transparent'
                      : 'text-ink-soft border-line hover:border-gray-400'
                  }`}
                  style={selectedSeverities.includes(sev) ? { backgroundColor: SEVERITY_COLORS[sev] || '#6b7280' } : {}}
                >
                  {sev}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-soft mb-1">
              Trace ID
            </label>
            <input
              type="text"
              value={traceIdInput}
              onChange={e => setTraceIdInput(e.target.value)}
              placeholder="按 Trace ID 关联..."
              className="w-full px-3 py-2 border border-line rounded-md
                bg-surface text-sm"
            />
          </div>
        </div>

        {/* 生效条件回显：可单独删除，删除后自动重新查询 */}
        <FilterTags
          tags={filterTags}
          onRemove={removeLogFilter}
          onClear={clearLogFilters}
        />

        {/* Search Button */}
        <div className="flex justify-end">
          <button
            onClick={() => doSearch(0)}
            disabled={loading}
            className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md
              hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed
              transition-colors"
          >
            {loading ? '搜索中...' : '搜索'}
          </button>
        </div>
      </div>

      {/* Stats Bar */}
      {stats && stats.severityCounts && Object.keys(stats.severityCounts).length > 0 && (
        <div className="bg-surface rounded-lg shadow-sm border border-line p-3">
          <div className="flex items-center gap-4 text-sm">
            <span className="text-ink-muted font-medium">Severity 分布:</span>
            {Object.entries(stats.severityCounts)
              .sort(([a], [b]) => (SEVERITY_OPTIONS.indexOf(a) - SEVERITY_OPTIONS.indexOf(b)))
              .map(([sev, count]) => (
                <span
                  key={sev}
                  className="flex items-center gap-1"
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: SEVERITY_COLORS[sev] || '#6b7280' }}
                  />
                  <span className="text-ink-soft">{sev}: {count.toLocaleString()}</span>
                </span>
              ))}
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Results */}
      {result && result.logs.length > 0 ? (
        <PanelCard title="日志结果" description={`共 ${result.total.toLocaleString()} 条`} flush>
          {/* Log list */}
          <div className="divide-y divide-gray-100">
            {result.logs.map(log => (
              <LogRow
                key={log.id}
                log={log}
                expanded={expandedLogId === log.id}
                onToggle={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)}
              />
            ))}
          </div>

          {/* Pagination */}
          {result.total > PAGE_SIZE && (
            <div className="px-4 py-3 border-t border-line flex items-center justify-between">
              <span className="text-sm text-ink-muted">
                第 {currentPage * PAGE_SIZE + 1} - {Math.min((currentPage + 1) * PAGE_SIZE, result.total)} 条，
                共 {result.total.toLocaleString()} 条
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => doSearch(currentPage - 1)}
                  disabled={currentPage === 0 || loading}
                  className="px-3 py-1 text-sm border border-line rounded
                    disabled:opacity-50 disabled:cursor-not-allowed hover:bg-canvas"
                >
                  上一页
                </button>
                <button
                  onClick={() => doSearch(currentPage + 1)}
                  disabled={(currentPage + 1) * PAGE_SIZE >= result.total || loading}
                  className="px-3 py-1 text-sm border border-line rounded
                    disabled:opacity-50 disabled:cursor-not-allowed hover:bg-canvas"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </PanelCard>
      ) : result && result.logs.length === 0 ? (
        <EmptyState
          icon="📋"
          title="未找到日志"
          description="调整搜索条件后重试"
        />
      ) : !loading && !error && (
        <EmptyState
          icon="🔍"
          title="搜索日志"
          description="输入查询条件后点击搜索按钮"
        />
      )}
    </div>
  );
}

// ============================================================================
// Log Row Component
// ============================================================================

interface LogRowProps {
  log: LogRecord;
  expanded: boolean;
  onToggle: () => void;
}

function LogRow({ log, expanded, onToggle }: LogRowProps) {
  const timestamp = formatTimestamp(log.timeUnixNano);

  return (
    <div className="group">
      {/* Main row */}
      <div
        className="px-4 py-2 flex items-start gap-3 cursor-pointer hover:bg-canvas transition-colors"
        onClick={onToggle}
      >
        {/* Severity badge */}
        <span
          className="flex-shrink-0 px-1.5 py-0.5 text-[10px] font-bold rounded text-white mt-0.5"
          style={{ backgroundColor: SEVERITY_COLORS[log.severityText] || '#6b7280' }}
        >
          {log.severityText}
        </span>

        {/* Timestamp */}
        <span className="flex-shrink-0 text-xs text-ink-muted font-mono mt-0.5 w-36">
          {timestamp}
        </span>

        {/* Service */}
        <span className="flex-shrink-0 text-xs text-blue-600 font-medium mt-0.5 w-32 truncate">
          {log.serviceName}
        </span>

        {/* Body */}
        <span className="flex-1 text-sm text-ink truncate font-mono">
          {log.body}
        </span>

        {/* Expand indicator */}
        <span className="flex-shrink-0 text-ink-faint mt-0.5">
          {expanded ? '▾' : '▸'}
        </span>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div className="px-4 py-3 bg-canvas border-t border-gray-100">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            {/* Metadata */}
            <div className="space-y-2">
              <h4 className="font-medium text-ink-soft">元数据</h4>
              <dl className="space-y-1">
                <LogDetailField label="Log ID" value={log.id} mono />
                <LogDetailField label="Timestamp" value={timestamp} />
                <LogDetailField label="Service" value={log.serviceName} />
                <LogDetailField label="Severity" value={`${log.severityText} (${log.severityNumber})`} />
                {log.traceId && <LogDetailField label="Trace ID" value={log.traceId} mono link={toTraceDetail(log.traceId, currentReferer())} />}
                {log.spanId && <LogDetailField label="Span ID" value={log.spanId} mono />}
                {log.appId && <LogDetailField label="App ID" value={log.appId} />}
              </dl>
            </div>

            {/* Body */}
            <div className="space-y-2">
              <h4 className="font-medium text-ink-soft">日志内容</h4>
              <pre className="text-xs bg-surface border border-line rounded p-2 overflow-auto max-h-48 whitespace-pre-wrap font-mono">
                {log.body}
              </pre>
            </div>
          </div>

          {/* Attributes */}
          {log.attributes && log.attributes.length > 0 && (
            <div className="mt-3 space-y-1">
              <h4 className="font-medium text-ink-soft text-sm">Attributes</h4>
              <div className="flex flex-wrap gap-1">
                {log.attributes.map(attr => (
                  <span
                    key={attr.key}
                    className="inline-flex items-center px-2 py-0.5 text-xs bg-blue-50 text-blue-700 rounded"
                  >
                    <span className="font-medium">{attr.key}:</span>
                    <span className="ml-1">{String(anyValueToDisplay(attr.value))}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Resource */}
          {log.resource && log.resource.length > 0 && (
            <div className="mt-3 space-y-1">
              <h4 className="font-medium text-ink-soft text-sm">Resource</h4>
              <div className="flex flex-wrap gap-1">
                {log.resource.map(attr => (
                  <span
                    key={attr.key}
                    className="inline-flex items-center px-2 py-0.5 text-xs bg-green-50 text-green-700 rounded"
                  >
                    <span className="font-medium">{attr.key}:</span>
                    <span className="ml-1">{String(anyValueToDisplay(attr.value))}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Helper Components
// ============================================================================

function LogDetailField({ label, value, mono, link }: { label: string; value: string; mono?: boolean; link?: string }) {
  const valueClass = `text-ink ${mono ? 'font-mono text-xs' : ''}`;
  return (
    <div className="flex">
      <dt className="w-24 flex-shrink-0 text-ink-muted">{label}:</dt>
      <dd className={valueClass}>
        {link ? (
          // 用 router Link 而非 <a href>：BrowserRouter basename="/ui" 需要由路由补前缀，
          // 原生 href 会跳到根路径 /traces 造成死链。
          <Link to={link} className="text-blue-600 hover:underline">{value}</Link>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}
