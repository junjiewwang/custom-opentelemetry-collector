// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	esq "go.opentelemetry.io/collector/custom/extension/observabilitystorageext/provider/elasticsearch/query"
)

func matchedIDsResponse(docs ...map[string]string) *SearchResponse {
	resp := &SearchResponse{}
	for _, doc := range docs {
		raw, err := json.Marshal(doc)
		if err != nil {
			panic(err)
		}
		resp.Hits.Hits = append(resp.Hits.Hits, SearchHit{Source: raw})
	}
	return resp
}

func TestMatchedSpanIDsUsesSamePredicateAsTraceDiscovery(t *testing.T) {
	searcher := &fakeSearcher{Responses: []any{
		matchedIDsResponse(
			map[string]string{"traceId": "t1", "spanId": "s1"},
			map[string]string{"traceId": "t1", "spanId": "s2"},
			map[string]string{"traceId": "t1", "spanId": "s1"}, // duplicate document
			map[string]string{"traceId": "t2", "spanId": "s3"},
			map[string]string{"spanId": "s4"},  // missing traceId
			map[string]string{"traceId": "t2"}, // missing spanId
		),
	}}
	reader := NewTraceReader(searcher, &Config{}, zap.NewNop())
	query := TraceQuery{
		ServiceName: "query-api",
		TenantID:    "tn-a",
		TimeRange:   TimeRange{Start: time.Unix(100, 0), End: time.Unix(200, 0)},
	}

	got, err := reader.MatchedSpanIDs(context.Background(), query, []string{"t1", "t2"})
	require.NoError(t, err)
	assert.Equal(t, map[string][]string{"t1": {"s1", "s2"}, "t2": {"s3"}}, got)

	require.Len(t, searcher.Requests, 1)
	req := searcher.Requests[0]
	wantQuery := esq.NewBuilder().
		Raw(reader.buildTraceSearchQuery(query)).
		Raw(esq.TermsQ(FieldTraceID, []string{"t1", "t2"})).
		Build()
	assert.Equal(t, wantQuery, req.Query, "命中集合必须用与 trace 聚合完全相同的条件")
	assert.Equal(t, []string{"traceId", "spanId"}, req.Source)
	assert.Equal(t, 200, req.Size)
	assert.Equal(t, "tn-a", req.TenantID)
	assert.Equal(t, 0, len(req.Aggregations), "不复用/改动 trace 聚合请求")
	assert.Equal(t, reader.indexPatternForRange(query.AppID, query.TimeRange.Start, query.TimeRange.End), searcher.LastIndexPattern)
}

func TestMatchedSpanIDsSkipsSearchWithoutTraceIDs(t *testing.T) {
	searcher := &fakeSearcher{}
	reader := NewTraceReader(searcher, &Config{}, zap.NewNop())

	got, err := reader.MatchedSpanIDs(context.Background(), TraceQuery{}, nil)
	require.NoError(t, err)
	assert.Empty(t, got)
	assert.Equal(t, 0, searcher.callsMade())
}

func TestMatchedSpanIDsPropagatesSearchError(t *testing.T) {
	want := errors.New("es down")
	searcher := &fakeSearcher{Err: want}
	reader := NewTraceReader(searcher, &Config{}, zap.NewNop())

	_, err := reader.MatchedSpanIDs(context.Background(), TraceQuery{}, []string{"t1"})
	require.Error(t, err)
	assert.ErrorIs(t, err, want)
}
