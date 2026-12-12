// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

// The Tempo compatibility endpoint must keep exactly the same TraceQL behavior
// after the plan→query mapping was extracted into applyTraceQLPlan.
func TestParseTempoSearchParamsTraceQLUnchanged(t *testing.T) {
	cases := []struct {
		name           string
		q              string
		wantService    string
		wantOperation  string
		wantStatus     string
		wantKind       string
		wantMinDur     time.Duration
		wantTag        map[string]string
	}{
		{
			name:        "service and status",
			q:           `{ resource.service.name = "customcol" && status = error }`,
			wantService: "customcol", wantStatus: "error",
		},
		{
			name:       "operation with duration",
			q:          `{ name = "GET /api" && duration > 100ms }`,
			wantOperation: "GET /api", wantMinDur: 100 * time.Millisecond,
		},
		{
			name:    "intrinsic kind plus custom tag",
			q:       `{ kind = server && .http.method = "GET" }`,
			wantKind: "server", wantTag: map[string]string{"http.method": "GET"},
		},
		{
			name:        "OR groups still produce a plan",
			q:           `{ kind = client } || { kind = server }`,
			wantService: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/api/search?q="+urlQueryEscape(tc.q)+"&start=1&end=2", nil)
			plan, query, err := parseTempoSearchParams(r)
			if err != nil {
				t.Fatalf("parseTempoSearchParams: %v", err)
			}
			if plan == nil {
				t.Fatal("expected a TraceQL execution plan")
			}
			if query.ServiceName != tc.wantService {
				t.Errorf("ServiceName = %q, want %q", query.ServiceName, tc.wantService)
			}
			if query.OperationName != tc.wantOperation {
				t.Errorf("OperationName = %q, want %q", query.OperationName, tc.wantOperation)
			}
			if query.Status != tc.wantStatus {
				t.Errorf("Status = %q, want %q", query.Status, tc.wantStatus)
			}
			if query.SpanKind != tc.wantKind {
				t.Errorf("SpanKind = %q, want %q", query.SpanKind, tc.wantKind)
			}
			if query.MinDuration != tc.wantMinDur {
				t.Errorf("MinDuration = %v, want %v", query.MinDuration, tc.wantMinDur)
			}
			for k, v := range tc.wantTag {
				if query.Tags[k] != v {
					t.Errorf("Tags[%q] = %q, want %q", k, query.Tags[k], v)
				}
			}
			if query.Limit == 0 {
				t.Error("Tempo default limit must still be applied")
			}
		})
	}
}

func TestParseTraceQueryTraceQL(t *testing.T) {
	t.Run("statement maps to query fields", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?q="+urlQueryEscape(`{ resource.service.name = "customcol" && status = error && duration > 50ms }`),
			nil)
		query, err := parseTraceQuery(r)
		if err != nil {
			t.Fatalf("parseTraceQuery: %v", err)
		}
		if query.ServiceName != "customcol" || query.Status != "error" {
			t.Errorf("service/status = %q/%q", query.ServiceName, query.Status)
		}
		if query.MinDuration != 50*time.Millisecond {
			t.Errorf("MinDuration = %v", query.MinDuration)
		}
	})

	t.Run("statement overrides form parameters", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?service=form-svc&q="+urlQueryEscape(`{ resource.service.name = "ql-svc" }`),
			nil)
		query, err := parseTraceQuery(r)
		if err != nil {
			t.Fatalf("parseTraceQuery: %v", err)
		}
		if query.ServiceName != "ql-svc" {
			t.Errorf("ServiceName = %q, want q to take priority", query.ServiceName)
		}
	})

	t.Run("invalid syntax is rejected", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?q="+urlQueryEscape(`{ resource.service.name = }`), nil)
		if _, err := parseTraceQuery(r); err == nil {
			t.Fatal("expected an error for invalid TraceQL")
		}
	})

	t.Run("structural operators are rejected explicitly", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?q="+urlQueryEscape(`{ nestedSetParent < 0 } &>> { kind = server }`), nil)
		_, err := parseTraceQuery(r)
		if err == nil {
			t.Fatal("expected structural expression to be rejected")
		}
	})

	t.Run("trace-level duration is rejected instead of ignored", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?q="+urlQueryEscape(`{ traceDuration > 10s }`), nil)
		_, err := parseTraceQuery(r)
		if err == nil {
			t.Fatal("expected trace-level duration to be rejected")
		}
	})

	t.Run("span-level duration behaves like the form parameter", func(t *testing.T) {
		r := httptest.NewRequest("GET",
			"/api/v2/observability/traces?q="+urlQueryEscape(`{ duration > 100ms }`), nil)
		query, err := parseTraceQuery(r)
		if err != nil {
			t.Fatalf("parseTraceQuery: %v", err)
		}
		if query.MinDuration != 100*time.Millisecond {
			t.Errorf("MinDuration = %v", query.MinDuration)
		}
	})
}

func urlQueryEscape(s string) string {
	return url.QueryEscape(s)
}
