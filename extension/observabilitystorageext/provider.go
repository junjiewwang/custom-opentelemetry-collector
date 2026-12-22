// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package observabilitystorageext

import (
	"context"
	"time"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/storedmodel"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/pmetric"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

// ═══════════════════════════════════════════════════
// Provider — 统一门面接口
// ═══════════════════════════════════════════════════

// Provider is the unified interface for observability data storage.
// It exposes writers, readers, and admin operations for all signal types.
// Implementations include Elasticsearch, PostgreSQL, MongoDB, and Hybrid providers.
type Provider interface {
	// Name returns the provider implementation name (e.g., "elasticsearch").
	Name() string

	// Capabilities returns which signal types are supported for read/write.
	Capabilities() Capabilities

	// TraceWriter returns the writer for trace data.
	TraceWriter() TraceWriter

	// MetricWriter returns the writer for metric data.
	MetricWriter() MetricWriter

	// LogWriter returns the writer for log data.
	LogWriter() LogWriter

	// TraceReader returns the reader for trace queries.
	TraceReader() TraceReader

	// MetricReader returns the reader for metric queries.
	MetricReader() MetricReader

	// LogReader returns the reader for log queries.
	LogReader() LogReader

	// Admin returns the storage administration interface.
	Admin() StorageAdmin

	// Start initializes connections and prepares the provider for use.
	Start(ctx context.Context) error

	// Shutdown gracefully closes connections and flushes pending data.
	Shutdown(ctx context.Context) error

	// HealthCheck verifies the provider's backend connectivity.
	HealthCheck(ctx context.Context) (*HealthStatus, error)
}

// Capabilities describes which signal types a provider supports.
type Capabilities struct {
	Trace  SignalCapability
	Metric SignalCapability
	Log    SignalCapability
	Admin  bool
}

// SignalCapability describes read/write support for a single signal type.
type SignalCapability struct {
	Write bool
	Read  bool
}

// ═══════════════════════════════════════════════════
// Writer — 写入接口 (由 Exporter 调用)
// ═══════════════════════════════════════════════════

// TraceWriter writes trace data to the storage backend.
type TraceWriter interface {
	// WriteTraces writes a batch of traces. The implementation should
	// handle internal buffering and bulk operations.
	WriteTraces(ctx context.Context, td ptrace.Traces) error

	// Flush forces any buffered data to be written to the backend.
	Flush(ctx context.Context) error
}

// SpanWriter writes spans in the canonical StoredSpan format.
// Provider implementations receive pre-converted spans from the extension layer.
type SpanWriter interface {
	WriteSpans(ctx context.Context, spans []StoredSpan) error
	Flush(ctx context.Context) error
}

// MetricWriter writes metric data to the storage backend.
type MetricWriter interface {
	// WriteMetrics writes a batch of metrics.
	WriteMetrics(ctx context.Context, md pmetric.Metrics) error

	// Flush forces any buffered data to be written to the backend.
	Flush(ctx context.Context) error
}

// LogWriter writes log data to the storage backend.
type LogWriter interface {
	// WriteLogs writes a batch of logs.
	WriteLogs(ctx context.Context, ld plog.Logs) error

	// Flush forces any buffered data to be written to the backend.
	Flush(ctx context.Context) error
}

// ═══════════════════════════════════════════════════
// Reader — 查询接口 (由 adminext API Handler 调用)
// ═══════════════════════════════════════════════════

// TraceReader queries trace data from the storage backend.
type TraceReader interface {
	// SearchTraces searches for traces matching the query parameters.
	// Returns full trace data (all spans per trace) for detail views; backends
	// that can also report which spans satisfied the query should populate
	// TraceSearchResult.MatchedSpanIDs so span-level lists stay consistent with
	// the trace discovery predicate. Backends without it keep the full flatten.
	SearchTraces(ctx context.Context, query TraceQuery) (*TraceSearchResult, error)

	// SearchTraceSummaries searches for traces and returns lightweight summaries.
	// Each summary contains only root info + first spss spans per trace (for preview).
	// Designed for the Tempo /api/search endpoint to avoid bulk fetching all spans.
	SearchTraceSummaries(ctx context.Context, query TraceQuery, spss int) (*TraceSummaryResult, error)

	// GetTrace retrieves a single trace by its trace ID.
	GetTrace(ctx context.Context, traceID string) (*Trace, error)

	// GetServices returns all service names within the time range.
	GetServices(ctx context.Context, timeRange TimeRange) ([]Service, error)

	// GetOperations returns operations for a given service.
	GetOperations(ctx context.Context, service string, timeRange TimeRange) ([]Operation, error)

	// GetDependencies returns service-to-service dependencies for the service map.
	GetDependencies(ctx context.Context, timeRange TimeRange) ([]Dependency, error)

	// GetTagKeys returns all distinct attribute keys for the given scope.
	// scope: "resource" or "span". Returns sorted distinct keys.
	GetTagKeys(ctx context.Context, timeRange TimeRange, scope string) ([]string, error)

	// GetTagValues returns distinct values for a specific tag key.
	// tagKey is in dotted notation (e.g. "http.method").
	// scope: "resource" or "span".
	// filterTags: optional filter conditions (e.g. service.name=X) to narrow the scope.
	GetTagValues(ctx context.Context, tagKey string, timeRange TimeRange, scope string, filterTags map[string]string) ([]string, error)

	// QueryTraceMetrics executes a TraceQL metrics query (rate/quantile/histogram)
	// and returns time-series data. The query contains span filters and a metrics
	// function stage extracted from the TraceQL pipeline.
	QueryTraceMetrics(ctx context.Context, query TraceMetricsQuery) (*TraceMetricsResult, error)

	// ListRootSpanNames returns distinct root span names for the given time range.
	// Used for the Tempo tag values endpoint for trace:rootName.
	ListRootSpanNames(ctx context.Context, timeRange TimeRange, appID string) ([]string, error)

	// ListRootSpanServices returns distinct root span service names for the given time range.
	// Used for the Tempo tag values endpoint for trace:rootService.
	ListRootSpanServices(ctx context.Context, timeRange TimeRange, appID string) ([]string, error)

	// QueryTraceDurations computes the wall-clock duration (max(endTime) -
	// min(startTime) across all spans) for each trace in traceIDs.
	// Returns a map of traceID → duration in nanoseconds. Traces with no spans
	// in the query's time range are omitted from the map.
	// Used by the traceDuration post-filter in the Tempo search path.
	QueryTraceDurations(ctx context.Context, traceIDs []string, query TraceQuery) (map[string]int64, error)
}

// SpanReader queries trace spans from storage in the canonical StoredSpan format.
// Provider-agnostic adapter uses this to build Trace/Span responses.
type SpanReader interface {
	// SearchSpans returns spans matching the query.
	SearchSpans(ctx context.Context, query TraceQuery) ([]storedmodel.StoredSpan, error)

	// GetTrace retrieves all spans for a trace ID.
	GetTrace(ctx context.Context, traceID string) ([]storedmodel.StoredSpan, error)
}

// StoredSpan is a convenience alias for the canonical storage format.
type StoredSpan = storedmodel.StoredSpan

// MetricReader queries metric data from the storage backend.
type MetricReader interface {
	// Query executes an instant metric query.
	Query(ctx context.Context, query MetricQuery) (*MetricResult, error)

	// QueryRange executes a range metric query.
	QueryRange(ctx context.Context, query MetricRangeQuery) (*MetricRangeResult, error)

	// QueryRaw returns raw sample points for series matching the criteria.
	// Returns original data points without aggregation, sorted by time ASC.
	// Used by PromQL functions like rate()/increase() that need the original sample sequence.
	QueryRaw(ctx context.Context, query MetricRawQuery) ([]MetricRawSeries, error)

	// QueryFlat returns all matching metric documents without ES-side grouping.
	// Unlike QueryRaw which groups by label set via composite aggregation,
	// QueryFlat returns a flat list for client-side grouping in Go.
	// Designed for histogram_quantile which needs complete bucket data
	// across all matching documents.
	QueryFlat(ctx context.Context, query MetricFlatQuery) (*MetricFlatResult, error)

	// ListMetricNames returns all available metric names.
	ListMetricNames(ctx context.Context, timeRange TimeRange) ([]string, error)

	// ListMetricTypes maps each metric name to its type ("gauge", "counter",
	// "histogram", "summary") and OTel unit. Backs the Prometheus /api/v1/metadata
	// endpoint, which Grafana Metrics Drilldown reads to choose a visualization,
	// decide whether to wrap a query in rate(), and show the unit.
	ListMetricTypes(ctx context.Context, timeRange TimeRange) (map[string]storedmodel.MetricMeta, error)

	// ListLabelCombinations returns unique label value combinations for the
	// specified metric and label keys. Used by Grafana "group by" explore queries.
	ListLabelCombinations(ctx context.Context, query LabelCombinationsQuery) (*LabelCombinationsResult, error)

	// ListLabelNames returns label names. If metricName is non-empty, only
	// labels from that specific metric are returned.
	ListLabelNames(ctx context.Context, timeRange TimeRange, metricName string) ([]string, error)

	// ListLabelValues returns values for a specific label.
	ListLabelValues(ctx context.Context, label string, timeRange TimeRange) ([]string, error)

	// ListLabelValuesForMetric returns values for a specific label restricted to
	// one metric. An empty metricName means "across all metrics", making it
	// equivalent to ListLabelValues. Providers that cannot scope by metric fall
	// back to the unscoped list.
	ListLabelValuesForMetric(ctx context.Context, label, metricName string, timeRange TimeRange) ([]string, error)
}

// FlatDensityProber is an optional capability a MetricReader may implement to
// answer "how many matching docs fall in each fixed-width time bucket" without
// fetching raw samples. Query-side code uses it to slice a high-cardinality
// window up front (one cheap aggregation) instead of recursively probing and
// discarding truncated QueryFlat results. Implementations must return the same
// doc set as QueryFlat for the identical filter (same metric/labels/time range),
// bucketed by start time.
type FlatDensityProber interface {
	QueryFlatDensity(ctx context.Context, query FlatDensityQuery) ([]DensityBucket, error)
}

// MetricNameScheme is an optional capability a MetricReader may implement to
// declare the metric-name storage convention of its backend. The query layer
// (adminext) must translate a PromQL-safe underscored name (jvm_memory_used)
// back to the backend's storage form before issuing a read.
//
//   - Elasticsearch / PostgreSQL store the OTel dotted name (jvm.memory.used),
//     so a dotted-name backend needs the underscore→dot reverse mapping.
//   - VictoriaMetrics ingests via the Prometheus text format, whose writer
//     sanitizes dots to underscores — it stores the underscored name verbatim,
//     so NO reverse mapping applies (an underscore→dot map would query a
//     dotted name VM never stored and silently return zero series).
//
// Readers that do NOT implement this interface are treated as dotted-name
// backends (the historical ES behavior), so existing providers keep working
// unchanged. VM is the single exception and declares false explicitly.
type MetricNameScheme interface {
	// UsesDottedMetricNames reports whether the backend stores metric names in
	// the OTel dotted form (needs underscore→dot reverse mapping on reads).
	UsesDottedMetricNames() bool
}

// AccountScoping is an optional capability a MetricReader may implement to
// declare that its backend isolates tenants via native account scoping
// (VictoriaMetrics vm-cluster accountID), not via a tenant_id label. When set,
// the query layer must NOT inject a tenant_id label matcher — the account
// itself isolates the data and the ingest side does not write the label.
type AccountScoping interface {
	UsesAccountScoping() bool
}

// NativeHeatmapRange is an optional capability a MetricReader may implement to
// answer a histogram heatmap range query — `sum by (le[, g...]) (rate(m[5m]))` —
// directly in the backend instead of pulling every _bucket series into the
// collector and reassembling buckets in Go. VictoriaMetrics implements this by
// delegating to its own MetricsQL engine (`sum by (le) (rate(m_bucket[5m]))`),
// which is both correct and far cheaper than materialising thousands of bucket
// series; Elasticsearch does NOT implement it (it stores delta bucket_counts
// that require the Go reassembly path).
//
// QueryHeatmapRange MUST return one series per (le[, extra group]) with le in
// the Labels map, Prometheus-convention cumulative-rate values, and timestamps
// in Unix milliseconds (matching MetricTimeValue.TimeUnixMilli semantics).
type NativeHeatmapRange interface {
	QueryHeatmapRange(ctx context.Context, query MetricHeatmapRangeQuery) (*MetricRangeResult, error)
}

// NativePromQL is an optional capability a MetricReader may implement to
// declare that its backend is a full PromQL/MetricsQL engine (VictoriaMetrics)
// and can execute an arbitrary normalized PromQL expression directly. When the
// query layer sees this, it forwards PromQL strings to the backend instead of
// materialising raw samples into the in-process PromQL engine (esQuerier) — the
// ES adapter path exists because ES is not a PromQL engine, but VM is, and
// forcing VM through it both OOMs on high-cardinality queries (every _bucket
// series) and returns wrong results for rate([1m]) windows that VM brackets
// natively.
type NativePromQL interface {
	// ExecPromQLInstant executes a normalized PromQL expression at ts and
	// returns the result series (vector). ts is a Unix second timestamp.
	ExecPromQLInstant(ctx context.Context, expr string, ts time.Time) (*PromQLResult, error)
	// ExecPromQLRange executes a normalized PromQL expression over [start,end]
	// with the given step and returns matrix series.
	ExecPromQLRange(ctx context.Context, expr string, start, end time.Time, step time.Duration) (*PromQLResult, error)
}

// PromQLResult is the backend-normalized result of a native PromQL execution:
// one series per element with a label set and (for range) per-step values, or
// (for instant) a single value. Values is [tsUnixSeconds, valueString] pairs;
// Instant holds the single [tsUnixSeconds, valueString] pair for vector results.
type PromQLResult struct {
	ResultType string
	Series     []PromQLSeries
}

// PromQLSeries is one series in a native PromQL result.
type PromQLSeries struct {
	Labels map[string]string
	// Values is [tsUnixSeconds, valueString] pairs for matrix results.
	Values [][2]any
	// Value is the single [tsUnixSeconds, valueString] pair for vector results.
	Value *[2]any
}

// LogReader queries log data from the storage backend.
type LogReader interface {
	// SearchLogs searches for logs matching the query parameters.
	SearchLogs(ctx context.Context, query LogQuery) (*LogSearchResult, error)

	// SearchLogMetric executes a log metric/aggregation query (e.g., count_over_time).
	// Used for Grafana Logs Volume and similar features.
	SearchLogMetric(ctx context.Context, query LogMetricQuery) (*LogMetricResult, error)

	// GetLogContext retrieves surrounding log lines for context.
	GetLogContext(ctx context.Context, logID string, lines int) (*LogContext, error)

	// ListLogFields returns available log fields for filtering.
	ListLogFields(ctx context.Context, timeRange TimeRange) ([]LogField, error)

	// GetLogStats returns log statistics (counts, severity distribution, etc.).
	GetLogStats(ctx context.Context, query LogStatsQuery) (*LogStats, error)

	// ListLogLabels returns distinct log label names for the given time range.
	ListLogLabels(ctx context.Context, timeRange TimeRange, appID string) ([]string, error)

	// ListLogLabelValues returns distinct values for a log label within the time range.
	ListLogLabelValues(ctx context.Context, label string, timeRange TimeRange, appID string) ([]string, error)
}

// ═══════════════════════════════════════════════════
// Admin — 管理接口
// ═══════════════════════════════════════════════════

// StorageAdmin provides administrative operations for the storage backend.
type StorageAdmin interface {
	// GetStatus returns the current storage health and statistics.
	GetStatus(ctx context.Context) (*StorageStatus, error)

	// InitSchema creates or updates the storage schema (index templates, tables, etc.).
	InitSchema(ctx context.Context) error

	// GetRetention returns current retention policies per signal type.
	GetRetention(ctx context.Context) (map[SignalType]RetentionPolicy, error)

	// SetRetention updates the retention policy for a signal type.
	SetRetention(ctx context.Context, signal SignalType, policy RetentionPolicy) error

	// Purge removes data older than the specified time for the given signal type.
	Purge(ctx context.Context, signal SignalType, before time.Time) (*PurgeResult, error)

	// PurgeByApp removes data for a specific app older than the specified time.
	PurgeByApp(ctx context.Context, appID string, signal SignalType, before time.Time) (*PurgeResult, error)

	// GetDiskUsage returns storage space usage information.
	GetDiskUsage(ctx context.Context) (*DiskUsage, error)
}

// ═══════════════════════════════════════════════════
// DailyStorageProvider — 按天存储用量查询
// ═══════════════════════════════════════════════════

// DailyStorageDailyStorageProvider provides storage usage broken down by calendar day.
// Data comes directly from backend storage (e.g., ES index _stats), not from
// in-memory trend buffers.
//
// Separated from StorageAdmin (ISP): PG provider may not support this yet.
type DailyStorageProvider interface {
	// GetDailyStorage returns per-day storage usage within the date range.
	GetDailyStorage(ctx context.Context, req DailyStorageRequest) (*DailyStorageResponse, error)
}

// ═══════════════════════════════════════════════════
// HealthStatus
// ═══════════════════════════════════════════════════

// HealthStatus represents the health of the storage backend.
type HealthStatus struct {
	Healthy bool   `json:"healthy"`
	Message string `json:"message,omitempty"`
	// Details holds provider-specific health information.
	Details map[string]any `json:"details,omitempty"`
}
