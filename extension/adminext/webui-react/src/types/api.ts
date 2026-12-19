/**
 * API 响应类型定义
 */

// ============================================================================
// 通用
// ============================================================================

/** API 错误响应；code 为后端 /api/v2 返回的稳定错误码 */
export interface ApiError {
  status: number;
  message: string;
  code?: string;
  /** 与服务端日志对应的请求关联 id */
  requestId?: string;
}

// ============================================================================
// Dashboard
// ============================================================================

export interface DashboardOverview {
  total_apps: number;
  total_instances: number;
  online_instances: number;
  total_services: number;
  total_tasks: number;
  pending_tasks: number;
  running_tasks: number;
}

// ============================================================================
// App (Application)
// ============================================================================

export interface App {
  id: string;
  name: string;
  description: string;
  token: string;
  created_at: string;
  updated_at: string;
  agent_count?: number;
  service_count?: number;
}

export interface CreateAppRequest {
  name: string;
  description?: string;
}

/** App 的 Service 信息（后端已升级为完整 ServiceInfo，保留别名兼容） */
export type AppService = ServiceDetail;

// ============================================================================
// Instance (Agent)
// ============================================================================

/** Agent 状态（来自后端 AgentStatus） */
export interface AgentStatus {
  state: 'online' | 'offline' | 'unhealthy';
  state_changed_at?: number;
  health?: Record<string, unknown>;
  current_task?: string;
  config_version?: string;
  metrics?: Record<string, unknown>;
}

/** 后端返回的 AgentInfo 结构 */
export interface Instance {
  agent_id: string;
  app_id: string;
  app_name: string;
  service_name: string;
  hostname: string;
  ip: string;
  version: string;
  /** 后端当前不返回该字段；PID 实际在 labels['process.pid']，见 resolveInstancePid */
  pid?: number;
  start_time: number;           // Unix 毫秒时间戳
  labels: Record<string, string>;
  status: AgentStatus | null;
  registered_at: number;         // Unix 毫秒时间戳
  last_heartbeat: number;        // Unix 毫秒时间戳
  arthas_tunnel_agent_id?: string; // Arthas tunnel connection agent ID (from server)
  arthas_tunnel_source?: string;   // local | ops | derived | none (reported by probe)
  ops_revision_applied?: string;   // admin config revision applied by the probe
}

export interface InstanceStats {
  total: number;
  online: number;
  offline: number;
  by_app: Record<string, number>;
  by_service: Record<string, number>;
}

// ============================================================================
// Service
// ============================================================================

/** 后端 ServiceInfo 完整结构（来自 ServiceManager） */
export interface ServiceDetail {
  id: string;
  app_id: string;
  service_name: string;
  description: string;
  tags: Record<string, string> | null;
  created_at: string;
  updated_at: string;
  last_seen_at?: string;
  // Runtime aggregated fields
  instance_count: number;
  online_count: number;
  has_config?: boolean;
  config_source?: string;
  // Enriched by listAllServices
  app_name?: string;
}

/** 更新 Service 元数据请求 */
export interface UpdateServiceRequest {
  description?: string;
  tags?: Record<string, string>;
}

/** 旧版 Service 类型（兼容，可逐步替换为 ServiceDetail） */
export interface Service {
  app_name: string;
  service_name: string;
  instance_count: number;
  online_count: number;
}

/** 任务列表查询参数 */
export interface TaskListParams {
  app_id?: string;
  service_name?: string;
  agent_id?: string;
  task_type?: string;
  status?: string;
  limit?: number;
  cursor?: string;
}

/** 实例列表查询参数 */
export interface InstanceListParams {
  status?: string;
  app_id?: string;
  service_name?: string;
  sort_by?: string;
  sort_order?: string;
}

// ============================================================================
// Task
// ============================================================================

export type TaskStatus = 'unknown' | 'pending' | 'running' | 'success' | 'failed' | 'timeout' | 'cancelled';

/** 后端 /api/v2/tasks 返回的 TaskInfoV2 结构 */
export interface TaskInfoV2 {
  task_id: string;
  task?: {
    task_id?: string;
    task_type_name?: string;
    task_type?: string;
    target_agent_id?: string;
    parameters_json?: Record<string, unknown> | string;
    timeout_millis?: number;
    priority_num?: number;
    priority?: number;
    created_at_millis?: number;
  };
  status: number;  // 0=unknown, 1=pending, 2=running, 3=success, 4=failed, 5=timeout, 6=cancelled, 7=failed
  result?: TaskResultRaw | null;
  agent_id?: string;
  app_id?: string;
  app_name?: string;
  service_name?: string;
  agent_state?: string;
  task_type_name?: string;
  task_type?: string;
  target_agent_id?: string;
  created_at_millis?: number;
}

/** 后端 TaskResult 原始结构 */
export interface TaskResultRaw {
  status?: number;
  error_code?: string;
  error_message?: string;
  started_at_millis?: number;
  completed_at_millis?: number;
  execution_time_millis?: number;
  result_json?: unknown;
  result_data?: string;  // base64
  result_data_type?: string;
  compression?: string;
  original_size?: number;
  compressed_size?: number;
  artifact_ref?: string;
  artifact_size?: number;
}

/** 前端标准化后的 Task（在 loadTasks 中加工） */
export interface Task {
  task_id: string;
  task_type: string;
  target_agent_id: string;
  app_id: string;
  app_name: string;
  service_name: string;
  agent_state: string;
  status: TaskStatus;
  created_at_millis: number;
  priority: number;
  timeout_millis: number;
  parameters: Record<string, unknown>;
  _raw: TaskInfoV2;
  _result: NormalizedTaskResult | null;
  _detailLoading: boolean;
  _detailError: string;
}

/** 标准化后的任务结果 */
export interface NormalizedTaskResult {
  status?: number;
  error_code: string;
  error_message: string;
  started_at_millis: number;
  completed_at_millis: number;
  execution_time_millis: number;
  has_execution_info: boolean;
  result_json_obj: unknown;
  result_json_pretty: string;
  result_summary: { key: string; valueText: string }[];
  result_data_base64: string;
  result_data_text: string;
  result_data_type: string;
  artifact_ref: string;
  artifact_size: number;
  // 性能分析字段（async-profiler）
  analysis_view_url: string;
  analysis_status: string;
  analysis_error: string;
  analysis_mode: string;
  analysis_summary: Record<string, unknown> | null;
  _raw: TaskResultRaw;
}

export interface CreateTaskRequest {
  task_type_name: string;
  target_agent_id?: string;
  timeout_millis?: number;
  priority_num?: number;
  parameters_json?: Record<string, unknown>;
}

// ============================================================================
// Config
// ============================================================================

export interface AgentConfig {
  [key: string]: unknown;
}

// ============================================================================
// Arthas
// ============================================================================

// ============================================================================
// 菜单项
// ============================================================================

export interface MenuItem {
  id: string;
  label: string;
  icon: string;
  path: string;
  badge?: string | number;
}

// ============================================================================
// Tenant (Multi-tenancy)
// ============================================================================

export interface TenantObservabilityQueryConfig {
  query_timeout?: number;
  max_time_range?: string;
  metric_series?: number;
  traces?: number;
  logs?: number;
  log_context_lines?: number;
}

export interface TenantCapabilities {
  dynamic_instrumentation?: boolean;
  observability_query?: TenantObservabilityQueryConfig;
}

export interface Tenant {
  id: string;
  name: string;
  description?: string;
  status: 'active' | 'disabled';
  capabilities?: TenantCapabilities;
  created_at: string;
  updated_at: string;
}

export interface TenantAPIKey {
  id: string;
  tenant_id: string;
  key_type: 'ok' | 'tk';
  key_prefix: string;
  name: string;
  scopes?: string[];
  status: 'active' | 'revoked';
}

/** 创建 API Key 的响应，key 为明文（仅返回一次） */
export interface CreateAPIKeyResponse extends TenantAPIKey {
  key: string;
}
