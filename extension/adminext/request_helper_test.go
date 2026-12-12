// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"go.uber.org/zap"
)

func decodeErrorBody(t *testing.T, body string) map[string]string {
	t.Helper()
	var got map[string]string
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatalf("response is not a JSON object: %v (%s)", err, body)
	}
	return got
}

func TestCodeForStatus(t *testing.T) {
	cases := []struct {
		status int
		want   string
	}{
		{http.StatusBadRequest, CodeInvalidParameter},
		{http.StatusUnauthorized, CodeUnauthorized},
		{http.StatusForbidden, CodeForbidden},
		{http.StatusNotFound, CodeNotFound},
		{http.StatusConflict, CodeConflict},
		{http.StatusNotImplemented, CodeNotImplemented},
		{http.StatusServiceUnavailable, CodeServiceUnavailable},
		{http.StatusInternalServerError, CodeInternalError},
		{http.StatusTeapot, CodeInternalError},
	}
	for _, c := range cases {
		if got := codeForStatus(c.status); got != c.want {
			t.Errorf("codeForStatus(%d) = %q, want %q", c.status, got, c.want)
		}
	}
}

func TestWriteErrorRespKeepsErrorFieldAndAddsCode(t *testing.T) {
	w := httptest.NewRecorder()
	writeErrorResp(zap.NewNop(), w, http.StatusBadRequest, "bad limit")

	if w.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", w.Code)
	}
	body := decodeErrorBody(t, w.Body.String())
	if body["error"] != "bad limit" {
		t.Errorf("error = %q, want %q", body["error"], "bad limit")
	}
	if body["code"] != CodeInvalidParameter {
		t.Errorf("code = %q, want %q", body["code"], CodeInvalidParameter)
	}
}

func TestWriteErrorRespHonorsExplicitCode(t *testing.T) {
	w := httptest.NewRecorder()
	writeErrorResp(zap.NewNop(), w, http.StatusInternalServerError, "boom", "Custom.Code")

	body := decodeErrorBody(t, w.Body.String())
	if body["code"] != "Custom.Code" {
		t.Errorf("code = %q, want Custom.Code", body["code"])
	}
}

func TestHandleErrorRespMasksUnwrappedError(t *testing.T) {
	w := httptest.NewRecorder()
	handleErrorResp(zap.NewNop(), w, errors.New("dsn=postgres://internal-host/secret"))

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", w.Code)
	}
	if strings.Contains(w.Body.String(), "internal-host") {
		t.Errorf("internal error detail leaked to caller: %s", w.Body.String())
	}
	body := decodeErrorBody(t, w.Body.String())
	if body["code"] != CodeInternalError {
		t.Errorf("code = %q, want %q", body["code"], CodeInternalError)
	}
}

func TestHandleErrorRespUsesAPIErrorCode(t *testing.T) {
	w := httptest.NewRecorder()
	handleErrorResp(zap.NewNop(), w, errNotFound("missing"))

	body := decodeErrorBody(t, w.Body.String())
	if body["error"] != "missing" || body["code"] != CodeNotFound {
		t.Errorf("unexpected body: %v", body)
	}
}

func TestParseBoundedInt(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		def     int
		want    int
		wantErr bool
	}{
		{"absent uses default", "", 20, 20, false},
		{"valid", "42", 20, 42, false},
		{"at upper bound", "1000", 20, 1000, false},
		{"non integer", "abc", 20, 0, true},
		{"above upper bound", "1001", 20, 0, true},
		{"below lower bound", "0", 20, 0, true},
		{"negative", "-1", 20, 0, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q := url.Values{}
			if c.raw != "" {
				q.Set("limit", c.raw)
			}
			got, err := parseBoundedInt(q, "limit", c.def, 1, maxQueryLimit)
			if (err != nil) != c.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, c.wantErr)
			}
			if !c.wantErr && got != c.want {
				t.Errorf("got %d, want %d", got, c.want)
			}
		})
	}
}

func TestParseTraceQueryLimitGuard(t *testing.T) {
	cases := []struct {
		name    string
		query   string
		want    int
		wantErr bool
	}{
		{"default", "", 20, false},
		{"valid", "?limit=100", 100, false},
		{"invalid", "?limit=abc", 0, true},
		{"too large", "?limit=5000", 0, true},
		{"bad offset", "?offset=-1", 0, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/v2/observability/traces"+c.query, nil)
			q, err := parseTraceQuery(r)
			if (err != nil) != c.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, c.wantErr)
			}
			if !c.wantErr && q.Limit != c.want {
				t.Errorf("limit = %d, want %d", q.Limit, c.want)
			}
		})
	}
}

func TestParseLogQueryLimitGuard(t *testing.T) {
	cases := []struct {
		name    string
		query   string
		want    int
		wantErr bool
	}{
		{"default", "", 50, false},
		{"valid", "?limit=100", 100, false},
		{"invalid", "?limit=abc", 0, true},
		{"too large", "?limit=1001", 0, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/v2/observability/logs"+c.query, nil)
			q, err := parseLogQuery(r)
			if (err != nil) != c.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, c.wantErr)
			}
			if !c.wantErr && q.Limit != c.want {
				t.Errorf("limit = %d, want %d", q.Limit, c.want)
			}
		})
	}
}

func TestWriteErrorRespIncludesRequestID(t *testing.T) {
	w := httptest.NewRecorder()
	w.Header().Set(RequestIDHeader, "req-123")
	writeErrorResp(zap.NewNop(), w, http.StatusBadRequest, "bad limit")

	body := decodeErrorBody(t, w.Body.String())
	if body["request_id"] != "req-123" {
		t.Errorf("request_id = %q, want req-123", body["request_id"])
	}
	if w.Header().Get(RequestIDHeader) != "req-123" {
		t.Errorf("response header lost request id")
	}
}

func TestAuthErrorContract(t *testing.T) {
	// 401 from the auth middleware must use the same JSON error envelope.
	auth := NewAuthMiddleware(AuthConfig{Enabled: true, Type: "api_key"}, zap.NewNop())
	handler := NewRequestIDMiddleware()(auth(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v2/apps", nil))

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	body := decodeErrorBody(t, w.Body.String())
	if body["code"] != CodeUnauthorized {
		t.Errorf("code = %q, want %q", body["code"], CodeUnauthorized)
	}
	if body["request_id"] != w.Header().Get(RequestIDHeader) {
		t.Errorf("request_id = %q, header = %q", body["request_id"], w.Header().Get(RequestIDHeader))
	}
	if w.Header().Get("WWW-Authenticate") == "" {
		t.Error("WWW-Authenticate header was lost")
	}
}

func TestTenantAwareAuthErrorContract(t *testing.T) {
	auth := NewTenantAuthMiddlewareWithIdentity([]string{"local-verify-key"}, nil, zap.NewNop())
	handler := NewRequestIDMiddleware()(auth(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v2/apps", nil))

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	body := decodeErrorBody(t, w.Body.String())
	if body["code"] != CodeUnauthorized {
		t.Errorf("code = %q, want %q", body["code"], CodeUnauthorized)
	}
	if body["request_id"] != w.Header().Get(RequestIDHeader) {
		t.Errorf("request_id = %q, header = %q", body["request_id"], w.Header().Get(RequestIDHeader))
	}
}

func TestRouterUnmatchedRoutesUseJSONErrorEnvelope(t *testing.T) {
	e := &Extension{config: &Config{}, logger: zap.NewNop()}
	handler := e.newRouter()

	cases := []struct {
		name   string
		method string
		path   string
		status int
		code   string
	}{
		{"not found", http.MethodGet, "/api/v2/not-registered", http.StatusNotFound, CodeNotFound},
		{"method not allowed", http.MethodPost, "/api/v2/auth/me", http.StatusMethodNotAllowed, CodeInvalidParameter},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
			if w.Code != c.status {
				t.Fatalf("status = %d, want %d (body: %s)", w.Code, c.status, w.Body.String())
			}
			body := decodeErrorBody(t, w.Body.String())
			if body["code"] != c.code {
				t.Errorf("code = %q, want %q", body["code"], c.code)
			}
			if body["request_id"] != w.Header().Get(RequestIDHeader) {
				t.Errorf("request_id = %q, header = %q", body["request_id"], w.Header().Get(RequestIDHeader))
			}
		})
	}
}

func TestRequestIDMiddleware(t *testing.T) {
	cases := []struct {
		name       string
		incoming   string
		wantReused bool
	}{
		{"generated when absent", "", false},
		{"reuses client id", "client-supplied-id", true},
		{"rejects oversized", strings.Repeat("x", maxRequestIDLength+1), false},
		{"rejects CRLF", "bad\r\nid", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var fromContext string
			handler := NewRequestIDMiddleware()(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				fromContext = RequestIDFromContext(r.Context())
			}))
			req := httptest.NewRequest(http.MethodGet, "/health", nil)
			if c.incoming != "" {
				req.Header.Set(RequestIDHeader, c.incoming)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)

			id := w.Header().Get(RequestIDHeader)
			if id == "" {
				t.Fatal("response has no request id")
			}
			if fromContext != id {
				t.Errorf("context id %q != header id %q", fromContext, id)
			}
			if c.wantReused && id != c.incoming {
				t.Errorf("id %q, want reused %q", id, c.incoming)
			}
			if !c.wantReused && id == c.incoming && c.incoming != "" {
				t.Errorf("invalid incoming id %q was reused", c.incoming)
			}
		})
	}
}

func TestParseListTasksQueryLimitGuard(t *testing.T) {
	for _, c := range []struct {
		query   string
		wantErr bool
	}{
		{"", false},
		{"?limit=1000", false},
		{"?limit=1001", true},
		{"?limit=abc", true},
	} {
		r := httptest.NewRequest(http.MethodGet, "/api/v2/tasks"+c.query, nil)
		_, err := parseListTasksQuery(r)
		if (err != nil) != c.wantErr {
			t.Errorf("query %q: err = %v, wantErr = %v", c.query, err, c.wantErr)
		}
	}
}
