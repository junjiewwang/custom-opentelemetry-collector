// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"sync"
	"time"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// ES 中 app_id 是索引路由段；VM 中它是 PromQL label。全站共享的 App/Service 变量
// 会把 app_id、service_name 带给所有信号，但若某个指标本身不带这些 label，VM 的
// buildSelector 会生成 {app_id="..."} / {service_name="..."} 精确匹配而永远查不到
// 序列（例如 VM 自监控指标）。这里在 adminext 的 handler 边界按指标探测 label
// 是否存在：存在则保留原语义（多租户/服务隔离不变），不存在则剥离该条件。
// 不改 VM provider、不动 Tempo 兼容端点与其它 reader。

const metricScopeTTL = time.Minute

type metricScopeEntry struct {
	labels  map[string]bool
	expires time.Time
}

type metricScopeCache struct {
	mu      sync.Mutex
	entries map[string]metricScopeEntry
}

func newMetricScopeCache() *metricScopeCache {
	return &metricScopeCache{entries: make(map[string]metricScopeEntry)}
}

// metricLabelNames 按指标缓存 ListLabelNames 的结果，一次探测服务多个隔离 label 判定。
// 返回 nil 表示探测不可用/失败，调用方应保持原有条件。
func (h *obsV2Handlers) metricLabelNames(
	ctx context.Context,
	metricName string,
	timeRange observabilitystorageext.TimeRange,
) map[string]bool {
	cache := h.metricScope
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if entry, ok := cache.entries[metricName]; ok && time.Now().Before(entry.expires) {
		return entry.labels
	}
	names, err := h.metricReader.ListLabelNames(ctx, timeRange, metricName)
	if err != nil {
		// 探测失败不缓存、不剥离：保持原有行为。
		return nil
	}
	labels := make(map[string]bool, len(names))
	for _, name := range names {
		labels[name] = true
	}
	cache.entries[metricName] = metricScopeEntry{labels: labels, expires: time.Now().Add(metricScopeTTL)}
	return labels
}

// resolveMetricScopeLabel 返回真正应该传给 MetricReader 的隔离 label 值
// （app_id / service_name）。无筛选、指标为空、缓存未初始化或探测失败时保守保留原值。
func (h *obsV2Handlers) resolveMetricScopeLabel(
	ctx context.Context,
	label string,
	value string,
	metricName string,
	timeRange observabilitystorageext.TimeRange,
) string {
	if value == "" || metricName == "" || h.metricReader == nil || h.metricScope == nil {
		return value
	}
	labels := h.metricLabelNames(ctx, metricName, timeRange)
	if labels == nil || labels[label] {
		return value
	}
	return ""
}

// applyMetricScope 统一处理 instant / range 查询里的两个隔离 label。
func (h *obsV2Handlers) applyMetricScope(
	ctx context.Context,
	appID *string,
	serviceName *string,
	metricName string,
	timeRange observabilitystorageext.TimeRange,
) {
	*appID = h.resolveMetricScopeLabel(ctx, "app_id", *appID, metricName, timeRange)
	*serviceName = h.resolveMetricScopeLabel(ctx, "service_name", *serviceName, metricName, timeRange)
}
