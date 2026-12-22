// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package victoriametrics

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

func vmTraceFixture(t *testing.T) (*tracetest.InMemoryExporter, context.Context, trace.SpanContext) {
	t.Helper()
	oldTP, oldProp := otel.GetTracerProvider(), otel.GetTextMapPropagator()
	exp := tracetest.NewInMemoryExporter()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exp))
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.TraceContext{})
	t.Cleanup(func() {
		otel.SetTracerProvider(oldTP)
		otel.SetTextMapPropagator(oldProp)
		_ = tp.Shutdown(context.Background())
	})
	ctx, root := tp.Tracer("test").Start(context.Background(), "root")
	return exp, ctx, root.SpanContext()
}

func TestPromGetEmitsStorageClientSpanAndPropagatesContext(t *testing.T) {
	exp, ctx, root := vmTraceFixture(t)
	var traceparent, gotPath string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		traceparent = r.Header.Get("traceparent")
		gotPath = r.URL.Path
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer ts.Close()

	cfg := &Config{Endpoint: ts.URL}
	cfg.ApplyDefaults()
	c := newHTTPVMClient(cfg)
	require.NotNil(t, c)
	_, err := c.QueryInstant(ctx, "up", time.Now())
	require.NoError(t, err)
	require.Equal(t, "/api/v1/query", gotPath)

	spans := exp.GetSpans()
	require.Len(t, spans, 1)
	sp := spans[0]
	require.Equal(t, "victoriametrics.query", sp.Name)
	require.Equal(t, trace.SpanKindClient, sp.SpanKind)
	require.Equal(t, root.SpanID(), sp.Parent.SpanID())
	attrs := map[string]string{}
	for _, a := range sp.Attributes {
		attrs[string(a.Key)] = a.Value.Emit()
	}
	require.Equal(t, "victoriametrics", attrs["db.system"])
	require.Equal(t, "/api/v1/query", attrs["db.operation"])
	require.Equal(t, "victoriametrics", attrs["peer.service"])
	require.Contains(t, attrs["url.path"], "/api/v1/query")
	require.Equal(t, "200", attrs["http.response_status_code"])
	require.Contains(t, traceparent, root.TraceID().String(), "W3C context must reach the storage HTTP boundary")
}
