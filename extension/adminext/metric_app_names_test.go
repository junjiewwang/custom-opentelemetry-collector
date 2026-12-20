// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// appNamesStub implements the optional app-scoped capability and records the
// selector actually handed to the reader, so the handler cannot silently fall
// back to the global list when app_id is present.
type appNamesStub struct {
	observabilitystorageext.MetricReader
	globalCalls int
	appCalls    int
	lastAppID   string
	appNames    map[string][]string
	appErr      error
}

func (s *appNamesStub) ListMetricNames(context.Context, observabilitystorageext.TimeRange) ([]string, error) {
	s.globalCalls++
	return []string{"global_metric"}, nil
}

func (s *appNamesStub) ListMetricNamesForApp(_ context.Context, _ observabilitystorageext.TimeRange, appID string) ([]string, error) {
	s.appCalls++
	s.lastAppID = appID
	if s.appErr != nil {
		return nil, s.appErr
	}
	return s.appNames[appID], nil
}

// globalOnlyStub has no app-scoped capability: the endpoint must keep its old
// global behaviour instead of erroring for these readers.
type globalOnlyStub struct {
	observabilitystorageext.MetricReader
	calls int
}

func (s *globalOnlyStub) ListMetricNames(context.Context, observabilitystorageext.TimeRange) ([]string, error) {
	s.calls++
	return []string{"global_metric"}, nil
}

func requestMetricNames(t *testing.T, reader observabilitystorageext.MetricReader, url string) (*httptest.ResponseRecorder, string) {
	t.Helper()
	h := &obsV2Handlers{logger: zap.NewNop(), metricReader: reader, metricScope: newMetricScopeCache()}
	rr := httptest.NewRecorder()
	h.handleMetricNamesV2(rr, httptest.NewRequest(http.MethodGet, url, nil))
	return rr, rr.Body.String()
}

func TestHandleMetricNamesV2_AppScopedCapability(t *testing.T) {
	stub := &appNamesStub{appNames: map[string][]string{
		"app-a": {"only_in_a", "shared_metric"},
		"app-b": {"only_in_b", "shared_metric"},
	}}

	rr, body := requestMetricNames(t, stub, "/api/v2/observability/metrics/names?app_id=app-a")
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"only_in_a", "shared_metric"}, resp.Data)
	assert.Equal(t, 1, stub.appCalls)
	assert.Equal(t, "app-a", stub.lastAppID)
	assert.Zero(t, stub.globalCalls, "app_id 存在时不应退到全局名单")

	rr, body = requestMetricNames(t, stub, "/api/v2/observability/metrics/names?app_id=app-b")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"only_in_b", "shared_metric"}, resp.Data)
	assert.Equal(t, 2, stub.appCalls)
	assert.Zero(t, stub.globalCalls)
}

func TestHandleMetricNamesV2_NoAppIDUsesGlobal(t *testing.T) {
	stub := &appNamesStub{appNames: map[string][]string{}}
	rr, body := requestMetricNames(t, stub, "/api/v2/observability/metrics/names")
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_metric"}, resp.Data)
	assert.Equal(t, 1, stub.globalCalls)
	assert.Zero(t, stub.appCalls)
}

func TestHandleMetricNamesV2_ReaderWithoutCapabilityFallsBack(t *testing.T) {
	stub := &globalOnlyStub{}
	rr, body := requestMetricNames(t, stub, "/api/v2/observability/metrics/names?app_id=app-a")
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_metric"}, resp.Data)
	assert.Equal(t, 1, stub.calls)
}

func TestHandleMetricNamesV2_AppScopedErrorIsReported(t *testing.T) {
	stub := &appNamesStub{appErr: errors.New("vm down")}
	rr, body := requestMetricNames(t, stub, "/api/v2/observability/metrics/names?app_id=app-a")
	assert.Equal(t, http.StatusInternalServerError, rr.Code)
	assert.Contains(t, body, "vm down")
	assert.Zero(t, stub.globalCalls, "失败时不该静默退回全局名单")
}
