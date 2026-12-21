// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package victoriametrics

import (
	"context"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/tenantctx"
)

// resolveAccountID resolves the account for a tenant, defaulting to 0 for a nil
// resolver or empty tenant. AccountResolver is defined in tenantctx (a shared
// leaf package) so both the VM provider and the extension layer can name it.
// When the in-process resolver is absent (query-api behind the query bridge),
// a controller-resolved account ID carried in the context is used instead.
func resolveAccountID(r tenantctx.AccountResolver, ctx context.Context, tenantID string) (uint32, error) {
	if tenantID == "" {
		return 0, nil
	}
	if r != nil {
		return r(ctx, tenantID)
	}
	if accountID, ok := tenantctx.AccountIDFromContext(ctx); ok {
		return accountID, nil
	}
	return 0, nil
}
