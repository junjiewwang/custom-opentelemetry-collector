// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package queryclientext

import (
	"context"
	"fmt"
	"time"

	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/controlplaneext/appmanager"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/lifecycle"
)

// appRetentionSource is controller's business view of per-app retention
// (Redis-backed AppService). query-api never needs to know about apps.
type appRetentionSource interface {
	ListApps(ctx context.Context) ([]*appmanager.AppInfo, error)
	GetRetention(ctx context.Context, appID string) (appmanager.RetentionPolicy, error)
}

// retentionTarget is the mutable lifecycle.RetentionStore exposed by query-api
// through the neutral query contract in "remote" mode. *querybridge.Client
// implements it via generated methods.
type retentionTarget interface {
	ListAppOverrides(ctx context.Context) ([]lifecycle.AppRetentionEntry, error)
	SetForApp(ctx context.Context, appID string, signal lifecycle.SignalType, retention time.Duration) error
	DeleteForApp(ctx context.Context, appID string, signal lifecycle.SignalType) error
}

type retentionKey struct {
	appID  string
	signal lifecycle.SignalType
}

// appServiceRetentionSource narrows the shared AppService to the two methods
// the sync needs, so tests can supply a fake without a Redis backend.
type appServiceRetentionSource struct {
	apps      appmanager.AppManager
	retention appmanager.AppRetentionProvider
}

func (s *appServiceRetentionSource) ListApps(ctx context.Context) ([]*appmanager.AppInfo, error) {
	return s.apps.ListApps(ctx)
}

func (s *appServiceRetentionSource) GetRetention(ctx context.Context, appID string) (appmanager.RetentionPolicy, error) {
	return s.retention.GetRetention(ctx, appID)
}

func desiredRetention(ctx context.Context, src appRetentionSource) (map[retentionKey]time.Duration, error) {
	apps, err := src.ListApps(ctx)
	if err != nil {
		return nil, fmt.Errorf("list apps: %w", err)
	}
	out := make(map[retentionKey]time.Duration)
	for _, app := range apps {
		if app == nil {
			continue
		}
		policy, err := src.GetRetention(ctx, app.ID)
		if err != nil {
			// A deleted app between ListApps and GetRetention is not a sync failure.
			continue
		}
		for signal, d := range map[lifecycle.SignalType]time.Duration{
			lifecycle.SignalTrace: policy.Trace, lifecycle.SignalMetric: policy.Metric, lifecycle.SignalLog: policy.Log,
		} {
			if d > 0 {
				out[retentionKey{appID: app.ID, signal: signal}] = d
			}
		}
	}
	return out, nil
}

func currentRetention(ctx context.Context, target retentionTarget) (map[retentionKey]time.Duration, error) {
	entries, err := target.ListAppOverrides(ctx)
	if err != nil {
		return nil, fmt.Errorf("list remote overrides: %w", err)
	}
	out := make(map[retentionKey]time.Duration)
	for _, entry := range entries {
		for signal, d := range entry.Overrides {
			if d > 0 {
				out[retentionKey{appID: entry.AppID, signal: signal}] = d
			}
		}
	}
	return out, nil
}

// syncRetention reconciles query-api's purger-facing store with controller's
// app config. Only the delta is sent, so a steady state costs two RPCs/interval.
func syncRetention(ctx context.Context, src appRetentionSource, target retentionTarget) (set, deleted int, err error) {
	want, err := desiredRetention(ctx, src)
	if err != nil {
		return 0, 0, err
	}
	have, err := currentRetention(ctx, target)
	if err != nil {
		return 0, 0, err
	}
	for key, d := range want {
		if old, ok := have[key]; ok && old == d {
			continue
		}
		if err := target.SetForApp(ctx, key.appID, key.signal, d); err != nil {
			return set, deleted, fmt.Errorf("set %s/%s: %w", key.appID, key.signal, err)
		}
		set++
	}
	for key := range have {
		if _, ok := want[key]; ok {
			continue
		}
		if err := target.DeleteForApp(ctx, key.appID, key.signal); err != nil {
			return set, deleted, fmt.Errorf("delete %s/%s: %w", key.appID, key.signal, err)
		}
		deleted++
	}
	return set, deleted, nil
}

func (e *Extension) runRetentionSync(ctx context.Context, src appRetentionSource, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		e.syncRetentionOnce(ctx, src)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (e *Extension) syncRetentionOnce(ctx context.Context, src appRetentionSource) {
	syncCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	set, deleted, err := syncRetention(syncCtx, src, e.client)
	if err != nil {
		e.logger.Warn("Per-app retention sync failed", zap.Error(err))
		return
	}
	if set > 0 || deleted > 0 {
		e.logger.Info("Per-app retention synced to query-api",
			zap.Int("set", set), zap.Int("deleted", deleted))
	}
}
