// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是 all-in-one 部署形态：单进程承载接收、写入、查询与 WebUI。
package main

import (
	"log"

	"go.opentelemetry.io/collector/custom/internal/components"
)

func main() {
	if err := components.Run("customcol", "Custom OpenTelemetry Collector with Control Plane"); err != nil {
		log.Fatal(err)
	}
}
