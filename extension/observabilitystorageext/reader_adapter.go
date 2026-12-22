// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0

package observabilitystorageext

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/lifecycle"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/provider/elasticsearch"
	"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/storedmodel"
)

// ═══════════════════════════════════════════════════
// Reader Adapter — converts between ES-internal types
// and the public OTel-standard types defined in types.go.
// This avoids circular imports while keeping a clean
// public API for consumers (e.g., adminext handlers).
// ═══════════════════════════════════════════════════

// traceReaderAdapter adapts the ES TraceReader to the public TraceReader interface.
type traceReaderAdapter struct {
	inner *elasticsearch.TraceReader
}

var _ TraceReader = (*traceReaderAdapter)(nil)

func (a *traceReaderAdapter) GetTrace(ctx context.Context, traceID string) (*Trace, error) {
	spans, err := a.inner.GetTraceSpans(ctx, traceID)
	if err != nil {
		return nil, err
	}
	// Tenant filtering can legitimately return no spans; treat it as a miss
	// instead of letting buildTraceFromStoredSpans index an empty slice.
	if len(spans) == 0 {
		return nil, fmt.Errorf("trace %s not found", traceID)
	}
	return buildTraceFromStoredSpans(spans), nil
}

// toStoredTraceQuery converts the public TraceQuery to its storedmodel twin.
//
// Every caller must go through this: the previous per-call-site literals each
// copied a subset of the fields, so EventTags, EventTagsOr, TagsNotOr,
// TagsRegexOr and TagsNotExists never reached the provider. Event filters were
// parsed and planned correctly but then silently dropped here, which made
// {event.exception.type="..."} behave as an unfiltered match-all.
func toStoredTraceQuery(query TraceQuery) storedmodel.TraceQuery {
	return storedmodel.TraceQuery{
		AppID:         query.AppID,
		TenantID:      query.TenantID,
		ServiceName:   query.ServiceName,
		OperationName: query.OperationName,
		Tags:          query.Tags,
		TagsOr:        query.TagsOr,
		TagsNot:       query.TagsNot,
		TagsNotOr:     query.TagsNotOr,
		TagsExists:    query.TagsExists,
		TagsNotExists: query.TagsNotExists,
		TagsRegex:     query.TagsRegex,
		TagsRegexOr:   query.TagsRegexOr,
		EventTags:     query.EventTags,
		EventTagsOr:   query.EventTagsOr,
		MinDuration:   query.MinDuration,
		MaxDuration:   query.MaxDuration,
		TimeRange:     storedmodel.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		Limit:         query.Limit,
		Offset:        query.Offset,
		SpanKind:      query.SpanKind,
		Status:        query.Status,
		IsRoot:        query.IsRoot,
		RootName:      query.RootName,
		RootService:   query.RootService,
	}
}

func (a *traceReaderAdapter) SearchTraces(ctx context.Context, query TraceQuery) (*TraceSearchResult, error) {
	q := toStoredTraceQuery(query)
	spans, traceIDs, err := a.inner.SearchSpans(ctx, q)
	if err != nil {
		return nil, err
	}
	// Same predicate as step 1, restricted to the returned trace IDs. The UI
	// uses it to list only matched spans while traces keep their full span set.
	matchedSpanIDs, err := a.inner.MatchedSpanIDs(ctx, q, traceIDs)
	if err != nil {
		return nil, err
	}

	// Group spans by trace_id
	traceMap := make(map[string][]StoredSpan)
	known := make(map[string]map[string]struct{}, len(spans))
	for _, ss := range spans {
		traceMap[ss.TraceID] = append(traceMap[ss.TraceID], ss)
		if known[ss.TraceID] == nil {
			known[ss.TraceID] = make(map[string]struct{})
		}
		known[ss.TraceID][ss.SpanID] = struct{}{}
	}
	// ES indexing can advance between the full-trace fetch and the matched-ID
	// query: keep only IDs that exist in this response's own snapshot, so the
	// span list is always filtered against spans the UI can actually show.
	for tid, ids := range matchedSpanIDs {
		kept := make([]string, 0, len(ids))
		for _, id := range ids {
			if _, ok := known[tid][id]; ok {
				kept = append(kept, id)
			}
		}
		if len(kept) == 0 {
			delete(matchedSpanIDs, tid)
		} else {
			matchedSpanIDs[tid] = kept
		}
	}

	// Keep original order
	var seen []string
	traces := make([]Trace, 0, len(traceMap))
	for _, ss := range spans {
		tid := ss.TraceID
		if sp, ok := traceMap[tid]; ok {
			seen = append(seen, tid)
			traces = append(traces, *buildTraceFromStoredSpans(sp))
			delete(traceMap, tid)
		}
	}

	return &TraceSearchResult{Traces: traces, Total: int64(len(seen)), MatchedSpanIDs: matchedSpanIDs}, nil
}

// earlierStartNano compares decimal nanosecond timestamps exactly: these
// values exceed float64 precision, so parsing must stay in int64 (or fall
// back to decimal string ordering for malformed values).
func earlierStartNano(a, b string) bool {
	an, aerr := strconv.ParseInt(a, 10, 64)
	bn, berr := strconv.ParseInt(b, 10, 64)
	if aerr == nil && berr == nil {
		return an < bn
	}
	if len(a) != len(b) {
		return len(a) < len(b)
	}
	return a < b
}

// buildTraceFromStoredSpans builds a public Trace from StoredSpan slice.
func buildTraceFromStoredSpans(spans []StoredSpan) *Trace {
	if len(spans) == 0 {
		return &Trace{}
	}
	publicSpans := make([]Span, len(spans))
	for i, ss := range spans {
		publicSpans[i] = StoredSpanToPublic(ss)
	}

	trace := &Trace{
		TraceID:   spans[0].TraceID,
		Spans:     publicSpans,
		SpanCount: len(publicSpans),
	}

	// Root span = no parentSpanId, or a remote parent not stored in this trace
	// (e.g. an instrumented upstream client). Same rule as the UI's
	// buildSpanTree; pick the earliest root so the list label agrees with the
	// detail header instead of falling back to "unknown".
	serviceSet := make(map[string]struct{}, len(publicSpans))
	spanIDs := make(map[string]struct{}, len(publicSpans))
	for _, s := range publicSpans {
		if s.ServiceName != "" {
			serviceSet[s.ServiceName] = struct{}{}
		}
		spanIDs[s.SpanID] = struct{}{}
	}
	var root *Span
	for i := range publicSpans {
		s := &publicSpans[i]
		if s.ParentSpanID != "" {
			if _, ok := spanIDs[s.ParentSpanID]; ok {
				continue
			}
		}
		if root == nil || earlierStartNano(s.StartTimeUnixNano, root.StartTimeUnixNano) {
			root = s
		}
	}
	if root != nil {
		trace.RootServiceName = root.ServiceName
		trace.RootSpanName = root.Name
	}
	trace.ServiceCount = len(serviceSet)
	trace.DurationNano = traceDuration(spans)

	return trace
}

// traceDuration computes the total trace duration from StoredSpan range.
func traceDuration(spans []StoredSpan) string {
	var minStart, maxEnd int64
	for _, ss := range spans {
		if minStart == 0 || ss.StartUnixNano < minStart {
			minStart = ss.StartUnixNano
		}
		if ss.EndUnixNano > maxEnd {
			maxEnd = ss.EndUnixNano
		}
	}
	if minStart > 0 && maxEnd > 0 {
		return strconv.FormatInt(maxEnd-minStart, 10)
	}
	return "0"
}

func (a *traceReaderAdapter) GetServices(ctx context.Context, timeRange TimeRange) ([]Service, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.GetServices(ctx, esTimeRange)
	if err != nil {
		return nil, err
	}
	services := make([]Service, len(result))
	for i, s := range result {
		services[i] = Service{Name: s.Name}
	}
	return services, nil
}

func (a *traceReaderAdapter) GetOperations(ctx context.Context, service string, timeRange TimeRange) ([]Operation, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.GetOperations(ctx, service, esTimeRange)
	if err != nil {
		return nil, err
	}
	ops := make([]Operation, len(result))
	for i, o := range result {
		ops[i] = Operation{Name: o.Name, SpanKind: NormalizeSpanKind(o.SpanKind)}
	}
	return ops, nil
}

// App-scoped candidate discovery: the adminext handlers use these via an
// optional capability interface when app_id is present. Global callers (e.g.
// the Tempo compatibility layer) keep using the original methods unchanged.
func (a *traceReaderAdapter) GetServicesForApp(ctx context.Context, timeRange TimeRange, appID string) ([]Service, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.GetServicesForApp(ctx, esTimeRange, appID)
	if err != nil {
		return nil, err
	}
	services := make([]Service, len(result))
	for i, s := range result {
		services[i] = Service{Name: s.Name}
	}
	return services, nil
}

func (a *traceReaderAdapter) GetOperationsForApp(ctx context.Context, service string, timeRange TimeRange, appID string) ([]Operation, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.GetOperationsForApp(ctx, service, esTimeRange, appID)
	if err != nil {
		return nil, err
	}
	ops := make([]Operation, len(result))
	for i, o := range result {
		ops[i] = Operation{Name: o.Name, SpanKind: NormalizeSpanKind(o.SpanKind)}
	}
	return ops, nil
}

func (a *traceReaderAdapter) GetTagValuesForApp(ctx context.Context, tagKey string, timeRange TimeRange, scope string, filterTags map[string]string, appID string) ([]string, error) {
	return a.inner.GetTagValuesForApp(ctx, tagKey, elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}, scope, filterTags, appID)
}

func (a *traceReaderAdapter) GetDependencies(ctx context.Context, timeRange TimeRange) ([]Dependency, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.GetDependencies(ctx, esTimeRange)
	if err != nil {
		return nil, err
	}
	deps := make([]Dependency, len(result))
	for i, d := range result {
		deps[i] = Dependency{Parent: d.Parent, Child: d.Child, CallCount: d.CallCount}
	}
	return deps, nil
}

func (a *traceReaderAdapter) SearchTraceSummaries(ctx context.Context, query TraceQuery, spss int) (*TraceSummaryResult, error) {
	q := toStoredTraceQuery(query)
	esResult, err := a.inner.SearchTraceSummaries(ctx, q, spss)
	if err != nil {
		return nil, err
	}

	summaries := make([]TraceSummary, len(esResult.Summaries))
	for i, s := range esResult.Summaries {
		publicSpans := make([]Span, len(s.SpanSet))
		for j, ss := range s.SpanSet {
			publicSpans[j] = StoredSpanToPublic(ss)
		}
		summaries[i] = TraceSummary{
			TraceID:           s.TraceID,
			RootServiceName:   s.RootServiceName,
			RootSpanName:      s.RootSpanName,
			StartTimeUnixNano: s.StartTimeUnixNano,
			DurationMs:        s.DurationMs,
			SpanCount:         s.SpanCount,
			SpanSet:           publicSpans,
		}
	}

	return &TraceSummaryResult{
		Summaries: summaries,
		Total:     esResult.Total,
	}, nil
}

func (a *traceReaderAdapter) GetTagKeys(ctx context.Context, timeRange TimeRange, scope string) ([]string, error) {
	return a.inner.GetTagKeys(ctx, elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}, scope)
}

func (a *traceReaderAdapter) GetTagValues(ctx context.Context, tagKey string, timeRange TimeRange, scope string, filterTags map[string]string) ([]string, error) {
	return a.inner.GetTagValues(ctx, tagKey, elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}, scope, filterTags)
}

func (a *traceReaderAdapter) ListRootSpanNames(ctx context.Context, timeRange TimeRange, appID string) ([]string, error) {
	return a.inner.ListRootSpanNames(ctx, elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}, appID)
}

func (a *traceReaderAdapter) ListRootSpanServices(ctx context.Context, timeRange TimeRange, appID string) ([]string, error) {
	return a.inner.ListRootSpanServices(ctx, elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}, appID)
}

func (a *traceReaderAdapter) QueryTraceDurations(ctx context.Context, traceIDs []string, query TraceQuery) (map[string]int64, error) {
	q := storedmodel.TraceQuery{
		AppID:     query.AppID,
		TenantID:  query.TenantID,
		TimeRange: storedmodel.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
	}
	return a.inner.QueryTraceDurations(ctx, traceIDs, q)
}

func (a *traceReaderAdapter) QueryTraceMetrics(ctx context.Context, query TraceMetricsQuery) (*TraceMetricsResult, error) {
	esQuery := elasticsearch.TraceMetricsQuery{
		AppID:         query.AppID,
		TenantID:      query.TenantID,
		ServiceName:   query.ServiceName,
		OperationName: query.OperationName,
		Tags:          query.Tags,
		TagsOr:        query.TagsOr,
		TagsNot:       query.TagsNot,
		TagsExists:    query.TagsExists,
		TagsRegex:     query.TagsRegex,
		SpanKind:      query.SpanKind,
		Status:        query.Status,
		IsRoot:        query.IsRoot,
		RootName:      query.RootName,
		RootService:   query.RootService,
		MinDuration:   query.MinDuration,
		MaxDuration:   query.MaxDuration,
		TimeRange:     elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		Step:          query.Step,
		Function:      query.Function,
		Field:         query.Field,
		Percentiles:   query.Percentiles,
		ByLabels:      query.ByLabels,
		Sample:        query.Sample,
	}
	result, err := a.inner.QueryTraceMetrics(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	// Convert ES-local results to public types.
	series := make([]TraceMetricsSeries, len(result.Series))
	for i, s := range result.Series {
		points := make([]TraceMetricsPoint, len(s.Values))
		for j, p := range s.Values {
			points[j] = TraceMetricsPoint{TimestampMs: p.TimestampMs, Value: p.Value}
		}
		series[i] = TraceMetricsSeries{Labels: s.Labels, Values: points}
	}
	return &TraceMetricsResult{Series: series}, nil
}

// logReaderAdapter adapts the ES LogReader to the public LogReader interface.
type logReaderAdapter struct {
	inner *elasticsearch.LogReader
}

var _ LogReader = (*logReaderAdapter)(nil)

func (a *logReaderAdapter) SearchLogMetric(ctx context.Context, query LogMetricQuery) (*LogMetricResult, error) {
	esQuery := elasticsearch.LogMetricQuery{
		LogQuery: elasticsearch.LogQuery{
			AppID:           query.AppID,
			TenantID:        query.TenantID,
			Query:           query.Query,
			ServiceName:     query.ServiceName,
			Severity:        query.Severity,
			TraceID:         query.TraceID,
			SpanID:          query.SpanID,
			Attributes:      query.Attributes,
			TimeRange:       elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
			Limit:           query.Limit,
			Offset:          query.Offset,
			Labels:          query.Labels,
			LabelMatch:      query.LabelMatch,
			LabelNot:        query.LabelNot,
			LabelNotMatch:   query.LabelNotMatch,
			Direction:       query.Direction,
			RegexFilters:    query.RegexFilters,
			NotRegexFilters: query.NotRegexFilters,
		},
		GroupByLabels: query.GroupByLabels,
		IntervalNanos: query.IntervalNanos,
		TopN:          query.TopN,
	}
	result, err := a.inner.SearchLogMetric(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	series := make([]LogMetricSeries, len(result.Series))
	for i, s := range result.Series {
		vals := make([]LogMetricValue, len(s.Values))
		for j, v := range s.Values {
			vals[j] = LogMetricValue{TimestampNano: v.TimestampNano, Value: v.Value}
		}
		series[i] = LogMetricSeries{Labels: s.Labels, Values: vals}
	}
	return &LogMetricResult{Series: series}, nil
}

func (a *logReaderAdapter) SearchLogs(ctx context.Context, query LogQuery) (*LogSearchResult, error) {
	esQuery := elasticsearch.LogQuery{
		AppID:           query.AppID,
		TenantID:        query.TenantID,
		Query:           query.Query,
		ServiceName:     query.ServiceName,
		Severity:        query.Severity,
		TraceID:         query.TraceID,
		SpanID:          query.SpanID,
		Attributes:      query.Attributes,
		TimeRange:       elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		Limit:           query.Limit,
		Offset:          query.Offset,
		Labels:          query.Labels,
		LabelMatch:      query.LabelMatch,
		LabelNot:        query.LabelNot,
		LabelNotMatch:   query.LabelNotMatch,
		Direction:       query.Direction,
		RegexFilters:    query.RegexFilters,
		NotRegexFilters: query.NotRegexFilters,
	}
	result, err := a.inner.SearchLogs(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	return convertLogSearchResult(result), nil
}

func (a *logReaderAdapter) GetLogContext(ctx context.Context, logID string, lines int) (*LogContext, error) {
	result, err := a.inner.GetLogContext(ctx, logID, lines)
	if err != nil {
		return nil, err
	}
	return convertLogContext(result), nil
}

func (a *logReaderAdapter) ListLogFields(ctx context.Context, timeRange TimeRange) ([]LogField, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	result, err := a.inner.ListLogFields(ctx, esTimeRange)
	if err != nil {
		return nil, err
	}
	fields := make([]LogField, len(result))
	for i, f := range result {
		fields[i] = LogField{Name: f.Name, Type: f.Type, Count: f.Count}
	}
	return fields, nil
}

func (a *logReaderAdapter) GetLogStats(ctx context.Context, query LogStatsQuery) (*LogStats, error) {
	esQuery := elasticsearch.LogStatsQuery{
		AppID:       query.AppID,
		TenantID:    query.TenantID,
		ServiceName: query.ServiceName,
		TimeRange:   elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		GroupBy:     query.GroupBy,
	}
	result, err := a.inner.GetLogStats(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	return convertLogStats(result), nil
}

func (a *logReaderAdapter) ListLogLabels(ctx context.Context, timeRange TimeRange, appID string) ([]string, error) {
	esTR := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListLogLabels(ctx, esTR, appID)
}

func (a *logReaderAdapter) ListLogLabelValues(ctx context.Context, label string, timeRange TimeRange, appID string) ([]string, error) {
	esTR := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListLogLabelValues(ctx, label, esTR, appID)
}

// metricReaderAdapter adapts the ES MetricReader to the public MetricReader interface.
type metricReaderAdapter struct {
	inner *elasticsearch.MetricReader
}

var _ MetricReader = (*metricReaderAdapter)(nil)

func (a *metricReaderAdapter) Query(ctx context.Context, query MetricQuery) (*MetricResult, error) {
	esQuery := elasticsearch.MetricQuery{
		AppID:         query.AppID,
		TenantID:      query.TenantID,
		MetricName:    query.MetricName,
		Labels:        query.Labels,
		LabelMatch:    query.LabelMatch,
		LabelNot:      query.LabelNot,
		LabelNotMatch: query.LabelNotMatch,
		ServiceName:   query.ServiceName,
		Time:          query.Time,
	}
	result, err := a.inner.Query(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	return convertMetricResult(result), nil
}

func (a *metricReaderAdapter) QueryRange(ctx context.Context, query MetricRangeQuery) (*MetricRangeResult, error) {
	esQuery := elasticsearch.MetricRangeQuery{
		AppID:         query.AppID,
		TenantID:      query.TenantID,
		MetricName:    query.MetricName,
		Labels:        query.Labels,
		LabelMatch:    query.LabelMatch,
		LabelNot:      query.LabelNot,
		LabelNotMatch: query.LabelNotMatch,
		ServiceName:   query.ServiceName,
		TimeRange:     elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		Aggregation:   query.Aggregation,
		Step:          query.Step,
		GroupBy:       query.GroupBy,
		Fill:          query.Fill,
		Limit:         query.Limit,
		SeriesLimit:   query.SeriesLimit,
		MissingBucket: query.MissingBucket,
	}
	result, err := a.inner.QueryRange(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	return convertMetricRangeResult(result), nil
}

func (a *metricReaderAdapter) QueryRaw(ctx context.Context, query MetricRawQuery) ([]MetricRawSeries, error) {
	esQuery := elasticsearch.MetricRawQuery{
		AppID:         query.AppID,
		MetricName:    query.MetricName,
		Labels:        query.Labels,
		LabelMatch:    query.LabelMatch,
		LabelNot:      query.LabelNot,
		LabelNotMatch: query.LabelNotMatch,
		ServiceName:   query.ServiceName,
		TimeRange:     elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		Limit:         query.Limit,
	}
	rawSeries, err := a.inner.QueryRaw(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	result := make([]MetricRawSeries, len(rawSeries))
	for i, s := range rawSeries {
		samples := make([]MetricSample, len(s.Samples))
		for j, sm := range s.Samples {
			samples[j] = MetricSample{
				TimestampMs:  sm.TimestampMs,
				Value:        sm.Value,
				BucketCounts: sm.BucketCounts,
				Bounds:       sm.Bounds,
				Labels:       sm.Labels,
				Temporality:  sm.Temporality,
				Count:        sm.Count,
			}
		}
		result[i] = MetricRawSeries{
			Labels:  s.Labels,
			Samples: samples,
		}
	}
	return result, nil
}

func (a *metricReaderAdapter) QueryFlat(ctx context.Context, query MetricFlatQuery) (*MetricFlatResult, error) {
	esQuery := elasticsearch.MetricFlatQuery{
		AppID:         query.AppID,
		MetricName:    query.MetricName,
		Labels:        query.Labels,
		LabelMatch:    query.LabelMatch,
		LabelNot:      query.LabelNot,
		LabelNotMatch: query.LabelNotMatch,
		ServiceName:   query.ServiceName,
		TimeRange:     elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		MaxDocs:       query.MaxDocs,
		IndexPattern:  query.IndexPattern,
		ForRateQuery:  query.ForRateQuery,
	}
	flatResult, err := a.inner.QueryFlat(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	samples := make([]MetricSample, len(flatResult.Samples))
	for i, sm := range flatResult.Samples {
		samples[i] = MetricSample{
			TimestampMs:  sm.TimestampMs,
			Value:        sm.Value,
			BucketCounts: sm.BucketCounts,
			Bounds:       sm.Bounds,
			Labels:       sm.Labels,
			Temporality:  sm.Temporality,
			Count:        sm.Count,
		}
	}
	return &MetricFlatResult{
		Samples:   samples,
		Total:     flatResult.Total,
		Truncated: flatResult.Truncated,
	}, nil
}

// QueryFlatDensity forwards a density probe to the ES backend.
func (a *metricReaderAdapter) QueryFlatDensity(ctx context.Context, query FlatDensityQuery) ([]DensityBucket, error) {
	esQuery := elasticsearch.FlatDensityQuery{
		AppID:         query.AppID,
		MetricName:    query.MetricName,
		Labels:        query.Labels,
		LabelMatch:    query.LabelMatch,
		LabelNot:      query.LabelNot,
		LabelNotMatch: query.LabelNotMatch,
		ServiceName:   query.ServiceName,
		TimeRange:     elasticsearch.TimeRange{Start: query.TimeRange.Start, End: query.TimeRange.End},
		BucketWidthMs: query.BucketWidthMs,
		IndexPattern:  query.IndexPattern,
	}
	buckets, err := a.inner.QueryFlatDensity(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	out := make([]DensityBucket, len(buckets))
	for i, b := range buckets {
		out[i] = DensityBucket{StartMs: b.StartMs, DocCount: b.DocCount}
	}
	return out, nil
}

func (a *metricReaderAdapter) ListMetricNames(ctx context.Context, timeRange TimeRange) ([]string, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListMetricNames(ctx, esTimeRange)
}

func (a *metricReaderAdapter) ListMetricTypes(ctx context.Context, timeRange TimeRange) (map[string]storedmodel.MetricMeta, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListMetricTypes(ctx, esTimeRange)
}

func (a *metricReaderAdapter) ListLabelNames(ctx context.Context, timeRange TimeRange, metricName string) ([]string, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListLabelNames(ctx, esTimeRange, metricName)
}

func (a *metricReaderAdapter) ListLabelValues(ctx context.Context, label string, timeRange TimeRange) ([]string, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListLabelValues(ctx, label, esTimeRange)
}

func (a *metricReaderAdapter) ListLabelValuesForMetric(ctx context.Context, label, metricName string, timeRange TimeRange) ([]string, error) {
	esTimeRange := elasticsearch.TimeRange{Start: timeRange.Start, End: timeRange.End}
	return a.inner.ListLabelValuesForMetric(ctx, label, metricName, esTimeRange)
}

func (a *metricReaderAdapter) ListLabelCombinations(ctx context.Context, query LabelCombinationsQuery) (*LabelCombinationsResult, error) {
	esQuery := elasticsearch.MetricLabelQuery{
		MetricName:  query.MetricName,
		Labels:      nil,
		LabelKeys:   query.LabelKeys,
		ServiceName: "",
	}
	result, err := a.inner.ListLabelCombinations(ctx, esQuery)
	if err != nil {
		return nil, err
	}
	combos := make([]map[string]string, len(result.Combinations))
	for i, c := range result.Combinations {
		combos[i] = make(map[string]string, len(c))
		for k, v := range c {
			combos[i][k] = v
		}
	}
	return &LabelCombinationsResult{Combinations: combos}, nil
}

// ═══════════════════════════════════════════════════
// Type Conversion Helpers — ES internal → OTel standard
// ═══════════════════════════════════════════════════
// convertSpan / convertTrace / convertTraceSearchResult removed — replaced by
// StoredSpanToPublic() and buildTraceFromStoredSpans() using the canonical format.

// NewMetricReaderAdapterForTest creates a MetricReader adapter from an ES MetricReader.
// Exported for integration testing in downstream packages (e.g., adminext).
func NewMetricReaderAdapterForTest(inner *elasticsearch.MetricReader) MetricReader {
	return &metricReaderAdapter{inner: inner}
}

// computeDurationNano is retained for the PG reader adapter.
func computeDurationNano(start, end time.Time, durationUS int64) string {
	if !start.IsZero() && !end.IsZero() {
		nanos := end.Sub(start).Nanoseconds()
		if nanos > 0 {
			return strconv.FormatInt(nanos, 10)
		}
	}
	if durationUS > 0 {
		return strconv.FormatInt(durationUS*1000, 10)
	}
	return "0"
}

func convertLogSearchResult(src *elasticsearch.LogSearchResult) *LogSearchResult {
	logs := make([]LogRecord, len(src.Logs))
	for i, l := range src.Logs {
		logs[i] = convertLogRecord(l)
	}
	return &LogSearchResult{Logs: logs, Total: src.Total}
}

func convertLogRecord(src elasticsearch.LogRecord) LogRecord {
	return LogRecord{
		ID:                   src.ID,
		TimeUnixNano:         TimeToUnixNano(src.Timestamp),
		ObservedTimeUnixNano: TimeToUnixNano(src.ObservedTime),
		TraceID:              src.TraceID,
		SpanID:               src.SpanID,
		SeverityNumber:       src.SeverityNumber,
		SeverityText:         src.Severity,
		Body:                 src.Body,
		Attributes:           MapToKeyValues(src.Attributes),
		Resource:             MapToKeyValues(src.Resource),
		ServiceName:          src.ServiceName,
		AppID:                src.AppID,
	}
}

func convertLogContext(src *elasticsearch.LogContext) *LogContext {
	before := make([]LogRecord, len(src.Before))
	for i, l := range src.Before {
		before[i] = convertLogRecord(l)
	}
	after := make([]LogRecord, len(src.After))
	for i, l := range src.After {
		after[i] = convertLogRecord(l)
	}
	return &LogContext{
		Before: before,
		Target: convertLogRecord(src.Target),
		After:  after,
	}
}

func convertLogStats(src *elasticsearch.LogStats) *LogStats {
	timeBuckets := make([]TimeBucket, len(src.TimeHistogram))
	for i, b := range src.TimeHistogram {
		timeBuckets[i] = TimeBucket{
			TimeUnixNano: TimeToUnixNano(b.Time),
			Count:        b.Count,
		}
	}
	return &LogStats{
		TotalCount:     src.TotalCount,
		SeverityCounts: src.SeverityCounts,
		ServiceCounts:  src.ServiceCounts,
		TimeHistogram:  timeBuckets,
	}
}

func convertMetricResult(src *elasticsearch.MetricResult) *MetricResult {
	data := make([]MetricDataPoint, len(src.Data))
	for i, d := range src.Data {
		data[i] = MetricDataPoint{
			Labels:         d.Labels,
			Value:          d.Value,
			TimeUnixMilli:  TimeToUnixMilli(d.Time),
			BucketCounts:   d.BucketCounts,
			ExplicitBounds: d.ExplicitBounds,
		}
	}
	return &MetricResult{Data: data}
}

func convertMetricRangeResult(src *elasticsearch.MetricRangeResult) *MetricRangeResult {
	series := make([]MetricSeries, len(src.Data))
	for i, s := range src.Data {
		// Filter out NilValue sentinel points (empty buckets for fill=null).
		// Fill strategies (0/previous/linear) will have already replaced these.
		values := make([]MetricTimeValue, 0, len(s.Values))
		for _, v := range s.Values {
			if isNilValue(v.Value) {
				continue
			}
			values = append(values, MetricTimeValue{
				TimeUnixMilli: TimeToUnixMilli(v.Time),
				Value:         v.Value,
			})
		}
		series[i] = MetricSeries{Labels: s.Labels, Values: values}
	}
	return &MetricRangeResult{Data: series}
}

// isNilValue returns true if the value is the sentinel for empty/nil metric points.
func isNilValue(v float64) bool {
	return v != v // NaN check: NaN != NaN is always true
}

// ═══════════════════════════════════════════════════
// Storage Admin Adapter
// ═══════════════════════════════════════════════════

// storageAdminAdapter adapts the ES Admin to the public StorageAdmin interface.
type storageAdminAdapter struct {
	inner          *elasticsearch.Admin
	config         *Config
	retentionStore lifecycle.RetentionStore
}

// configKey returns the RetentionStore key for the signal's retention config.
func (a *storageAdminAdapter) configKey(signal SignalType) string {
	return "platform_default/" + string(signal)
}

var _ StorageAdmin = (*storageAdminAdapter)(nil)

func (a *storageAdminAdapter) GetStatus(ctx context.Context) (*StorageStatus, error) {
	info, err := a.inner.GetStatus(ctx)
	if err != nil {
		return nil, err
	}
	healthy := true
	if status, ok := info["status"].(string); ok && status == "red" {
		healthy = false
	}
	version := ""
	if v, ok := info["cluster_name"].(string); ok {
		version = v
	}
	return &StorageStatus{
		Provider: "elasticsearch",
		Healthy:  healthy,
		Version:  version,
		Details:  info,
	}, nil
}

func (a *storageAdminAdapter) InitSchema(ctx context.Context) error {
	return a.inner.InitSchema(ctx)
}

func (a *storageAdminAdapter) GetRetention(ctx context.Context) (map[SignalType]RetentionPolicy, error) {
	result := make(map[SignalType]RetentionPolicy)
	signals := []SignalType{SignalTrace, SignalMetric, SignalLog}

	for _, signal := range signals {
		var duration time.Duration
		// 1. Priority: read from RetentionStore (app config, source of truth)
		if a.retentionStore != nil {
			if d, err := a.retentionStore.GetForApp(ctx, a.configKey(signal), lifecycle.SignalType(signal)); err == nil && d != nil && *d > 0 {
				duration = *d
			}
		}
		// 2. Fallback: platform default from config.yaml (not RetentionStore)
		if duration == 0 {
			duration = a.configDefault(signal)
		}
		if duration > 0 {
			result[signal] = RetentionPolicy{Duration: RetentionDuration(duration)}
		}
	}
	return result, nil
}

// configDefault returns the platform-level default retention for a signal from config.yaml.
func (a *storageAdminAdapter) configDefault(signal SignalType) time.Duration {
	if a.config == nil || a.config.Elasticsearch == nil {
		return 0
	}
	switch signal {
	case SignalTrace:
		return a.config.Elasticsearch.Traces.Retention
	case SignalMetric:
		return a.config.Elasticsearch.Metrics.Retention
	case SignalLog:
		return a.config.Elasticsearch.Logs.Retention
	}
	return 0
}

func (a *storageAdminAdapter) SetRetention(ctx context.Context, signal SignalType, policy RetentionPolicy) error {
	indexPrefix, err := a.indexPrefixForSignal(signal)
	if err != nil {
		return err
	}
	// 1. Write to ES ILM policy (execution layer)
	if err := a.inner.SetRetention(ctx, indexPrefix, time.Duration(policy.Duration)); err != nil {
		return err
	}
	// 2. Write to RetentionStore (app config, source of truth)
	if a.retentionStore != nil {
		if err := a.retentionStore.SetForApp(ctx, a.configKey(signal), lifecycle.SignalType(signal), time.Duration(policy.Duration)); err != nil {
			return err
		}
	}
	// NOTE: a.config.X.Retention is the platform default from config.yaml, NOT updated here.
	return nil
}

func (a *storageAdminAdapter) Purge(ctx context.Context, signal SignalType, before time.Time) (*PurgeResult, error) {
	indexPrefix, err := a.indexPrefixForSignal(signal)
	if err != nil {
		return nil, err
	}

	deleted, err := a.inner.Purge(ctx, indexPrefix, string(signal), before)
	if err != nil {
		return nil, err
	}
	return &PurgeResult{
		DeletedCount: deleted,
		Message:      fmt.Sprintf("Purged %d documents from %s-* before %s", deleted, indexPrefix, before.Format(time.RFC3339)),
	}, nil
}

func (a *storageAdminAdapter) PurgeByApp(ctx context.Context, appID string, signal SignalType, before time.Time) (*PurgeResult, error) {
	indexPrefix, err := a.indexPrefixForSignal(signal)
	if err != nil {
		return nil, err
	}

	deleted, err := a.inner.PurgeByApp(ctx, indexPrefix, string(signal), appID, before)
	if err != nil {
		return nil, err
	}
	return &PurgeResult{
		DeletedCount: deleted,
		Message:      fmt.Sprintf("Purged %d documents for app %s from %s-* before %s", deleted, appID, indexPrefix, before.Format(time.RFC3339)),
	}, nil
}

// indexPrefixForSignal returns the ES index prefix for the given signal type.
func (a *storageAdminAdapter) indexPrefixForSignal(signal SignalType) (string, error) {
	if a.config == nil || a.config.Elasticsearch == nil {
		return "", fmt.Errorf("elasticsearch config is not available")
	}
	switch signal {
	case SignalTrace:
		return a.config.Elasticsearch.Traces.IndexPrefix, nil
	case SignalMetric:
		return a.config.Elasticsearch.Metrics.IndexPrefix, nil
	case SignalLog:
		return a.config.Elasticsearch.Logs.IndexPrefix, nil
	default:
		return "", fmt.Errorf("unknown signal type: %s", signal)
	}
}

// classifyIndexSignal maps an ES index name to its signal type using configured index prefixes.
func (a *storageAdminAdapter) classifyIndexSignal(indexName string) SignalType {
	if a.config == nil || a.config.Elasticsearch == nil {
		return ""
	}
	switch {
	case strings.HasPrefix(indexName, a.config.Elasticsearch.Traces.IndexPrefix):
		return SignalTrace
	case strings.HasPrefix(indexName, a.config.Elasticsearch.Metrics.IndexPrefix):
		return SignalMetric
	case strings.HasPrefix(indexName, a.config.Elasticsearch.Logs.IndexPrefix):
		return SignalLog
	default:
		return ""
	}
}

// timestampFieldForSignal was removed: the ES Admin.Purge/PurgeByApp methods now
// derive the timestamp field from the signal internally (see
// signalTimestampField in the elasticsearch package), so the adapter no longer
// needs to pass a field name. The PostgreSQL adapter keeps its own
// pgStorageAdminAdapter.timestampFieldForSignal.

func (a *storageAdminAdapter) GetDiskUsage(ctx context.Context) (*DiskUsage, error) {
	stats, err := a.inner.GetIndicesStats(ctx)
	if err != nil {
		return nil, err
	}

	usage := &DiskUsage{
		BySignal: make(map[SignalType]int64),
		ByApp:    make(map[string]int64),
	}

	// Parse used bytes from indices stats
	if all, ok := stats["_all"].(map[string]any); ok {
		if total, ok := all["total"].(map[string]any); ok {
			if store, ok := total["store"].(map[string]any); ok {
				if sizeBytes, ok := store["size_in_bytes"].(float64); ok {
					usage.UsedBytes = int64(sizeBytes)
				}
			}
		}
	}

	// Parse per-signal breakdown
	if indices, ok := stats["indices"].(map[string]any); ok {
		for name, data := range indices {
			if idxMap, ok := data.(map[string]any); ok {
				var size int64
				if total, ok := idxMap["total"].(map[string]any); ok {
					if store, ok := total["store"].(map[string]any); ok {
						if s, ok := store["size_in_bytes"].(float64); ok {
							size = int64(s)
						}
					}
				}
				if size > 0 {
					signal := a.classifyIndexSignal(name)
					if signal != "" {
						usage.BySignal[signal] += size
					}
				}
			}
		}
	}

	// Populate total and available bytes from ES nodes filesystem stats.
	// If nodes stats are unavailable (e.g., restricted permissions), TotalBytes
	// falls back to UsedBytes so the progress bar is at least visible.
	totalBytes, availableBytes, nodeErr := a.inner.GetNodesDiskStats(ctx)
	if nodeErr != nil {
		usage.TotalBytes = usage.UsedBytes
	} else {
		usage.TotalBytes = totalBytes
		usage.AvailableBytes = availableBytes
	}

	return usage, nil
}
