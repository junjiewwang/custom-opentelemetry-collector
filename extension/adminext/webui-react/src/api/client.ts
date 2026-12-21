/**
 * API 请求客户端 - 统一的 HTTP 请求层
 *
 * 从旧版 Alpine.js 前端的 api.js 移植而来，增加了 TypeScript 类型支持。
 */

import type {
  App,
  AppService,
  CreateAppRequest,
  DashboardOverview,
  Instance,
  InstanceStats,
  InstanceListParams,
  ServiceDetail,
  UpdateServiceRequest,
  TaskInfoV2,
  TaskListParams,
  CreateTaskRequest,
  AgentConfig,

  ApiError,
  Tenant,
  TenantAPIKey,
  TenantObservabilityQueryConfig,
  CreateAPIKeyResponse,
} from '@/types/api';

import type {
  OTelTrace,
  TraceSearchResult,
  TraceSearchParams,
  Service,
  Operation,
  DependencyLink,
} from '@/types/trace';

import type { OpsConfigView, AuditEntry } from '@/types/opsConfig';

import type {
  MetricResult,
  MetricRangeResult,
  MetricQueryParams,
  MetricRangeQueryParams,
} from '@/types/metric';

import type {
  InstrumentationRule,
  InstrumentationRuleRuntimeSnapshot,
  InstrumentationRuleTargetStatus,
  CreateInstrumentationRuleRequest,
  UpdateInstrumentationRuleRequest,
  ListInstrumentationRulesParams,
} from '@/types/instrumentation';

import type {
  LogSearchResult,
  LogContext,
  LogField,
  LogStats,
  LogSearchParams,
  LogStatsParams,
} from '@/types/log';

import type {
  StorageStatus,
  StorageHealth,
  RetentionPolicies,
  DiskUsage,
  PurgeResult,
  SignalType,
  DailyStorageRequest,
  DailyStorageResponse,
  AppRetentionResponse,
} from '@/types/storage';

interface InstrumentationRuleMutationResponse {
  success: boolean;
  message: string;
  rule: InstrumentationRule;
}

interface InstrumentationTargetListResponse {
  targets: InstrumentationRuleTargetStatus[];
  total: number;
}

/** Auth identity returned by GET /auth/me — key_type ∈ {super, operator, tenant}. */
export interface AuthMe {
  key_type: string;
  tenant_id: string;
  /** true when an admin/operator key is impersonating another tenant. */
  impersonating?: boolean;
}

const DEFAULT_TIMEOUT_MS = 30000;

/** 前端生成 request id，服务端 NewRequestIDMiddleware 会复用并回显。 */
function newRequestId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  // 非安全上下文（例如经 Ingress 以 http://collector.local 访问）没有 randomUUID，
  // 但 getRandomValues 仍可用：按 RFC 4122 v4 手工构造，保证 request id 格式统一，
  // 服务端日志与响应头/响应体的关联 id 不因访问方式不同而变样。
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

class ApiClient {
  private apiKey: string = '';
  private impersonateTenant: string = '';
  private timeoutMs = DEFAULT_TIMEOUT_MS;
  private unauthorizedHandler: (() => void) | null = null;
  /** 只读请求的在途去重表：key 为 method + path + body。 */
  private inflight = new Map<string, Promise<unknown>>();

  setApiKey(key: string): void {
    this.apiKey = key;
    // key 变化后旧请求的去重结果不再可信。
    this.inflight.clear();
  }

  getApiKey(): string {
    return this.apiKey;
  }

  /** Set the tenant to impersonate (admin "view as tenant"). Empty clears it. */
  setImpersonateTenant(tenantID: string): void {
    this.impersonateTenant = tenantID;
    this.inflight.clear();
  }

  clearImpersonateTenant(): void {
    this.impersonateTenant = '';
    this.inflight.clear();
  }

  /** 注册 401 全局回调（由 AuthProvider 注入登出逻辑）；传 null 取消。 */
  setUnauthorizedHandler(handler: (() => void) | null): void {
    this.unauthorizedHandler = handler;
  }

  /** 配置请求超时（毫秒）；0 表示不启用超时。 */
  setTimeoutMs(ms: number): void {
    this.timeoutMs = ms;
  }

  /**
   * 通用请求入口：相同 GET 在途请求复用同一个 Promise；
   * 任何写操作发起时清空在途缓存，保证写后读不拿到写前发出的旧响应。
   */
  request<T>(method: string, path: string, data?: unknown): Promise<T> {
    const key = `${method} ${path} ${data === undefined ? '' : JSON.stringify(data)}`;
    if (method !== 'GET') {
      this.inflight.clear();
    } else {
      const existing = this.inflight.get(key);
      if (existing) return existing as Promise<T>;
    }

    const promise = this.doRequest<T>(method, path, data);
    if (method === 'GET') {
      this.inflight.set(key, promise);
      // 用 then 而非 finally，避免产生额外的未处理 rejection。
      const cleanup = () => {
        if (this.inflight.get(key) === promise) this.inflight.delete(key);
      };
      promise.then(cleanup, cleanup);
    }
    return promise;
  }

  private async doRequest<T>(method: string, path: string, data?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = this.timeoutMs > 0
      ? window.setTimeout(() => controller.abort(), this.timeoutMs)
      : undefined;
    const requestId = newRequestId();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-API-Key': this.apiKey,
      'X-Request-Id': requestId,
    };
    if (this.impersonateTenant) {
      headers['X-Tenant-Id'] = this.impersonateTenant;
    }
    const options: RequestInit = { method, headers, signal: controller.signal };
    if (data) {
      options.body = JSON.stringify(data);
    }

    try {
      const res = await fetch(`/api/v2${path}`, options);
      const responseRequestId = res.headers.get('X-Request-Id') || requestId;

      if (res.status === 401) {
        this.unauthorizedHandler?.();
        const err: ApiError = { status: 401, message: 'Unauthorized', requestId: responseRequestId };
        throw err;
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({})) as Record<string, string>;
        const err: ApiError = {
          status: res.status,
          message: errBody.error || 'Request failed',
          code: errBody.code,
          requestId: errBody.request_id || responseRequestId,
        };
        throw err;
      }

      return res.json() as Promise<T>;
    } catch (e) {
      if (controller.signal.aborted) {
        const err: ApiError = { status: 0, message: '请求超时，请重试', requestId };
        throw err;
      }
      throw e;
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }

  // ========================================================================
  // Auth (identity)
  // ========================================================================

  getAuthMe(): Promise<AuthMe> {
    return this.request<AuthMe>('GET', '/auth/me');
  }

  // ========================================================================
  // Dashboard
  // ========================================================================

  getDashboard(): Promise<DashboardOverview> {
    // 后端返回嵌套结构 { apps: { total }, instances: { total, online, offline, unhealthy }, tasks: { pending } }
    // 前端需要扁平结构 DashboardOverview，在此做映射
    return this.request<Record<string, Record<string, number>>>('GET', '/dashboard/overview')
      .then(res => ({
        total_apps: res.apps?.total ?? 0,
        total_instances: res.instances?.total ?? 0,
        online_instances: res.instances?.online ?? 0,
        total_services: 0, // 后端 overview 未直接提供服务计数
        total_tasks: 0,
        pending_tasks: res.tasks?.pending ?? 0,
        running_tasks: res.tasks?.running ?? 0,
      }));
  }

  // ========================================================================
  // Apps
  // ========================================================================

  getApps(): Promise<App[]> {
    return this.request<{ apps: App[]; total: number }>('GET', '/apps')
      .then(res => res.apps || []);
  }

  /** 获取指定 App 下的 Service 列表（完整 ServiceInfo） */
  getAppServices(appId: string): Promise<AppService[]> {
    return this.request<{ app_id: string; services: AppService[]; total: number }>('GET', `/apps/${appId}/services`)
      .then(res => res.services || []);
  }

  createApp(data: CreateAppRequest): Promise<App> {
    return this.request<App>('POST', '/apps', data);
  }

  deleteApp(id: string): Promise<void> {
    return this.request<void>('DELETE', `/apps/${id}`);
  }

  regenerateToken(id: string): Promise<App> {
    return this.request<App>('POST', `/apps/${id}/token`);
  }

  setToken(id: string, token: string): Promise<App> {
    return this.request<App>('PUT', `/apps/${id}/token`, { token });
  }

  // ========================================================================
  // Instances
  // ========================================================================

  getInstances(status: string = '', params?: InstanceListParams): Promise<Instance[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    else if (status) query.set('status', status);
    if (params?.app_id) query.set('app_id', params.app_id);
    if (params?.service_name) query.set('service_name', params.service_name);
    if (params?.sort_by) query.set('sort_by', params.sort_by);
    if (params?.sort_order) query.set('sort_order', params.sort_order);
    return this.request<{ instances: Instance[]; total: number }>('GET', `/instances?${query.toString()}`)
      .then(res => res.instances || []);
  }

  getInstanceStats(): Promise<InstanceStats> {
    return this.request<InstanceStats>('GET', '/instances/stats');
  }

  unregisterAgent(id: string): Promise<void> {
    return this.request<void>('POST', `/instances/${id}/kick`);
  }

  // ========================================================================
  // Services
  // ========================================================================

  /** 获取全局 Service 列表（含 app_name enrichment） */
  getServices(): Promise<ServiceDetail[]> {
    return this.request<{ services: ServiceDetail[]; total: number }>('GET', '/services')
      .then(res => res.services || []);
  }

  /** 获取单个 Service 详情 */
  getService(appId: string, serviceName: string): Promise<ServiceDetail> {
    return this.request<ServiceDetail>('GET', `/apps/${appId}/services/${encodeURIComponent(serviceName)}`);
  }

  /** 更新 Service 元数据（description / tags） */
  updateService(appId: string, serviceName: string, data: UpdateServiceRequest): Promise<ServiceDetail> {
    return this.request<ServiceDetail>('PUT', `/apps/${appId}/services/${encodeURIComponent(serviceName)}`, data);
  }

  /** 删除 Service（要求 instance_count == 0） */
  deleteService(appId: string, serviceName: string): Promise<void> {
    return this.request<void>('DELETE', `/apps/${appId}/services/${encodeURIComponent(serviceName)}`);
  }

  // ========================================================================
  // Tasks
  // ========================================================================

  getTasks(params?: TaskListParams): Promise<{ tasks: TaskInfoV2[]; total?: number; next_cursor?: string; has_more?: boolean }> {
    const query = new URLSearchParams();
    if (params?.app_id) query.set('app_id', params.app_id);
    if (params?.service_name) query.set('service_name', params.service_name);
    if (params?.agent_id) query.set('agent_id', params.agent_id);
    if (params?.task_type) query.set('task_type', params.task_type);
    if (params?.status) query.set('status', params.status);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.cursor) query.set('cursor', params.cursor);
    const qs = query.toString();
    return this.request<{ tasks: TaskInfoV2[]; total?: number; next_cursor?: string; has_more?: boolean }>('GET', `/tasks${qs ? '?' + qs : ''}`);
  }

  getTask(id: string): Promise<TaskInfoV2> {
    return this.request<TaskInfoV2>('GET', `/tasks/${id}`);
  }

  createTask(data: CreateTaskRequest): Promise<unknown> {
    return this.request<unknown>('POST', '/tasks', data);
  }

  cancelTask(id: string): Promise<void> {
    return this.request<void>('DELETE', `/tasks/${id}`);
  }

  // ========================================================================
  // Instrumentation
  // ========================================================================

  listInstrumentationRules(params?: ListInstrumentationRulesParams): Promise<InstrumentationRule[]> {
    const query = new URLSearchParams();
    if (params?.app_id) query.set('app_id', params.app_id);
    if (params?.service_name) query.set('service_name', params.service_name);
    if (params?.instrument_type) query.set('instrument_type', params.instrument_type);
    if (params?.desired_state) query.set('desired_state', params.desired_state);
    if (params?.search) query.set('search', params.search);
    if (params?.include_deleted) query.set('include_deleted', 'true');
    const qs = query.toString();
    return this.request<{ rules: InstrumentationRule[]; total: number }>('GET', `/instrumentation/rules${qs ? '?' + qs : ''}`)
      .then(res => res.rules || []);
  }

  getInstrumentationRule(ruleId: string): Promise<InstrumentationRule> {
    return this.request<InstrumentationRule>('GET', `/instrumentation/rules/${encodeURIComponent(ruleId)}`);
  }

  createInstrumentationRule(data: CreateInstrumentationRuleRequest): Promise<InstrumentationRule> {
    return this.request<InstrumentationRuleMutationResponse>('POST', '/instrumentation/rules', data)
      .then(res => res.rule);
  }

  updateInstrumentationRule(ruleId: string, data: UpdateInstrumentationRuleRequest): Promise<InstrumentationRule> {
    return this.request<InstrumentationRuleMutationResponse>('PUT', `/instrumentation/rules/${encodeURIComponent(ruleId)}`, data)
      .then(res => res.rule);
  }

  pauseInstrumentationRule(ruleId: string): Promise<InstrumentationRule> {
    return this.request<InstrumentationRuleMutationResponse>('POST', `/instrumentation/rules/${encodeURIComponent(ruleId)}/pause`)
      .then(res => res.rule);
  }

  resumeInstrumentationRule(ruleId: string): Promise<InstrumentationRule> {
    return this.request<InstrumentationRuleMutationResponse>('POST', `/instrumentation/rules/${encodeURIComponent(ruleId)}/resume`)
      .then(res => res.rule);
  }

  deleteInstrumentationRule(ruleId: string): Promise<InstrumentationRule> {
    return this.request<InstrumentationRuleMutationResponse>('DELETE', `/instrumentation/rules/${encodeURIComponent(ruleId)}`)
      .then(res => res.rule);
  }

  getInstrumentationTargets(ruleId: string): Promise<InstrumentationRuleTargetStatus[]> {
    return this.request<InstrumentationTargetListResponse>('GET', `/instrumentation/rules/${encodeURIComponent(ruleId)}/targets`)
      .then(res => res.targets || []);
  }

  getInstrumentationRuntimeSnapshot(ruleId: string): Promise<InstrumentationRuleRuntimeSnapshot> {
    return this.request<InstrumentationRuleRuntimeSnapshot>('GET', `/instrumentation/rules/${encodeURIComponent(ruleId)}/runtime-snapshot`);
  }

  refreshInstrumentationRuntimeSnapshot(ruleId: string): Promise<InstrumentationRuleRuntimeSnapshot> {
    return this.request<InstrumentationRuleRuntimeSnapshot>('POST', `/instrumentation/rules/${encodeURIComponent(ruleId)}/runtime-snapshot/refresh`);
  }

  listTenantInstrumentationRules(params?: { app_id?: string; service_name?: string; unconfirmed?: boolean }): Promise<InstrumentationRule[]> {
    const qs = new URLSearchParams();
    if (params?.app_id) qs.set('app_id', params.app_id);
    if (params?.service_name) qs.set('service_name', params.service_name);
    if (params?.unconfirmed) qs.set('unconfirmed', 'true');
    return this.request<{ rules: InstrumentationRule[]; total: number }>('GET', `/tenant/instrumentation/rules${qs.toString() ? '?' + qs : ''}`)
      .then(res => res.rules || []);
  }

  verifyInstrumentationUninstall(ruleId: string): Promise<InstrumentationRule> {
    return this.request<{ rule: InstrumentationRule }>('POST', `/tenant/instrumentation/rules/${encodeURIComponent(ruleId)}/verify`)
      .then(res => res.rule);
  }

  purgeInstrumentationRule(ruleId: string, reason: string): Promise<void> {
    return this.request<{ purged: string }>('POST', `/tenant/instrumentation/rules/${encodeURIComponent(ruleId)}/purge`, { reason })
      .then(() => undefined);
  }

  // ========================================================================
  // Arthas
  // ========================================================================



  /**
   * Attach Arthas 到指定实例（创建 arthas_attach 任务）
   */
  attachArthas(agentId: string): Promise<unknown> {
    return this.createTask({
      task_type_name: 'arthas_attach',
      target_agent_id: agentId,
      parameters_json: { action: 'attach' },
      timeout_millis: 60000,
    } as CreateTaskRequest);
  }

  /**
   * Detach Arthas 从指定实例（创建 arthas_detach 任务）
   */
  detachArthas(agentId: string): Promise<unknown> {
    return this.createTask({
      task_type_name: 'arthas_detach',
      target_agent_id: agentId,
      parameters_json: { action: 'detach' },
      timeout_millis: 60000,
    } as CreateTaskRequest);
  }

  // ========================================================================
  // Config
  // ========================================================================

  getAppServiceConfig(appId: string, serviceName: string): Promise<AgentConfig> {
    return this.request<AgentConfig>('GET', `/apps/${appId}/config/services/${serviceName}`);
  }

  setAppServiceConfig(appId: string, serviceName: string, config: AgentConfig): Promise<void> {
    return this.request<void>('PUT', `/apps/${appId}/config/services/${serviceName}`, config);
  }

  deleteAppServiceConfig(appId: string, serviceName: string): Promise<void> {
    return this.request<void>('DELETE', `/apps/${appId}/config/services/${serviceName}`);
  }

  // ========================================================================
  // Auth - WebSocket Token
  // ========================================================================

  generateWSToken(): Promise<{ token: string }> {
    return this.request<{ token: string }>('POST', '/auth/ws-token');
  }

  // ========================================================================
  // Observability - Trace Query (OTel V2)
  // ========================================================================

  /** 获取所有可用的 Service 列表 */
  getTraceServices(start?: string, end?: string, appId?: string): Promise<{ data: Service[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', start);
    if (end) params.set('end', end);
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: Service[] }>('GET', `/observability/traces/services${qs ? `?${qs}` : ''}`);
  }

  /** 获取指定 Service 的所有 Operation */
  getTraceOperations(service: string, start?: string, end?: string, appId?: string): Promise<{ data: Operation[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', start);
    if (end) params.set('end', end);
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: Operation[] }>(
      'GET',
      `/observability/traces/services/${encodeURIComponent(service)}/operations${qs ? `?${qs}` : ''}`,
    );
  }

  /** 搜索 Traces */
  searchTraces(params: TraceSearchParams): Promise<TraceSearchResult> {
    const query = new URLSearchParams();
    if (params.q) query.set('q', params.q);
    if (params.app_id) query.set('app_id', params.app_id);
    if (params.service) query.set('service', params.service);
    if (params.operation) query.set('operation', params.operation);
    if (params.tags) query.set('tags', params.tags);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.start) query.set('start', String(params.start));
    if (params.end) query.set('end', String(params.end));
    if (params.minDuration) query.set('minDuration', params.minDuration);
    if (params.maxDuration) query.set('maxDuration', params.maxDuration);
    if (params.lookback) query.set('lookback', params.lookback);
    return this.request<TraceSearchResult>('GET', `/observability/traces?${query.toString()}`);
  }

  /** 获取单个 Trace 的详细信息 */
  getTrace(traceID: string): Promise<OTelTrace> {
    return this.request<OTelTrace>(
      'GET',
      `/observability/traces/${encodeURIComponent(traceID)}`,
    );
  }

  /** 获取服务间依赖关系（用于 Service Map） */
  getDependencies(endTs: number, lookback: number): Promise<{ data: DependencyLink[] }> {
    const params = new URLSearchParams();
    params.set('endTs', String(endTs));
    params.set('lookback', String(lookback));
    return this.request<{ data: DependencyLink[] }>(
      'GET',
      `/observability/dependencies?${params.toString()}`,
    );
  }

  // ========================================================================
  // Observability - Metric Query (OTel V2)
  // ========================================================================

  /** Metric instant query */
  metricQuery(params: MetricQueryParams): Promise<MetricResult> {
    const query = new URLSearchParams();
    query.set('metric', params.metric);
    if (params.service) query.set('service', params.service);
    if (params.labels) query.set('labels', params.labels);
    if (params.time) query.set('time', String(params.time));
    return this.request<MetricResult>('GET', `/observability/metrics/query?${query.toString()}`);
  }

  /** Metric range query — aligned with InfluxQL Query Builder */
  metricQueryRange(params: MetricRangeQueryParams): Promise<MetricRangeResult> {
    const query = new URLSearchParams();
    query.set('metric', params.metric);
    if (params.app_id) query.set('app_id', params.app_id);
    if (params.service) query.set('service', params.service);
    if (params.labels) query.set('labels', params.labels);
    if (params.labelMatch) query.set('labelMatch', params.labelMatch);
    if (params.labelNot) query.set('labelNot', params.labelNot);
    query.set('start', String(params.start));
    query.set('end', String(params.end));
    query.set('step', params.step);
    if (params.aggregation) query.set('aggregation', params.aggregation);
    if (params.groupBy) query.set('groupBy', params.groupBy);
    if (params.fill) query.set('fill', params.fill);
    if (params.seriesLimit) query.set('seriesLimit', String(params.seriesLimit));
    return this.request<MetricRangeResult>('GET', `/observability/metrics/query_range?${query.toString()}`);
  }

  /** 获取 metric 名称（支持时间范围与 Application 隔离） */
  getMetricNames(start?: number, end?: number, appId?: string): Promise<{ data: string[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', String(start));
    if (end) params.set('end', String(end));
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: string[] }>('GET', `/observability/metrics/names${qs ? '?' + qs : ''}`);
  }

  /** 获取所有 label 名称（支持时间范围） */
  getMetricLabels(start?: number, end?: number, appId?: string): Promise<{ data: string[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', String(start));
    if (end) params.set('end', String(end));
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: string[] }>('GET', `/observability/metrics/labels${qs ? '?' + qs : ''}`);
  }

  /** 获取指定 label 的值（支持时间范围） */
  getMetricLabelValues(labelName: string, start?: number, end?: number, appId?: string): Promise<{ data: string[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', String(start));
    if (end) params.set('end', String(end));
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: string[] }>(
      'GET',
      `/observability/metrics/labels/${encodeURIComponent(labelName)}/values${qs ? '?' + qs : ''}`,
    );
  }

  /** 获取指定 trace 标签的候选值（属性维度筛选） */
  getTraceTagValues(tagName: string, start?: number, end?: number, appId?: string): Promise<{ data: string[] }> {
    const params = new URLSearchParams();
    if (start) params.set('start', String(start));
    if (end) params.set('end', String(end));
    if (appId) params.set('app_id', appId);
    const qs = params.toString();
    return this.request<{ data: string[] }>(
      'GET',
      `/observability/traces/tags/${encodeURIComponent(tagName)}/values${qs ? '?' + qs : ''}`,
    );
  }

  // ========================================================================
  // Observability - Log Query (V2 — Structured)
  // ========================================================================

  /** 搜索日志 */
  searchLogs(params: LogSearchParams): Promise<LogSearchResult> {
    const query = new URLSearchParams();
    if (params.app_id) query.set('app_id', params.app_id);
    if (params.query) query.set('query', params.query);
    if (params.service) query.set('service', params.service);
    if (params.severity) query.set('severity', params.severity);
    if (params.traceId) query.set('traceId', params.traceId);
    if (params.spanId) query.set('spanId', params.spanId);
    if (params.attributes) query.set('attributes', params.attributes);
    if (params.start) query.set('start', String(params.start));
    if (params.end) query.set('end', String(params.end));
    if (params.limit) query.set('limit', String(params.limit));
    if (params.offset) query.set('offset', String(params.offset));
    return this.request<LogSearchResult>('GET', `/observability/logs?${query.toString()}`);
  }

  /** 获取日志上下文 */
  getLogContext(logID: string, lines: number = 10): Promise<LogContext> {
    return this.request<LogContext>(
      'GET',
      `/observability/logs/${encodeURIComponent(logID)}/context?lines=${lines}`,
    );
  }

  /** 获取可用日志字段 */
  getLogFields(start?: number, end?: number): Promise<LogField[]> {
    const query = new URLSearchParams();
    if (start) query.set('start', String(start));
    if (end) query.set('end', String(end));
    const qs = query.toString();
    return this.request<{ data: LogField[] }>('GET', `/observability/logs/fields${qs ? '?' + qs : ''}`)
      .then(res => res.data || []);
  }

  /** 获取日志统计 */
  getLogStats(params: LogStatsParams): Promise<LogStats> {
    const query = new URLSearchParams();
    if (params.app_id) query.set('app_id', params.app_id);
    if (params.service) query.set('service', params.service);
    if (params.start) query.set('start', String(params.start));
    if (params.end) query.set('end', String(params.end));
    if (params.groupBy) query.set('groupBy', params.groupBy);
    return this.request<LogStats>('GET', `/observability/logs/stats?${query.toString()}`);
  }

  // ========================================================================
  // Observability - Storage Admin (V2)
  // ========================================================================

  /** 获取存储状态 */
  getStorageStatus(): Promise<StorageStatus> {
    return this.request<StorageStatus>('GET', '/observability/admin/status');
  }

  /** 获取存储健康状态 */
  getStorageHealth(): Promise<StorageHealth> {
    return this.request<StorageHealth>('GET', '/observability/admin/health');
  }

  /** 获取保留策略 */
  getStorageRetention(): Promise<RetentionPolicies> {
    return this.request<RetentionPolicies>('GET', '/observability/admin/retention');
  }

  /** 设置保留策略 */
  setStorageRetention(signal: SignalType, duration: string): Promise<void> {
    return this.request<void>('PUT', `/observability/admin/retention/${signal}`, { duration });
  }

  /** 触发数据清除 */
  purgeStorage(signal: SignalType, before: string): Promise<PurgeResult> {
    return this.request<PurgeResult>(
      'POST',
      `/observability/admin/purge/${signal}?before=${encodeURIComponent(before)}`,
    );
  }

  /** 获取磁盘使用情况 */
  getStorageDiskUsage(): Promise<DiskUsage> {
    return this.request<DiskUsage>('GET', '/observability/admin/disk-usage');
  }

  /** 获取按天存储量（直接查 ES 索引统计） */
  getStorageDailyUsage(params: DailyStorageRequest = {}): Promise<DailyStorageResponse> {
    const query = new URLSearchParams();
    if (params.start) query.set('start', params.start);
    if (params.end) query.set('end', params.end);
    if (params.appId) query.set('appId', params.appId);
    const qs = query.toString();
    return this.request<DailyStorageResponse>(
      'GET',
      `/observability/admin/disk-usage/daily${qs ? `?${qs}` : ''}`,
    );
  }

  // ========================================================================
  // App Retention (per-app data lifecycle policy)
  // ========================================================================

  /** 获取 App 的 retention 配置 */
  getAppRetention(appId: string): Promise<AppRetentionResponse> {
    return this.request<AppRetentionResponse>('GET', `/apps/${encodeURIComponent(appId)}/retention`);
  }

  /** 设置 App 某 signal 的 retention */
  setAppRetention(appId: string, signal: string, duration: string): Promise<{ message: string; success: boolean }> {
    return this.request('PUT', `/apps/${encodeURIComponent(appId)}/retention/${signal}`, { duration });
  }

  /** 删除 App 某 signal 的 retention override */
  deleteAppRetention(appId: string, signal: string): Promise<{ message: string; success: boolean }> {
    return this.request('DELETE', `/apps/${encodeURIComponent(appId)}/retention/${signal}`);
  }

  // ========================================================================
  // Tenants (Multi-tenancy)
  // ========================================================================

  getTenants(): Promise<Tenant[]> {
    return this.request<{ tenants: Tenant[]; total: number }>('GET', '/tenants')
      .then(res => res.tenants || []);
  }

  createTenant(data: { name: string; description?: string }): Promise<Tenant> {
    return this.request<Tenant>('POST', '/tenants', data);
  }

  updateTenant(id: string, data: {
    name?: string;
    description?: string;
    status?: string;
    dynamic_instrumentation?: boolean;
    clear_dynamic_instrumentation?: boolean;
    observability_query?: TenantObservabilityQueryConfig;
    clear_observability_query?: boolean;
  }): Promise<Tenant> {
    return this.request<Tenant>('PUT', `/tenants/${encodeURIComponent(id)}`, data);
  }

  deleteTenant(id: string): Promise<{ deleted: boolean }> {
    return this.request<{ deleted: boolean }>('DELETE', `/tenants/${encodeURIComponent(id)}`);
  }

  getTenantApps(id: string): Promise<string[]> {
    return this.request<{ apps: string[]; total: number }>('GET', `/tenants/${encodeURIComponent(id)}/apps`)
      .then(res => res.apps || []);
  }

  getTenantKeys(id: string): Promise<TenantAPIKey[]> {
    return this.request<{ keys: TenantAPIKey[]; total: number }>('GET', `/tenants/${encodeURIComponent(id)}/keys`)
      .then(res => res.keys || []);
  }

  createTenantKey(id: string, data: { name: string; key_type: string; scopes?: string[] }): Promise<CreateAPIKeyResponse> {
    return this.request<CreateAPIKeyResponse>('POST', `/tenants/${encodeURIComponent(id)}/keys`, data);
  }

  revokeTenantKey(id: string, keyId: string): Promise<{ revoked: boolean }> {
    return this.request<{ revoked: boolean }>('DELETE', `/tenants/${encodeURIComponent(id)}/keys/${encodeURIComponent(keyId)}`);
  }

  // ========================================================================
  // Ops Config
  // ========================================================================

  getOpsConfigs(): Promise<OpsConfigView> {
    return this.request<OpsConfigView>('GET', '/ops/configs');
  }

  getOpsConfigAudit(): Promise<AuditEntry[]> {
    return this.request<{ entries: AuditEntry[] }>('GET', '/ops/configs/audit')
      .then(res => res.entries || []);
  }

  getOpsInstances(): Promise<Record<string, unknown>[]> {
    return this.request<{ instances: Record<string, unknown>[] }>('GET', '/instances?status=all')
      .then(res => res.instances || []);
  }

  putOpsConfig(key: string, value: string): Promise<unknown> {
    return this.request<unknown>('PUT', `/ops/configs/${encodeURIComponent(key)}`, { value });
  }

  deleteOpsConfig(key: string): Promise<unknown> {
    return this.request<unknown>('DELETE', `/ops/configs/${encodeURIComponent(key)}`);
  }
}

// 单例导出
export const apiClient = new ApiClient();
