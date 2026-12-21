// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package queryapiext

import (
	"testing"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/collector/component"
)

func TestFactoryDefaultsAndValidate(t *testing.T) {
	f := NewFactory()
	require.Equal(t, Type, f.Type())
	cfg := f.CreateDefaultConfig().(*Config)
	require.Equal(t, "0.0.0.0:8090", cfg.Endpoint)
	require.Equal(t, "observability_storage", cfg.StorageExtension)
	require.NoError(t, cfg.Validate())

	cfg.Endpoint = ""
	require.ErrorContains(t, cfg.Validate(), "endpoint")
	cfg.Endpoint = "0.0.0.0:8090"
	cfg.StorageExtension = ""
	require.ErrorContains(t, cfg.Validate(), "storage_extension")
}

func TestDependenciesTrackStorageExtension(t *testing.T) {
	e := &Extension{config: &Config{StorageExtension: "observability_storage"}}
	require.Equal(t, []component.ID{component.MustNewID("observability_storage")}, e.Dependencies())
}
