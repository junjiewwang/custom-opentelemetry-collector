// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是业务查询/控制面组件：adminext/mcpext/controlplane 经 queryclient 访问 query-api。
package main

import (
	"log"

	"go.opentelemetry.io/collector/custom/internal/components"
)

func main() {
	if err := components.Run("controller", "Business query and control-plane component"); err != nil {
		log.Fatal(err)
	}
}
