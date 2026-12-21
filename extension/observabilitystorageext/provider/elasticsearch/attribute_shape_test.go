// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

func TestDynamicAttributeTypes_MatchReadSide(t *testing.T) {
	// Write-side numeric/bool exceptions must stay in lockstep with the read
	// side's aggregatableFields, otherwise a field could be stored as text
	// while readers query it without .keyword (or vice versa).
	for path := range dynamicAttributeTypes {
		assert.True(t, aggregatableFields["trace"][path] || aggregatableFields["log"][path],
			"%s is not an aggregatable field for either signal", path)
	}
	for _, path := range []string{
		"attributes.thread.id", "attributes.order_error", "attributes.http.status_code",
		"attributes.http.response_status_code", "resource.process.pid",
	} {
		assert.Contains(t, dynamicAttributeTypes, path, "numeric/bool registry drift")
	}
}

func BenchmarkCanonicalizeBulkDoc(b *testing.B) {
	doc := []byte(`{"startUnixNano":1766275200123456789,"attributes":{"admin":true,"service":"elasticsearch","http.status_code":200,"tags":["a","b"]},"resource":{"process.pid":1234}}`)
	for i := 0; i < b.N; i++ {
		if _, err := canonicalizeBulkDoc(doc, "trace"); err != nil {
			b.Fatal(err)
		}
	}
}

func TestCanonicalizeBulkDoc_AttributeTypesAndInt64(t *testing.T) {
	doc := []byte(`{"startUnixNano":1766275200123456789,"attributes":{"admin":true,"service":"elasticsearch","http.status_code":200,"thread.id":"42","tags":["a","b"]},"resource":{"process.pid":1234,"host.name":"h"},"events":[{"attributes":{"flag":false}}]}`)
	out, err := canonicalizeBulkDoc(doc, "trace")
	require.NoError(t, err)
	dec := json.NewDecoder(bytes.NewReader(out))
	dec.UseNumber()
	var got map[string]any
	require.NoError(t, dec.Decode(&got))
	assert.Equal(t, "1766275200123456789", string(got["startUnixNano"].(json.Number)), "nanosecond timestamps must not lose precision")
	attrs := got["attributes"].(map[string]any)
	assert.Equal(t, "true", attrs["admin"], "unknown boolean attribute must be a string, not a future boolean mapping")
	assert.Equal(t, "elasticsearch", attrs["service"])
	assert.Equal(t, "42", string(attrs["thread.id"].(json.Number)), "registry numeric fields stay numeric")
	assert.Equal(t, "200", string(attrs["http.status_code"].(json.Number)))
	assert.Equal(t, `["a","b"]`, attrs["tags"], "slices cannot create object mappings")
	res := got["resource"].(map[string]any)
	assert.Equal(t, "1234", string(res["process.pid"].(json.Number)))
	assert.Equal(t, "h", res["host.name"])
	event := got["events"].([]any)[0].(map[string]any)["attributes"].(map[string]any)
	assert.Equal(t, "false", event["flag"])
}

func TestCanonicalizeBulkDoc_LogSignalStringifiesUnknownAttributes(t *testing.T) {
	out, err := canonicalizeBulkDoc([]byte(`{"attributes":{"http.status_code":200,"admin":true}}`), "log")
	require.NoError(t, err)
	var got map[string]any
	require.NoError(t, json.Unmarshal(out, &got))
	attrs := got["attributes"].(map[string]any)
	// log has no dynamic numeric attribute registry entries, so all leaves are strings.
	assert.Equal(t, "200", attrs["http.status_code"])
	assert.Equal(t, "true", attrs["admin"])
}

func TestCanonicalizeBulkDoc_LeavesMetricUnchanged(t *testing.T) {
	doc := []byte(`{"attributes":{"admin":true}}`)
	out, err := canonicalizeBulkDoc(doc, "metric")
	require.NoError(t, err)
	assert.Equal(t, doc, out)
}

func TestMapperConflictField(t *testing.T) {
	assert.Equal(t, "attributes.admin", mapperConflictField("failed to parse field [attributes.admin] of type [boolean] in document with id 'x'"))
	assert.Equal(t, "attributes.error", mapperConflictField("object mapping for [attributes.error] tried to parse field [error] as object, but found a concrete value"))
	assert.Equal(t, "", mapperConflictField("failed to parse field [durationNano]"))
	assert.Equal(t, "", mapperConflictField("no field here"))
}

func TestDropConflictingField_LiteralDottedKeyAndObjectPrefix(t *testing.T) {
	doc := map[string]any{"attributes": map[string]any{"admin": "true", "error.type": "boom", "error.code": "42", "keep": "yes"}}
	assert.True(t, dropConflictingField(doc, "attributes.admin"))
	assert.False(t, dropConflictingField(doc, "attributes.admin"))
	attrs := doc["attributes"].(map[string]any)
	assert.Equal(t, "yes", attrs["keep"])
	assert.True(t, dropConflictingField(doc, "attributes.error"))
	assert.NotContains(t, attrs, "error.type")
	assert.NotContains(t, attrs, "error.code")
	assert.Equal(t, "yes", attrs["keep"])
}

// TestBulkBuffer_RepairsMapperParsingConflict simulates a mixed-shape stream:
// ES rejects one item because attributes.error was historically mapped as an
// object; the buffer must retry that item without the conflicting field and
// keep every other attribute, while new writes are canonicalized to strings.
func TestBulkBuffer_RepairsMapperParsingConflict(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	server := newMockESServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			// Mapping-aware repair asks ES for this index's current field types.
			json.NewEncoder(w).Encode(map[string]any{"idx": map[string]any{
				"mappings": map[string]any{"properties": map[string]any{}}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(raw))
		call := len(bodies)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if call == 1 {
			json.NewEncoder(w).Encode(map[string]any{"took": 1, "errors": true, "items": []any{
				map[string]any{"index": map[string]any{"status": 400, "error": map[string]any{
					"type": "mapper_parsing_exception",
					"reason": "object mapping for [attributes.error] tried to parse field [error] as object, but found a concrete value"}}},
			}})
			return
		}
		json.NewEncoder(w).Encode(BulkResponse{Took: 1, Errors: false,
			Items: []BulkItem{{Index: &BulkItemResponse{ID: "repaired", Result: "created", Status: 201}}}})
	})
	defer server.Close()
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zaptest.NewLogger(t))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "trace")

	require.NoError(t, buf.Add(context.Background(), "idx", map[string]any{
		"startUnixNano": int64(1766275200123456789),
		"attributes": map[string]any{
			"admin":      true,
			"error.type": "boom",
			"service":    "elasticsearch",
		},
	}))
	require.NoError(t, buf.Flush(context.Background()))

	mu.Lock()
	defer mu.Unlock()
	require.Len(t, bodies, 2, "one original bulk plus one repair bulk")
	firstLines := strings.Split(strings.TrimSuffix(bodies[0], "\n"), "\n")
	require.Len(t, firstLines, 2)
	var first map[string]any
	dec := json.NewDecoder(strings.NewReader(firstLines[1]))
	dec.UseNumber()
	require.NoError(t, dec.Decode(&first))
	attrs := first["attributes"].(map[string]any)
	assert.Equal(t, "true", attrs["admin"], "new writes must not create boolean mappings")
	assert.Equal(t, "1766275200123456789", string(first["startUnixNano"].(json.Number)))

	repairLines := strings.Split(strings.TrimSuffix(bodies[1], "\n"), "\n")
	require.Len(t, repairLines, 2)
	var repaired map[string]any
	require.NoError(t, json.Unmarshal([]byte(repairLines[1]), &repaired))
	repairedAttrs := repaired["attributes"].(map[string]any)
	assert.NotContains(t, repairedAttrs, "error.type", "conflicting field must be stripped")
	assert.Equal(t, "true", repairedAttrs["admin"])
	assert.Equal(t, "elasticsearch", repairedAttrs["service"])
	assert.Equal(t, "1766275200123456789", string(first["startUnixNano"].(json.Number)))
}

// TestBulkBuffer_RepairsSparseConflicts guards the NDJSON item-index mapping:
// conflicts can be anywhere in a large batch, not only at index 0.
func TestBulkBuffer_RepairsSparseConflicts(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	server := newMockESServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			// Mapping-aware repair asks ES for this index's current field types.
			json.NewEncoder(w).Encode(map[string]any{"idx": map[string]any{
				"mappings": map[string]any{"properties": map[string]any{}}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(raw))
		call := len(bodies)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if call == 1 {
			fail := func(i int) any {
				return map[string]any{"index": map[string]any{"error": map[string]any{
					"type": "mapper_parsing_exception",
					"reason": "failed to parse field [attributes.admin] of type [boolean]"}}}
			}
			items := make([]any, 173)
			for i := range items {
				items[i] = map[string]any{"index": map[string]any{"status": 201, "result": "created"}}
			}
			items[40], items[120] = fail(40), fail(120)
			json.NewEncoder(w).Encode(map[string]any{"took": 1, "errors": true, "items": items})
			return
		}
		items := make([]BulkItem, 2)
		items[0].Index = &BulkItemResponse{Status: 201}
		items[1].Index = &BulkItemResponse{Status: 201}
		json.NewEncoder(w).Encode(BulkResponse{Took: 1, Errors: false, Items: items})
	})
	defer server.Close()
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 1000
	client, err := NewClient(cfg, zaptest.NewLogger(t))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "log")
	for i := 0; i < 173; i++ {
		attrs := map[string]any{"service": "svc"}
		if i == 40 || i == 120 {
			attrs["admin"] = "elasticsearch"
		}
		require.NoError(t, buf.Add(context.Background(), "idx", map[string]any{"attributes": attrs}))
	}
	require.NoError(t, buf.Flush(context.Background()))
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, bodies, 2)
	repair := strings.Split(strings.TrimSuffix(bodies[1], "\n"), "\n")
	require.Len(t, repair, 4, "exactly the two conflicting documents are re-sent")
	for _, line := range []string{repair[1], repair[3]} {
		var doc map[string]any
		require.NoError(t, json.Unmarshal([]byte(line), &doc))
		assert.Equal(t, map[string]any{"service": "svc"}, doc["attributes"])
	}
}

// TestBulkBuffer_RepairsLegacyIndexWithManyTypedFields mirrors the production
// log index: dozens of attributes were historically mapped as boolean/long, so
// one canonical string document conflicts on many fields at once. A single
// mapping-aware repair pass must strip all of them and keep the text fields.
func TestBulkBuffer_RepairsLegacyIndexWithManyTypedFields(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	server := newMockESServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			props := map[string]any{}
			for _, k := range []string{"admin", "cache_enabled", "dry_run"} {
				props[k] = map[string]any{"type": "boolean"}
			}
			for _, k := range []string{"check_interval", "max_sessions"} {
				props[k] = map[string]any{"type": "long"}
			}
			props["error"] = map[string]any{"properties": map[string]any{"type": map[string]any{"type": "text"}}}
			props["service"] = map[string]any{"type": "text"}
			json.NewEncoder(w).Encode(map[string]any{"idx": map[string]any{
				"mappings": map[string]any{"properties": map[string]any{
					"attributes": map[string]any{"properties": props}}}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(raw))
		call := len(bodies)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if call == 1 {
			json.NewEncoder(w).Encode(map[string]any{"took": 1, "errors": true, "items": []any{
				map[string]any{"index": map[string]any{"error": map[string]any{
					"type": "mapper_parsing_exception",
					"reason": "failed to parse field [attributes.admin] of type [boolean]"}}},
			}})
			return
		}
		json.NewEncoder(w).Encode(BulkResponse{Took: 1, Errors: false,
			Items: []BulkItem{{Index: &BulkItemResponse{Status: 201}}}})
	})
	defer server.Close()
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zaptest.NewLogger(t))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "log")
	require.NoError(t, buf.Add(context.Background(), "idx", map[string]any{"attributes": map[string]any{
		"admin": true, "cache_enabled": true, "dry_run": false, "check_interval": 42,
		"max_sessions": 7, "error.type": "boom", "service": "keep-me",
	}}))
	require.NoError(t, buf.Flush(context.Background()))
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, bodies, 2, "mapping-aware repair needs one bulk retry")
	lines := strings.Split(strings.TrimSuffix(bodies[1], "\n"), "\n")
	require.Len(t, lines, 2)
	var doc map[string]any
	require.NoError(t, json.Unmarshal([]byte(lines[1]), &doc))
	assert.Equal(t, map[string]any{"service": "keep-me"}, doc["attributes"])
}

// TestBulkBuffer_RepairsMultipleMapperParsingConflicts proves one document can
// conflict on several legacy fields: each repair pass strips the field named
// by ES, and the span survives with its remaining attributes.
func TestBulkBuffer_RepairsMultipleMapperParsingConflicts(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	errResp := func(reason string) map[string]any {
		return map[string]any{"took": 1, "errors": true, "items": []any{
			map[string]any{"index": map[string]any{"status": 400, "error": map[string]any{
				"type": "mapper_parsing_exception", "reason": reason}}},
		}}
	}
	server := newMockESServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			// Mapping-aware repair asks ES for this index's current field types.
			json.NewEncoder(w).Encode(map[string]any{"idx": map[string]any{
				"mappings": map[string]any{"properties": map[string]any{}}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(raw))
		call := len(bodies)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch call {
		case 1:
			json.NewEncoder(w).Encode(errResp("failed to parse field [attributes.admin] of type [boolean]"))
		case 2:
			json.NewEncoder(w).Encode(errResp("object mapping for [attributes.error] tried to parse field [error] as object"))
		default:
			json.NewEncoder(w).Encode(BulkResponse{Took: 1, Errors: false,
				Items: []BulkItem{{Index: &BulkItemResponse{ID: "ok", Result: "created", Status: 201}}}})
		}
	})
	defer server.Close()
	cfg := newTestConfig([]string{server.URL})
	cfg.BatchSize = 100
	client, err := NewClient(cfg, zaptest.NewLogger(t))
	require.NoError(t, err)
	buf := newBulkBuffer(client, cfg, zaptest.NewLogger(t), "trace")
	require.NoError(t, buf.Add(context.Background(), "idx", map[string]any{
		"attributes": map[string]any{"admin": true, "error.type": "boom", "service": "elasticsearch"},
	}))
	require.NoError(t, buf.Flush(context.Background()))
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, bodies, 3)
	last := strings.Split(strings.TrimSuffix(bodies[2], "\n"), "\n")
	require.Len(t, last, 2)
	var final map[string]any
	require.NoError(t, json.Unmarshal([]byte(last[1]), &final))
	assert.Equal(t, map[string]any{"service": "elasticsearch"}, final["attributes"])
}
