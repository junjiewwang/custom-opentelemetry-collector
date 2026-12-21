// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package queryclientext

import (
	"testing"

	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/collector/component"
)

func TestFactoryDefaultsAndValidate(t *testing.T) {
	f := NewFactory()
	require.Equal(t, Type, f.Type())
	cfg := f.CreateDefaultConfig().(*Config)
	require.Equal(t, "http://query-api:8090", cfg.Upstream)
	require.Equal(t, "controlplane", cfg.ControlPlaneExtension)
	require.NoError(t, cfg.Validate())

	cfg.Upstream = ""
	require.ErrorContains(t, cfg.Validate(), "upstream")
}

func TestDependenciesTrackControlPlane(t *testing.T) {
	e := &Extension{config: &Config{ControlPlaneExtension: "controlplane"}}
	require.Equal(t, []component.ID{component.MustNewID("controlplane")}, e.Dependencies())
	e.config.ControlPlaneExtension = ""
	require.Empty(t, e.Dependencies())
}
