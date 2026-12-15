/**
 * OTel Standard Log Types
 *
 * Aligned with OpenTelemetry OTLP Log data model (camelCase JSON encoding).
 * Reference: opentelemetry.proto.logs.v1.LogRecord
 */

import type { KeyValue } from './trace';

// ============================================================================
// Log Data Model — aligned with OTLP proto
// ============================================================================

/** Single log record — aligned with opentelemetry.proto.logs.v1.LogRecord */
export interface LogRecord {
  id: string;
  /** Nanosecond Unix timestamp as string */
  timeUnixNano: string;
  observedTimeUnixNano?: string;
  traceId?: string;
  spanId?: string;
  severityNumber: number;
  severityText: string;
  body: string;
  attributes?: KeyValue[];
  resource?: KeyValue[];
  /** Derived: extracted from resource["service.name"] */
  serviceName: string;
  appId?: string;
}

/** Log search result */
export interface LogSearchResult {
  logs: LogRecord[];
  total: number;
}

/** Log context (surrounding lines) */
export interface LogContext {
  before: LogRecord[];
  target: LogRecord;
  after: LogRecord[];
}

/** Available log field for filtering */
export interface LogField {
  name: string;
  type: string;   // "keyword", "text", "number"
  count: number;
}

/** Log statistics result */
export interface LogStats {
  totalCount: number;
  severityCounts?: Record<string, number>;
  serviceCounts?: Record<string, number>;
  timeHistogram?: TimeBucket[];
}

/** Time bucket for histogram */
export interface TimeBucket {
  /** Nanosecond Unix timestamp as string */
  timeUnixNano: string;
  count: number;
}

// ============================================================================
// Query Parameters
// ============================================================================

/** Log search parameters */
export interface LogSearchParams {
  app_id?: string;   // 全站共享的应用筛选
  query?: string;
  service?: string;
  severity?: string;      // comma-separated: "ERROR,WARN"
  traceId?: string;
  spanId?: string;
  attributes?: string;    // key:value,key:value
  start?: number;         // Unix ms
  end?: number;           // Unix ms
  limit?: number;
  offset?: number;
}

/** Log stats query parameters */
export interface LogStatsParams {
  app_id?: string;   // 全站共享的应用筛选
  service?: string;
  start?: number;
  end?: number;
  groupBy?: string;
}

// ============================================================================
// Frontend Display Constants
// ============================================================================

/** Severity level color mapping（用于筛选栏圆点、分布条等装饰） */
export const SEVERITY_COLORS: Record<string, string> = {
  FATAL: '#dc2626',
  ERROR: '#ef4444',
  WARN: '#f59e0b',
  INFO: '#3b82f6',
  DEBUG: '#6b7280',
  TRACE: '#9ca3af',
};

/**
 * 10px 白字徽标的背景色：保持色相但加深到与白字 ≥4.5 对比度。
 * 装饰用途继续用 SEVERITY_COLORS，避免把筛选栏圆点一起压暗。
 */
export const SEVERITY_BADGE_COLORS: Record<string, string> = {
  FATAL: '#991b1b',
  ERROR: '#b91c1c',
  WARN: '#92400e',
  INFO: '#1d4ed8',
  DEBUG: '#4b5563',
  TRACE: '#4b5563',
};

/** Severity level sort weight (higher = more severe) */
export const SEVERITY_WEIGHTS: Record<string, number> = {
  FATAL: 6,
  ERROR: 5,
  WARN: 4,
  INFO: 3,
  DEBUG: 2,
  TRACE: 1,
};
