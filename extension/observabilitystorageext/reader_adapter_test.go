// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package observabilitystorageext

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/provider/elasticsearch"
)

// Tenant filtering can produce an empty span list; the adapter must not panic
// when building a public Trace from it.
func TestBuildTraceFromStoredSpansEmpty(t *testing.T) {
	assert.NotPanics(t, func() {
		trace := buildTraceFromStoredSpans(nil)
		assert.NotNil(t, trace)
		assert.Equal(t, 0, trace.SpanCount)
		assert.Empty(t, trace.Spans)
	})
}

type capturingSearcher struct {
	elasticsearch.Searcher
	lastReq *elasticsearch.SearchRequest
}

func (s *capturingSearcher) Search(_ context.Context, _ string, req *elasticsearch.SearchRequest) (*elasticsearch.SearchResponse, error) {
	s.lastReq = req
	return &elasticsearch.SearchResponse{}, nil
}

// The public query model carries TenantID; the abstraction layer must forward
// it to the backend request regardless of which storage backend is configured.
func TestMetricReaderAdapterPropagatesTenantID(t *testing.T) {
	searcher := &capturingSearcher{}
	adapter := &metricReaderAdapter{
		inner: elasticsearch.NewMetricReader(searcher, &elasticsearch.Config{}, zap.NewNop()),
	}

	_, err := adapter.Query(context.Background(), MetricQuery{
		TenantID:   "tn-a",
		MetricName: "m1",
		Time:       time.Now(),
	})
	require.NoError(t, err)
	require.NotNil(t, searcher.lastReq)
	assert.Equal(t, "tn-a", searcher.lastReq.TenantID)

	_, err = adapter.QueryRange(context.Background(), MetricRangeQuery{
		TenantID:   "tn-b",
		MetricName: "m1",
		TimeRange:  TimeRange{Start: time.Now().Add(-time.Hour), End: time.Now()},
		Step:       time.Minute,
	})
	require.NoError(t, err)
	require.NotNil(t, searcher.lastReq)
	assert.Equal(t, "tn-b", searcher.lastReq.TenantID)
}

func TestBuildTraceFromStoredSpansRemoteParentRoot(t *testing.T) {
	// The upstream client span is not stored locally, so every span has a
	// non-empty parentSpanId pointing outside this trace. Root detection must
	// still produce a service/operation label (matching the UI's span tree).
	mk := func(id, parent, name, svc string, start int64) StoredSpan {
		return StoredSpan{
			TraceID: "c781e2be71782982a6c537aa425d3794", SpanID: id,
			ParentSpanID: parent, Name: name, ServiceName: svc,
			StartUnixNano: start, EndUnixNano: start + 1_000_000, DurationNano: 1_000_000,
		}
	}
	remote := "67271af0a6a2fb44"
	spans := []StoredSpan{
		mk("later", remote, "GET /api/v2/tenants", "controller", int64(1797923706093834290)),
		mk("child", "root", "POST /internal/v1/query", "controller", int64(1797923706016512960)),
		// Earliest root: deliberately not first in the slice.
		mk("root", remote, "GET /api/v2/observability/traces/services", "controller", int64(1797923706016444959)),
		mk("grandchild", "child", "elasticsearch.search", "query-api", int64(1797923706016892573)),
	}
	tr := buildTraceFromStoredSpans(spans)
	require.Equal(t, "controller", tr.RootServiceName)
	require.Equal(t, "GET /api/v2/observability/traces/services", tr.RootSpanName)
	require.Equal(t, 2, tr.ServiceCount)
	require.Equal(t, 4, tr.SpanCount)
}

func TestBuildTraceFromStoredSpansKeepsParentlessRoot(t *testing.T) {
	spans := []StoredSpan{
		{TraceID: "t", SpanID: "a", Name: "root-op", ServiceName: "svc", StartUnixNano: 100},
		{TraceID: "t", SpanID: "b", ParentSpanID: "a", Name: "child-op", ServiceName: "svc", StartUnixNano: 90},
	}
	tr := buildTraceFromStoredSpans(spans)
	require.Equal(t, "svc", tr.RootServiceName)
	require.Equal(t, "root-op", tr.RootSpanName, "an in-trace child must never replace the true root")
}

func TestEarlierStartNanoExact(t *testing.T) {
	// 1ns apart at >2^53 magnitude: float parsing would collapse these.
	require.True(t, earlierStartNano("1797923706016444959", "1797923706016444960"))
	require.False(t, earlierStartNano("1797923706016444960", "1797923706016444959"))
	require.True(t, earlierStartNano("999", "1000"))
	require.False(t, earlierStartNano("1000", "999"))
}
