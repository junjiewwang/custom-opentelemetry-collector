// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package lifecycle

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"
)

// RedisRetentionHashKey persists per-app retention overrides for the remote
// (query-api) purger. A single hash keeps the write path to one HSET/HDEL per
// delta and lets a restarted query-api resolve policies without waiting for
// controller's next reconciliation tick.
const RedisRetentionHashKey = "otel:lifecycle:retention:app_overrides"

// RedisRetentionStore implements RetentionStore on a shared Redis hash.
// Field format is "<appID>|<signal>" → retention in nanoseconds (decimal).
// It is intentionally storage-agnostic w.r.t. apps: the controller owns the
// business meaning, query-api only persists opaque policy numbers.
type RedisRetentionStore struct {
	client redis.UniversalClient
	key    string
	logger *zap.Logger
}

func NewRedisRetentionStore(client redis.UniversalClient, logger *zap.Logger) *RedisRetentionStore {
	if logger == nil {
		logger = zap.NewNop()
	}
	return &RedisRetentionStore{client: client, key: RedisRetentionHashKey, logger: logger}
}

var _ RetentionStore = (*RedisRetentionStore)(nil)

func retentionField(appID string, signal SignalType) string {
	return appID + "|" + string(signal)
}

func parseRetentionField(field string) (string, SignalType, bool) {
	parts := strings.SplitN(field, "|", 2)
	if len(parts) != 2 || parts[0] == "" {
		return "", "", false
	}
	switch SignalType(parts[1]) {
	case SignalTrace, SignalMetric, SignalLog:
		return parts[0], SignalType(parts[1]), true
	default:
		return "", "", false
	}
}

func (s *RedisRetentionStore) GetForApp(ctx context.Context, appID string, signal SignalType) (*time.Duration, error) {
	raw, err := s.client.HGet(ctx, s.key, retentionField(appID, signal)).Result()
	if err == redis.Nil {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read retention override: %w", err)
	}
	ns, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || ns <= 0 {
		return nil, fmt.Errorf("invalid retention override %q for %s/%s", raw, appID, signal)
	}
	d := time.Duration(ns)
	return &d, nil
}

func (s *RedisRetentionStore) SetForApp(ctx context.Context, appID string, signal SignalType, retention time.Duration) error {
	if appID == "" || retention <= 0 {
		return fmt.Errorf("invalid retention override: app=%q duration=%s", appID, retention)
	}
	if err := s.client.HSet(ctx, s.key, retentionField(appID, signal), strconv.FormatInt(int64(retention), 10)).Err(); err != nil {
		return fmt.Errorf("write retention override: %w", err)
	}
	return nil
}

func (s *RedisRetentionStore) DeleteForApp(ctx context.Context, appID string, signal SignalType) error {
	if err := s.client.HDel(ctx, s.key, retentionField(appID, signal)).Err(); err != nil {
		return fmt.Errorf("delete retention override: %w", err)
	}
	return nil
}

func (s *RedisRetentionStore) ListAppOverrides(ctx context.Context) ([]AppRetentionEntry, error) {
	all, err := s.client.HGetAll(ctx, s.key).Result()
	if err != nil {
		return nil, fmt.Errorf("list retention overrides: %w", err)
	}
	byApp := make(map[string]map[SignalType]time.Duration)
	for field, raw := range all {
		appID, signal, ok := parseRetentionField(field)
		if !ok {
			s.logger.Warn("Ignoring malformed retention field", zap.String("field", field))
			continue
		}
		ns, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || ns <= 0 {
			s.logger.Warn("Ignoring malformed retention value", zap.String("field", field), zap.String("value", raw))
			continue
		}
		if byApp[appID] == nil {
			byApp[appID] = make(map[SignalType]time.Duration)
		}
		byApp[appID][signal] = time.Duration(ns)
	}
	entries := make([]AppRetentionEntry, 0, len(byApp))
	for appID, overrides := range byApp {
		entries = append(entries, AppRetentionEntry{AppID: appID, Overrides: overrides})
	}
	return entries, nil
}
