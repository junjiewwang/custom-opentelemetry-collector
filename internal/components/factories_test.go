// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package components

import (
	"testing"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/collector/component"
)

// 全角色共享同一套工厂：all-in-one 依赖的工厂不能因为组件化被删掉，
// collector/writer 依赖的官方 Kafka 工厂必须真实注册。
func TestFactoriesCoverBothTopologies(t *testing.T) {
	f, err := New()
	require.NoError(t, err)

	for _, typ := range []string{
		"storage", "controlplane", "observability_storage", "arthas_tunnel", "admin", "mcp",
		"memory_limiter", "zpages",
		// query-api 的通用查询层与 controller 的适配层
		"queryapi", "queryclient",
	} {
		require.Contains(t, f.Extensions, component.MustNewType(typ), "extension %s", typ)
	}
	for _, typ := range []string{"nop", "otlp", "jaeger", "agent_gateway", "testdatagen", "kafka"} {
		require.Contains(t, f.Receivers, component.MustNewType(typ), "receiver %s", typ)
	}
	for _, typ := range []string{"debug", "otlp", "otlphttp", "prometheusremotewrite", "observability_storage", "kafka"} {
		require.Contains(t, f.Exporters, component.MustNewType(typ), "exporter %s", typ)
	}
	for _, typ := range []string{"batch", "memory_limiter", "attributes", "resource", "tokenauth", "peer_service"} {
		require.Contains(t, f.Processors, component.MustNewType(typ), "processor %s", typ)
	}
	for _, typ := range []string{"forward", "routing", "metricgen"} {
		require.Contains(t, f.Connectors, component.MustNewType(typ), "connector %s", typ)
	}

	kafkaExporter := f.Exporters[component.MustNewType("kafka")]
	require.NotNil(t, kafkaExporter)
	require.NotNil(t, kafkaExporter.TracesStability())
	kafkaReceiver := f.Receivers[component.MustNewType("kafka")]
	require.NotNil(t, kafkaReceiver)
	require.NotNil(t, kafkaReceiver.TracesStability())
}
