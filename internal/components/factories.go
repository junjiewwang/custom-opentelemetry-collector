// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package components 是各部署角色共享的唯一 factory 注册点。
// all-in-one 与 collector / writer / query-api / controller 都使用同一套工厂，
// 由各自的 config.yaml 决定实际装配哪些扩展与 pipeline。
package components

import (
	"go.opentelemetry.io/collector/connector"
	"go.opentelemetry.io/collector/connector/forwardconnector"
	"go.opentelemetry.io/collector/exporter"
	"go.opentelemetry.io/collector/exporter/debugexporter"
	"go.opentelemetry.io/collector/exporter/otlpexporter"
	"go.opentelemetry.io/collector/exporter/otlphttpexporter"
	"go.opentelemetry.io/collector/extension"
	"go.opentelemetry.io/collector/extension/memorylimiterextension"
	"go.opentelemetry.io/collector/extension/zpagesextension"
	"go.opentelemetry.io/collector/otelcol"
	"go.opentelemetry.io/collector/processor"
	"go.opentelemetry.io/collector/processor/batchprocessor"
	"go.opentelemetry.io/collector/processor/memorylimiterprocessor"
	"go.opentelemetry.io/collector/receiver"
	"go.opentelemetry.io/collector/receiver/nopreceiver"
	"go.opentelemetry.io/collector/receiver/otlpreceiver"

	// Contrib exporters
	"github.com/open-telemetry/opentelemetry-collector-contrib/exporter/kafkaexporter"
	"github.com/open-telemetry/opentelemetry-collector-contrib/exporter/prometheusremotewriteexporter"

	// Contrib receivers
	"github.com/open-telemetry/opentelemetry-collector-contrib/receiver/jaegerreceiver"
	"github.com/open-telemetry/opentelemetry-collector-contrib/receiver/kafkareceiver"

	// Contrib processors
	"github.com/open-telemetry/opentelemetry-collector-contrib/processor/attributesprocessor"
	"github.com/open-telemetry/opentelemetry-collector-contrib/processor/resourceprocessor"

	// Contrib connectors
	"github.com/open-telemetry/opentelemetry-collector-contrib/connector/routingconnector"

	// Custom connectors
	"go.opentelemetry.io/collector/custom/connector/metricgenconnector"

	// Custom components
	"go.opentelemetry.io/collector/custom/extension/adminext"
	"go.opentelemetry.io/collector/custom/extension/arthastunnelext"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext"
	"go.opentelemetry.io/collector/custom/extension/mcpext"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageexporter"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/extension/queryapiext"
	"go.opentelemetry.io/collector/custom/extension/queryclientext"
	// Registers the VictoriaMetrics provider factory + config translator in
	// the storage registry (bridge package — see its doc comment for why it
	// cannot be imported from the extension package itself).
	_ "go.opentelemetry.io/collector/custom/extension/observabilitystorageext/providerregistry"
	"go.opentelemetry.io/collector/custom/extension/storageext"
	"go.opentelemetry.io/collector/custom/processor/peerserviceprocessor"
	"go.opentelemetry.io/collector/custom/processor/tokenauthprocessor"
	"go.opentelemetry.io/collector/custom/receiver/agentgatewayreceiver"
	"go.opentelemetry.io/collector/custom/receiver/testdatagenreceiver"
)

// New 返回全部已注册工厂；配置里未出现的工厂不会被启动。
func New() (otelcol.Factories, error) {
	var err error
	factories := otelcol.Factories{}

	// Extensions - include both built-in and custom
	factories.Extensions, err = extension.MakeFactoryMap(
		memorylimiterextension.NewFactory(),
		zpagesextension.NewFactory(),
		// Custom extensions
		storageext.NewFactory(),
		controlplaneext.NewFactory(),
		arthastunnelext.NewFactory(),
		adminext.NewFactory(),
		mcpext.NewFactory(),
		observabilitystorageext.NewFactory(),
		// query-api (generic storage read layer) ↔ controller (business query layer)
		queryapiext.NewFactory(),
		queryclientext.NewFactory(),
	)
	if err != nil {
		return otelcol.Factories{}, err
	}

	// Receivers - include both built-in, contrib and custom
	factories.Receivers, err = receiver.MakeFactoryMap(
		nopreceiver.NewFactory(),
		otlpreceiver.NewFactory(),
		jaegerreceiver.NewFactory(),
		// Kafka 是 collector → writer 的传输边界（encoding: otlp_proto）
		kafkareceiver.NewFactory(),
		// Custom agent gateway receiver (unified OTLP + ControlPlane + Arthas)
		agentgatewayreceiver.NewFactory(),
		// Custom test data generator receiver
		testdatagenreceiver.NewFactory(),
	)
	if err != nil {
		return otelcol.Factories{}, err
	}

	// Exporters
	factories.Exporters, err = exporter.MakeFactoryMap(
		debugexporter.NewFactory(),
		otlpexporter.NewFactory(),
		otlphttpexporter.NewFactory(),
		prometheusremotewriteexporter.NewFactory(),
		// Kafka 是 collector → writer 的传输边界（encoding: otlp_proto）
		kafkaexporter.NewFactory(),
		// Custom observability storage exporter (bridges pipeline → storage extension)
		observabilitystorageexporter.NewFactory(),
	)
	if err != nil {
		return otelcol.Factories{}, err
	}

	// Processors
	factories.Processors, err = processor.MakeFactoryMap(
		batchprocessor.NewFactory(),
		memorylimiterprocessor.NewFactory(),
		attributesprocessor.NewFactory(),
		resourceprocessor.NewFactory(),
		tokenauthprocessor.NewFactory(),
		// Custom peer service processor – enriches spans with peer.service
		peerserviceprocessor.NewFactory(),
	)
	if err != nil {
		return otelcol.Factories{}, err
	}

	// Connectors
	factories.Connectors, err = connector.MakeFactoryMap(
		forwardconnector.NewFactory(),
		routingconnector.NewFactory(),
		metricgenconnector.NewFactory(),
	)
	if err != nil {
		return otelcol.Factories{}, err
	}

	return factories, nil
}
