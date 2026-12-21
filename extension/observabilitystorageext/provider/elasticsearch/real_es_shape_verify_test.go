// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

// TestRealES_MixedAttributeShapes is an opt-in real-cluster verification of the
// mapper_parsing_exception fix. It never runs in the normal unit suite:
//
//	REAL_ES_VERIFY=1 REAL_ES_CONFIG=/path/to/config/build/config.yaml \
//	  go test ./extension/observabilitystorageext/provider/elasticsearch/ -run TestRealES_MixedAttributeShapes -v
//
// Credentials are read at runtime from the gitignored config, never stored in
// the repository. The test creates and deletes its own throwaway indices.
func TestRealES_MixedAttributeShapes(t *testing.T) {
	if os.Getenv("REAL_ES_VERIFY") != "1" {
		t.Skip("set REAL_ES_VERIFY=1 to run against the real ES cluster")
	}
	cfgPath := os.Getenv("REAL_ES_CONFIG")
	require.NotEmpty(t, cfgPath)
	raw, err := os.ReadFile(cfgPath)
	require.NoError(t, err)
	addrRe := regexp.MustCompile(`(?m)^\s*-\s*"?([^"\s]*https?://[^"\s]+)"?\s*$`)
	userRe := regexp.MustCompile(`(?m)^\s*username:\s*"([^"]*)"`)
	passRe := regexp.MustCompile(`(?m)^\s*password:\s*"([^"]*)"`)
	// Scope every lookup to the elasticsearch block: earlier sections also
	// contain username/password keys (empty by default).
	start := bytes.Index(raw, []byte("elasticsearch:"))
	require.GreaterOrEqual(t, start, 0)
	esBlock := raw[start:]
	m := addrRe.FindSubmatch(esBlock)
	require.NotNil(t, m, "ES address not found in config")
	u := userRe.FindSubmatch(esBlock)
	p := passRe.FindSubmatch(esBlock)
	cfg := &Config{Addresses: []string{string(m[1])}, BatchSize: 100,
		FlushInterval: time.Second, MaxRetries: 1}
	if u != nil && p != nil {
		cfg.Username, cfg.Password = string(u[1]), string(p[1])
	}
	client, err := NewClient(cfg, zaptest.NewLogger(t))
	require.NoError(t, err)
	ctx := context.Background()

	request := func(method, path string, body []byte) []byte {
		resp, err := client.doRequest(ctx, method, path, body)
		require.NoError(t, err)
		defer resp.Body.Close()
		out, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Less(t, resp.StatusCode, 400, "ES %s %s: %s", method, path, out)
		return out
	}

	suffix := fmt.Sprintf("%d", time.Now().Unix())
	legacy := "otel-shape-verify-legacy-" + suffix
	fresh := "otel-shape-verify-fresh-" + suffix
	defer func() {
		// Cleanup is best-effort: a failed setup may have created no index.
		for _, idx := range []string{legacy, fresh} {
			resp, err := client.doRequest(ctx, http.MethodDelete, "/"+idx, nil)
			if err == nil {
				resp.Body.Close()
			}
		}
	}()
	mapping, err := json.Marshal(map[string]any{"mappings": map[string]any{
		"dynamic_templates": []any{map[string]any{"strings_as_keyword": map[string]any{
			"match_mapping_type": "string",
			"mapping": map[string]any{"type": "text", "fields": map[string]any{
				"keyword": map[string]any{"type": "keyword", "ignore_above": 256}}},
		}}},
		"properties": map[string]any{
			"attributes": map[string]any{"type": "object", "dynamic": true},
			"resource":   map[string]any{"type": "object", "dynamic": true},
		},
	}})
	require.NoError(t, err)
	for _, idx := range []string{legacy, fresh} {
		request(http.MethodPut, "/"+idx, mapping)
	}

	// 1) Reproduce the historical mapping: admin=boolean, error=object.
	legacyDoc := []byte(`{"index":{"_index":"` + legacy + `"}}` + "\n" +
		`{"attributes":{"admin":true,"error":{"type":"boom"}}}` + "\n")
	resp, err := client.BulkIndex(ctx, legacyDoc)
	require.NoError(t, err)
	require.False(t, resp.Errors, "legacy seeding bulk must succeed: %+v", resp.Items)
	request(http.MethodPost, "/"+legacy+"/_refresh", nil)

	// 2) Canonical write path into the legacy-mapped index: ES rejects the
	//    conflicting fields, and repair must keep the rest of the document.
	buf := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "trace")
	require.NoError(t, buf.Add(ctx, legacy, map[string]any{
		"startUnixNano": int64(1766275200123456789),
		"attributes": map[string]any{
			"admin": "elasticsearch", "error": "concrete", "service": "keep-me",
		},
	}))
	require.NoError(t, buf.Flush(ctx))
	request(http.MethodPost, "/"+legacy+"/_refresh", nil)
	search := request(http.MethodPost, "/"+legacy+"/_search", []byte(`{"query":{"term":{"attributes.service.keyword":"keep-me"}}}`))
	var found struct {
		Hits struct {
			Total struct{ Value int `json:"value"` } `json:"total"`
			Hits  []struct {
				Source map[string]any `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}
	searchDec := json.NewDecoder(bytes.NewReader(search))
	searchDec.UseNumber()
	require.NoError(t, searchDec.Decode(&found))
	require.Equal(t, 1, found.Hits.Total.Value, "the span must survive with its non-conflicting attribute: %s", search)
	src := found.Hits.Hits[0].Source
	require.Equal(t, "1766275200123456789", fmt.Sprint(src["startUnixNano"]))
	attrs := src["attributes"].(map[string]any)
	require.Equal(t, "keep-me", attrs["service"])
	require.NotContains(t, attrs, "admin")
	require.NotContains(t, attrs, "error")

	// 2b) Same historical conflict through the log-signal buffer: the repair
	//     path is shared, so log documents must be preserved too.
	bufLog := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "log")
	require.NoError(t, bufLog.Add(ctx, legacy, map[string]any{
		"timeUnixNano": int64(1766275200123456790),
		"attributes":   map[string]any{"admin": "elasticsearch", "service": "keep-log"},
	}))
	require.NoError(t, bufLog.Flush(ctx))
	request(http.MethodPost, "/"+legacy+"/_refresh", nil)
	logSearch := request(http.MethodPost, "/"+legacy+"/_search",
		[]byte(`{"query":{"term":{"attributes.service.keyword":"keep-log"}}}`))
	var logFound struct {
		Hits struct{ Total struct{ Value int `json:"value"` } `json:"total"` } `json:"hits"`
	}
	require.NoError(t, json.Unmarshal(logSearch, &logFound))
	require.Equal(t, 1, logFound.Hits.Total.Value, "the log record must survive repair: %s", logSearch)

	// 3) Fresh index: mixed producer types must never create a conflict.
	buf2 := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "trace")
	require.NoError(t, buf2.Add(ctx, fresh, map[string]any{"attributes": map[string]any{"admin": true, "service": "svc-a"}}))
	require.NoError(t, buf2.Add(ctx, fresh, map[string]any{"attributes": map[string]any{"admin": "elasticsearch", "service": "svc-b"}}))
	require.NoError(t, buf2.Flush(ctx))
	request(http.MethodPost, "/"+fresh+"/_refresh", nil)
	count := request(http.MethodGet, "/"+fresh+"/_count", nil)
	var c struct{ Count int `json:"count"` }
	require.NoError(t, json.Unmarshal(count, &c))
	require.Equal(t, 2, c.Count, "both mixed-type spans must be indexed: %s", count)
	fields := request(http.MethodGet, "/"+fresh+"/_mapping/field/attributes.admin", nil)
	require.Contains(t, string(fields), `"text"`, "unknown attributes must be text+keyword, not boolean: %s", fields)
	require.True(t, bytes.Contains(fields, []byte(`"keyword"`)))
	t.Logf("REAL_ES_OK legacy_repaired=1 fresh_mixed=2 admin_mapping=%s", fields)
}
