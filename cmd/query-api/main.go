// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是查询组件：只读存储读者 + 全部兼容 API 与管理 API。
package main

import (
	"log"

	"go.opentelemetry.io/collector/custom/internal/components"
)

func main() {
	if err := components.Run("query-api", "Observability query API component"); err != nil {
		log.Fatal(err)
	}
}
