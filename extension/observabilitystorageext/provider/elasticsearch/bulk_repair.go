// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"sort"

	"go.uber.org/zap"
)

// repairMappingConflicts re-sends only the bulk items that ES rejected with
// mapper_parsing_exception, after removing the conflicting attributes.* /
// resource.* field. Existing indices keep their historical mapping (an OTel
// attribute key may have been mapped as object before another producer used it
// as a scalar), so re-indexing the whole document without that one field is the
// only way to preserve it without changing mappings or Tempo query semantics.
//
// The bulk NDJSON is action line + document line per item; resp.Items order
// matches request order, so conflict index i maps to lines 2i and 2i+1. One
// document can conflict on several legacy fields, so removal is repeated until
// the repair bulk succeeds (bounded to avoid a broken producer looping forever).
func (b *bulkBuffer) repairMappingConflicts(ctx context.Context, data []byte, conflicts map[int]string) (int, int, int, int) {
	total := len(conflicts)
	if total == 0 {
		return 0, 0, 0, 0
	}
	const maxPasses = 3
	lines := bytes.Split(data, []byte{'\n'})
	type repairDoc struct {
		action []byte
		doc    map[string]any
	}
	docs := make(map[int]*repairDoc)
	apply := func(conflictFields map[int]string) {
		for i, field := range conflictFields {
			actionIdx, docIdx := 2*i, 2*i+1
			if field == "" || docIdx >= len(lines) {
				continue
			}
			action := lines[actionIdx]
			// Scripted upserts have a script+upsert body, not a plain document;
			// they never produce dynamic attribute mapping conflicts.
			if !bytes.Contains(action, []byte(`"index"`)) && !bytes.Contains(action, []byte(`"create"`)) {
				continue
			}
			entry, ok := docs[i]
			if !ok {
				dec := json.NewDecoder(bytes.NewReader(lines[docIdx]))
				dec.UseNumber()
				var doc map[string]any
				if err := dec.Decode(&doc); err != nil {
					b.logger.Warn("Bulk mapping repair could not decode document",
						zap.String("signal", b.signal), zap.Int("item", i), zap.Error(err))
					continue
				}
				entry = &repairDoc{action: action, doc: doc}
				docs[i] = entry
			}
			if !dropConflictingField(entry.doc, field) {
				// The named field is not in this document (ES may name an object
				// prefix); nothing safe to strip, keep the original drop visible.
				delete(docs, i)
			}
		}
	}
	apply(conflicts)
	// A single document can collide with many legacy mappings at once (the
	// production log index has dozens of boolean/long attributes). Ask ES for
	// that index's mapping once and strip every conflicting attribute in the
	// same repair pass instead of discovering them one HTTP round trip at a time.
	indexCache := make(map[string][]string)
	for i := range docs {
		index := actionIndex(docs[i].action)
		if index == "" {
			continue
		}
		fields, ok := indexCache[index]
		if !ok {
			fields = b.legacyAttributeFields(ctx, index)
			indexCache[index] = fields
		}
		for _, field := range fields {
			dropConflictingField(docs[i].doc, field)
		}
	}
	attempted := len(docs)

	repaired := 0
	passes := 0
	for pass := 0; pass < maxPasses && len(docs) > 0; pass++ {
		passes++
		order := make([]int, 0, len(docs))
		for i := range docs {
			order = append(order, i)
		}
		sort.Ints(order)
		var out bytes.Buffer
		for _, i := range order {
			body, err := json.Marshal(docs[i].doc)
			if err != nil {
				delete(docs, i)
				continue
			}
			out.Write(docs[i].action)
			out.WriteByte('\n')
			out.Write(body)
			out.WriteByte('\n')
		}
		if out.Len() == 0 {
			break
		}
		resp, err := b.client.BulkIndex(ctx, out.Bytes())
		if err != nil {
			b.logger.Warn("Bulk mapping repair request failed",
				zap.String("signal", b.signal), zap.Int("attempted", len(order)), zap.Error(err))
			break
		}
		next := make(map[int]string)
		at := 0
		for _, i := range order {
			if _, ok := docs[i]; !ok {
				continue
			}
			if at >= len(resp.Items) {
				break
			}
			item := resp.Items[at]
			at++
			failed := false
			reason := ""
			for _, res := range []*BulkItemResponse{item.Index, item.Update, item.Create, item.Delete} {
				if res != nil && res.Error != nil {
					failed = true
					if res.Error.Type == "mapper_parsing_exception" {
						reason = mapperConflictField(res.Error.Reason)
					}
				}
			}
			if !failed {
				repaired++
				delete(docs, i)
			} else if reason != "" {
				next[i] = reason
			} else {
				// Non-mapping errors are not repairable by dropping a field.
				delete(docs, i)
			}
		}
		if len(next) == 0 {
			break
		}
		apply(next)
	}
	return repaired, total - repaired, attempted, passes
}

// actionIndex extracts the target _index from a bulk action line.
func actionIndex(action []byte) string {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(action, &m); err != nil {
		return ""
	}
	for _, verb := range []string{"index", "create", "update", "delete"} {
		meta, ok := m[verb]
		if !ok {
			continue
		}
		var fields struct {
			Index string `json:"_index"`
		}
		if err := json.Unmarshal(meta, &fields); err == nil {
			return fields.Index
		}
	}
	return ""
}

// legacyAttributeFields returns paths (attributes.*, resource.*) whose current
// ES mapping cannot accept our canonical string values: numeric/boolean/date
// scalars and object parents. Text+keyword fields are compatible and kept.
func (b *bulkBuffer) legacyAttributeFields(ctx context.Context, index string) []string {
	resp, err := b.client.doRequest(ctx, http.MethodGet, "/"+index+"/_mapping", nil)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil
	}
	var body map[string]struct {
		Mappings struct {
			Properties map[string]json.RawMessage `json:"properties"`
		} `json:"mappings"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil
	}
	var out []string
	for _, top := range []string{FieldAttributes, FieldResource} {
		raw, ok := body[index].Mappings.Properties[top]
		if !ok {
			continue
		}
		var holder struct {
			Properties map[string]json.RawMessage `json:"properties"`
		}
		if err := json.Unmarshal(raw, &holder); err != nil {
			continue
		}
		for key, def := range holder.Properties {
			collectIncompatible(top+"."+key, def, &out)
		}
	}
	return out
}

func collectIncompatible(path string, def json.RawMessage, out *[]string) {
	var node struct {
		Type       string                     `json:"type"`
		Properties map[string]json.RawMessage `json:"properties"`
	}
	if err := json.Unmarshal(def, &node); err != nil {
		return
	}
	if len(node.Properties) > 0 {
		// ES object: a scalar at this path conflicts; children may too.
		*out = append(*out, path)
		for k, child := range node.Properties {
			collectIncompatible(path+"."+k, child, out)
		}
		return
	}
	if node.Type != "" && node.Type != "text" && node.Type != "keyword" {
		*out = append(*out, path)
	}
}
