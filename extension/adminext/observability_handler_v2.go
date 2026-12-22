// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/adminext/traceql"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// ============================================================================
// Observability V2 Handlers — Structured Responses
//
// These handlers use the new unified storage Reader interfaces from
// observabilitystorageext. They return structured JSON (not raw backend proxy).
//
// Activation: when config.Observability.StorageExtension is set.
// Fallback: when not set, the legacy proxy handlers in observability_handler.go are used.
// ============================================================================

// ============================================================================
// Trace Handlers (V2 — structured)
// ============================================================================

// handleSearchTracesV2 searches for traces and returns structured results.
// GET /api/v2/observability/traces?service=xxx&operation=xxx&tags=key:value&limit=20&start=xxx&end=xxx&minDuration=xxx&maxDuration=xxx
func (h *obsV2Handlers) handleSearchTracesV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}

	query, err := parseTraceQuery(r)
	if err != nil {
		h.writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	result, err := h.traceReader.SearchTraces(r.Context(), query)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, result)
}

// handleTraceTagValuesV2 returns distinct values for a trace tag key.
// GET /api/v2/observability/traces/tags/{tagName}/values?start=xxx&end=xxx&app_id=xxx
func (h *obsV2Handlers) handleTraceTagValuesV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}
	tagName := chi.URLParam(r, "tagName")
	if tagName == "" {
		h.writeError(w, http.StatusBadRequest, "tagName parameter is required")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	scoped, appScoped := h.traceReader.(appScopedTraceReader)
	seen := make(map[string]struct{})
	values := make([]string, 0)
	// Span attributes and resource attributes live in different scopes; try both
	// so the filter panel can discover values without knowing which scope owns a key.
	for _, scope := range []string{"span", "resource"} {
		var found []string
		var err error
		if appScoped && appID != "" {
			found, err = scoped.GetTagValuesForApp(r.Context(), tagName, timeRange, scope, nil, appID)
		} else {
			found, err = h.traceReader.GetTagValues(r.Context(), tagName, timeRange, scope, nil)
		}
		if err != nil {
			continue
		}
		for _, v := range found {
			if v == "" {
				continue
			}
			if _, ok := seen[v]; !ok {
				seen[v] = struct{}{}
				values = append(values, v)
			}
		}
	}

	h.writeJSON(w, http.StatusOK, map[string]any{"data": values})
}

// handleGetTraceV2 retrieves a single trace by its trace ID.
// GET /api/v2/observability/traces/{traceID}
func (h *obsV2Handlers) handleGetTraceV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}

	traceID := chi.URLParam(r, "traceID")
	if traceID == "" {
		h.writeError(w, http.StatusBadRequest, "traceID parameter is required")
		return
	}

	trace, err := h.traceReader.GetTrace(r.Context(), traceID)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if trace == nil {
		h.writeError(w, http.StatusNotFound, "trace not found")
		return
	}

	h.writeJSON(w, http.StatusOK, trace)
}

// handleGetTraceServicesV2 returns all available service names.
// GET /api/v2/observability/traces/services?start=xxx&end=xxx
func (h *obsV2Handlers) handleGetTraceServicesV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	var services []observabilitystorageext.Service
	var err error
	if scoped, ok := h.traceReader.(appScopedTraceReader); ok && appID != "" {
		services, err = scoped.GetServicesForApp(r.Context(), timeRange, appID)
	} else {
		services, err = h.traceReader.GetServices(r.Context(), timeRange)
	}
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": services,
	})
}

// handleGetTraceOperationsV2 returns all operations for the specified service.
// GET /api/v2/observability/traces/services/{service}/operations?start=xxx&end=xxx
func (h *obsV2Handlers) handleGetTraceOperationsV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}

	service := chi.URLParam(r, "service")
	if service == "" {
		h.writeError(w, http.StatusBadRequest, "service parameter is required")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	var operations []observabilitystorageext.Operation
	var err error
	if scoped, ok := h.traceReader.(appScopedTraceReader); ok && appID != "" {
		operations, err = scoped.GetOperationsForApp(r.Context(), service, timeRange, appID)
	} else {
		operations, err = h.traceReader.GetOperations(r.Context(), service, timeRange)
	}
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": operations,
	})
}

// handleGetDependenciesV2 returns service dependency links for the Service Map.
// GET /api/v2/observability/dependencies?endTs=xxx&lookback=xxx
func (h *obsV2Handlers) handleGetDependenciesV2(w http.ResponseWriter, r *http.Request) {
	if h.traceReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Trace reader not available")
		return
	}

	endTsStr := r.URL.Query().Get("endTs")
	lookbackStr := r.URL.Query().Get("lookback")

	endTsMs, err := strconv.ParseInt(endTsStr, 10, 64)
	if err != nil || endTsMs <= 0 {
		endTsMs = time.Now().UnixMilli()
	}

	lookbackMs, err := strconv.ParseInt(lookbackStr, 10, 64)
	if err != nil || lookbackMs <= 0 {
		lookbackMs = 24 * 60 * 60 * 1000 // 24 hours
	}

	endTs := time.UnixMilli(endTsMs)
	startTs := endTs.Add(-time.Duration(lookbackMs) * time.Millisecond)

	timeRange := observabilitystorageext.TimeRange{Start: startTs, End: endTs}
	deps, err := h.traceReader.GetDependencies(r.Context(), timeRange)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": deps,
	})
}

// ============================================================================
// Metric Handlers (V2 — structured)
// ============================================================================

// handleMetricQueryV2 executes an instant metric query.
// GET /api/v2/observability/metrics/query?metric=xxx&service=xxx&time=xxx&labels=key:value,key:value
func (h *obsV2Handlers) handleMetricQueryV2(w http.ResponseWriter, r *http.Request) {
	if h.metricReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Metric reader not available")
		return
	}

	query := parseMetricQuery(r)
	h.applyMetricScope(r.Context(), &query.AppID, &query.ServiceName, query.MetricName, parseTimeRange(r))
	result, err := h.metricReader.Query(r.Context(), query)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, result)
}

// handleMetricQueryRangeV2 executes a range metric query.
// GET /api/v2/observability/metrics/query_range?metric=xxx&service=xxx&start=xxx&end=xxx&step=xxx&labels=key:value
func (h *obsV2Handlers) handleMetricQueryRangeV2(w http.ResponseWriter, r *http.Request) {
	if h.metricReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Metric reader not available")
		return
	}

	query := parseMetricRangeQuery(r)
	h.applyMetricScope(r.Context(), &query.AppID, &query.ServiceName, query.MetricName, query.TimeRange)

	// Warn if the user-specified step would produce an excessive number of
	// buckets — the MetricReader will clamp safely, but early detection
	// in access logs helps identify problematic callers.
	if query.Step > 0 && !query.TimeRange.Start.IsZero() && !query.TimeRange.End.IsZero() {
		duration := query.TimeRange.End.Sub(query.TimeRange.Start)
		buckets := int64(duration) / int64(query.Step)
		if buckets > 10000 {
			h.logger.Warn("metric range query step would produce excessive buckets, will be clamped by reader",
				zap.Duration("step", query.Step),
				zap.Duration("duration", duration),
				zap.Int64("estimated_buckets", buckets),
			)
		}
	}

	result, err := h.metricReader.QueryRange(r.Context(), query)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, result)
}

// handleMetricNamesV2 returns metric names available in the time range.
// When app_id is supplied and the reader supports the optional app-scoped
// capability, the list is narrowed to that application's own metrics so the
// Metrics page FROM picker does not show the same global names for every app.
// GET /api/v2/observability/metrics/names?start=xxx&end=xxx&app_id=xxx
func (h *obsV2Handlers) handleMetricNamesV2(w http.ResponseWriter, r *http.Request) {
	if h.metricReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Metric reader not available")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	scoped, appScoped := h.metricReader.(appScopedMetricNamesReader)
	var names []string
	var err error
	if appScoped && appID != "" {
		names, err = scoped.ListMetricNamesForApp(r.Context(), timeRange, appID)
	} else {
		names, err = h.metricReader.ListMetricNames(r.Context(), timeRange)
	}
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": names,
	})
}

// handleMetricLabelsV2 returns label names. With app_id present and a reader
// that supports scoping, the GROUP BY candidates belong to that application.
// GET /api/v2/observability/metrics/labels?start=xxx&end=xxx&app_id=xxx
func (h *obsV2Handlers) handleMetricLabelsV2(w http.ResponseWriter, r *http.Request) {
	if h.metricReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Metric reader not available")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	scoped, appScoped := h.metricReader.(appScopedMetricLabelsReader)
	var names []string
	var err error
	if appScoped && appID != "" {
		names, err = scoped.ListLabelNamesForApp(r.Context(), timeRange, appID)
	} else {
		names, err = h.metricReader.ListLabelNames(r.Context(), timeRange, "")
	}
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": names,
	})
}

// handleMetricLabelValuesV2 returns all values for the specified label name.
// GET /api/v2/observability/metrics/labels/{labelName}/values?start=xxx&end=xxx&app_id=xxx
func (h *obsV2Handlers) handleMetricLabelValuesV2(w http.ResponseWriter, r *http.Request) {
	if h.metricReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Metric reader not available")
		return
	}

	labelName := chi.URLParam(r, "labelName")
	if labelName == "" {
		h.writeError(w, http.StatusBadRequest, "labelName parameter is required")
		return
	}

	timeRange := parseTimeRange(r)
	appID := strings.TrimSpace(r.URL.Query().Get("app_id"))
	scoped, appScoped := h.metricReader.(appScopedMetricLabelsReader)
	var values []string
	var err error
	if appScoped && appID != "" {
		values, err = scoped.ListLabelValuesForApp(r.Context(), labelName, timeRange, appID)
	} else {
		values, err = h.metricReader.ListLabelValues(r.Context(), labelName, timeRange)
	}
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": values,
	})
}

// ============================================================================
// Log Handlers (V2 — new, only available with storage extension)
// ============================================================================

// handleSearchLogs searches for logs matching query parameters.
// GET /api/v2/observability/logs?query=xxx&service=xxx&severity=ERROR,WARN&traceId=xxx&start=xxx&end=xxx&limit=50&offset=0
func (h *obsV2Handlers) handleSearchLogs(w http.ResponseWriter, r *http.Request) {
	if h.logReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Log reader not available")
		return
	}

	query, err := parseLogQuery(r)
	if err != nil {
		h.writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	result, err := h.logReader.SearchLogs(r.Context(), query)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, result)
}

// handleGetLogContext retrieves surrounding log lines for context.
// GET /api/v2/observability/logs/{logID}/context?lines=10
func (h *obsV2Handlers) handleGetLogContext(w http.ResponseWriter, r *http.Request) {
	if h.logReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Log reader not available")
		return
	}

	logID := chi.URLParam(r, "logID")
	if logID == "" {
		h.writeError(w, http.StatusBadRequest, "logID parameter is required")
		return
	}

	lines := 10 // default
	if v := r.URL.Query().Get("lines"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			lines = n
		}
	}

	ctx, err := h.logReader.GetLogContext(r.Context(), logID, lines)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, ctx)
}

// handleListLogFields returns available log fields for filtering.
// GET /api/v2/observability/logs/fields?start=xxx&end=xxx
func (h *obsV2Handlers) handleListLogFields(w http.ResponseWriter, r *http.Request) {
	if h.logReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Log reader not available")
		return
	}

	timeRange := parseTimeRange(r)
	fields, err := h.logReader.ListLogFields(r.Context(), timeRange)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, map[string]any{
		"data": fields,
	})
}

// handleGetLogStats returns log statistics (counts, severity distribution, etc.).
// GET /api/v2/observability/logs/stats?service=xxx&start=xxx&end=xxx&groupBy=severity&app_id=xxx
func (h *obsV2Handlers) handleGetLogStats(w http.ResponseWriter, r *http.Request) {
	if h.logReader == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Log reader not available")
		return
	}

	query := observabilitystorageext.LogStatsQuery{
		AppID:       r.URL.Query().Get("app_id"),
		ServiceName: r.URL.Query().Get("service"),
		TimeRange:   parseTimeRange(r),
		GroupBy:     r.URL.Query().Get("groupBy"),
	}

	stats, err := h.logReader.GetLogStats(r.Context(), query)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, stats)
}

// ============================================================================
// Storage Admin Handlers
// ============================================================================

// handleStorageStatus returns the current storage health and statistics.
// GET /api/v2/observability/admin/status
func (h *obsV2Handlers) handleStorageStatus(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage admin not available")
		return
	}

	status, err := h.admin.GetStatus(r.Context())
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, status)
}

// handleStorageRetention returns current retention policies.
// GET /api/v2/observability/admin/retention
func (h *obsV2Handlers) handleStorageRetention(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage admin not available")
		return
	}

	retention, err := h.admin.GetRetention(r.Context())
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, retention)
}

// handleSetStorageRetention updates the retention policy for a signal type.
// PUT /api/v2/observability/admin/retention/{signal}
func (h *obsV2Handlers) handleSetStorageRetention(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage admin not available")
		return
	}

	signalStr := chi.URLParam(r, "signal")
	signal := observabilitystorageext.SignalType(signalStr)
	switch signal {
	case observabilitystorageext.SignalTrace, observabilitystorageext.SignalMetric, observabilitystorageext.SignalLog:
	default:
		h.writeError(w, http.StatusBadRequest, "signal must be 'trace', 'metric', or 'log'")
		return
	}

	var req struct {
		Duration string `json:"duration"`
	}
	if err := decodeJSONBody(r, &req); err != nil {
		h.writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	duration, err := time.ParseDuration(req.Duration)
	if err != nil {
		h.writeError(w, http.StatusBadRequest, "invalid duration format: "+err.Error())
		return
	}

	policy := observabilitystorageext.RetentionPolicy{Duration: observabilitystorageext.RetentionDuration(duration)}
	if err := h.admin.SetRetention(r.Context(), signal, policy); err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, successResponse("retention policy updated"))
}

// handleStoragePurge triggers a data purge for the specified signal type.
// POST /api/v2/observability/admin/purge/{signal}?before=xxx
func (h *obsV2Handlers) handleStoragePurge(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage admin not available")
		return
	}

	signalStr := chi.URLParam(r, "signal")
	signal := observabilitystorageext.SignalType(signalStr)
	switch signal {
	case observabilitystorageext.SignalTrace, observabilitystorageext.SignalMetric, observabilitystorageext.SignalLog:
	default:
		h.writeError(w, http.StatusBadRequest, "signal must be 'trace', 'metric', or 'log'")
		return
	}

	beforeStr := r.URL.Query().Get("before")
	var before time.Time
	if beforeStr != "" {
		t, err := time.Parse(time.RFC3339, beforeStr)
		if err != nil {
			h.writeError(w, http.StatusBadRequest, "invalid 'before' time format (use RFC3339)")
			return
		}
		before = t
	} else {
		h.writeError(w, http.StatusBadRequest, "'before' query parameter is required (RFC3339 format)")
		return
	}

	result, err := h.admin.Purge(r.Context(), signal, before)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, result)
}

// handleStorageDiskUsage returns storage space usage information.
// GET /api/v2/observability/admin/disk-usage
func (h *obsV2Handlers) handleStorageDiskUsage(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage admin not available")
		return
	}

	usage, err := h.admin.GetDiskUsage(r.Context())
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, usage)
}

// handleStorageDailyUsage returns per-day storage usage from index-level stats.
// GET /api/v2/observability/admin/disk-usage/daily?start=xxx&end=xxx&appId=xxx
func (h *obsV2Handlers) handleStorageDailyUsage(w http.ResponseWriter, r *http.Request) {
	if h.storage == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage extension not available")
		return
	}

	q := r.URL.Query()

	// Parse date range — defaults to last 7 days
	tr := parseTimeRange(r)
	if tr.Start.IsZero() {
		tr.Start = time.Now().Add(-7 * 24 * time.Hour)
	}
	if tr.End.IsZero() {
		tr.End = time.Now()
	}

	req := observabilitystorageext.DailyStorageRequest{
		StartDate: tr.Start,
		EndDate:   tr.End,
		AppID:     q.Get("appId"),
	}

	resp, err := h.storage.GetDailyStorage(r.Context(), req)
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	h.writeJSON(w, http.StatusOK, resp)
}

// handleStorageHealth returns the health status of the storage backend.
// GET /api/v2/observability/admin/health
func (h *obsV2Handlers) handleStorageHealth(w http.ResponseWriter, r *http.Request) {
	if h.storage == nil {
		h.writeError(w, http.StatusServiceUnavailable, "Storage extension not available")
		return
	}

	health, err := h.storage.HealthCheck(r.Context())
	if err != nil {
		h.writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	status := http.StatusOK
	if !health.Healthy {
		status = http.StatusServiceUnavailable
	}
	h.writeJSON(w, status, health)
}

// ============================================================================
// Query Parameter Parsers
// ============================================================================

// parseTimeRange extracts start/end time from query parameters.
// Supports both Unix milliseconds and RFC3339 format.
func parseTimeRange(r *http.Request) observabilitystorageext.TimeRange {
	now := time.Now()
	tr := observabilitystorageext.TimeRange{
		Start: now.Add(-1 * time.Hour), // default: 1 hour ago
		End:   now,
	}

	if v := r.URL.Query().Get("start"); v != "" {
		tr.Start = parseTimeParam(v, tr.Start)
	}
	if v := r.URL.Query().Get("end"); v != "" {
		tr.End = parseTimeParam(v, tr.End)
	}

	return tr
}

// parseTimeParam parses a time parameter (Unix milliseconds or RFC3339).
func parseTimeParam(s string, fallback time.Time) time.Time {
	// Try Unix milliseconds first
	if ms, err := strconv.ParseInt(s, 10, 64); err == nil {
		return time.UnixMilli(ms)
	}
	// Try Unix seconds (float)
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		sec := int64(f)
		nsec := int64((f - float64(sec)) * 1e9)
		return time.Unix(sec, nsec)
	}
	// Try RFC3339 (full: "2026-07-01T12:00:00Z")
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	// Try datetime-local format (from <input type="datetime-local">): "2026-07-01T12:00"
	if t, err := time.Parse("2006-01-02T15:04", s); err == nil {
		return t
	}
	return fallback
}

// parseTraceQuery extracts trace search parameters from request.
func parseTraceQuery(r *http.Request) (observabilitystorageext.TraceQuery, error) {
	q := r.URL.Query()
	query := observabilitystorageext.TraceQuery{
		AppID:         q.Get("app_id"),
		TenantID:      TenantIDFromContext(r.Context()),
		ServiceName:   q.Get("service"),
		OperationName: q.Get("operation"),
		TimeRange:     parseTimeRange(r),
	}

	// Parse tags: the advanced Tags input sends a JSON object; the legacy
	// key:value / key=value form stays valid for shared links and other callers.
	if tagsStr := q.Get("tags"); tagsStr != "" {
		trimmed := strings.TrimSpace(tagsStr)
		if strings.HasPrefix(trimmed, "{") {
			tags, ok := parseTagsJSON(trimmed)
			if !ok {
				return observabilitystorageext.TraceQuery{}, fmt.Errorf("invalid tags JSON")
			}
			query.Tags = tags
		} else {
			query.Tags = parseTags(tagsStr)
		}
	}

	// Parse limit/offset with a shared guard: invalid values are rejected rather
	// than silently falling back to a default.
	limit, err := parseBoundedInt(q, "limit", 20, 1, maxQueryLimit)
	if err != nil {
		return observabilitystorageext.TraceQuery{}, err
	}
	query.Limit = limit

	offset, err := parseBoundedInt(q, "offset", 0, 0, 1_000_000)
	if err != nil {
		return observabilitystorageext.TraceQuery{}, err
	}
	query.Offset = offset

	// Parse duration filters (microseconds)
	if v := q.Get("minDuration"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			query.MinDuration = d
		} else if us, err := strconv.ParseInt(v, 10, 64); err == nil {
			query.MinDuration = time.Duration(us) * time.Microsecond
		}
	}
	if v := q.Get("maxDuration"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			query.MaxDuration = d
		} else if us, err := strconv.ParseInt(v, 10, 64); err == nil {
			query.MaxDuration = time.Duration(us) * time.Microsecond
		}
	}

	// TraceQL statement (q) takes priority over the form-style parameters: the
	// planner's conditions are applied last so they override the same fields.
	// Structural operators need an in-memory post-filter that this endpoint does
	// not run, so they are rejected explicitly instead of silently returning
	// unfiltered results.
	if rawQ := q.Get("q"); rawQ != "" {
		ast, err := traceql.Parse(rawQ)
		if err != nil {
			return observabilitystorageext.TraceQuery{}, fmt.Errorf("invalid TraceQL query: %w", err)
		}
		if ast != nil {
			if traceql.HasStructuralExpr(ast) {
				return observabilitystorageext.TraceQuery{}, fmt.Errorf("structural TraceQL operators are not supported by this endpoint")
			}
			plan := traceql.Plan(ast)
			if plan.TraceMinDuration > 0 || plan.TraceMaxDuration > 0 {
				return observabilitystorageext.TraceQuery{}, fmt.Errorf("trace-level duration conditions are not supported by this endpoint")
			}
			applyTraceQLPlan(&query, plan)
		}
	}

	return query, nil
}

// parseMetricQuery extracts instant metric query parameters.
func parseMetricQuery(r *http.Request) observabilitystorageext.MetricQuery {
	q := r.URL.Query()
	query := observabilitystorageext.MetricQuery{
		AppID:       q.Get("app_id"),
		TenantID:    TenantIDFromContext(r.Context()),
		MetricName:  q.Get("metric"),
		ServiceName: q.Get("service"),
	}

	// Parse time
	if v := q.Get("time"); v != "" {
		query.Time = parseTimeParam(v, time.Now())
	} else {
		query.Time = time.Now()
	}

	// Parse labels
	if v := q.Get("labels"); v != "" {
		query.Labels = parseTags(v)
	}

	return query
}

// parseMetricRangeQuery extracts range metric query parameters.
// GET /api/v2/observability/metrics/query_range?metric=xxx&service=xxx&start=xxx&end=xxx&step=xxx
//
//	&labels=key:value,key:value&labelMatch=key:/regex/&aggregation=avg
//	&groupBy=service_name,method&fill=null&seriesLimit=100&limit=10000
func parseMetricRangeQuery(r *http.Request) observabilitystorageext.MetricRangeQuery {
	q := r.URL.Query()
	query := observabilitystorageext.MetricRangeQuery{
		AppID:       q.Get("app_id"),
		MetricName:  q.Get("metric"),
		ServiceName: q.Get("service"),
		TimeRange:   parseTimeRange(r),
	}

	// Parse step
	if v := q.Get("step"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			query.Step = d
		} else if sec, err := strconv.ParseFloat(v, 64); err == nil {
			query.Step = time.Duration(sec * float64(time.Second))
		}
	}
	if query.Step == 0 {
		// Auto-calculate step based on time range
		duration := query.TimeRange.End.Sub(query.TimeRange.Start)
		query.Step = duration / 60 // ~60 data points
		if query.Step < time.Second {
			query.Step = time.Second
		}
	}

	// Parse labels (exact match)
	if v := q.Get("labels"); v != "" {
		query.Labels = parseTags(v)
	}

	// Parse labelNot (not-equal, same key:value format as labels).
	// Used by the Metrics page ad hoc filter variables.
	if v := q.Get("labelNot"); v != "" {
		query.LabelNot = parseTags(v)
	}

	// Parse labelMatch (regex match, format: key:/pattern/,key2:/pattern2/)
	if v := q.Get("labelMatch"); v != "" {
		query.LabelMatch = parseLabelMatch(v)
	}

	// Parse aggregation function
	if v := q.Get("aggregation"); v != "" {
		query.Aggregation = v
	}

	// Parse groupBy (comma-separated label keys)
	if v := q.Get("groupBy"); v != "" {
		query.GroupBy = strings.Split(v, ",")
	}

	// Parse fill strategy
	if v := q.Get("fill"); v != "" {
		query.Fill = v
	}

	// Parse limit
	if v := q.Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			query.Limit = n
		}
	}

	// Parse seriesLimit
	if v := q.Get("seriesLimit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			query.SeriesLimit = n
		}
	}

	return query
}

// parseLabelMatch parses regex label filters in format "key:/pattern/,key2:/pattern2/".
func parseLabelMatch(s string) map[string]string {
	result := make(map[string]string)
	for _, item := range strings.Split(s, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		idx := strings.Index(item, ":")
		if idx <= 0 {
			continue
		}
		key := item[:idx]
		pattern := item[idx+1:]
		// Strip surrounding / if present
		pattern = strings.TrimPrefix(strings.TrimSuffix(pattern, "/"), "/")
		if key != "" {
			result[key] = pattern
		}
	}
	return result
}

// parseLogQuery extracts log search parameters from request.
func parseLogQuery(r *http.Request) (observabilitystorageext.LogQuery, error) {
	q := r.URL.Query()
	query := observabilitystorageext.LogQuery{
		AppID:       q.Get("app_id"),
		TenantID:    TenantIDFromContext(r.Context()),
		Query:       q.Get("query"),
		ServiceName: q.Get("service"),
		TraceID:     q.Get("traceId"),
		SpanID:      q.Get("spanId"),
		TimeRange:   parseTimeRange(r),
	}

	// Parse severity (comma-separated)
	if v := q.Get("severity"); v != "" {
		query.Severity = strings.Split(v, ",")
	}

	// Parse attributes
	if v := q.Get("attributes"); v != "" {
		query.Attributes = parseTags(v)
	}

	// Parse limit/offset with a shared guard: invalid values are rejected rather
	// than silently falling back to a default.
	limit, err := parseBoundedInt(q, "limit", 50, 1, maxQueryLimit)
	if err != nil {
		return observabilitystorageext.LogQuery{}, err
	}
	query.Limit = limit

	offset, err := parseBoundedInt(q, "offset", 0, 0, 1_000_000)
	if err != nil {
		return observabilitystorageext.LogQuery{}, err
	}
	query.Offset = offset

	return query, nil
}

// parseTagsJSON parses the admin UI's advanced Tags input ({"key":"value"}).
// Scalar values are stringified so numeric/bool tag values behave like the
// key:value form; objects/arrays are rejected instead of becoming junk keys.
func parseTagsJSON(s string) (map[string]string, bool) {
	var obj map[string]any
	if err := json.Unmarshal([]byte(s), &obj); err != nil {
		return nil, false
	}
	tags := make(map[string]string, len(obj))
	for k, v := range obj {
		if k == "" {
			continue
		}
		switch x := v.(type) {
		case string:
			tags[k] = x
		case float64:
			tags[k] = strconv.FormatFloat(x, 'f', -1, 64)
		case bool:
			tags[k] = strconv.FormatBool(x)
		case nil:
			continue
		default:
			return nil, false
		}
	}
	return tags, true
}

// parseTags parses a tag string in format "key:value,key:value" or "key=value,key=value".
// A leading JSON object is accepted too, so the shared label/attribute parsers
// and the advanced Tags input use the same contract.
func parseTags(s string) map[string]string {
	trimmed := strings.TrimSpace(s)
	if strings.HasPrefix(trimmed, "{") {
		if tags, ok := parseTagsJSON(trimmed); ok {
			return tags
		}
	}
	tags := make(map[string]string)
	for _, pair := range strings.Split(s, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		// Try key:value first, then key=value
		var key, value string
		if idx := strings.Index(pair, ":"); idx > 0 {
			key = pair[:idx]
			value = pair[idx+1:]
		} else if idx := strings.Index(pair, "="); idx > 0 {
			key = pair[:idx]
			value = pair[idx+1:]
		} else {
			continue
		}
		if key != "" {
			tags[key] = value
		}
	}
	return tags
}

// decodeJSONBody decodes JSON request body into the given struct.
func decodeJSONBody(r *http.Request, v any) error {
	if r.Body == nil {
		return fmt.Errorf("request body is empty")
	}
	return json.NewDecoder(r.Body).Decode(v)
}
