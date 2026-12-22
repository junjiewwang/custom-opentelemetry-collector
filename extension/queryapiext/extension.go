// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

// Package queryapiext exposes the neutral, storage-agnostic query contract of
// the query-api component. It owns only the local storage readers; all business
// query logic (adminext/mcpext/controlplane) lives in controller.
package queryapiext

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"sync"

	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/extension"
	"go.opentelemetry.io/collector/extension/extensioncapabilities"
	"go.opentelemetry.io/otel"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/internal/querybridge"
)

const TypeStr = "queryapi"

var Type = component.MustNewType(TypeStr)

type Config struct {
	Endpoint         string `mapstructure:"endpoint"`
	StorageExtension string `mapstructure:"storage_extension"`
	AuthKey          string `mapstructure:"auth_key"`
}

func createDefaultConfig() component.Config {
	return &Config{Endpoint: "0.0.0.0:8090", StorageExtension: "observability_storage"}
}

func (c *Config) Validate() error {
	if c.Endpoint == "" {
		return fmt.Errorf("queryapi endpoint must not be empty")
	}
	if c.StorageExtension == "" {
		return fmt.Errorf("queryapi storage_extension must not be empty")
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
			return &Extension{config: c, logger: set.Logger, telemetry: set.TelemetrySettings}, nil
		},
		component.StabilityLevelDevelopment,
	)
}

type Extension struct {
	config    *Config
	logger    *zap.Logger
	telemetry component.TelemetrySettings

	mu       sync.Mutex
	server   *http.Server
	listener net.Listener
	started  bool
}

var (
	_ extension.Extension             = (*Extension)(nil)
	_ extensioncapabilities.Dependent = (*Extension)(nil)
)

func (e *Extension) Dependencies() []component.ID {
	return []component.ID{component.MustNewID(e.config.StorageExtension)}
}

func (e *Extension) Start(_ context.Context, host component.Host) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.started {
		return nil
	}
	// query-api loads no adminext (business APIs stay on controller), so the
	// collector SDK's TracerProvider must be published here for the bridge
	// server's otelhttp handler to emit query-api spans.
	if e.telemetry.TracerProvider != nil {
		otel.SetTracerProvider(e.telemetry.TracerProvider)
	}
	storageType := component.MustNewType(e.config.StorageExtension)
	var storage *observabilitystorageext.ObservabilityStorage
	for id, ext := range host.GetExtensions() {
		if id.Type() == storageType {
			if s, ok := ext.(*observabilitystorageext.ObservabilityStorage); ok {
				storage = s
				break
			}
		}
	}
	if storage == nil {
		return fmt.Errorf("queryapi: storage extension %q not found or unexpected type", e.config.StorageExtension)
	}
	srv := querybridge.NewServer(storage, e.config.AuthKey, e.logger)
	ln, err := net.Listen("tcp", e.config.Endpoint)
	if err != nil {
		return fmt.Errorf("queryapi listen %s: %w", e.config.Endpoint, err)
	}
	e.listener = ln
	e.server = &http.Server{Handler: srv.Handler()}
	go func() {
		if err := e.server.Serve(ln); err != nil && err != http.ErrServerClosed {
			e.logger.Error("queryapi server stopped", zap.Error(err))
		}
	}()
	e.started = true
	e.logger.Info("Query API contract server started", zap.String("endpoint", e.config.Endpoint))
	return nil
}

func (e *Extension) Shutdown(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.started {
		return nil
	}
	e.started = false
	if e.server != nil {
		return e.server.Shutdown(ctx)
	}
	return nil
}
