// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// stubMetricReader 只实现本测试用到的方法，其余靠嵌入接口占位。
type stubMetricReader struct {
	observabilitystorageext.MetricReader
	names        []string
	namesErr     error
	listCalls    int
	rangeAppID   string
	instantAppID string
}

func (s *stubMetricReader) ListLabelNames(_ context.Context, _ observabilitystorageext.TimeRange, _ string) ([]string, error) {
	s.listCalls++
	return s.names, s.namesErr
}

func (s *stubMetricReader) QueryRange(_ context.Context, q observabilitystorageext.MetricRangeQuery) (*observabilitystorageext.MetricRangeResult, error) {
	s.rangeAppID = q.AppID
	return &observabilitystorageext.MetricRangeResult{}, nil
}

func (s *stubMetricReader) Query(_ context.Context, q observabilitystorageext.MetricQuery) (*observabilitystorageext.MetricResult, error) {
	s.instantAppID = q.AppID
	return &observabilitystorageext.MetricResult{}, nil
}

func scopedHandlers(reader observabilitystorageext.MetricReader) (*obsV2Handlers, *stubMetricReader) {
	stub := reader.(*stubMetricReader)
	return &obsV2Handlers{
		logger:          zap.NewNop(),
		metricReader:    reader,
		metricAppLabels: newMetricAppLabelCache(),
	}, stub
}

func TestResolveMetricAppID(t *testing.T) {
	tr := observabilitystorageext.TimeRange{Start: time.Now().Add(-time.Hour), End: time.Now()}

	t.Run("指标带 app_id label 时保留隔离语义", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "app_id", "job"}})
		assert.Equal(t, "appX", h.resolveMetricAppID(context.Background(), "appX", "biz_metric", tr))
		assert.Equal(t, 1, stub.listCalls)
	})

	t.Run("指标不带 app_id label 时剥离", func(t *testing.T) {
		h, _ := scopedHandlers(&stubMetricReader{names: []string{"__name__", "instance", "job"}})
		assert.Equal(t, "", h.resolveMetricAppID(context.Background(), "appX", "go_goroutines", tr))
	})

	t.Run("没有 App 筛选或指标为空时不探测", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{}})
		assert.Equal(t, "", h.resolveMetricAppID(context.Background(), "", "go_goroutines", tr))
		assert.Equal(t, "appX", h.resolveMetricAppID(context.Background(), "appX", "", tr))
		assert.Equal(t, 0, stub.listCalls)
	})

	t.Run("探测失败保守保留原值", func(t *testing.T) {
		h, _ := scopedHandlers(&stubMetricReader{namesErr: errors.New("boom")})
		assert.Equal(t, "appX", h.resolveMetricAppID(context.Background(), "appX", "go_goroutines", tr))
	})

	t.Run("缓存未初始化时保留原值", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{}})
		h.metricAppLabels = nil
		assert.Equal(t, "appX", h.resolveMetricAppID(context.Background(), "appX", "go_goroutines", tr))
		assert.Equal(t, 0, stub.listCalls)
	})

	t.Run("按指标缓存，TTL 内不重复探测", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"app_id"}})
		for i := 0; i < 3; i++ {
			assert.Equal(t, "appX", h.resolveMetricAppID(context.Background(), "appX", "biz_metric", tr))
		}
		assert.Equal(t, 1, stub.listCalls)
		assert.Equal(t, "appY", h.resolveMetricAppID(context.Background(), "appY", "other_metric", tr))
		assert.Equal(t, 2, stub.listCalls)
	})
}

func TestMetricHandlersApplyAppIDScope(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet,
		"/api/v2/observability/metrics/query_range?metric=go_goroutines&app_id=appX&start=1000&end=2000&step=15s", nil)
	rr := httptest.NewRecorder()

	t.Run("range 查询剥离不支持的 app_id", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "job"}})
		h.handleMetricQueryRangeV2(rr, req)
		require.Equal(t, http.StatusOK, rr.Code)
		assert.Equal(t, "", stub.rangeAppID)
	})

	t.Run("range 查询保留支持的 app_id", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "app_id", "job"}})
		h.handleMetricQueryRangeV2(rr, req)
		assert.Equal(t, "appX", stub.rangeAppID)
	})

	t.Run("instant 查询同样剥离", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "job"}})
		h.handleMetricQueryV2(rr, httptest.NewRequest(http.MethodGet,
			"/api/v2/observability/metrics/query?metric=go_goroutines&app_id=appX", nil))
		assert.Equal(t, "", stub.instantAppID)
	})
}
