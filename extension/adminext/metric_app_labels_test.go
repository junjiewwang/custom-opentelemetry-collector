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

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

type appLabelsStub struct {
	observabilitystorageext.MetricReader
	globalNameCalls  int
	globalValueCalls int
	appNameCalls     int
	appValueCalls    int
	lastAppID        string
	lastLabel        string
	appLabels        map[string][]string
	appValues        map[string][]string
	appErr           error
}

func (s *appLabelsStub) ListLabelNames(context.Context, observabilitystorageext.TimeRange, string) ([]string, error) {
	s.globalNameCalls++
	return []string{"global_label"}, nil
}

func (s *appLabelsStub) ListLabelValues(context.Context, string, observabilitystorageext.TimeRange) ([]string, error) {
	s.globalValueCalls++
	return []string{"global_value"}, nil
}

func (s *appLabelsStub) ListLabelNamesForApp(_ context.Context, _ observabilitystorageext.TimeRange, appID string) ([]string, error) {
	s.appNameCalls++
	s.lastAppID = appID
	if s.appErr != nil {
		return nil, s.appErr
	}
	return s.appLabels[appID], nil
}

func (s *appLabelsStub) ListLabelValuesForApp(_ context.Context, label string, _ observabilitystorageext.TimeRange, appID string) ([]string, error) {
	s.appValueCalls++
	s.lastAppID = appID
	s.lastLabel = label
	if s.appErr != nil {
		return nil, s.appErr
	}
	return s.appValues[appID], nil
}

type globalLabelsStub struct {
	observabilitystorageext.MetricReader
	calls int
}

func (s *globalLabelsStub) ListLabelNames(context.Context, observabilitystorageext.TimeRange, string) ([]string, error) {
	s.calls++
	return []string{"global_label"}, nil
}

func (s *globalLabelsStub) ListLabelValues(context.Context, string, observabilitystorageext.TimeRange) ([]string, error) {
	return []string{"global_value"}, nil
}

func requestMetricLabels(t *testing.T, reader observabilitystorageext.MetricReader, url string) (*httptest.ResponseRecorder, string) {
	t.Helper()
	h := &obsV2Handlers{logger: zap.NewNop(), metricReader: reader, metricScope: newMetricScopeCache()}
	rr := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, url, nil)
	if r.URL.Path == "/api/v2/observability/metrics/labels" {
		h.handleMetricLabelsV2(rr, r)
	} else {
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("labelName", "service_name")
		h.handleMetricLabelValuesV2(rr, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx)))
	}
	return rr, rr.Body.String()
}

func TestHandleMetricLabelsV2_AppScopedCapability(t *testing.T) {
	stub := &appLabelsStub{
		appLabels: map[string][]string{"app-a": {"job", "service_name"}, "app-b": {"pool_name", "service_name"}},
		appValues: map[string][]string{"app-a": {"demo"}, "app-b": {"customcol", "collector"}},
	}
	const labelsURL = "/api/v2/observability/metrics/labels?app_id=app-a"
	rr, body := requestMetricLabels(t, stub, labelsURL)
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"job", "service_name"}, resp.Data)
	assert.Equal(t, 1, stub.appNameCalls)
	assert.Equal(t, "app-a", stub.lastAppID)
	assert.Zero(t, stub.globalNameCalls)

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels?app_id=app-b")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"pool_name", "service_name"}, resp.Data)

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels/service_name/values?app_id=app-a")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"demo"}, resp.Data)
	assert.Equal(t, 1, stub.appValueCalls)
	assert.Equal(t, "service_name", stub.lastLabel)

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels/service_name/values?app_id=app-b")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"customcol", "collector"}, resp.Data)
	assert.Equal(t, 2, stub.appValueCalls)
	assert.Zero(t, stub.globalValueCalls)
}

func TestHandleMetricLabelsV2_NoAppIDUsesGlobal(t *testing.T) {
	stub := &appLabelsStub{}
	rr, body := requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels")
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_label"}, resp.Data)
	assert.Equal(t, 1, stub.globalNameCalls)
	assert.Zero(t, stub.appNameCalls)

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels/service_name/values")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_value"}, resp.Data)
	assert.Equal(t, 1, stub.globalValueCalls)
	assert.Zero(t, stub.appValueCalls)
}

func TestHandleMetricLabelsV2_ReaderWithoutCapabilityFallsBack(t *testing.T) {
	stub := &globalLabelsStub{}
	rr, body := requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels?app_id=app-a")
	require.Equal(t, http.StatusOK, rr.Code, body)
	var resp struct{ Data []string `json:"data"` }
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_label"}, resp.Data)
	assert.Equal(t, 1, stub.calls, "无能力时应保守沿用全局 ListLabelNames")

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels/service_name/values?app_id=app-a")
	require.Equal(t, http.StatusOK, rr.Code, body)
	require.NoError(t, json.Unmarshal([]byte(body), &resp))
	assert.Equal(t, []string{"global_value"}, resp.Data)
}

func TestHandleMetricLabelsV2_AppScopedErrorIsReported(t *testing.T) {
	stub := &appLabelsStub{appErr: errors.New("vm down")}
	rr, body := requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels?app_id=app-a")
	assert.Equal(t, http.StatusInternalServerError, rr.Code, body)
	assert.Contains(t, body, "vm down")
	assert.Zero(t, stub.globalNameCalls)

	rr, body = requestMetricLabels(t, stub, "/api/v2/observability/metrics/labels/service_name/values?app_id=app-a")
	assert.Equal(t, http.StatusInternalServerError, rr.Code, body)
	assert.Contains(t, body, "vm down")
	assert.Zero(t, stub.globalValueCalls)
}
