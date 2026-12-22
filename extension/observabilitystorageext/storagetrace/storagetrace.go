// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package storagetrace is the shared instrumentation seam for the concrete
// storage providers (Elasticsearch / VictoriaMetrics). The neutral query
// contract stays untouched: providers only start CLIENT spans with the ctx
// they already receive from query-api's bridge handler, so a storage query
// span automatically becomes a child of that trace's route span.
package storagetrace

import (
	"context"
	"net/http"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
)

const tracerName = "go.opentelemetry.io/collector/custom/extension/observabilitystorageext/storagetrace"

// Attrs describes one storage query. System is the OTel db.system value and
// also the peer.service, so the route is visible in the span attribute table.
type Attrs struct {
	System    string
	Operation string
	Path      string
	Method    string
	BodySize  int
	Extra     []attribute.KeyValue
}

// Start opens a CLIENT span under the caller's trace and returns the derived
// context for the storage HTTP request.
func Start(ctx context.Context, name string, a Attrs) (context.Context, trace.Span) {
	attrs := []attribute.KeyValue{
		attribute.String("db.system", a.System),
		attribute.String("db.operation", a.Operation),
		attribute.String("url.path", a.Path),
		attribute.String("http.request.method", a.Method),
		attribute.String("peer.service", a.System),
		attribute.Int("http.request_body_size", a.BodySize),
	}
	attrs = append(attrs, a.Extra...)
	return otel.Tracer(tracerName).Start(ctx, name,
		trace.WithSpanKind(trace.SpanKindClient), trace.WithAttributes(attrs...))
}

// Finish records the HTTP result and any error on the storage span.
func Finish(span trace.Span, statusCode int, err error, extra ...attribute.KeyValue) {
	if len(extra) > 0 {
		span.SetAttributes(extra...)
	}
	if statusCode > 0 {
		span.SetAttributes(attribute.Int("http.response_status_code", statusCode))
	}
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
	} else if statusCode >= 400 {
		span.SetStatus(codes.Error, http.StatusText(statusCode))
	}
}

// Inject continues the configured propagator's fields to the storage HTTP
// boundary; it is a no-op when no propagator or span context is present.
func Inject(ctx context.Context, header http.Header) {
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(header))
}
