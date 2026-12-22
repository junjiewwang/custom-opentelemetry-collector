// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap/zaptest"
)

func storageTraceFixture(t *testing.T) (*tracetest.InMemoryExporter, context.Context, trace.SpanContext) {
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

func TestSearchEmitsStorageClientSpanAndPropagatesContext(t *testing.T) {
	exp, ctx, root := storageTraceFixture(t)
	var traceparent, gotPath string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		traceparent = r.Header.Get("traceparent")
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"took":1,"hits":{"total":{"value":0},"hits":[]}}`))
	}))
	defer ts.Close()

	c, err := NewClient(&Config{Addresses: []string{ts.URL}}, zaptest.NewLogger(t))
	require.NoError(t, err)
	resp, err := c.Search(ctx, "otel-traces-*", &SearchRequest{Size: 10})
	require.NoError(t, err)
	require.NotNil(t, resp)
	require.Equal(t, "/otel-traces-*/_search", gotPath)

	spans := exp.GetSpans()
	require.Len(t, spans, 1)
	sp := spans[0]
	require.Equal(t, "elasticsearch.search", sp.Name)
	require.Equal(t, trace.SpanKindClient, sp.SpanKind)
	require.Equal(t, root.SpanID(), sp.Parent.SpanID())
	attrs := map[string]string{}
	for _, a := range sp.Attributes {
		attrs[string(a.Key)] = a.Value.Emit()
	}
	require.Equal(t, "elasticsearch", attrs["db.system"])
	require.Equal(t, "search", attrs["db.operation"])
	require.Equal(t, "otel-traces-*", attrs["db.namespace"])
	require.Equal(t, "/otel-traces-*/_search", attrs["url.path"])
	require.Equal(t, "elasticsearch", attrs["peer.service"])
	require.Equal(t, "200", attrs["http.response_status_code"])
	require.Contains(t, traceparent, root.TraceID().String(), "W3C context must reach the storage HTTP boundary")
}

func TestMultiSearchEmitsStorageClientSpan(t *testing.T) {
	exp, ctx, root := storageTraceFixture(t)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"responses":[{"took":1,"hits":{"total":{"value":0},"hits":[]}}]}`))
	}))
	defer ts.Close()
	c, err := NewClient(&Config{Addresses: []string{ts.URL}}, zaptest.NewLogger(t))
	require.NoError(t, err)
	_, err = c.MultiSearch(ctx, []MultiSearchItem{{Index: "otel-traces-*", Body: &SearchRequest{Size: 1}}})
	require.NoError(t, err)

	spans := exp.GetSpans()
	require.Len(t, spans, 1)
	require.Equal(t, "elasticsearch.msearch", spans[0].Name)
	require.Equal(t, trace.SpanKindClient, spans[0].SpanKind)
	require.Equal(t, root.SpanID(), spans[0].Parent.SpanID())
	attrs := map[string]string{}
	for _, a := range spans[0].Attributes {
		attrs[string(a.Key)] = a.Value.Emit()
	}
	require.Equal(t, "elasticsearch", attrs["db.system"])
	require.Equal(t, "msearch", attrs["db.operation"])
	require.Equal(t, "/_msearch", attrs["url.path"])
}
