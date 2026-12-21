// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package queryclientext is controller's adapter to the neutral query-api
// contract. It implements the reader getters that adminext and mcpext expect,
// so business query handlers are identical in all-in-one and split topologies.
package queryclientext

import (
	"context"
	"fmt"

	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/extension"
	"go.opentelemetry.io/collector/extension/extensioncapabilities"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/adminext"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/tenantmanager"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/internal/querybridge"
)

const TypeStr = "queryclient"

var Type = component.MustNewType(TypeStr)

type Config struct {
	Upstream              string `mapstructure:"upstream"`
	AuthKey               string `mapstructure:"auth_key"`
	ControlPlaneExtension string `mapstructure:"controlplane_extension"`
}

func createDefaultConfig() component.Config {
	return &Config{Upstream: "http://query-api:8090", ControlPlaneExtension: "controlplane"}
}

func (c *Config) Validate() error {
	if c.Upstream == "" {
		return fmt.Errorf("queryclient upstream must not be empty")
	}
	return nil
}

func NewFactory() extension.Factory {
	return extension.NewFactory(Type,
		func() component.Config { return createDefaultConfig() },
		func(_ context.Context, set extension.Settings, cfg component.Config) (extension.Extension, error) {
			c := cfg.(*Config)
			if err := c.Validate(); err != nil {
				return nil, err
			}
			return &Extension{config: c, logger: set.Logger}, nil
		},
		component.StabilityLevelDevelopment,
	)
}

type Extension struct {
	config *Config
	logger *zap.Logger
	client *querybridge.Client
}

var (
	_ extension.Extension                  = (*Extension)(nil)
	_ extensioncapabilities.Dependent      = (*Extension)(nil)
	_ adminext.StorageAccess               = (*querybridge.Client)(nil)
	_ observabilitystorageext.TraceReader  = (*querybridge.Client)(nil)
	_ observabilitystorageext.MetricReader = (*querybridge.Client)(nil)
	_ observabilitystorageext.LogReader    = (*querybridge.Client)(nil)
	_ observabilitystorageext.StorageAdmin = (*querybridge.Client)(nil)
)

// Dependencies makes the control plane start first: controller owns the tenant
// manager, so the account resolver must be live before readers are handed out.
func (e *Extension) Dependencies() []component.ID {
	if e.config.ControlPlaneExtension == "" {
		return nil
	}
	return []component.ID{component.MustNewID(e.config.ControlPlaneExtension)}
}

func (e *Extension) Start(_ context.Context, host component.Host) error {
	client, err := querybridge.NewClient(e.config.Upstream, e.config.AuthKey, e.logger)
	if err != nil {
		return fmt.Errorf("queryclient: %w", err)
	}
	e.client = client

	if e.config.ControlPlaneExtension != "" {
		cpType := component.MustNewType(e.config.ControlPlaneExtension)
		type managerProvider interface {
			GetMultiTenantManager() *tenantmanager.MultiTenantManager
		}
		for id, ext := range host.GetExtensions() {
			if id.Type() != cpType {
				continue
			}
			p, ok := ext.(managerProvider)
			if !ok {
				continue
			}
			mgr := p.GetMultiTenantManager()
			if mgr != nil && mgr.Tenants != nil {
				client.SetAccountResolver(mgr.Tenants.ResolveAccountID)
				e.logger.Info("Tenant account resolver wired into query bridge")
			}
			break
		}
	}
	e.logger.Info("Query bridge client ready", zap.String("upstream", e.config.Upstream))
	return nil
}

func (e *Extension) Shutdown(_ context.Context) error { return nil }

func (e *Extension) GetTraceReader() observabilitystorageext.TraceReader   { return e.client }
func (e *Extension) GetMetricReader() observabilitystorageext.MetricReader { return e.client }
func (e *Extension) GetLogReader() observabilitystorageext.LogReader       { return e.client }
func (e *Extension) GetStorageAdmin() observabilitystorageext.StorageAdmin { return e.client }
func (e *Extension) GetStorageAccess() adminext.StorageAccess              { return e.client }
