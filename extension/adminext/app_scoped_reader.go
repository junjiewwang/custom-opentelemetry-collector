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
