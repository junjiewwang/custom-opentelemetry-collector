// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"go.opentelemetry.io/otel/metric/noop"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// The router registers observability endpoints only when the corresponding
// reader is configured. Embedding the interface gives a non-nil implementation
// without executing any method (route registration never calls readers).
type contractFakeTraceReader struct{ observabilitystorageext.TraceReader }
type contractFakeMetricReader struct{ observabilitystorageext.MetricReader }
type contractFakeLogReader struct{ observabilitystorageext.LogReader }
type contractFakeStorageAdmin struct{ observabilitystorageext.StorageAdmin }

// clientCallRE matches the opening of every apiClient request declaration:
//
//	this.request<...>('GET', '/apps')   or   this.request<...>('GET', `/apps/${id}`)
//
// The path itself is read by scanning for the matching quote rather than by a
// regexp backreference (RE2 has no backreferences), which also tolerates nested
// template literals used for optional query strings.
var clientCallRE = regexp.MustCompile(`(?s)this\.request(?:<[^;]*?>)?\(\s*'(GET|POST|PUT|DELETE)'\s*,\s*`)

const webUIClientPath = "webui-react/src/api/client.ts"

// collectRouterMethods builds the real router with nil optional dependencies and
// walks chi's route tree. Using the runtime tree avoids reconstructing nested
// r.Route(...) paths from source text.
func collectRouterMethods(t *testing.T) map[string]map[string]bool {
	t.Helper()
	e := &Extension{
		config:              &Config{},
		logger:              zap.NewNop(),
		storageTraceReader:  contractFakeTraceReader{},
		storageMetricReader: contractFakeMetricReader{},
		storageLogReader:    contractFakeLogReader{},
		storageAdmin:        contractFakeStorageAdmin{},
	}
	// newPromHandlers reads the collector's MeterProvider while registering routes.
	e.settings.TelemetrySettings.MeterProvider = noop.NewMeterProvider()
	routes, ok := e.newRouter().(chi.Routes)
	if !ok {
		t.Fatal("newRouter() did not return a chi.Routes")
	}
	out := map[string]map[string]bool{}
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if out[route] == nil {
			out[route] = map[string]bool{}
		}
		out[route][method] = true
		return nil
	})
	if err != nil {
		t.Fatalf("chi.Walk: %v", err)
	}
	return out
}

// extractClientCalls returns normalized (method, static path prefix) pairs from
// the WebUI api client. Template interpolations and query strings are stripped:
// a prefix is enough to prove that the corresponding endpoint exists.
func extractClientCalls(t *testing.T) map[string]map[string]bool {
	t.Helper()
	src, err := os.ReadFile(filepath.Join(webUIClientPath))
	if err != nil {
		t.Fatalf("read %s: %v", webUIClientPath, err)
	}
	text := string(src)
	out := map[string]map[string]bool{}
	for _, loc := range clientCallRE.FindAllStringSubmatchIndex(text, -1) {
		method := text[loc[2]:loc[3]]
		rest := text[loc[1]:]
		if rest == "" {
			continue
		}
		quote := rest[0]
		if quote != '\'' && quote != '`' {
			continue
		}
		end := strings.IndexByte(rest[1:], quote)
		if end < 0 {
			continue
		}
		path := rest[1 : 1+end]
		if cut := strings.IndexAny(path, "$?"); cut >= 0 {
			path = path[:cut]
		}
		prefix := "/api/v2" + strings.TrimRight(path, "/")
		if out[prefix] == nil {
			out[prefix] = map[string]bool{}
		}
		out[prefix][method] = true
	}
	return out
}

// patternHasStaticPrefix reports whether prefix covers leading literal segments
// of a chi pattern. Matching stops at the first wildcard segment.
func patternHasStaticPrefix(pattern, prefix string) bool {
	pSegs := strings.Split(strings.Trim(pattern, "/"), "/")
	qSegs := strings.Split(strings.Trim(prefix, "/"), "/")
	if len(qSegs) > len(pSegs) {
		return false
	}
	for i, q := range qSegs {
		p := pSegs[i]
		if strings.HasPrefix(p, "{") || p == "*" || p != q {
			return false
		}
	}
	return true
}

func TestAdminRouterHasRegisteredAPIRoutes(t *testing.T) {
	routes := collectRouterMethods(t)
	own := 0
	for pattern := range routes {
		if strings.HasPrefix(pattern, "/api/v2/") {
			own++
		}
	}
	// Guards against a silently empty router making the contract test vacuous.
	if own < 50 {
		t.Fatalf("only %d /api/v2 routes registered, expected >= 50", own)
	}
}

func TestWebUIClientCallsMatchRegisteredRoutes(t *testing.T) {
	routes := collectRouterMethods(t)
	calls := extractClientCalls(t)
	if len(calls) < 20 {
		t.Fatalf("only %d client call prefixes extracted; regex may be stale", len(calls))
	}

	var missing []string
	for prefix, methods := range calls {
		for method := range methods {
			found := false
			for pattern, registered := range routes {
				if registered[method] && patternHasStaticPrefix(pattern, prefix) {
					found = true
					break
				}
			}
			if !found {
				missing = append(missing, method+" "+prefix)
			}
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("WebUI calls endpoints not registered by the backend (%d):\n  %s",
			len(missing), strings.Join(missing, "\n  "))
	}
}

func TestPatternHasStaticPrefix(t *testing.T) {
	cases := []struct {
		pattern string
		prefix  string
		want    bool
	}{
		{"/api/v2/apps/{appID}", "/api/v2/apps", true},
		{"/api/v2/apps/{appID}/token", "/api/v2/apps", true},
		{"/api/v2/observability/traces/{traceID}", "/api/v2/observability/traces", true},
		{"/api/v2/apps/{appID}", "/api/v2/apps/{x}", false},
		{"/api/v2/apps", "/api/v2/apps/extra", false},
		{"/api/v2/tenants", "/api/v2/tenants/keys", false},
	}
	for _, c := range cases {
		if got := patternHasStaticPrefix(c.pattern, c.prefix); got != c.want {
			t.Errorf("patternHasStaticPrefix(%q, %q) = %v, want %v", c.pattern, c.prefix, got, c.want)
		}
	}
}
