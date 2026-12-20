// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/metric/noop"
	"go.uber.org/zap"
)

func TestWebUIConfigDefaultEnabled(t *testing.T) {
	require.True(t, createDefaultConfig().WebUI.Enabled)
}

func TestWebUIDisabledKeepsAllAPIRoutes(t *testing.T) {
	e := &Extension{
		config:              &Config{WebUI: WebUIConfig{Enabled: false}},
		logger:              zap.NewNop(),
		storageTraceReader:  contractFakeTraceReader{},
		storageMetricReader: contractFakeMetricReader{},
		storageLogReader:    contractFakeLogReader{},
		storageAdmin:        contractFakeStorageAdmin{},
	}
	e.settings.TelemetrySettings.MeterProvider = noop.NewMeterProvider()
	handler := e.newRouter()

	// chi 的路由树里不应再有 /ui/*，但兼容 API 与管理路由必须还在。
	routes, ok := handler.(chi.Routes)
	require.True(t, ok)
	seen := map[string]bool{}
	require.NoError(t, chi.Walk(routes, func(_ string, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		seen[route] = true
		return nil
	}))
	require.False(t, seen["/ui/"])
	require.False(t, seen["/ui/*"])
	require.True(t, seen["/health"])
	require.True(t, seen["/api/v2/tempo/api/echo"] || seen["/api/v2/tempo/*"])

	// 关闭后 /ui/ 走 chi 的 JSON 404，而不是空白页或 500。
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ui/", nil))
	require.Equal(t, http.StatusNotFound, rec.Code)
	require.Contains(t, rec.Body.String(), "ResourceNotFound")

	health := httptest.NewRecorder()
	handler.ServeHTTP(health, httptest.NewRequest(http.MethodGet, "/health", nil))
	require.Equal(t, http.StatusOK, health.Code)
	require.Contains(t, health.Body.String(), `"status":"ok"`)
}

func TestNewWebUIHandlerServesSameIndex(t *testing.T) {
	h, err := NewWebUIHandler()
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodGet, "/ui/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), "<html")
	require.Contains(t, rec.Header().Get("Content-Type"), "text/html")
}
