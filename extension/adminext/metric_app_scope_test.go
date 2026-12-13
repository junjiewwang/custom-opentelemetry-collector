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
	names          []string
	namesErr       error
	listCalls      int
	rangeAppID     string
	rangeService   string
	instantAppID   string
	instantService string
}

func (s *stubMetricReader) ListLabelNames(_ context.Context, _ observabilitystorageext.TimeRange, _ string) ([]string, error) {
	s.listCalls++
	return s.names, s.namesErr
}

func (s *stubMetricReader) QueryRange(_ context.Context, q observabilitystorageext.MetricRangeQuery) (*observabilitystorageext.MetricRangeResult, error) {
	s.rangeAppID, s.rangeService = q.AppID, q.ServiceName
	return &observabilitystorageext.MetricRangeResult{}, nil
}

func (s *stubMetricReader) Query(_ context.Context, q observabilitystorageext.MetricQuery) (*observabilitystorageext.MetricResult, error) {
	s.instantAppID, s.instantService = q.AppID, q.ServiceName
	return &observabilitystorageext.MetricResult{}, nil
}

func scopedHandlers(reader observabilitystorageext.MetricReader) (*obsV2Handlers, *stubMetricReader) {
	stub := reader.(*stubMetricReader)
	return &obsV2Handlers{
		logger:       zap.NewNop(),
		metricReader: reader,
		metricScope:  newMetricScopeCache(),
	}, stub
}

func TestResolveMetricScopeLabel(t *testing.T) {
	tr := observabilitystorageext.TimeRange{Start: time.Now().Add(-time.Hour), End: time.Now()}
	ctx := context.Background()

	t.Run("指标带两个隔离 label 时都保留", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "app_id", "service_name"}})
		assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "biz_metric", tr))
		assert.Equal(t, "svc-a", h.resolveMetricScopeLabel(ctx, "service_name", "svc-a", "biz_metric", tr))
		assert.Equal(t, 1, stub.listCalls, "一次探测应服务两个 label 判定")
	})

	t.Run("只带 service_name 时剥离 app_id 保留 service", func(t *testing.T) {
		h, _ := scopedHandlers(&stubMetricReader{names: []string{"__name__", "service_name"}})
		assert.Equal(t, "", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "otelcol_process_memory_rss", tr))
		assert.Equal(t, "customcol", h.resolveMetricScopeLabel(ctx, "service_name", "customcol", "otelcol_process_memory_rss", tr))
	})

	t.Run("自监控指标两个 label 都不带则都剥离", func(t *testing.T) {
		h, _ := scopedHandlers(&stubMetricReader{names: []string{"__name__", "instance", "job"}})
		assert.Equal(t, "", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "go_goroutines", tr))
		assert.Equal(t, "", h.resolveMetricScopeLabel(ctx, "service_name", "customcol", "go_goroutines", tr))
	})

	t.Run("无筛选或指标为空时不探测", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{}})
		assert.Equal(t, "", h.resolveMetricScopeLabel(ctx, "app_id", "", "go_goroutines", tr))
		assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "", tr))
		assert.Equal(t, 0, stub.listCalls)
	})

	t.Run("探测失败保守保留原值且不缓存", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{namesErr: errors.New("boom")})
		assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "go_goroutines", tr))
		assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "go_goroutines", tr))
		assert.Equal(t, 2, stub.listCalls, "失败不缓存，下次重试")
	})

	t.Run("缓存未初始化时保留原值", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{}})
		h.metricScope = nil
		assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "go_goroutines", tr))
		assert.Equal(t, 0, stub.listCalls)
	})

	t.Run("按指标缓存 TTL 内不重复探测", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"app_id"}})
		for i := 0; i < 3; i++ {
			assert.Equal(t, "appX", h.resolveMetricScopeLabel(ctx, "app_id", "appX", "biz_metric", tr))
		}
		assert.Equal(t, 1, stub.listCalls)
		assert.Equal(t, "appY", h.resolveMetricScopeLabel(ctx, "app_id", "appY", "other_metric", tr))
		assert.Equal(t, 2, stub.listCalls)
	})
}

func TestMetricHandlersApplyScope(t *testing.T) {
	rr := httptest.NewRecorder()
	rangeReq := httptest.NewRequest(http.MethodGet,
		"/api/v2/observability/metrics/query_range?metric=go_goroutines&app_id=appX&service=customcol&start=1000&end=2000&step=15s", nil)
	instantReq := httptest.NewRequest(http.MethodGet,
		"/api/v2/observability/metrics/query?metric=go_goroutines&app_id=appX&service=customcol", nil)

	t.Run("range 查询剥离两个不支持的 label", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "job"}})
		h.handleMetricQueryRangeV2(rr, rangeReq)
		require.Equal(t, http.StatusOK, rr.Code)
		assert.Equal(t, "", stub.rangeAppID)
		assert.Equal(t, "", stub.rangeService)
	})

	t.Run("range 查询保留支持的 label", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "app_id", "service_name"}})
		h.handleMetricQueryRangeV2(rr, rangeReq)
		assert.Equal(t, "appX", stub.rangeAppID)
		assert.Equal(t, "customcol", stub.rangeService)
	})

	t.Run("instant 查询同样处理", func(t *testing.T) {
		h, stub := scopedHandlers(&stubMetricReader{names: []string{"__name__", "job"}})
		h.handleMetricQueryV2(rr, instantReq)
		assert.Equal(t, "", stub.instantAppID)
		assert.Equal(t, "", stub.instantService)
	})
}
