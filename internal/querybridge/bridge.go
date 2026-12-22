// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package querybridge is the neutral, storage-agnostic query contract between
// controller (business query logic) and query-api (generic storage read layer).
// The client implements the same reader/capability interfaces as the in-process
// observabilitystorageext extension, so adminext handlers stay unchanged; the
// server reflects those methods onto the real storage provider.
//
//go:generate go run ./cmd/genbridge
package querybridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/tenantctx"
)

const tracerName = "go.opentelemetry.io/collector/custom/internal/querybridge"

const (
	QueryPath        = "/internal/v1/query"
	CapabilitiesPath = "/internal/v1/capabilities"
	RoutingPath      = "/internal/v1/routing"
	HealthPath       = "/healthz"
	TenantHeader     = "X-Tenant-Id"
	ImpersonateHdr   = "X-Tenant-Impersonating"
	AccountHdr       = "X-Tenant-Account-Id"
	BridgeKeyHeader  = "X-Query-Bridge-Key"
)

type request struct {
	Iface  string            `json:"iface"`
	Method string            `json:"method"`
	Args   []json.RawMessage `json:"args,omitempty"`
}

type response struct {
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// Client implements the storage reader interfaces by calling query-api.
type Client struct {
	upstream string
	key      string
	hc       *http.Client
	logger   *zap.Logger
	account  tenantctx.AccountResolver
	mu       sync.RWMutex
	caps     map[string]bool
}

func NewClient(upstream, key string, logger *zap.Logger) (*Client, error) {
	c := &Client{
		upstream: strings.TrimRight(upstream, "/"), key: key, logger: logger,
		hc: &http.Client{Timeout: 60 * time.Second}, caps: map[string]bool{},
	}
	// query-api is a separate pod: allow its rollout to finish before failing
	// controller startup instead of crash-looping on the first handshake.
	var err error
	for attempt := 0; attempt < 30; attempt++ {
		if err = c.refreshCapabilities(context.Background()); err == nil {
			return c, nil
		}
		time.Sleep(2 * time.Second)
	}
	return nil, fmt.Errorf("query-api capabilities unavailable at %s: %w", c.upstream, err)
}

// propagateTraceContext injects the configured propagator's fields into an
// outgoing bridge request. service.telemetry.traces.propagators decides the
// format (W3C tracecontext / b3); an unset propagator stays a no-op, so the
// neutral query contract itself is unchanged.
func propagateTraceContext(ctx context.Context, header http.Header) {
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(header))
}

// SetAccountResolver installs controller's tenant→VM account mapping. The
// resolved account travels as an opaque header so query-api stays generic.
func (c *Client) SetAccountResolver(resolve tenantctx.AccountResolver) { c.account = resolve }

func (c *Client) refreshCapabilities(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.upstream+CapabilitiesPath, nil)
	if err != nil {
		return err
	}
	if c.key != "" {
		req.Header.Set(BridgeKeyHeader, c.key)
	}
	propagateTraceContext(ctx, req.Header)
	resp, err := c.hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	var caps map[string]bool
	if err := json.NewDecoder(resp.Body).Decode(&caps); err != nil {
		return err
	}
	c.mu.Lock()
	c.caps = caps
	c.mu.Unlock()
	return nil
}

// cap answers the synchronous capability probes (UsesDottedMetricNames,
// UsesAccountScoping) from the handshake instead of a network round trip.
func (c *Client) cap(iface, method string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.caps[iface+"."+method]
}

func (c *Client) call(ctx context.Context, iface, method string, out any, args ...any) error {
	// A bridge RPC is one client span in the caller's trace; propagateTraceContext
	// below then turns it into the server span's parent on the query-api side.
	ctx, span := otel.Tracer(tracerName).Start(ctx, "POST "+QueryPath,
		trace.WithSpanKind(trace.SpanKindClient),
		trace.WithAttributes(
			attribute.String("query.bridge.iface", iface),
			attribute.String("query.bridge.method", method),
			attribute.String("server.address", c.upstream),
		))
	defer span.End()
	payload := request{Iface: iface, Method: method}
	for _, a := range args {
		raw, err := json.Marshal(a)
		if err != nil {
			return fmt.Errorf("query bridge args marshal: %w", err)
		}
		payload.Args = append(payload.Args, raw)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.upstream+QueryPath, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.key != "" {
		req.Header.Set(BridgeKeyHeader, c.key)
	}
	// Tenant scoping must survive the process boundary: adminext's tenant auth
	// middleware writes tenant ID / impersonation into the context, and the
	// storage providers read it from there.
	if tenant := tenantctx.TenantIDFromContext(ctx); tenant != "" {
		req.Header.Set(TenantHeader, tenant)
		if c.account != nil {
			accountID, err := c.account(ctx, tenant)
			if err != nil {
				return fmt.Errorf("query-api %s.%s: resolve tenant account: %w", iface, method, err)
			}
			req.Header.Set(AccountHdr, strconv.FormatUint(uint64(accountID), 10))
		}
	}
	if tenantctx.ImpersonatingFromContext(ctx) {
		req.Header.Set(ImpersonateHdr, "true")
	}
	propagateTraceContext(ctx, req.Header)
	resp, err := c.hc.Do(req)
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
		return fmt.Errorf("query-api %s.%s: %w", iface, method, err)
	}
	defer resp.Body.Close()
	span.SetAttributes(attribute.Int("http.response.status_code", resp.StatusCode))
	if resp.StatusCode >= 400 {
		span.SetStatus(codes.Error, http.StatusText(resp.StatusCode))
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	var outResp response
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &outResp); err != nil {
			return fmt.Errorf("query-api %s.%s: malformed response: %w", iface, method, err)
		}
	}
	if resp.StatusCode >= 400 || outResp.Error != "" {
		msg := outResp.Error
		if msg == "" {
			msg = strings.TrimSpace(string(raw))
		}
		span.SetStatus(codes.Error, msg)
		return fmt.Errorf("query-api %s.%s (status %d): %s", iface, method, resp.StatusCode, msg)
	}
	if out != nil && len(outResp.Result) > 0 && string(outResp.Result) != "null" {
		if err := json.Unmarshal(outResp.Result, out); err != nil {
			return fmt.Errorf("query-api %s.%s: decode result: %w", iface, method, err)
		}
	}
	return nil
}

// Server exposes the storage-backed readers through the neutral contract.
type Server struct {
	readers map[string]any
	allowed map[string]bool
	routes  map[string]string
	key     string
	logger  *zap.Logger
}

func NewServer(storage *observabilitystorageext.ObservabilityStorage, key string, logger *zap.Logger) *Server {
	s := newServerWithReaders(map[string]any{
		"trace":    storage.GetTraceReader(),
		"metric":   storage.GetMetricReader(),
		"log":      storage.GetLogReader(),
		"admin":    storage.GetStorageAdmin(),
		"provider": storage.GetProvider(),
		"storage":  storage,
		// lifecycle.RetentionStore is mutable in remote mode: controller pushes
		// per-app overrides here so the purger honors them without sharing a
		// controlplane extension (business logic stays out of query-api).
		"retention": storage.GetRetentionStore(),
	}, key, logger)
	s.routes = storage.StorageRoutes()
	return s
}

// newServerWithReaders is the DI seam used by tests; production readers always
// come from the concrete storage extension owned by query-api.
func newServerWithReaders(readers map[string]any, key string, logger *zap.Logger) *Server {
	// Only the neutral reader/capability surface implemented by Client may be
	// invoked reflectively. Lifecycle/admin methods of the concrete storage
	// extension (Start, Shutdown, Setters) must never be reachable over RPC.
	allowed := map[string]bool{}
	t := reflect.TypeOf((*Client)(nil))
	for i := 0; i < t.NumMethod(); i++ {
		allowed[t.Method(i).Name] = true
	}
	return &Server{readers: readers, allowed: allowed, key: key, logger: logger}
}

// dbSystemForBackend maps the storage provider's backend name onto the OTel
// db.system attribute. Hybrid routing already uses the provider names
// (elasticsearch / postgresql / victoriametrics), and "unresolved" is kept
// literal so a missing routing decision is visible rather than relabelled.
func dbSystemForBackend(backend string) string { return backend }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(HealthPath, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc(CapabilitiesPath, s.handleCapabilities)
	mux.HandleFunc(RoutingPath, s.handleRouting)
	mux.HandleFunc(QueryPath, s.handleQuery)
	var handler http.Handler = mux
	if s.key != "" {
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != HealthPath && r.Header.Get(BridgeKeyHeader) != s.key {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			mux.ServeHTTP(w, r)
		})
	}
	// Extract W3C/B3 context into a query-api server span. The propagator and
	// TracerProvider are the collector SDK's globals (see queryapiext.Start), so
	// a controller client span becomes this span's parent instead of a new root.
	return otelhttp.NewHandler(handler, tracerName,
		otelhttp.WithSpanNameFormatter(func(_ string, r *http.Request) string {
			return r.Method + " " + r.URL.Path
		}))
}

func (s *Server) handleCapabilities(w http.ResponseWriter, r *http.Request) {
	caps := map[string]bool{}
	for iface, obj := range s.readers {
		v := reflect.ValueOf(obj)
		if !v.IsValid() {
			continue
		}
		t := v.Type()
		for i := 0; i < t.NumMethod(); i++ {
			name := t.Method(i).Name
			if !s.allowed[name] {
				continue
			}
			m := v.MethodByName(name)
			mt := m.Type()
			key := iface + "." + name
			caps[key] = true
			// Synchronous bool capability probes are materialized here so the
			// controller can answer them without a per-call RPC.
			if mt.NumIn() == 0 && mt.NumOut() == 1 && mt.Out(0).Kind() == reflect.Bool {
				caps[key] = m.Call(nil)[0].Bool()
			}
		}
	}
	writeJSON(w, http.StatusOK, caps, s.logger)
}

// handleRouting exposes the real storage routing of the neutral contract.
// Read-only and covered by the same bridge key as the query endpoint.
func (s *Server) handleRouting(w http.ResponseWriter, _ *http.Request) {
	routes := s.routes
	if routes == nil {
		routes = map[string]string{}
	}
	writeJSON(w, http.StatusOK, routes, s.logger)
}

func (s *Server) handleQuery(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req request
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, response{Error: "bad request: " + err.Error()}, s.logger)
		return
	}
	// Storage routing is resolved from the real hybrid provider (see
	// observabilitystorageext.StorageRoutes), not guessed from the iface name.
	// The route span sits between the query-api HTTP SERVER span and the
	// storage CLIENT span, so the waterfall shows exactly where the query went.
	backend := s.routes[req.Iface]
	if backend == "" {
		backend = "unresolved"
	}
	ctx, routeSpan := otel.Tracer(tracerName).Start(r.Context(),
		"storage route "+req.Iface+"."+req.Method+" → "+backend,
		trace.WithSpanKind(trace.SpanKindInternal),
		trace.WithAttributes(
			attribute.String("storage.route.iface", req.Iface),
			attribute.String("storage.route.method", req.Method),
			attribute.String("storage.route.backend", backend),
			attribute.String("db.system", dbSystemForBackend(backend)),
			attribute.String("db.operation", req.Method),
			attribute.String("peer.service", backend),
		))
	defer routeSpan.End()
	fail := func(msg string) {
		routeSpan.RecordError(errors.New(msg))
		routeSpan.SetStatus(codes.Error, msg)
	}
	if serverSpan := trace.SpanFromContext(r.Context()); serverSpan.IsRecording() {
		serverSpan.SetAttributes(
			attribute.String("storage.route.backend", backend),
			attribute.String("storage.route.method", req.Method),
			attribute.String("db.system", dbSystemForBackend(backend)),
		)
	}
	obj, ok := s.readers[req.Iface]
	if !ok {
		fail("unknown interface " + req.Iface)
		writeJSON(w, http.StatusNotFound, response{Error: "unknown interface " + req.Iface}, s.logger)
		return
	}
	v := reflect.ValueOf(obj)
	if !s.allowed[req.Method] {
		fail("method outside query contract: " + req.Method)
		writeJSON(w, http.StatusNotImplemented, response{Error: "method outside query contract: " + req.Method}, s.logger)
		return
	}
	m := v.MethodByName(req.Method)
	if !m.IsValid() {
		fail("unsupported method " + req.Iface + "." + req.Method)
		writeJSON(w, http.StatusNotImplemented, response{Error: "unsupported method " + req.Iface + "." + req.Method}, s.logger)
		return
	}
	if tenant := r.Header.Get(TenantHeader); tenant != "" {
		ctx = tenantctx.WithTenantID(ctx, tenant)
	}
	if account := r.Header.Get(AccountHdr); account != "" {
		if id, err := strconv.ParseUint(account, 10, 32); err == nil {
			ctx = tenantctx.WithAccountID(ctx, uint32(id))
		}
	}
	if r.Header.Get(ImpersonateHdr) == "true" {
		ctx = tenantctx.WithImpersonating(ctx, true)
	}
	mt := m.Type()
	var args []reflect.Value
	start := 0
	ctxType := reflect.TypeOf((*context.Context)(nil)).Elem()
	if mt.NumIn() > 0 && mt.In(0) == ctxType {
		args = append(args, reflect.ValueOf(ctx))
		start = 1
	}
	if mt.NumIn()-start != len(req.Args) {
		msg := fmt.Sprintf("arg count mismatch: want %d got %d", mt.NumIn()-start, len(req.Args))
		fail(msg)
		writeJSON(w, http.StatusBadRequest, response{Error: msg}, s.logger)
		return
	}
	for i := start; i < mt.NumIn(); i++ {
		p := reflect.New(mt.In(i))
		if err := json.Unmarshal(req.Args[i-start], p.Interface()); err != nil {
			msg := fmt.Sprintf("arg %d: %v", i-start, err)
			fail(msg)
			writeJSON(w, http.StatusBadRequest, response{Error: msg}, s.logger)
			return
		}
		args = append(args, p.Elem())
	}
	results := m.Call(args)
	if len(results) > 0 {
		last := results[len(results)-1]
		if last.Type() == reflect.TypeOf((*error)(nil)).Elem() && !last.IsNil() {
			msg := last.Interface().(error).Error()
			fail(msg)
			writeJSON(w, http.StatusInternalServerError, response{Error: msg}, s.logger)
			return
		}
	}
	var result any
	if len(results) > 0 {
		first := results[0]
		if first.Type() != reflect.TypeOf((*error)(nil)).Elem() {
			result = first.Interface()
		}
	}
	resultBytes, err := json.Marshal(result)
	if err != nil {
		fail("result encode: " + err.Error())
		writeJSON(w, http.StatusInternalServerError, response{Error: "result encode: " + err.Error()}, s.logger)
		return
	}
	writeJSON(w, http.StatusOK, response{Result: resultBytes}, s.logger)
}

func writeJSON(w http.ResponseWriter, status int, v any, _ *zap.Logger) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
