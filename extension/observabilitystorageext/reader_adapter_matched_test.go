// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package observabilitystorageext

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/provider/elasticsearch"
)

type scriptedSearcher struct {
	elasticsearch.Searcher
	responses []*elasticsearch.SearchResponse
	requests  []*elasticsearch.SearchRequest
}

func (s *scriptedSearcher) Search(_ context.Context, _ string, req *elasticsearch.SearchRequest) (*elasticsearch.SearchResponse, error) {
	s.requests = append(s.requests, req)
	if len(s.requests) <= len(s.responses) {
		return s.responses[len(s.requests)-1], nil
	}
	return &elasticsearch.SearchResponse{}, nil
}

func scriptedHit(doc map[string]any) elasticsearch.SearchHit {
	raw, err := json.Marshal(doc)
	if err != nil {
		panic(err)
	}
	return elasticsearch.SearchHit{Source: raw}
}

// SearchTraces must return both the full trace (for the detail waterfall) and
// the matched-span set (for the span-level result list), computed from the
// same backend predicate as trace discovery.
func TestSearchTracesCarriesMatchedSpanIDsWithFullTraces(t *testing.T) {
	agg := &elasticsearch.SearchResponse{Aggregations: map[string]json.RawMessage{
		"traces": json.RawMessage(`{"buckets":[{"key":"t1"}]}`),
	}}
	full := &elasticsearch.SearchResponse{}
	full.Hits.Hits = []elasticsearch.SearchHit{
		scriptedHit(map[string]any{
			"traceId": "t1", "spanId": "s1", "name": "GET /healthz", "serviceName": "query-api",
			"startTimeUnixNano": int64(1000), "endTimeUnixNano": int64(2000),
		}),
		scriptedHit(map[string]any{
			"traceId": "t1", "spanId": "s2", "parentSpanId": "s1", "name": "POST /internal/v1/query",
			"serviceName": "controller", "startTimeUnixNano": int64(1100), "endTimeUnixNano": int64(1900),
		}),
	}
	matched := &elasticsearch.SearchResponse{}
	matched.Hits.Hits = []elasticsearch.SearchHit{
		scriptedHit(map[string]any{"traceId": "t1", "spanId": "s1"}),
		// ES 索引推进时命中查询可能先看到尚未进入完整快照的 span：不能回给前端
		scriptedHit(map[string]any{"traceId": "t1", "spanId": "s3"}),
		scriptedHit(map[string]any{"traceId": "t9", "spanId": "s4"}),
	}
	searcher := &scriptedSearcher{responses: []*elasticsearch.SearchResponse{agg, full, matched}}
	adapter := &traceReaderAdapter{
		inner: elasticsearch.NewTraceReader(searcher, &elasticsearch.Config{}, zap.NewNop()),
	}

	result, err := adapter.SearchTraces(context.Background(), TraceQuery{ServiceName: "query-api", Limit: 20})
	require.NoError(t, err)
	require.Len(t, result.Traces, 1)
	assert.Equal(t, int64(1), result.Total)
	assert.Equal(t, map[string][]string{"t1": {"s1"}}, result.MatchedSpanIDs)
	assert.Len(t, result.Traces[0].Spans, 2, "详情必须保留跨服务的完整 trace")
	require.Len(t, searcher.requests, 3, "命中集合是独立的一次存储查询，不改 trace 聚合/取数两步")
	assert.Contains(t, searcher.requests[2].Source, "spanId")
	queryBytes, err := json.Marshal(searcher.requests[2].Query)
	require.NoError(t, err)
	assert.Contains(t, string(queryBytes), "query-api", "命中条件必须来自同一份检索条件")
	assert.Contains(t, string(queryBytes), "t1")
}
