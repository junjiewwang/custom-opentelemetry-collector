// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The advanced Tags input is labelled "(JSON)" and its placeholder is an
// object; parseTraceQuery must turn that into the same map as key:value.
func TestParseTraceQueryTagsJSON(t *testing.T) {
	r := httptest.NewRequest("GET", "/api/v2/observability/traces?tags="+
		url.QueryEscape(`{"http.status_code":"200","retry":3,"cached":true,"nil":null}`), nil)
	query, err := parseTraceQuery(r)
	require.NoError(t, err)
	assert.Equal(t, map[string]string{
		"http.status_code": "200",
		"retry":            "3",
		"cached":           "true",
	}, query.Tags)
}

func TestParseTraceQueryTagsLegacyFormsStillWork(t *testing.T) {
	for _, raw := range []string{"http.status_code:200,env:prod", "http.status_code=200,env=prod"} {
		r := httptest.NewRequest("GET", "/api/v2/observability/traces?tags="+url.QueryEscape(raw), nil)
		query, err := parseTraceQuery(r)
		require.NoError(t, err)
		assert.Equal(t, map[string]string{"http.status_code": "200", "env": "prod"}, query.Tags)
	}
}

func TestParseTraceQueryRejectsInvalidTagsJSON(t *testing.T) {
	for _, raw := range []string{`{"http.status_code":`, `[1,2]`, `{"a":{"nested":1}}`} {
		r := httptest.NewRequest("GET", "/api/v2/observability/traces?tags="+url.QueryEscape(raw), nil)
		_, err := parseTraceQuery(r)
		if raw == `[1,2]` {
			// 非对象 JSON 不以 { 开头，沿用旧 key:value 解析（无匹配条件），不冒充 JSON 契约
			require.NoError(t, err)
			continue
		}
		require.Error(t, err, raw)
		assert.Contains(t, err.Error(), "invalid tags JSON")
	}
}

func TestParseTagsJSONSharedByOtherParsers(t *testing.T) {
	assert.Equal(t, map[string]string{"k": "v"}, parseTags(`{"k":"v"}`))
	assert.Equal(t, map[string]string{"k": "v"}, parseTags("k:v"))
}
