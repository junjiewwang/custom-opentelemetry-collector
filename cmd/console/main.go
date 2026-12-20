// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是 console 组件：只提供内嵌 WebUI，并把其它请求转发给 query-api。
package main

import (
	"log"
	"net/http"
	"os"
)

func main() {
	upstream := os.Getenv("CONSOLE_UPSTREAM")
	if upstream == "" {
		upstream = "http://query-api:8088"
	}
	listen := os.Getenv("CONSOLE_LISTEN")
	if listen == "" {
		listen = ":8080"
	}
	handler, err := newConsoleHandler(upstream)
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{Addr: listen, Handler: handler}
	log.Printf("console listening on %s, upstream %s", listen, upstream)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
