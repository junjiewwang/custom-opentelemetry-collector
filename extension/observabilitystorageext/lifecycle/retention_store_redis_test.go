// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package lifecycle

import (
	"context"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"
)

func newTestRedisStore(t *testing.T) (*RedisRetentionStore, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return NewRedisRetentionStore(client, zap.NewNop()), mr
}

func TestRedisRetentionStore_SetGetDelete(t *testing.T) {
	s, _ := newTestRedisStore(t)
	ctx := context.Background()

	got, err := s.GetForApp(ctx, "app-a", SignalTrace)
	if err != nil || got != nil {
		t.Fatalf("missing override: got=%v err=%v", got, err)
	}
	if err := s.SetForApp(ctx, "app-a", SignalTrace, 72*time.Hour); err != nil {
		t.Fatalf("set: %v", err)
	}
	got, err = s.GetForApp(ctx, "app-a", SignalTrace)
	if err != nil || got == nil || *got != 72*time.Hour {
		t.Fatalf("get after set: got=%v err=%v", got, err)
	}
	if got, err := s.GetForApp(ctx, "app-a", SignalMetric); err != nil || got != nil {
		t.Fatalf("other signal must not leak: got=%v err=%v", got, err)
	}
	if err := s.DeleteForApp(ctx, "app-a", SignalTrace); err != nil {
		t.Fatalf("delete: %v", err)
	}
	got, err = s.GetForApp(ctx, "app-a", SignalTrace)
	if err != nil || got != nil {
		t.Fatalf("get after delete: got=%v err=%v", got, err)
	}
	if err := s.DeleteForApp(ctx, "app-a", SignalTrace); err != nil {
		t.Fatalf("delete of missing entry must be idempotent: %v", err)
	}
}

func TestRedisRetentionStore_ListAppOverridesGroupsByApp(t *testing.T) {
	s, _ := newTestRedisStore(t)
	ctx := context.Background()
	for _, c := range []struct {
		app    string
		signal SignalType
		d      time.Duration
	}{
		{"app-a", SignalTrace, 72 * time.Hour},
		{"app-a", SignalMetric, 24 * time.Hour},
		{"app-b", SignalLog, 48 * time.Hour},
	} {
		if err := s.SetForApp(ctx, c.app, c.signal, c.d); err != nil {
			t.Fatalf("set %s/%s: %v", c.app, c.signal, err)
		}
	}
	entries, err := s.ListAppOverrides(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	got := make(map[string]map[SignalType]time.Duration)
	for _, e := range entries {
		got[e.AppID] = e.Overrides
	}
	if len(got) != 2 || got["app-a"][SignalTrace] != 72*time.Hour || got["app-a"][SignalMetric] != 24*time.Hour ||
		got["app-b"][SignalLog] != 48*time.Hour {
		t.Fatalf("unexpected entries: %+v", entries)
	}
}

func TestRedisRetentionStore_SurvivesRestart(t *testing.T) {
	s, mr := newTestRedisStore(t)
	ctx := context.Background()
	if err := s.SetForApp(ctx, "app-z", SignalLog, 36*time.Hour); err != nil {
		t.Fatalf("set: %v", err)
	}
	// Simulate a fresh query-api process sharing the same Redis.
	restarted := NewRedisRetentionStore(redis.NewClient(&redis.Options{Addr: mr.Addr()}), zap.NewNop())
	got, err := restarted.GetForApp(ctx, "app-z", SignalLog)
	if err != nil || got == nil || *got != 36*time.Hour {
		t.Fatalf("override lost across restart: got=%v err=%v", got, err)
	}
	entries, err := restarted.ListAppOverrides(ctx)
	if err != nil || len(entries) != 1 || entries[0].AppID != "app-z" {
		t.Fatalf("list after restart: %+v err=%v", entries, err)
	}
}

func TestRedisRetentionStore_IgnoresMalformedData(t *testing.T) {
	s, mr := newTestRedisStore(t)
	ctx := context.Background()
	// Fields/values written by older or third-party code must not break purging.
	mr.HSet(RedisRetentionHashKey, "app-a|unknown-signal", "1000")
	mr.HSet(RedisRetentionHashKey, "no-separator", "1000")
	mr.HSet(RedisRetentionHashKey, "app-b|trace", "not-a-number")
	mr.HSet(RedisRetentionHashKey, "app-c|trace", "0")
	mr.HSet(RedisRetentionHashKey, "app-d|metric", "60000000000")
	got, err := s.GetForApp(ctx, "app-b", SignalTrace)
	if err == nil || got != nil {
		t.Fatalf("malformed value must surface as error, got=%v err=%v", got, err)
	}
	entries, err := s.ListAppOverrides(ctx)
	if err != nil {
		t.Fatalf("list must tolerate malformed fields: %v", err)
	}
	if len(entries) != 1 || entries[0].AppID != "app-d" || entries[0].Overrides[SignalMetric] != time.Minute {
		t.Fatalf("malformed rows leaked into entries: %+v", entries)
	}
}

func TestRedisRetentionStore_RejectsInvalidWrites(t *testing.T) {
	s, mr := newTestRedisStore(t)
	ctx := context.Background()
	if err := s.SetForApp(ctx, "", SignalTrace, time.Hour); err == nil {
		t.Fatal("empty appID must be rejected")
	}
	if err := s.SetForApp(ctx, "app-a", SignalTrace, 0); err == nil {
		t.Fatal("zero duration must be rejected")
	}
	fields, _ := mr.HKeys(RedisRetentionHashKey) // missing hash is an empty result
	if len(fields) != 0 {
		t.Fatalf("invalid writes reached Redis: %+v", fields)
	}
}

func TestRedisRetentionStore_PropagatesRedisErrors(t *testing.T) {
	mr := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	s := NewRedisRetentionStore(client, zap.NewNop())
	mr.Close()
	ctx := context.Background()
	if _, err := s.GetForApp(ctx, "app-a", SignalTrace); err == nil {
		t.Fatal("expected Redis error on GetForApp")
	}
	if err := s.SetForApp(ctx, "app-a", SignalTrace, time.Hour); err == nil {
		t.Fatal("expected Redis error on SetForApp")
	}
	if err := s.DeleteForApp(ctx, "app-a", SignalTrace); err == nil {
		t.Fatal("expected Redis error on DeleteForApp")
	}
	if _, err := s.ListAppOverrides(ctx); err == nil {
		t.Fatal("expected Redis error on ListAppOverrides")
	}
	_ = client.Close()
}
