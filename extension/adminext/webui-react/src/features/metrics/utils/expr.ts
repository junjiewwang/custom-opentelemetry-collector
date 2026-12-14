/**
 * 简单 MetricsQL/PromQL 形态的 Builder ⇄ Code 转换
 *
 * 自有 /metrics/query_range 只暴露 metric + labels + aggregation 参数，不支持任意表达式，
 * 所以 Code 模式只接受「[agg(]metric{key="value",...}[)]」这一等价形态：
 * - buildExpr：把 Builder 字段渲染成可读表达式
 * - parseExpr：把表达式解析回 Builder 字段，无法表达的形式给出明确错误，而不是假装执行
 */
import { AGGREGATION_OPTIONS } from '@/types/metric';

export interface ParsedExpr {
  metric: string;
  labels: string;
  aggregation: string;
}

const AGGS: string[] = AGGREGATION_OPTIONS.map(o => o.value);

export function buildExpr(metric: string, labels: string, aggregation: string): string {
  const name = metric.trim();
  if (!name) return '';
  const selector = labels.trim()
    ? `${name}{${labels.split(',').map(s => s.trim()).filter(Boolean).map(pair => {
        const [k, ...rest] = pair.split(':');
        return `${k?.trim()}="${rest.join(':').trim().replace(/"/g, '')}"`;
      }).join(', ')}}`
    : name;
  return aggregation && aggregation !== 'avg' ? `${aggregation}(${selector})` : selector;
}

export function parseExpr(raw: string): ParsedExpr | { error: string } {
  const expr = raw.trim();
  if (!expr) return { error: '请输入表达式，例如 avg(go_goroutines{job="vm-self"})' };
  const m = expr.match(/^(?:([a-z][a-z0-9_]*)\()?([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\{([^}]*)\})?\)?$/);
  if (!m) {
    return { error: '当前只支持 [agg(]metric{key="value",...}[)] 形态；复杂表达式请用 Builder' };
  }
  const [, agg, metric, labelBlock] = m;
  if (agg && !AGGS.includes(agg)) {
    return { error: `不支持的聚合函数「${agg}」` };
  }
  let labels = '';
  if (labelBlock !== undefined) {
    const pairs: string[] = [];
    for (const part of labelBlock.split(',').map(s => s.trim()).filter(Boolean)) {
      const lm = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"([^"]*)"$/);
      if (!lm) return { error: `标签 «${part}» 需写成 key="value" 形式` };
      pairs.push(`${lm[1]}:${lm[2]}`);
    }
    labels = pairs.join(',');
  }
  return { metric: metric ?? '', labels, aggregation: agg || 'avg' };
}
