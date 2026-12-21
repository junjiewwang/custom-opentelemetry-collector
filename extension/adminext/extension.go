// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"

	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/extension"
	"go.opentelemetry.io/collector/extension/extensioncapabilities"
	"go.opentelemetry.io/otel"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/arthastunnelext"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/agentregistry"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/appmanager"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/configmanager"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/instrumentationmanager"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/notification"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/servicemanager"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/taskmanager"
	"go.opentelemetry.io/collector/custom/extension/controlplaneext/tenantmanager"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
	"go.opentelemetry.io/collector/custom/extension/opsconfig"
	"go.opentelemetry.io/collector/custom/extension/storageext"
	"go.opentelemetry.io/collector/custom/extension/storageext/blobstore"
)

// Ensure Extension implements the required interfaces.
var (
	_ extension.Extension             = (*Extension)(nil)
	_ extensioncapabilities.Dependent = (*Extension)(nil)
)

// Extension implements the admin extension.
type Extension struct {
	config   *Config
	settings extension.Settings
	logger   *zap.Logger

	// Storage extension reference (only used when not reusing controlplane)
	storage storageext.Storage

	// ControlPlane extension reference (when reusing components)
	controlPlane controlplaneext.ControlPlane

	// Arthas tunnel extension reference
	arthasTunnel arthastunnelext.ArthasTunnel

	// BlobStore for artifact download
	blobStore blobstore.BlobStore

	// Core components (either created locally or reused from controlplane)
	configMgr  configmanager.ConfigManager
	taskMgr    taskmanager.TaskManager
	agentReg   agentregistry.AgentRegistry
	tokenMgr   appmanager.TokenManager
	tenantMgr  *tenantmanager.MultiTenantManager
	serviceMgr servicemanager.ServiceManager
	instrMgr   instrumentationmanager.InstrumentationManager

	// On-demand config manager (if enabled)
	onDemandConfigMgr configmanager.OnDemandConfigManager

	// WebSocket token manager for secure WS authentication
	wsTokenMgr WSTokenManager

	// Admin-managed global runtime config store (Redis + pub/sub)
	opsStore        *opsconfig.Store
	releaseOpsStore func()

	// Observability storage extension — unified mode (structured responses)
	observabilityStorage *observabilitystorageext.ObservabilityStorage
	storageAccess        StorageAccess
	storageTraceReader   observabilitystorageext.TraceReader
	storageMetricReader  observabilitystorageext.MetricReader
	storageLogReader     observabilitystorageext.LogReader
	storageAdmin         observabilitystorageext.StorageAdmin
	retentionProvider    appmanager.AppRetentionProvider

	// Notification components (from controlplane extension)
	notificationStore notification.Store
	artifactNotifier  notification.Notifier

	// Flag to track if we own the components (need to close them on shutdown)
	ownsComponents bool

	// HTTP server
	server   *http.Server
	listener net.Listener

	// Lifecycle
	mu      sync.RWMutex
	started bool
}

// newAdminExtension creates a new admin extension.
func newAdminExtension(
	_ context.Context,
	set extension.Settings,
	config *Config,
) (*Extension, error) {
	return &Extension{
		config:   config,
		settings: set,
		logger:   set.Logger,
	}, nil
}

// Start implements component.Component.
func (e *Extension) Start(ctx context.Context, host component.Host) error {
	e.mu.Lock()
	defer e.mu.Unlock()

	if e.started {
		return nil
	}

	// Register the collector SDK's TracerProvider as global.
	// The collector framework creates a real TracerProvider (with backend exporters)
	// but does not call otel.SetTracerProvider(). Without this, otel.Tracer() returns
	// a no-op tracer and our tracing middleware generates no spans.
	tp := e.settings.TelemetrySettings.TracerProvider
	otel.SetTracerProvider(tp)

	e.logger.Info("Starting admin extension",
		zap.String("endpoint", e.config.HTTP.Endpoint),
	)

	// Check if we should reuse components from controlplane extension
	if e.config.ControlPlaneExtension != "" {
		if err := e.initFromControlPlane(host); err != nil {
			return err
		}
	} else {
		// Create our own components
		if err := e.initOwnComponents(ctx, host); err != nil {
			return err
		}
	}

	// Extract AppRetentionProvider from TokenManager (AppService implements both)
	if e.tokenMgr != nil {
		if provider, ok := e.tokenMgr.(appmanager.AppRetentionProvider); ok {
			e.retentionProvider = provider
		}
	}

	// Initialize Arthas tunnel extension if configured
	if e.config.ArthasTunnelExtension != "" {
		if err := e.initArthasTunnel(host); err != nil {
			e.logger.Warn("Failed to initialize Arthas tunnel extension", zap.Error(err))
			// Don't fail startup, just log warning
		}
	}

	// Initialize Observability query readers
	if err := e.initObservability(host); err != nil {
		e.logger.Warn("Failed to initialize observability readers", zap.Error(err))
		// Don't fail startup — observability is optional
	}

	if err := e.initInstrumentationManager(ctx, host); err != nil {
		return fmt.Errorf("failed to initialize instrumentation manager: %w", err)
	}

	// Initialize WebSocket token manager based on configuration
	if err := e.initWSTokenManager(host); err != nil {
		return fmt.Errorf("failed to initialize WS token manager: %w", err)
	}

	// Initialize admin-managed runtime config store (optional, non-fatal).
	if err := e.initOpsConfig(ctx, host); err != nil {
		e.logger.Warn("opsconfig store unavailable, ops config API disabled", zap.Error(err))
	}

	// Start HTTP server
	if err := e.startHTTPServer(); err != nil {
		return err
	}

	e.started = true
	e.logger.Info("Admin extension started")
	return nil
}

// initFromControlPlane initializes by reusing components from the controlplane extension.
func (e *Extension) initFromControlPlane(host component.Host) error {
	// Find controlplane extension by type name
	controlPlaneType := component.MustNewType(e.config.ControlPlaneExtension)
	var found bool

	for id, ext := range host.GetExtensions() {
		if id.Type() == controlPlaneType {
			if cp, ok := ext.(controlplaneext.ControlPlane); ok {
				e.controlPlane = cp
				found = true
				break
			}
		}
	}

	if !found {
		return fmt.Errorf("controlplane extension %q not found or does not implement ControlPlane interface", e.config.ControlPlaneExtension)
	}

	// Get the underlying extension to access component getters
	cpExt, ok := e.controlPlane.(*controlplaneext.Extension)
	if !ok {
		return fmt.Errorf("controlplane extension does not expose component getters")
	}

	// Reuse components from controlplane
	e.configMgr = cpExt.GetConfigManager()
	e.onDemandConfigMgr = cpExt.GetOnDemandConfigManager()
	e.taskMgr = cpExt.GetTaskManager()
	e.agentReg = cpExt.GetAgentRegistry()
	e.tokenMgr = cpExt.GetTokenManager()
	e.tenantMgr = cpExt.GetMultiTenantManager()
	e.serviceMgr = cpExt.GetServiceManager()
	e.blobStore = cpExt.GetBlobStore()
	e.notificationStore = cpExt.GetNotificationStore()
	e.artifactNotifier = cpExt.GetArtifactNotifier()
	e.ownsComponents = false // Don't close these on shutdown

	e.logger.Info("Reusing components from controlplane extension",
		zap.String("controlplane", e.config.ControlPlaneExtension),
	)

	return nil
}

// initOpsConfig creates the shared Redis-backed runtime config store. The
// receiver creates its own Store on the same keys/channel; writes published
// here are observed by every replica through pub/sub.
func (e *Extension) initOpsConfig(ctx context.Context, host component.Host) error {
	storage := e.storage
	if storage == nil {
		if cpExt, ok := e.controlPlane.(*controlplaneext.Extension); ok {
			storage = cpExt.GetStorage()
		}
	}
	if storage == nil && e.config.StorageExtension != "" {
		var err error
		storage, err = controlplaneext.GetStorageExtension(host, e.config.StorageExtension, e.logger)
		if err != nil {
			return err
		}
	}
	if storage == nil {
		return errors.New("storage extension not available")
	}
	client, err := storage.GetRedis("default")
	if err != nil || client == nil {
		return errors.New("redis connection 'default' not available")
	}
	store, release, err := opsconfig.Shared().Acquire(client, e.logger.Named("opsconfig"))
	if err != nil {
		return err
	}
	e.opsStore = store
	e.releaseOpsStore = release
	return nil
}

// initArthasTunnel initializes the Arthas tunnel extension reference.
func (e *Extension) initArthasTunnel(host component.Host) error {
	arthasTunnelType := component.MustNewType(e.config.ArthasTunnelExtension)

	for id, ext := range host.GetExtensions() {
		if id.Type() == arthasTunnelType {
			if tunnel, ok := ext.(arthastunnelext.ArthasTunnel); ok {
				e.arthasTunnel = tunnel
				e.logger.Info("Arthas tunnel extension initialized",
					zap.String("extension", e.config.ArthasTunnelExtension),
				)
				return nil
			}
		}
	}

	return fmt.Errorf("arthas tunnel extension %q not found or does not implement ArthasTunnel interface", e.config.ArthasTunnelExtension)
}

// initWSTokenManager initializes the WebSocket token manager based on configuration.
func (e *Extension) initWSTokenManager(host component.Host) error {
	cfg := e.config.WSToken
	ttl := cfg.TTL
	if ttl <= 0 {
		ttl = 30 * time.Second
	}

	switch cfg.Type {
	case "redis":
		// Get storage extension to access Redis client
		var storage storageext.Storage
		if e.storage != nil {
			storage = e.storage
		} else if e.config.ControlPlaneExtension != "" {
			// When using controlplane extension, get storage from there
			if cpExt, ok := e.controlPlane.(*controlplaneext.Extension); ok {
				storage = cpExt.GetStorage()
			}
		}

		if storage == nil {
			// Try to get storage extension directly
			storageExtName := e.config.StorageExtension
			if storageExtName == "" {
				storageExtName = "storage" // Default name
			}
			var err error
			storage, err = controlplaneext.GetStorageExtension(host, storageExtName, e.logger)
			if err != nil {
				return fmt.Errorf("ws_token.type is 'redis' but storage extension not available: %w", err)
			}
		}

		redisClient, err := storage.GetRedis(cfg.RedisName)
		if err != nil || redisClient == nil {
			return fmt.Errorf("redis connection %q not found for ws_token: %w", cfg.RedisName, err)
		}

		e.wsTokenMgr = newRedisWSTokenManager(e.logger, redisClient, cfg.KeyPrefix, ttl)
		e.logger.Info("WS token manager initialized with Redis backend",
			zap.String("redis_name", cfg.RedisName),
			zap.String("key_prefix", cfg.KeyPrefix),
			zap.Duration("ttl", ttl),
		)

	case "memory", "":
		e.wsTokenMgr = newMemoryWSTokenManager(ttl)
		e.logger.Info("WS token manager initialized with memory backend",
			zap.Duration("ttl", ttl),
		)

	default:
		return fmt.Errorf("unsupported ws_token.type: %s (must be 'memory' or 'redis')", cfg.Type)
	}

	return nil
}

// initOwnComponents creates and starts our own component instances.
func (e *Extension) initOwnComponents(ctx context.Context, host component.Host) error {
	// Get storage extension if configured using shared function
	if e.config.StorageExtension != "" {
		storage, err := controlplaneext.GetStorageExtension(host, e.config.StorageExtension, e.logger)
		if err != nil {
			return err
		}
		e.storage = storage
	}

	// Create component factory and initialize components
	factory := controlplaneext.NewComponentFactory(e.logger, e.storage)

	var err error
	e.configMgr, e.onDemandConfigMgr, err = factory.CreateConfigManagerWithOnDemand(e.config.ConfigManager)
	if err != nil {
		return fmt.Errorf("failed to create config manager: %w", err)
	}

	e.taskMgr, err = factory.CreateTaskManager(e.config.TaskManager)
	if err != nil {
		return fmt.Errorf("failed to create task manager: %w", err)
	}

	e.agentReg, err = factory.CreateAgentRegistry(e.config.AgentRegistry)
	if err != nil {
		return fmt.Errorf("failed to create agent registry: %w", err)
	}

	e.tokenMgr, err = factory.CreateTokenManager(e.config.TokenManager)
	if err != nil {
		return fmt.Errorf("failed to create token manager: %w", err)
	}

	// Start components
	if err := e.configMgr.Start(ctx); err != nil {
		return err
	}

	if err := e.taskMgr.Start(ctx); err != nil {
		return err
	}

	if err := e.agentReg.Start(ctx); err != nil {
		return err
	}

	if err := e.tokenMgr.Start(ctx); err != nil {
		return err
	}

	e.ownsComponents = true // We own these, close them on shutdown

	// Get BlobStore from storage extension
	if e.storage != nil {
		e.blobStore = e.storage.GetBlobStore()
	}

	return nil
}

func (e *Extension) initInstrumentationManager(ctx context.Context, _ component.Host) error {
	storage := e.storage
	if storage == nil && e.config.ControlPlaneExtension != "" {
		if cpExt, ok := e.controlPlane.(*controlplaneext.Extension); ok {
			storage = cpExt.GetStorage()
		}
	}

	opts, err := e.instrumentationCapabilityOptions()
	if err != nil {
		return fmt.Errorf("configure tenant instrumentation capability: %w", err)
	}
	opts = append(opts, instrumentationmanager.WithMeterProvider(e.settings.TelemetrySettings.MeterProvider))

	factory := controlplaneext.NewComponentFactory(e.logger, storage)
	mgr, err := factory.CreateInstrumentationManager(e.config.InstrumentationManager, e.agentReg, e.taskMgr, opts...)
	if err != nil {
		return err
	}
	if err := mgr.Start(ctx); err != nil {
		return err
	}
	e.instrMgr = mgr
	return nil
}

// startHTTPServer starts the HTTP server.
func (e *Extension) startHTTPServer() error {
	listener, err := net.Listen("tcp", e.config.HTTP.Endpoint)
	if err != nil {
		return fmt.Errorf("failed to listen on %s: %w", e.config.HTTP.Endpoint, err)
	}
	e.listener = listener

	// Create router with all routes and middleware
	handler := e.newRouter()

	e.server = &http.Server{
		Handler:      handler,
		ReadTimeout:  e.config.HTTP.ReadTimeout,
		WriteTimeout: e.config.HTTP.WriteTimeout,
		IdleTimeout:  e.config.HTTP.IdleTimeout,
	}

	go func() {
		e.logger.Info("HTTP server listening", zap.String("addr", listener.Addr().String()))
		if err := e.server.Serve(listener); err != nil && err != http.ErrServerClosed {
			e.logger.Error("HTTP server error", zap.Error(err))
		}
	}()

	return nil
}

// Shutdown implements component.Component.
func (e *Extension) Shutdown(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()

	if !e.started {
		return nil
	}

	e.logger.Info("Shutting down admin extension")

	if e.releaseOpsStore != nil {
		e.releaseOpsStore()
		e.releaseOpsStore = nil
	}

	// Shutdown HTTP server
	if e.server != nil {
		if err := e.server.Shutdown(ctx); err != nil {
			e.logger.Warn("Error shutting down HTTP server", zap.Error(err))
		}
	}

	// Close WS token manager
	if e.wsTokenMgr != nil {
		if err := e.wsTokenMgr.Close(); err != nil {
			e.logger.Warn("Error closing WS token manager", zap.Error(err))
		}
	}

	if e.instrMgr != nil {
		if err := e.instrMgr.Close(); err != nil {
			e.logger.Warn("Error closing instrumentation manager", zap.Error(err))
		}
	}

	// Only close components if we own them (not reused from controlplane)
	if e.ownsComponents {
		if e.agentReg != nil {
			if err := e.agentReg.Close(); err != nil {
				e.logger.Warn("Error closing agent registry", zap.Error(err))
			}
		}

		if e.taskMgr != nil {
			if err := e.taskMgr.Close(); err != nil {
				e.logger.Warn("Error closing task manager", zap.Error(err))
			}
		}

		if e.configMgr != nil {
			if err := e.configMgr.Close(); err != nil {
				e.logger.Warn("Error closing config manager", zap.Error(err))
			}
		}

		if e.tokenMgr != nil {
			if err := e.tokenMgr.Close(); err != nil {
				e.logger.Warn("Error closing token manager", zap.Error(err))
			}
		}
	}

	e.started = false
	return nil
}

// GetConfigManager returns the config manager.
func (e *Extension) GetConfigManager() configmanager.ConfigManager {
	return e.configMgr
}

// GetTaskManager returns the task manager.
func (e *Extension) GetTaskManager() taskmanager.TaskManager {
	return e.taskMgr
}

// GetAgentRegistry returns the agent registry.
func (e *Extension) GetAgentRegistry() agentregistry.AgentRegistry {
	return e.agentReg
}

// GetTokenManager returns the token manager.
func (e *Extension) GetTokenManager() appmanager.TokenManager {
	return e.tokenMgr
}

// GetOnDemandConfigManager returns the on-demand config manager if available.
func (e *Extension) GetOnDemandConfigManager() configmanager.OnDemandConfigManager {
	return e.onDemandConfigMgr
}

// GetArthasTunnel returns the Arthas tunnel extension if available.
func (e *Extension) GetArthasTunnel() arthastunnelext.ArthasTunnel {
	return e.arthasTunnel
}

// initObservability initializes observability readers from either the unified storage extension
// (preferred) or legacy proxy mode (Jaeger/Prometheus endpoints).
func (e *Extension) initObservability(host component.Host) error {
	// Preferred: use observability_storage extension for structured Reader interfaces
	if e.config.Observability.StorageExtension != "" {
		storageType := component.MustNewType(e.config.Observability.StorageExtension)
		for id, ext := range host.GetExtensions() {
			if id.Type() != storageType {
				continue
			}
			// controller: the extension is a query bridge client that implements
			// the same reader interfaces over the neutral query contract.
			if provider, ok := ext.(observabilityReadersProvider); ok {
				e.storageTraceReader = provider.GetTraceReader()
				e.storageMetricReader = provider.GetMetricReader()
				e.storageLogReader = provider.GetLogReader()
				e.storageAdmin = provider.GetStorageAdmin()
				e.storageAccess = provider.GetStorageAccess()
				e.logger.Info("Observability readers initialized from query bridge",
					zap.String("extension", e.config.Observability.StorageExtension))
				return nil
			}
			if storage, ok := ext.(*observabilitystorageext.ObservabilityStorage); ok {
				e.observabilityStorage = storage
				e.storageTraceReader = storage.GetTraceReader()
				e.storageMetricReader = storage.GetMetricReader()
				e.storageLogReader = storage.GetLogReader()
				e.storageAdmin = storage.GetStorageAdmin()
				e.storageAccess = inProcessStorageAccess{storage: storage}
				// Bridge per-app retention + app list to purger's RetentionStore
				if e.retentionProvider != nil && e.tokenMgr != nil {
					e.observabilityStorage.SetAppRetentionProvider(e.retentionProvider, e.tokenMgr)
				}
				// Bridge tenant→account resolver for VM native multitenancy.
				if e.tenantMgr != nil {
					e.observabilityStorage.SetMetricAccountResolver(e.tenantMgr.Tenants.ResolveAccountID)
				}
				e.logger.Info("Observability readers initialized from storage extension",
					zap.String("extension", e.config.Observability.StorageExtension),
					zap.Bool("trace_reader", e.storageTraceReader != nil),
					zap.Bool("metric_reader", e.storageMetricReader != nil),
					zap.Bool("log_reader", e.storageLogReader != nil),
					zap.Bool("admin", e.storageAdmin != nil),
				)
				return nil
			}
		}
		return fmt.Errorf("observability storage extension %q not found", e.config.Observability.StorageExtension)
	}

	// No storage_extension configured — observability query API stays disabled.
	// (The legacy Jaeger/Prometheus proxy mode has been removed; the unified
	// observability_storage extension is the only supported backend.)
	return nil
}

// Dependencies implements extensioncapabilities.Dependent.
// This ensures the storage extension and controlplane extension are started before this extension.
func (e *Extension) Dependencies() []component.ID {
	var deps []component.ID

	// If using controlplane extension, depend on it
	if e.config.ControlPlaneExtension != "" {
		deps = append(deps, component.MustNewID(e.config.ControlPlaneExtension))
	} else if e.config.StorageExtension != "" {
		// Otherwise depend on storage extension if configured
		deps = append(deps, component.MustNewID(e.config.StorageExtension))
	}

	// If using arthas tunnel extension, depend on it
	if e.config.ArthasTunnelExtension != "" {
		deps = append(deps, component.MustNewID(e.config.ArthasTunnelExtension))
	}

	// If using observability storage extension, depend on it
	if e.config.Observability.StorageExtension != "" {
		deps = append(deps, component.MustNewID(e.config.Observability.StorageExtension))
	}

	return deps
}
