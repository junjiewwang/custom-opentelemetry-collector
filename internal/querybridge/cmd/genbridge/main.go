package main

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type method struct {
	Name  string
	Args  []string
	Out   string
	Kind  string
	Iface string
}

func expr(fset *token.FileSet, e ast.Expr) string {
	var b bytes.Buffer
	printer.Fprint(&b, fset, e)
	return b.String()
}

var localTypes = []string{
	"TimeRange", "Service", "Operation", "TraceQuery", "TraceSearchResult", "TraceMetricsQuery", "TraceMetricsResult",
	"MetricQuery", "MetricResult", "MetricRangeQuery", "MetricRangeResult", "MetricRawQuery", "MetricRawSeries",
	"MetricFlatQuery", "MetricFlatResult", "LabelCombinationsQuery", "LabelCombinationsResult", "FlatDensityQuery",
	"DensityBucket", "MetricHeatmapRangeQuery", "PromQLResult", "LogQuery", "LogSearchResult", "LogMetricQuery",
	"LogMetricResult", "LogContext", "LogField", "LogStatsQuery", "LogStats", "StorageStatus", "SignalType",
	"RetentionPolicy", "PurgeResult", "DiskUsage", "DailyStorageRequest", "DailyStorageResponse", "HealthStatus",
	"Capabilities", "StoredSpan", "Dependency", "TraceSummaryResult", "Trace", "AppRetentionEntry",
}

func qualify(s string, overrides map[string]string) string {
	for _, t := range localTypes {
		var out strings.Builder
		for i := 0; i < len(s); {
			if i+len(t) <= len(s) && s[i:i+len(t)] == t && (i == 0 || !isIdent(s[i-1])) && (i+len(t) == len(s) || !isIdent(s[i+len(t)])) {
				prefix := ""
				if q, ok := overrides[t]; ok {
					prefix = q
				} else if i >= 24 && s[i-24:i] == "observabilitystorageext." {
					prefix = ""
				} else if i >= 13 && s[i-13:i] == "storedmodel." {
					prefix = ""
				} else if t == "StoredSpan" {
					prefix = "storedmodel."
				} else {
					prefix = "observabilitystorageext."
				}
				out.WriteString(prefix + t)
				i += len(t)
			} else {
				out.WriteByte(s[i])
				i++
			}
		}
		s = out.String()
	}
	return s
}
func isIdent(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_'
}

// repoRoot walks up from the working directory to the module root, so the
// generator works from any package directory via go generate.
func repoRoot() string {
	dir, err := os.Getwd()
	if err != nil {
		panic(err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			panic("go.mod not found")
		}
		dir = parent
	}
}

func main() {
	root := repoRoot()
	sources := []struct {
		path      string
		ifaces    map[string]string
		overrides map[string]string
	}{
		{filepath.Join(root, "extension/observabilitystorageext/provider.go"), map[string]string{
			"TraceReader": "trace", "MetricReader": "metric", "MetricNameScheme": "metric",
			"AccountScoping": "metric", "FlatDensityProber": "metric", "NativeHeatmapRange": "metric", "NativePromQL": "metric",
			"LogReader": "log", "StorageAdmin": "admin", "DailyStorageProvider": "provider"}, nil},
		{filepath.Join(root, "extension/adminext/app_scoped_reader.go"), map[string]string{
			"appScopedTraceReader": "trace", "appScopedMetricNamesReader": "metric", "appScopedMetricLabelsReader": "metric"}, nil},
		{filepath.Join(root, "extension/observabilitystorageext/lifecycle/interfaces.go"), map[string]string{
			"RetentionStore": "retention"}, map[string]string{
			"SignalType": "lifecycle.", "AppRetentionEntry": "lifecycle."}},
	}
	var ms []method
	for _, src := range sources {
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, src.path, nil, 0)
		if err != nil {
			panic(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			ts, ok := n.(*ast.TypeSpec)
			if !ok {
				return true
			}
			iface, wanted := src.ifaces[ts.Name.Name]
			if !wanted {
				return true
			}
			it, ok := ts.Type.(*ast.InterfaceType)
			if !ok {
				return true
			}
			for _, field := range it.Methods.List {
				ft, ok := field.Type.(*ast.FuncType)
				if !ok {
					continue
				}
				var args []string
				hasCtx := false
				for _, p := range ft.Params.List {
					t := expr(fset, p.Type)
					if t == "context.Context" {
						hasCtx = true
						continue
					}
					n := len(p.Names)
					if n == 0 {
						n = 1
					}
					for i := 0; i < n; i++ {
						args = append(args, qualify(t, src.overrides))
					}
				}
				nres := 0
				if ft.Results != nil {
					for _, r := range ft.Results.List {
						n := len(r.Names)
						if n == 0 {
							n = 1
						}
						nres += n
					}
				}
				first := ""
				if ft.Results != nil && len(ft.Results.List) > 0 {
					first = expr(fset, ft.Results.List[0].Type)
				}
				kind := "value"
				out := ""
				if nres == 1 && first == "error" {
					kind = "erroronly"
				} else if nres == 1 {
					kind = "capability"
					out = qualify(first, src.overrides)
				} else if nres >= 2 {
					out = qualify(first, src.overrides)
				} else {
					kind = "void"
				}
				ms = append(ms, method{Name: field.Names[0].Name, Args: args, Out: out, Kind: kind, Iface: iface})
				_ = hasCtx
			}
			return true
		})
	}
	sort.Slice(ms, func(i, j int) bool { return ms[i].Name < ms[j].Name })
	seen := map[string]bool{}
	var b strings.Builder
	d0 := ""
	_ = d0
	b.WriteString("// Code generated by genbridge; DO NOT EDIT.\npackage querybridge\n\nimport (\n\t\"context\"\n\t\"time\"\n\n\t\"go.opentelemetry.io/collector/custom/extension/observabilitystorageext\"\n\t\"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/lifecycle\"\n\t\"go.opentelemetry.io/collector/custom/extension/observabilitystorageext/storedmodel\"\n)\n\n")
	for _, m := range ms {
		if seen[m.Name] {
			continue
		}
		seen[m.Name] = true
		var ps, as []string
		ps = append(ps, "ctx context.Context")
		for i, a := range m.Args {
			ps = append(ps, fmt.Sprintf("a%d %s", i, a))
			as = append(as, fmt.Sprintf("a%d", i))
		}
		callTail := ""
		if len(as) > 0 {
			callTail = ", " + strings.Join(as, ", ")
		}
		switch m.Kind {
		case "capability":
			b.WriteString(fmt.Sprintf("func (c *Client) %s() %s { return c.cap(%q, %q) }\n\n", m.Name, m.Out, m.Iface, m.Name))
		case "erroronly":
			b.WriteString(fmt.Sprintf("func (c *Client) %s(%s) error {\n\tvar out any\n\treturn c.call(ctx, %q, %q, &out%s)\n}\n\n", m.Name, strings.Join(ps, ", "), m.Iface, m.Name, callTail))
		case "void":
			b.WriteString(fmt.Sprintf("func (c *Client) %s(%s) {\n\tvar out any\n\t_ = c.call(ctx, %q, %q, &out%s)\n}\n\n", m.Name, strings.Join(ps, ", "), m.Iface, m.Name, callTail))
		default:
			b.WriteString(fmt.Sprintf("func (c *Client) %s(%s) (%s, error) {\n\tvar out %s\n\terr := c.call(ctx, %q, %q, &out%s)\n\treturn out, err\n}\n\n", m.Name, strings.Join(ps, ", "), m.Out, m.Out, m.Iface, m.Name, callTail))
		}
	}
	dst := filepath.Join(root, "internal/querybridge/client_gen.go")
	gen := strings.ReplaceAll(b.String(), "storedmodel.storedmodel.", "storedmodel.")
	gen = strings.ReplaceAll(gen, "observabilitystorageext.observabilitystorageext.", "observabilitystorageext.")
	formatted, err := format.Source([]byte(gen))
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(dst, formatted, 0644); err != nil {
		panic(err)
	}
	fmt.Println("generated methods:", len(seen))
}
