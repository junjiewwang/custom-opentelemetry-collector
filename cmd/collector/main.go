// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package main 是接收组件：OTLP/Jaeger 入口，经 Kafka 把信号交给 writer。
package main

import (
	"log"

	"go.opentelemetry.io/collector/custom/internal/components"
)

func main() {
	if err := components.Run("collector", "OTLP receiver component (Kafka producer)"); err != nil {
		log.Fatal(err)
	}
}
