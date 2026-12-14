// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Ad hoc filter 变量栏的 != 条件通过 labelNot 传入，不能影响原有 labels 精确匹配。
func TestParseMetricRangeQueryLabelNot(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet,
		"/api/v2/observability/metrics/query_range?metric=m&labels=job:vm-self&labelNot=instance:127.0.0.1:8428,env:prod",
		nil)
	query := parseMetricRangeQuery(r)
	assert.Equal(t, "m", query.MetricName)
	assert.Equal(t, map[string]string{"job": "vm-self"}, query.Labels)
	assert.Equal(t, map[string]string{"instance": "127.0.0.1:8428", "env": "prod"}, query.LabelNot)

	// 没带 labelNot 时保持零值，原有调用行为不变。
	plain := parseMetricRangeQuery(httptest.NewRequest(http.MethodGet,
		"/api/v2/observability/metrics/query_range?metric=m", nil))
	assert.Nil(t, plain.LabelNot)
}
