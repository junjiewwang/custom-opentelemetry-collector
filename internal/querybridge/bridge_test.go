// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package querybridge

import (
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/lifecycle"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/tenantctx"
)

// fakeReader implements a slice of the neutral reader surface used by the
// generated client; the rest is intentionally absent to exercise the allowlist.
type fakeReader struct {
	tenant        string
	impersonating bool
	account       uint32
	hasAccount    bool
	window        observabilitystorageext.TimeRange
	calls         int
}

func (f *fakeReader) ListMetricNames(ctx context.Context, r observabilitystorageext.TimeRange) ([]string, error) {
	// Stand in for the concrete provider's storage CLIENT span; with the
	// default no-op global provider this is harmless for other tests.
	_, span := otel.Tracer("fake-storage-provider").Start(ctx, "victoriametrics.query",
		trace.WithSpanKind(trace.SpanKindClient))
	defer span.End()
	f.calls++
	f.window = r
	f.tenant = tenantctx.TenantIDFromContext(ctx)
	f.impersonating = tenantctx.ImpersonatingFromContext(ctx)
	f.account, f.hasAccount = tenantctx.AccountIDFromContext(ctx)
	if r.End.IsZero() {
		return nil, errors.New("backend down")
	}
	return []string{"metric.a", "metric.b"}, nil
}

func (f *fakeReader) UsesDottedMetricNames() bool { return true }

// Lifecycle methods must never be reachable through the reflection layer.
func (f *fakeReader) Shutdown(context.Context) error { return nil }

type fakeRetentionStore struct {
	mu   sync.Mutex
	data map[string]map[lifecycle.SignalType]time.Duration
}

func (s *fakeRetentionStore) GetForApp(_ context.Context, appID string, signal lifecycle.SignalType) (*time.Duration, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.data[appID][signal]
	if !ok {
		return nil, nil
	}
	return &d, nil
}
func (s *fakeRetentionStore) SetForApp(_ context.Context, appID string, signal lifecycle.SignalType, d time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data[appID] == nil {
		s.data[appID] = map[lifecycle.SignalType]time.Duration{}
	}
	s.data[appID][signal] = d
	return nil
}
func (s *fakeRetentionStore) DeleteForApp(_ context.Context, appID string, signal lifecycle.SignalType) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data[appID], signal)
	return nil
}
func (s *fakeRetentionStore) ListAppOverrides(_ context.Context) ([]lifecycle.AppRetentionEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []lifecycle.AppRetentionEntry
	for id, m := range s.data {
		if len(m) == 0 {
			continue
		}
		out = append(out, lifecycle.AppRetentionEntry{AppID: id, Overrides: m})
	}
	return out, nil
}

func testServer(t *testing.T, key string) (*Server, *fakeReader, *httptest.Server) {
	t.Helper()
	reader := &fakeReader{}
	store := &fakeRetentionStore{data: map[string]map[lifecycle.SignalType]time.Duration{}}
	srv := newServerWithReaders(map[string]any{
		"metric": reader, "storage": reader, "retention": store,
	}, key, zap.NewNop())
	return srv, reader, httptest.NewServer(srv.Handler())
}

// testClient avoids NewClient's startup retry loop, which is meant for the
// cross-pod rollout case rather than unit tests.
func testClient(url, key string) *Client {
	return &Client{
		upstream: strings.TrimRight(url, "/"), key: key,
		hc: &http.Client{Timeout: 5 * time.Second}, caps: map[string]bool{},
		logger: zap.NewNop(),
	}
}

func TestBridgeRoundTripPropagatesTenantAndArgs(t *testing.T) {
	_, reader, ts := testServer(t, "")
	defer ts.Close()
	c := testClient(ts.URL, "")
	require.NoError(t, c.refreshCapabilities(context.Background()))

	start := time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC)
	end := start.Add(time.Hour)
	ctx := tenantctx.WithImpersonating(tenantctx.WithTenantID(context.Background(), "tenant-7"), true)
	names, err := c.ListMetricNames(ctx, observabilitystorageext.TimeRange{Start: start, End: end})
	require.NoError(t, err)
	require.Equal(t, []string{"metric.a", "metric.b"}, names)
	require.Equal(t, 1, reader.calls)
	require.Equal(t, "tenant-7", reader.tenant)
	require.True(t, reader.impersonating)
	require.Equal(t, start, reader.window.Start)
	require.Equal(t, end, reader.window.End)
}

func TestBridgeCarriesControllerResolvedAccount(t *testing.T) {
	_, reader, ts := testServer(t, "")
	defer ts.Close()
	c := testClient(ts.URL, "")
	c.SetAccountResolver(func(_ context.Context, tenant string) (uint32, error) {
		require.Equal(t, "tenant-9", tenant)
		return 42, nil
	})
	ctx := tenantctx.WithTenantID(context.Background(), "tenant-9")
	_, err := c.ListMetricNames(ctx, observabilitystorageext.TimeRange{End: time.Now()})
	require.NoError(t, err)
	require.True(t, reader.hasAccount)
	require.Equal(t, uint32(42), reader.account)
}

func TestBridgeRetentionStoreRoundTrip(t *testing.T) {
	_, _, ts := testServer(t, "")
	defer ts.Close()
	c := testClient(ts.URL, "")
	require.NoError(t, c.refreshCapabilities(context.Background()))
	require.True(t, c.cap("retention", "SetForApp"))
	require.True(t, c.cap("retention", "ListAppOverrides"))

	require.NoError(t, c.SetForApp(context.Background(), "app-a", lifecycle.SignalTrace, 24*time.Hour))
	got, err := c.GetForApp(context.Background(), "app-a", lifecycle.SignalTrace)
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, 24*time.Hour, *got)

	entries, err := c.ListAppOverrides(context.Background())
	require.NoError(t, err)
	require.Len(t, entries, 1)
	require.Equal(t, "app-a", entries[0].AppID)
	require.Equal(t, 24*time.Hour, entries[0].Overrides[lifecycle.SignalTrace])

	require.NoError(t, c.DeleteForApp(context.Background(), "app-a", lifecycle.SignalTrace))
	got, err = c.GetForApp(context.Background(), "app-a", lifecycle.SignalTrace)
	require.NoError(t, err)
	require.Nil(t, got)
}

func TestBridgeCapabilityHandshake(t *testing.T) {
	_, _, ts := testServer(t, "")
	defer ts.Close()
	c := testClient(ts.URL, "")
	require.NoError(t, c.refreshCapabilities(context.Background()))
	require.True(t, c.UsesDottedMetricNames())
	require.False(t, c.UsesAccountScoping())
	require.True(t, c.cap("metric", "ListMetricNames"))
	require.False(t, c.cap("metric", "Shutdown"))
}

func TestBridgeErrorsAndMethodGuards(t *testing.T) {
	_, _, ts := testServer(t, "")
	defer ts.Close()

	post := func(payload string) (int, string) {
		resp, err := http.Post(ts.URL+QueryPath, "application/json", strings.NewReader(payload))
		require.NoError(t, err)
		defer resp.Body.Close()
		var out response
		if resp.StatusCode == http.StatusMethodNotAllowed {
			return resp.StatusCode, ""
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return resp.StatusCode, out.Error
	}

	code, _ := post(`{"iface":"nope","method":"ListMetricNames"}`)
	require.Equal(t, http.StatusNotFound, code)
	code, _ = post(`{"iface":"metric","method":"Nope"}`)
	require.Equal(t, http.StatusNotImplemented, code)
	code, _ = post(`{"iface":"storage","method":"Shutdown","args":[]}`)
	require.Equal(t, http.StatusNotImplemented, code)
	code, _ = post(`{"iface":"metric","method":"ListMetricNames","args":[]}`)
	require.Equal(t, http.StatusBadRequest, code)
	code, _ = post(`{"iface":"metric","method":"ListMetricNames","args":["not-a-timerange"]}`)
	require.Equal(t, http.StatusBadRequest, code)
	code, msg := post(`{"iface":"metric","method":"ListMetricNames","args":[{"Start":"2026-12-21T00:00:00Z","End":"0001-01-01T00:00:00Z"}]}`)
	require.Equal(t, http.StatusInternalServerError, code)
	require.Contains(t, msg, "backend down")

	c := testClient(ts.URL, "")
	var out []string
	err := c.call(context.Background(), "metric", "ListMetricNames", &out, observabilitystorageext.TimeRange{})
	require.ErrorContains(t, err, "backend down")

	resp, err := http.Get(ts.URL + QueryPath)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusMethodNotAllowed, resp.StatusCode)
}

// TestClientCoversAppScopedInterfaces guards generator drift: adminext's
// optional app-scoped capabilities are discovered by runtime type assertions,
// so a missing method would silently fall back to global (cross-app) results.
func TestClientCoversAppScopedInterfaces(t *testing.T) {
	f, err := parser.ParseFile(token.NewFileSet(),
		filepath.Join("..", "..", "extension", "adminext", "app_scoped_reader.go"), nil, 0)
	require.NoError(t, err)
	client := reflect.TypeOf((*Client)(nil))
	checked := 0
	ast.Inspect(f, func(n ast.Node) bool {
		ts, ok := n.(*ast.TypeSpec)
		if !ok {
			return true
		}
		it, ok := ts.Type.(*ast.InterfaceType)
		if !ok {
			return true
		}
		for _, field := range it.Methods.List {
			if _, ok := field.Type.(*ast.FuncType); !ok {
				continue
			}
			name := field.Names[0].Name
			checked++
			_, ok := client.MethodByName(name)
			require.True(t, ok, "generated Client is missing app-scoped capability %s", name)
		}
		return true
	})
	require.Greater(t, checked, 0)
}

func TestBridgeAuthKeyExemptsHealth(t *testing.T) {
	_, _, ts := testServer(t, "secret")
	defer ts.Close()

	resp, err := http.Get(ts.URL + HealthPath)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	resp, err = http.Get(ts.URL + CapabilitiesPath)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusUnauthorized, resp.StatusCode)

	c := testClient(ts.URL, "")
	require.Error(t, c.refreshCapabilities(context.Background()))

	authorized := testClient(ts.URL, "secret")
	require.NoError(t, authorized.refreshCapabilities(context.Background()))
	require.True(t, authorized.UsesDottedMetricNames())
}

// traceFixture mirrors the production setup: core's newTracerProvider publishes
// the collector SDK's TracerProvider plus the W3C propagator from
// service.telemetry.traces.propagators before extensions start.
func traceFixture(t *testing.T) (*tracetest.InMemoryExporter, context.Context, trace.SpanContext) {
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
	ctx, root := tp.Tracer("ingress").Start(context.Background(), "ingress")
	return exp, ctx, root.SpanContext()
}

func TestBridgeStitchesClientAndServerSpans(t *testing.T) {
	exp, ctx, root := traceFixture(t)
	_, reader, ts := testServer(t, "")
	defer ts.Close()
	c := testClient(ts.URL, "")
	require.NoError(t, c.refreshCapabilities(ctx))
	_, err := c.ListMetricNames(ctx, observabilitystorageext.TimeRange{End: time.Now()})
	require.NoError(t, err)
	require.Equal(t, 1, reader.calls)

	spans := exp.GetSpans()
	require.GreaterOrEqual(t, len(spans), 3)
	for _, sp := range spans {
		require.Equal(t, root.TraceID(), sp.SpanContext.TraceID(), "span %s must stay in the caller's trace", sp.Name)
	}
	var client, server, capabilities *tracetest.SpanStub
	for i := range spans {
		sp := &spans[i]
		switch {
		case sp.Name == "POST "+QueryPath && sp.SpanKind == trace.SpanKindClient:
			client = sp
		case sp.Name == "POST "+QueryPath && sp.SpanKind == trace.SpanKindServer:
			server = sp
		case sp.Name == "GET "+CapabilitiesPath && sp.SpanKind == trace.SpanKindServer:
			capabilities = sp
		}
	}
	require.NotNil(t, client, "bridge RPC must emit a controller client span")
	require.NotNil(t, server, "otelhttp must emit a query-api server span")
	require.NotNil(t, capabilities, "capabilities handshake must emit a server span")
	require.Equal(t, root.SpanID(), client.Parent.SpanID(), "client span is a child of the extracted ingress span")
	require.Equal(t, client.SpanContext.SpanID(), server.Parent.SpanID(), "server span is a child of the client span")
	require.Equal(t, root.SpanID(), capabilities.Parent.SpanID(), "capabilities also carries the injected context")
}

func TestBridgeInjectionFollowsConfiguredPropagator(t *testing.T) {
	_, ctx, root := traceFixture(t)
	var got string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("traceparent")
		_, _ = w.Write([]byte(`{"result":[]}`))
	}))
	defer ts.Close()
	c := testClient(ts.URL, "")
	call := func() error {
		return c.call(ctx, "metric", "ListMetricNames", nil, observabilitystorageext.TimeRange{End: time.Now()})
	}

	// core's default empty propagator: contract stays unchanged, no header.
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator())
	require.NoError(t, call())
	require.Empty(t, got)

	// With tracecontext configured the outgoing request carries the same trace.
	otel.SetTextMapPropagator(propagation.TraceContext{})
	require.NoError(t, call())
	require.Contains(t, got, root.TraceID().String())
	require.Contains(t, got, "-01")
}

func bridgeSpanAttrs(sp tracetest.SpanStub) map[string]string {
	out := map[string]string{}
	for _, a := range sp.Attributes {
		out[string(a.Key)] = a.Value.Emit()
	}
	return out
}

func TestBridgeStorageRouteSpanAndChildStorageSpan(t *testing.T) {
	exp, ctx, root := traceFixture(t)
	srv, reader, ts := testServer(t, "secret")
	srv.routes = map[string]string{"metric": "victoriametrics", "trace": "elasticsearch"}
	defer ts.Close()
	c := testClient(ts.URL, "secret")
	require.NoError(t, c.refreshCapabilities(ctx))
	_, err := c.ListMetricNames(ctx, observabilitystorageext.TimeRange{End: time.Now()})
	require.NoError(t, err)
	require.Equal(t, 1, reader.calls)

	spans := exp.GetSpans()
	var route, server, storage, client *tracetest.SpanStub
	for i := range spans {
		sp := &spans[i]
		switch {
		case strings.HasPrefix(sp.Name, "storage route metric.ListMetricNames"):
			route = sp
		case sp.Name == "POST "+QueryPath && sp.SpanKind == trace.SpanKindServer:
			server = sp
		case sp.Name == "POST "+QueryPath && sp.SpanKind == trace.SpanKindClient:
			client = sp
		case sp.Name == "victoriametrics.query":
			storage = sp
		}
	}
	require.NotNil(t, client)
	require.NotNil(t, server)
	require.NotNil(t, route, "query-api must emit a storage route span")
	require.NotNil(t, storage, "storage reader must emit a CLIENT span under the route span")
	for _, sp := range []*tracetest.SpanStub{server, route, storage, client} {
		require.Equal(t, root.TraceID(), sp.SpanContext.TraceID(), "%s must stay in the caller's trace", sp.Name)
	}
	attrs := bridgeSpanAttrs(*route)
	require.Equal(t, "victoriametrics", attrs["storage.route.backend"])
	require.Equal(t, "ListMetricNames", attrs["storage.route.method"])
	require.Equal(t, "metric", attrs["storage.route.iface"])
	require.Equal(t, "victoriametrics", attrs["db.system"])
	require.Equal(t, "victoriametrics", attrs["peer.service"])
	require.Equal(t, trace.SpanKindInternal, route.SpanKind)
	require.Equal(t, server.SpanContext.SpanID(), route.Parent.SpanID(), "route span is a child of the query-api SERVER span")
	require.Equal(t, route.SpanContext.SpanID(), storage.Parent.SpanID(), "storage CLIENT span is a child of the route span")
	serverAttrs := bridgeSpanAttrs(*server)
	require.Equal(t, "victoriametrics", serverAttrs["storage.route.backend"], "SERVER span also carries routing for attribute search")
}

func TestBridgeRoutingEndpointReportsRealBackends(t *testing.T) {
	srv, _, ts := testServer(t, "secret")
	srv.routes = map[string]string{"trace": "elasticsearch", "metric": "victoriametrics"}
	defer ts.Close()

	resp, err := http.Get(ts.URL + RoutingPath)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusUnauthorized, resp.StatusCode)

	req, err := http.NewRequest(http.MethodGet, ts.URL+RoutingPath, nil)
	require.NoError(t, err)
	req.Header.Set(BridgeKeyHeader, "secret")
	resp, err = http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var routes map[string]string
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&routes))
	require.Equal(t, "elasticsearch", routes["trace"])
	require.Equal(t, "victoriametrics", routes["metric"])
}
