// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"context"
	"sync"
	"time"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// ES 中 app_id 是索引路由段；VM 中它是 PromQL label。全站共享的 App 筛选会把
// app_id 带给所有信号，但若某个指标本身不带 app_id label，VM 的 buildSelector
// 会生成 {app_id="..."} 精确匹配而永远查不到序列（例如 VM 自监控指标）。
// 这里在 adminext 的 handler 边界按指标探测 label 是否存在：存在则保留原语义
// （多租户隔离不变），不存在则剥离 AppID 让该指标按全局序列查询。
// 不改 VM provider、不动 Tempo 兼容端点与其它 reader。

const metricAppLabelTTL = time.Minute

type metricAppLabelEntry struct {
	hasLabel bool
	expires  time.Time
}

type metricAppLabelCache struct {
	mu      sync.Mutex
	entries map[string]metricAppLabelEntry
}

func newMetricAppLabelCache() *metricAppLabelCache {
	return &metricAppLabelCache{entries: make(map[string]metricAppLabelEntry)}
}

// resolveMetricAppID 返回真正应该传给 MetricReader 的 AppID。
// 探测失败或缓存未初始化时保守保留原值，避免悄悄改变既有查询语义。
func (h *obsV2Handlers) resolveMetricAppID(
	ctx context.Context,
	appID string,
	metricName string,
	timeRange observabilitystorageext.TimeRange,
) string {
	if appID == "" || metricName == "" || h.metricReader == nil || h.metricAppLabels == nil {
		return appID
	}
	cache := h.metricAppLabels
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if entry, ok := cache.entries[metricName]; ok && time.Now().Before(entry.expires) {
		if entry.hasLabel {
			return appID
		}
		return ""
	}
	names, err := h.metricReader.ListLabelNames(ctx, timeRange, metricName)
	if err != nil {
		// 探测失败不缓存、不剥离：保持原有行为。
		return appID
	}
	hasLabel := false
	for _, name := range names {
		if name == "app_id" {
			hasLabel = true
			break
		}
	}
	cache.entries[metricName] = metricAppLabelEntry{hasLabel: hasLabel, expires: time.Now().Add(metricAppLabelTTL)}
	if hasLabel {
		return appID
	}
	return ""
}
