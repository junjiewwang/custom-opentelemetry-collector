// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package queryclientext

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"go.opentelemetry.io/collector/custom/extension/controlplaneext/appmanager"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/lifecycle"
)

type fakeRetentionSource struct {
	apps   []*appmanager.AppInfo
	policy map[string]appmanager.RetentionPolicy
	err    error
}

func (f *fakeRetentionSource) ListApps(context.Context) ([]*appmanager.AppInfo, error) {
	return f.apps, f.err
}
func (f *fakeRetentionSource) GetRetention(_ context.Context, appID string) (appmanager.RetentionPolicy, error) {
	return f.policy[appID], nil
}

type fakeRetentionTarget struct {
	overrides map[retentionKey]time.Duration
	sets      int
	deletes   int
	err       error
}

func (f *fakeRetentionTarget) ListAppOverrides(context.Context) ([]lifecycle.AppRetentionEntry, error) {
	if f.err != nil {
		return nil, f.err
	}
	grouped := map[string]map[lifecycle.SignalType]time.Duration{}
	for k, d := range f.overrides {
		if grouped[k.appID] == nil {
			grouped[k.appID] = map[lifecycle.SignalType]time.Duration{}
		}
		grouped[k.appID][k.signal] = d
	}
	var out []lifecycle.AppRetentionEntry
	for id, m := range grouped {
		out = append(out, lifecycle.AppRetentionEntry{AppID: id, Overrides: m})
	}
	return out, nil
}
func (f *fakeRetentionTarget) SetForApp(_ context.Context, id string, signal lifecycle.SignalType, d time.Duration) error {
	if f.overrides == nil {
		f.overrides = map[retentionKey]time.Duration{}
	}
	f.overrides[retentionKey{id, signal}] = d
	f.sets++
	return nil
}
func (f *fakeRetentionTarget) DeleteForApp(_ context.Context, id string, signal lifecycle.SignalType) error {
	delete(f.overrides, retentionKey{id, signal})
	f.deletes++
	return nil
}

func TestSyncRetentionReconcilesDelta(t *testing.T) {
	src := &fakeRetentionSource{
		apps: []*appmanager.AppInfo{{ID: "app-a"}, {ID: "app-b"}},
		policy: map[string]appmanager.RetentionPolicy{
			"app-a": {Trace: 24 * time.Hour, Log: 48 * time.Hour},
			"app-b": {},
		},
	}
	target := &fakeRetentionTarget{overrides: map[retentionKey]time.Duration{
		{"app-b", lifecycle.SignalMetric}: 12 * time.Hour,
		{"app-a", lifecycle.SignalTrace}:  24 * time.Hour, // unchanged
		{"app-a", lifecycle.SignalLog}:    72 * time.Hour, // value changed
	}}
	set, deleted, err := syncRetention(context.Background(), src, target)
	require.NoError(t, err)
	require.Equal(t, 1, set)     // app-a/log 更新；trace 未变，不发写
	require.Equal(t, 1, deleted) // app-b/metric 已无对应策略
	require.Equal(t, map[retentionKey]time.Duration{
		{"app-a", lifecycle.SignalTrace}: 24 * time.Hour,
		{"app-a", lifecycle.SignalLog}:   48 * time.Hour,
	}, target.overrides)

	set, deleted, err = syncRetention(context.Background(), src, target)
	require.NoError(t, err)
	require.Zero(t, set)
	require.Zero(t, deleted, "steady state must not send writes")
	require.Equal(t, 1, target.sets, "no extra SetForApp on second sync")
}

func TestSyncRetentionSurfacesErrors(t *testing.T) {
	src := &fakeRetentionSource{err: errors.New("redis down")}
	_, _, err := syncRetention(context.Background(), src, &fakeRetentionTarget{})
	require.ErrorContains(t, err, "redis down")

	target := &fakeRetentionTarget{err: errors.New("bridge down")}
	_, _, err = syncRetention(context.Background(), &fakeRetentionSource{}, target)
	require.ErrorContains(t, err, "bridge down")
}

func TestFactoryRetentionSyncConfig(t *testing.T) {
	cfg := NewFactory().CreateDefaultConfig().(*Config)
	require.True(t, cfg.RetentionSyncEnabled)
	require.Equal(t, 30*time.Second, cfg.RetentionSyncInterval)
	require.NoError(t, cfg.Validate())
	cfg.RetentionSyncInterval = 0
	require.ErrorContains(t, cfg.Validate(), "retention_sync_interval")
	cfg.RetentionSyncEnabled = false
	require.NoError(t, cfg.Validate())
}
