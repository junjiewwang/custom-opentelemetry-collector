// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是写入组件：从 Kafka 消费信号并写入可观测存储。
package main

import (
	"log"

	"go.opentelemetry.io/collector/custom/internal/components"
)

func main() {
	if err := components.Run("writer", "Kafka consumer to observability storage"); err != nil {
		log.Fatal(err)
	}
}
