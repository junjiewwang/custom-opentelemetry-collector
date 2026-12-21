// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package observabilitystorageext

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSchedulerRetentionStoreMode(t *testing.T) {
	cfg := createDefaultConfig()
	cfg.Elasticsearch.Addresses = []string{"http://localhost:9200"}
	// all-in-one / controller: in-process provider injection (unchanged).
	require.NoError(t, cfg.Validate())
	require.Empty(t, cfg.Scheduler.RetentionStoreMode)

	cfg.Scheduler.RetentionStoreMode = "in_process"
	require.NoError(t, cfg.Validate())
	cfg.Scheduler.RetentionStoreMode = "remote"
	require.NoError(t, cfg.Validate())
	cfg.Scheduler.RetentionStoreMode = "redis"
	require.ErrorContains(t, cfg.Validate(), "retention_store")
}
