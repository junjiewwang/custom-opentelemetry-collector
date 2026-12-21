// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// appScopedTraceReader is an optional capability of the trace reader. The
// observability V2 candidate-value endpoints use it when app_id is supplied;
// readers without the capability (e.g. PostgreSQL) keep their global results.
// Keeping this as a capability instead of extending TraceReader means the
// Tempo compatibility layer and every existing call site stay untouched.
type appScopedTraceReader interface {
	GetServicesForApp(ctx context.Context, timeRange observabilitystorageext.TimeRange, appID string) ([]observabilitystorageext.Service, error)
	GetOperationsForApp(ctx context.Context, service string, timeRange observabilitystorageext.TimeRange, appID string) ([]observabilitystorageext.Operation, error)
	GetTagValuesForApp(ctx context.Context, tagKey string, timeRange observabilitystorageext.TimeRange, scope string, filterTags map[string]string, appID string) ([]string, error)
}

// appScopedMetricNamesReader is an optional capability of the metric reader.
// The V2 metric-names endpoint uses it when app_id is supplied so the Metrics
// page FROM candidate list is isolated per application. Readers without the
// capability keep their global ListMetricNames result; the MetricReader
// interface, query_range / query semantics and Tempo compatibility layer stay
// untouched.
type appScopedMetricNamesReader interface {
	ListMetricNamesForApp(ctx context.Context, timeRange observabilitystorageext.TimeRange, appID string) ([]string, error)
}

// appScopedMetricLabelsReader is the same optional-capability pattern for the
// GROUP BY label-name and label-value endpoints. With app_id present the
// readers that can scope by app return only that application's candidates;
// readers without the capability keep their global results. MetricReader and
// the Tempo compatibility layer stay untouched.
type appScopedMetricLabelsReader interface {
	ListLabelNamesForApp(ctx context.Context, timeRange observabilitystorageext.TimeRange, appID string) ([]string, error)
	ListLabelValuesForApp(ctx context.Context, label string, timeRange observabilitystorageext.TimeRange, appID string) ([]string, error)
}
