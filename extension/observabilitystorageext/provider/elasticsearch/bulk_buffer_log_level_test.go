// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"
)

const conflictReason = "object mapping for [attributes.error] tried to parse field [error] as object, but found a concrete value"

// conflictServer alternates a rejected bulk and a successful repair bulk.
// failType controls the first response's error type; persistentRepairFailure
// makes every repair bulk fail too (so documents are dropped).
func conflictServer(t *testing.T, failType string, persistentRepairFailure bool) (*httptest.Server, *atomic.Int32) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"idx": map[string]any{
				"mappings": map[string]any{"properties": map[string]any{}}}})
			return
		}
		call := calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if call%2 == 1 || persistentRepairFailure {
			typ := failType
			if call%2 == 0 && persistentRepairFailure {
				typ = "mapper_parsing_exception"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"took": 1, "errors": true, "items": []any{
				map[string]any{"index": map[string]any{"status": 400, "error": map[string]any{
					"type": typ, "reason": conflictReason}}},
			}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"took": 1, "errors": false, "items": []any{
			map[string]any{"index": map[string]any{"status": 201, "_id": "repaired"}},
		}})
	}))
	t.Cleanup(server.Close)
	return server, &calls
}

func addAndFlush(t *testing.T, buf *bulkBuffer) {
	t.Helper()
	require.NoError(t, buf.Add(context.Background(), "idx", map[string]any{
		"startUnixNano": int64(1766275200123456789),
		"attributes":    map[string]any{"error.type": "boom", "keep": "yes"},
	}))
	require.NoError(t, buf.Flush(context.Background()))
}

const (
	msgItemError = "Bulk item error"
	msgCompleted = "Bulk request completed with errors"
	msgRepaired  = "Bulk mapping conflicts repaired"
	msgSummary   = "Bulk mapping conflicts (expected) summary"
)

func messagesAt(logs *observer.ObservedLogs, level zapcore.Level, msg string) int {
	return logs.FilterLevelExact(level).FilterMessage(msg).Len()
}

// Successful zero-loss repairs must not spam Warn, but must stay observable
// through Debug lines and one aggregated Warn per summary interval.
func TestBulkBuffer_ExpectedConflictsAreDebugWithPeriodicWarnSummary(t *testing.T) {
	server, _ := conflictServer(t, "mapper_parsing_exception", false)
	core, logs := observer.New(zap.DebugLevel)
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zap.New(core))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zap.New(core), "trace")

	for i := 0; i < 3; i++ {
		addAndFlush(t, buf)
	}
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgItemError))
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgCompleted))
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgRepaired))
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgSummary))
	assert.Equal(t, 3, messagesAt(logs, zap.DebugLevel, msgItemError))
	assert.Equal(t, 3, messagesAt(logs, zap.DebugLevel, msgCompleted))
	assert.Equal(t, 3, messagesAt(logs, zap.DebugLevel, msgRepaired))

	// Force the interval to elapse; the next flush emits exactly one summary.
	buf.summaryMu.Lock()
	buf.summarySince = time.Now().Add(-expectedConflictSummaryInterval - time.Second)
	buf.summaryMu.Unlock()
	addAndFlush(t, buf)
	summary := logs.FilterLevelExact(zap.WarnLevel).FilterMessage(msgSummary).All()
	require.Len(t, summary, 1)
	assert.Equal(t, int64(4), summary[0].ContextMap()["flushes"])
	assert.Equal(t, int64(4), summary[0].ContextMap()["conflict_items"])
	assert.Equal(t, int64(4), summary[0].ContextMap()["repaired_items"])
	assert.Equal(t, int64(0), summary[0].ContextMap()["dropped_items"])
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgRepaired))
}

// A non-mapping bulk error is actionable: keep the original Warn lines.
func TestBulkBuffer_NonMappingErrorStaysWarn(t *testing.T) {
	server, _ := conflictServer(t, "version_conflict_engine_exception", false)
	core, logs := observer.New(zap.DebugLevel)
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zap.New(core))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zap.New(core), "trace")

	addAndFlush(t, buf)
	assert.Equal(t, 1, messagesAt(logs, zap.WarnLevel, msgItemError))
	assert.Equal(t, 1, messagesAt(logs, zap.WarnLevel, msgCompleted))
	assert.Equal(t, 1, messagesAt(logs, zap.WarnLevel, msgRepaired))
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgSummary))
}

// A repair that still drops documents is never "expected" noise.
func TestBulkBuffer_DroppedDocsStayWarn(t *testing.T) {
	server, _ := conflictServer(t, "mapper_parsing_exception", true)
	core, logs := observer.New(zap.DebugLevel)
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zap.New(core))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zap.New(core), "trace")

	addAndFlush(t, buf)
	assert.Equal(t, 1, messagesAt(logs, zap.WarnLevel, msgItemError))
	assert.Equal(t, 1, messagesAt(logs, zap.WarnLevel, msgCompleted))
	assert.Equal(t, 0, messagesAt(logs, zap.WarnLevel, msgSummary))
	repaired := logs.FilterLevelExact(zap.WarnLevel).FilterMessage(msgRepaired).All()
	require.Len(t, repaired, 1)
	assert.Equal(t, int64(1), repaired[0].ContextMap()["dropped_items"])
}
