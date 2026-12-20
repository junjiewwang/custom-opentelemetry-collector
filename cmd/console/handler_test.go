package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestConsoleServesEmbeddedWebUI(t *testing.T) {
	h, err := newConsoleHandler("http://127.0.0.1:1")
	require.NoError(t, err)
	srv := httptest.NewServer(h)
	defer srv.Close()

	want, err := os.ReadFile("../../extension/adminext/webui-react/dist/index.html")
	require.NoError(t, err)
	resp, err := srv.Client().Get(srv.URL + "/ui/")
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Equal(t, want, body)
	require.Contains(t, resp.Header.Get("Content-Type"), "text/html")

	noRedirect := srv.Client()
	noRedirect.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	r, err := noRedirect.Get(srv.URL + "/")
	require.NoError(t, err)
	defer r.Body.Close()
	require.Equal(t, http.StatusMovedPermanently, r.StatusCode)
	require.Equal(t, "/ui/", r.Header.Get("Location"))

	health, err := srv.Client().Get(srv.URL + "/healthz")
	require.NoError(t, err)
	defer health.Body.Close()
	require.Equal(t, http.StatusOK, health.StatusCode)
}

func TestConsoleProxiesHeadersQueryAndUpgrade(t *testing.T) {
	var seen *http.Request
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Clone(r.Context())
		w.Header().Set("X-Upstream", "yes")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer upstream.Close()

	h, err := newConsoleHandler(upstream.URL)
	require.NoError(t, err)
	srv := httptest.NewServer(h)
	defer srv.Close()

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/v2/tempo/api/echo?a=1", nil)
	require.NoError(t, err)
	req.Header.Set("X-API-Key", "unit-key")
	req.Header.Set("X-Tenant-Id", "tenant-a")
	req.Header.Set("Authorization", "Bearer unit")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	resp, err := srv.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Equal(t, "yes", resp.Header.Get("X-Upstream"))
	require.NotNil(t, seen)
	require.Equal(t, "/api/v2/tempo/api/echo", seen.URL.Path)
	require.Equal(t, "a=1", seen.URL.RawQuery)
	require.Equal(t, "unit-key", seen.Header.Get("X-API-Key"))
	require.Equal(t, "tenant-a", seen.Header.Get("X-Tenant-Id"))
	require.Equal(t, "Bearer unit", seen.Header.Get("Authorization"))
	require.Equal(t, "websocket", seen.Header.Get("Upgrade"))
	require.Equal(t, "Upgrade", seen.Header.Get("Connection"))
	require.Equal(t, strings.TrimPrefix(srv.URL, "http://"), seen.Host)
	require.Equal(t, strings.TrimPrefix(srv.URL, "http://"), seen.Header.Get("X-Forwarded-Host"))
	require.Equal(t, "http", seen.Header.Get("X-Forwarded-Proto"))
}

func TestConsoleBadGatewayIsHonest(t *testing.T) {
	h, err := newConsoleHandler("http://127.0.0.1:1")
	require.NoError(t, err)
	srv := httptest.NewServer(h)
	defer srv.Close()
	resp, err := srv.Client().Get(srv.URL + "/api/v2/auth/me")
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusBadGateway, resp.StatusCode)
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.Contains(t, string(body), "query-api")
	require.NotContains(t, string(body), "127.0.0.1:1")
}
