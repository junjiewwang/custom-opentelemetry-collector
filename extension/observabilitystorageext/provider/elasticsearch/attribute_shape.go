// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package elasticsearch

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

// dynamicAttributeTypes lists the attributes.* / resource.* fields that the
// read side (aggregatableFields in field_type.go) treats as ES numeric/bool
// fields, i.e. fields queried WITHOUT a .keyword suffix. Write-side
// canonicalization must keep exactly those fields numeric/bool; every other
// attribute leaf is normalized to a string so ES dynamic mapping cannot lock
// it into boolean/long/object based on whichever document arrives first.
//
// This is the write-side counterpart of the strings_as_keyword dynamic
// template (admin.go) and of needsKeyword(): a field not listed here is
// assumed to be text+keyword by the readers, so storing it as a string makes
// the mapping match that assumption instead of silently breaking aggregations.
var dynamicAttributeTypes = map[string]string{
	FieldAttributes + ".thread.id":                          "long",
	FieldAttributes + ".order_error":                        "boolean",
	FieldAttributes + ".rpc.grpc_status_code":               "long",
	FieldAttributes + ".server.port":                        "long",
	FieldAttributes + ".network.peer_port":                  "long",
	FieldAttributes + ".messaging.kafka_message_offset":     "long",
	FieldAttributes + ".messaging.message_body_size":        "long",
	FieldAttributes + ".messaging.destination_partition_id": "long",
	FieldAttributes + ".http.status_code":                   "long",
	FieldAttributes + ".http.response_status_code":          "long",
	FieldResource + ".process.pid":                          "long",
}

// canonicalizeBulkDoc normalizes attribute shapes before an ES bulk write.
// The document is decoded with json.Number so nanosecond timestamps and other
// int64 values keep their exact digits (a float64 round trip would corrupt
// them). Only trace/log documents carry dynamic attribute maps; metric docs and
// scripted upserts are returned unchanged.
func canonicalizeBulkDoc(docBytes []byte, signal string) ([]byte, error) {
	if signal != "trace" && signal != "log" {
		return docBytes, nil
	}
	dec := json.NewDecoder(bytes.NewReader(docBytes))
	dec.UseNumber()
	var doc map[string]any
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	canonicalizeDocShape(doc, signal)
	return json.Marshal(doc)
}

// canonicalizeDocShape walks top-level and event/link attribute maps.
func canonicalizeDocShape(doc map[string]any, signal string) {
	if attrs, ok := asMap(doc[FieldAttributes]); ok {
		canonicalizeAttributeMap(attrs, signal, FieldAttributes)
	}
	if res, ok := asMap(doc[FieldResource]); ok {
		canonicalizeAttributeMap(res, signal, FieldResource)
	}
	for _, key := range []string{FieldEvents, FieldLinks} {
		items, ok := doc[key].([]any)
		if !ok {
			continue
		}
		for _, item := range items {
			m, ok := asMap(item)
			if !ok {
				continue
			}
			if attrs, ok := asMap(m[FieldAttributes]); ok {
				// Events/links attributes are queried as <key>.attributes.<field>;
				// they have no numeric registry entries, so all leaves are strings.
				canonicalizeAttributeMap(attrs, signal, key+"."+FieldAttributes)
			}
		}
	}
}

func canonicalizeAttributeMap(attrs map[string]any, signal, esPrefix string) {
	for k, v := range attrs {
		path := esPrefix + "." + k
		if typ := dynamicAttributeTypes[path]; typ != "" && aggregatableFields[signal][path] {
			attrs[k] = coerceDynamicType(v, typ)
		} else {
			attrs[k] = attributeString(v)
		}
	}
}

// coerceDynamicType keeps registry fields numeric/bool even when a producer
// emits them as strings. Values that cannot be coerced fall back to their
// string form; the bulk repair path then protects the rest of the document.
func coerceDynamicType(v any, typ string) any {
	switch typ {
	case "boolean":
		switch x := v.(type) {
		case bool:
			return x
		case string:
			if b, err := strconv.ParseBool(x); err == nil {
				return b
			}
		case json.Number:
			if n, err := strconv.ParseInt(x.String(), 10, 64); err == nil && (n == 0 || n == 1) {
				return n == 1
			}
		}
	case "long":
		switch x := v.(type) {
		case json.Number:
			if n, err := strconv.ParseInt(x.String(), 10, 64); err == nil {
				return n
			}
		case string:
			if n, err := strconv.ParseInt(strings.TrimSpace(x), 10, 64); err == nil {
				return n
			}
		case float64:
			if n := int64(x); float64(n) == x {
				return n
			}
		case int64, int:
			return x
		case bool:
			// A boolean in a numeric field is a producer bug; stringify to avoid
			// silently turning true into 1.
			return attributeString(x)
		}
	}
	return attributeString(v)
}

// attributeString maps any OTel attribute leaf to a string, preserving the
// value instead of dropping it. Nested maps/slices (already flattened by
// storedmodel for top-level attributes) are JSON-encoded, which also prevents
// ES from creating an object mapping for a scalar field.
func attributeString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case json.Number:
		return x.String()
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case float32:
		return strconv.FormatFloat(float64(x), 'f', -1, 32)
	case int64:
		return strconv.FormatInt(x, 10)
	case int:
		return strconv.FormatInt(int64(x), 10)
	default:
		if encoded, err := json.Marshal(x); err == nil {
			return string(encoded)
		}
		return ""
	}
}

func asMap(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

// dropConflictingField removes the ES field named in a mapper_parsing_exception
// reason from an already-decoded document. Supports both literal dotted keys
// (attributes["http.status_code"]) and nested objects, and returns false when
// the field was not present.
func dropConflictingField(doc map[string]any, esField string) bool {
	parts := strings.Split(esField, ".")
	if len(parts) == 0 {
		return false
	}
	var node map[string]any = doc
	for i, part := range parts {
		last := i == len(parts)-1
		if last {
			if _, ok := node[part]; ok {
				delete(node, part)
				return true
			}
			// Flattened attributes keep the rest of the dotted path in the key.
			literal := strings.Join(parts[i:], ".")
			if _, ok := node[literal]; ok {
				delete(node, literal)
				return true
			}
			// Prefix keys below an object-mapped field (e.g. error.type when
			// the exception names attributes.error): remove all of them.
			prefixed := keysWithPrefix(node, part+".")
			for _, k := range prefixed {
				delete(node, k)
			}
			return len(prefixed) > 0
		}
		child, ok := asMap(node[part])
		if !ok {
			// Dotted keys live inside the parent map rather than in nested maps.
			literal := strings.Join(parts[i:], ".")
			if _, ok := node[literal]; ok {
				delete(node, literal)
				return true
			}
			return false
		}
		node = child
	}
	return false
}

func keysWithPrefix(m map[string]any, prefix string) []string {
	var out []string
	for k := range m {
		if strings.HasPrefix(k, prefix) {
			out = append(out, k)
		}
	}
	return out
}

// mapperConflictField extracts the field path from ES mapper_parsing_exception
// reasons, e.g. "failed to parse field [attributes.admin] of type [boolean]"
// or "object mapping for [attributes.error] tried to parse field [error] ...".
func mapperConflictField(reason string) string {
	start := strings.IndexByte(reason, '[')
	if start < 0 {
		return ""
	}
	end := strings.IndexByte(reason[start+1:], ']')
	if end < 0 {
		return ""
	}
	field := reason[start+1 : start+1+end]
	if !strings.HasPrefix(field, FieldAttributes+".") &&
		!strings.HasPrefix(field, FieldResource+".") &&
		!strings.HasPrefix(field, FieldEvents+".") &&
		!strings.HasPrefix(field, FieldLinks+".") {
		return ""
	}
	return field
}
