// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"net/http"

	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// StorageAccess is the small surface the observability V2 admin endpoints need
// from the storage layer: daily per-index usage and backend health. Both the
// in-process storage extension and the query bridge client can implement it.
type StorageAccess interface {
	GetDailyStorage(ctx context.Context, req observabilitystorageext.DailyStorageRequest) (*observabilitystorageext.DailyStorageResponse, error)
	HealthCheck(ctx context.Context) (*observabilitystorageext.HealthStatus, error)
}

// observabilityReadersProvider is the capability exposed by any extension that
// can supply the four readers plus StorageAccess — either the in-process
// observability_storage extension or the query bridge client in controller.
type observabilityReadersProvider interface {
	GetTraceReader() observabilitystorageext.TraceReader
	GetMetricReader() observabilitystorageext.MetricReader
	GetLogReader() observabilitystorageext.LogReader
	GetStorageAdmin() observabilitystorageext.StorageAdmin
	GetStorageAccess() StorageAccess
}

// inProcessStorageAccess adapts the concrete extension (which exposes daily
// usage through its provider) to StorageAccess for all-in-one deployments.
type inProcessStorageAccess struct {
	storage *observabilitystorageext.ObservabilityStorage
}

func (a inProcessStorageAccess) GetDailyStorage(ctx context.Context, req observabilitystorageext.DailyStorageRequest) (*observabilitystorageext.DailyStorageResponse, error) {
	return a.storage.GetProvider().GetDailyStorage(ctx, req)
}
func (a inProcessStorageAccess) HealthCheck(ctx context.Context) (*observabilitystorageext.HealthStatus, error) {
	return a.storage.HealthCheck(ctx)
}

// obsV2Handlers holds dependencies for the unified-storage observability API
// (observability_handler_v2.go), decoupled from *Extension (P1 DI seam).
type obsV2Handlers struct {
	traceReader  observabilitystorageext.TraceReader
	metricReader observabilitystorageext.MetricReader
	logReader    observabilitystorageext.LogReader
	admin        observabilitystorageext.StorageAdmin
	storage      StorageAccess
	logger       *zap.Logger
	// 按指标缓存隔离 label（app_id / service_name）是否存在，见 metric_app_scope.go
	metricScope *metricScopeCache
}

func newObsV2Handlers(e *Extension) *obsV2Handlers {
	return &obsV2Handlers{
		traceReader:  e.storageTraceReader,
		metricReader: e.storageMetricReader,
		logReader:    e.storageLogReader,
		admin:        e.storageAdmin,
		storage:      e.storageAccess,
		logger:       e.logger,
		metricScope:  newMetricScopeCache(),
	}
}

func (h *obsV2Handlers) writeJSON(w http.ResponseWriter, status int, data any) {
	writeJSONResp(h.logger, w, status, data)
}

func (h *obsV2Handlers) writeError(w http.ResponseWriter, status int, message string) {
	writeErrorResp(h.logger, w, status, message)
}
