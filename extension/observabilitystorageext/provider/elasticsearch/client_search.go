// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/storagetrace"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/tenantctx"
	"go.opentelemetry.io/otel/attribute"
)

// ErrESIndexNotFound indicates the target index does not exist (ES returns 404
// with error.type == "index_not_found_exception"). Callers that read the meta
// index use this to fall back to the aggregation path on a fresh deployment.
var ErrESIndexNotFound = errors.New("elasticsearch index not found")

// SearchRequest represents an ES _search request body.
type SearchRequest struct {
	Query        map[string]any   `json:"query,omitempty"`
	Sort         []map[string]any `json:"sort,omitempty"`
	From         int              `json:"from,omitempty"`
	Size         int              `json:"size"`
	Source       any              `json:"_source,omitempty"`
	Aggregations map[string]any   `json:"aggs,omitempty"`
	SearchAfter  []any            `json:"search_after,omitempty"`

	// TenantID is a Go-side tenant isolation hint, not serialized. When set,
	// Client.Search wraps the query with a tenantId term filter so a tenant
	// only ever sees its own data.
	TenantID string `json:"-"`
}

// SearchResponse represents an ES _search response.
type SearchResponse struct {
	Took     int  `json:"took"`
	TimedOut bool `json:"timed_out"`
	Hits     struct {
		Total struct {
			Value    int64  `json:"value"`
			Relation string `json:"relation"`
		} `json:"total"`
		Hits []SearchHit `json:"hits"`
	} `json:"hits"`
	Aggregations map[string]json.RawMessage `json:"aggregations,omitempty"`
}

// SearchHit represents a single hit in search results.
type SearchHit struct {
	ID     string          `json:"_id"`
	Index  string          `json:"_index"`
	Score  *float64        `json:"_score"`
	Source json.RawMessage `json:"_source"`
	Sort   []any           `json:"sort,omitempty"`
}

// Search executes a search request against the specified index pattern.
// withTenantFilter wraps query with a bool.filter that ANDs a tenantId term
// filter, so a tenant only sees its own documents. An empty query becomes a
// bare tenant filter (match all → tenant filter).
//
// The term targets tenantId.keyword: tenantId is dynamically mapped as text
// (with a .keyword sub-field) rather than keyword like appId (which has an
// index-template mapping). A term query on the analyzed text field would not
// exact-match the raw tenant ID.
func withTenantFilter(query map[string]any, tenantID string) map[string]any {
	term := map[string]any{"term": map[string]any{"tenantId.keyword": tenantID}}
	if len(query) == 0 {
		return map[string]any{"bool": map[string]any{"filter": []any{term}}}
	}
	return map[string]any{"bool": map[string]any{"filter": []any{query, term}}}
}

// searchTenantID resolves the tenant filter for any ES query. Tenant isolation
// is an abstraction-layer concern: callers pass a public query model and do not
// need to know which backend is configured. An explicit SearchRequest.TenantID
// wins; otherwise fall back to the authenticated tenant in ctx (reader methods
// whose local query types lack a TenantID field). A background ctx stays global.
func searchTenantID(ctx context.Context, req *SearchRequest) string {
	if req.TenantID != "" {
		return req.TenantID
	}
	return tenantctx.TenantIDFromContext(ctx)
}

func (c *Client) Search(ctx context.Context, indexPattern string, req *SearchRequest) (out *SearchResponse, err error) {
	if tenantID := searchTenantID(ctx, req); tenantID != "" {
		req.Query = withTenantFilter(req.Query, tenantID)
	}
	body, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal search request: %w", err)
	}

	path := fmt.Sprintf("/%s/_search", indexPattern)
	ctx, span := storagetrace.Start(ctx, "elasticsearch.search", storagetrace.Attrs{
		System: "elasticsearch", Operation: "search", Path: path, Method: http.MethodPost,
		BodySize: len(body),
		Extra: []attribute.KeyValue{
			attribute.String("db.namespace", indexPattern),
			attribute.Int("storage.query.size", req.Size),
		},
	})
	statusCode := 0
	defer func() {
		storagetrace.Finish(span, statusCode, err)
		span.End()
	}()
	resp, err := c.doRequest(ctx, http.MethodPost, path, body)
	if err != nil {
		return nil, fmt.Errorf("search request failed: %w", err)
	}
	defer resp.Body.Close()
	statusCode = resp.StatusCode

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read search response: %w", err)
	}

	if resp.StatusCode >= 400 {
		// A concrete (non-wildcard) index that does not exist returns 404 with
		// error.type == "index_not_found_exception". Translate it to the sentinel
		// so readers can fall back via errors.Is. (A wildcard matching nothing
		// returns 200 with empty hits, so this only fires for a named index.)
		if resp.StatusCode == http.StatusNotFound && esIndexNotFound(respBody) {
			return nil, ErrESIndexNotFound
		}
		return nil, fmt.Errorf("search returned status %d: %s", resp.StatusCode, string(respBody))
	}

	var searchResp SearchResponse
	if err := json.Unmarshal(respBody, &searchResp); err != nil {
		return nil, fmt.Errorf("failed to decode search response: %w", err)
	}
	return &searchResp, nil
}

// MultiSearch executes multiple search requests in a single call (msearch API).
func (c *Client) MultiSearch(ctx context.Context, requests []MultiSearchItem) (out []SearchResponse, err error) {
	var ndjson []byte
	for _, item := range requests {
		header, err := json.Marshal(map[string]any{"index": item.Index})
		if err != nil {
			return nil, fmt.Errorf("failed to marshal msearch header: %w", err)
		}
		body, err := json.Marshal(item.Body)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal msearch body: %w", err)
		}
		ndjson = append(ndjson, header...)
		ndjson = append(ndjson, '\n')
		ndjson = append(ndjson, body...)
		ndjson = append(ndjson, '\n')
	}

	ctx, span := storagetrace.Start(ctx, "elasticsearch.msearch", storagetrace.Attrs{
		System: "elasticsearch", Operation: "msearch", Path: "/_msearch", Method: http.MethodPost,
		BodySize: len(ndjson),
		Extra:    []attribute.KeyValue{attribute.Int("storage.query.requests", len(requests))},
	})
	statusCode := 0
	defer func() {
		storagetrace.Finish(span, statusCode, err)
		span.End()
	}()
	resp, err := c.doRequest(ctx, http.MethodPost, "/_msearch", ndjson)
	if err != nil {
		return nil, fmt.Errorf("msearch request failed: %w", err)
	}
	defer resp.Body.Close()
	statusCode = resp.StatusCode

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read msearch response: %w", err)
	}

	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("msearch returned status %d: %s", resp.StatusCode, string(respBody))
	}

	var msearchResp struct {
		Responses []SearchResponse `json:"responses"`
	}
	if err := json.Unmarshal(respBody, &msearchResp); err != nil {
		return nil, fmt.Errorf("failed to decode msearch response: %w", err)
	}
	return msearchResp.Responses, nil
}

// MultiSearchItem represents a single search within a multi-search request.
type MultiSearchItem struct {
	Index string
	Body  *SearchRequest
}

// esIndexNotFound reports whether an ES error body carries the
// index_not_found_exception type (a named index that does not exist).
func esIndexNotFound(body []byte) bool {
	var e struct {
		Error struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	return json.Unmarshal(body, &e) == nil && e.Error.Type == "index_not_found_exception"
}
