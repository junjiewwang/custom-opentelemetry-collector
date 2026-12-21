// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package querybridge

import (
	"context"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// HealthCheck answers the storage health endpoint through the bridge. The
// concrete ObservabilityStorage extension implements it directly in all-in-one;
// the controller uses this HTTP-backed implementation.
func (c *Client) HealthCheck(ctx context.Context) (*observabilitystorageext.HealthStatus, error) {
	var out *observabilitystorageext.HealthStatus
	err := c.call(ctx, "storage", "HealthCheck", &out)
	return out, err
}
