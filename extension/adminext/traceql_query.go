// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package adminext

import (
	"go.opentelemetry.io/collector/custom/extension/adminext/traceql"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext"
)

// applyTraceQLPlan maps a planned TraceQL expression onto a storage TraceQuery.
//
// The TraceQuery already carries dedicated fields for every intrinsic and
// filter shape the planner produces, so both the Tempo compatibility endpoint
// and the native /api/v2 trace search can share this single mapping.
func applyTraceQLPlan(query *observabilitystorageext.TraceQuery, plan *traceql.ExecutionPlan) {
	if query == nil || plan == nil {
		return
	}
	if len(plan.Tags) > 0 {
		if query.Tags == nil {
			query.Tags = make(map[string]string)
		}
		for k, v := range plan.Tags {
			query.Tags[k] = v
		}
	}
	if len(plan.TagsOr) > 0 {
		query.TagsOr = plan.TagsOr
	}
	if len(plan.TagsNotOr) > 0 {
		query.TagsNotOr = plan.TagsNotOr
	}
	if len(plan.TagsRegexOr) > 0 {
		query.TagsRegexOr = plan.TagsRegexOr
	}
	if plan.ServiceName != "" {
		query.ServiceName = plan.ServiceName
	}
	if plan.OperationName != "" {
		query.OperationName = plan.OperationName
	}
	if plan.SpanKind != "" {
		query.SpanKind = plan.SpanKind
	}
	if plan.Status != "" {
		query.Status = plan.Status
	}
	if plan.IsRoot {
		query.IsRoot = true
	}
	if plan.RootName != "" {
		query.RootName = plan.RootName
	}
	if plan.RootService != "" {
		query.RootService = plan.RootService
	}
	if plan.MinDuration > 0 {
		query.MinDuration = plan.MinDuration
	}
	if plan.MaxDuration > 0 {
		query.MaxDuration = plan.MaxDuration
	}
	if len(plan.EventTags) > 0 {
		query.EventTags = []map[string]string{plan.EventTags}
	}
	if len(plan.EventTagsOr) > 0 {
		query.EventTagsOr = plan.EventTagsOr
	}
	if len(plan.TagsNot) > 0 {
		query.TagsNot = plan.TagsNot
	}
	if len(plan.TagsExists) > 0 {
		query.TagsExists = plan.TagsExists
	}
	if len(plan.TagsNotExists) > 0 {
		query.TagsNotExists = plan.TagsNotExists
	}
	if len(plan.TagsRegex) > 0 {
		query.TagsRegex = plan.TagsRegex
	}
}
