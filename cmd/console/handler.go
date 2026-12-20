// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package main

import (
	"encoding/json"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"go.opentelemetry.io/collector/custom/extension/adminext"
)

// newConsoleHandler 把静态前端与 API 拆到两个进程：
// WebUI 路径由 adminext 导出的 embed handler 提供（字节与 all-in-one 一致），
// 其余路径原样反代到 query-api（含鉴权头、租户头与 WebSocket Upgrade）。
func newConsoleHandler(upstream string) (http.Handler, error) {
	ui, err := adminext.NewWebUIHandler()
	if err != nil {
		return nil, err
	}
	target, err := url.Parse(upstream)
	if err != nil {
		return nil, err
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	director := proxy.Director
	proxy.Director = func(req *http.Request) {
		director(req)
		// 保留原始 Host 让 CORS / 租户中间件与 all-in-one 看到同样的请求头。
		if req.Header.Get("X-Forwarded-Host") == "" {
			req.Header.Set("X-Forwarded-Host", req.Host)
		}
		if req.Header.Get("X-Forwarded-Proto") == "" {
			scheme := "http"
			if req.TLS != nil {
				scheme = "https"
			}
			req.Header.Set("X-Forwarded-Proto", scheme)
		}
	}
	proxy.FlushInterval = -1 // SSE / 流式响应立即 flush
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error": "query-api 暂不可用，请稍后重试",
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/healthz" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok"}`))
			return
		}
		if isWebUIPath(req.URL.Path) {
			ui.ServeHTTP(w, req)
			return
		}
		proxy.ServeHTTP(w, req)
	}), nil
}

func isWebUIPath(p string) bool {
	return p == "/" || p == "/ui" || p == "/legacy" ||
		strings.HasPrefix(p, "/ui/") || strings.HasPrefix(p, "/legacy/")
}
