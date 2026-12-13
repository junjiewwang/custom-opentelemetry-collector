/**
 * DrilldownContext — 消费下钻 URL 里的 metric 上下文
 *
 * Dashboard 的胶囊 / Top5 / 统计卡下钻会带 metric=<key> 表示来源指标。
 * 此前该参数一直没被目标页读取（假上下文），这里把它显示成可清除的提示条，
 * 清除只改 metric 键，不影响其它筛选条件与 referer。
 */

import { DRILLDOWN } from '@/lib/drilldown';
import { useUrlState } from '@/hooks/useUrlState';

const METRIC_LABELS: Record<string, string> = {
  trace_count: 'Traces',
  log_count: 'Logs',
  warn_count: 'Warn / Error',
  top_operation: '高频接口 Top 5',
  overview: '概览',
};

export function DrilldownContext() {
  const { searchParams, patch } = useUrlState();
  const metric = searchParams.get(DRILLDOWN.metric);
  if (!metric) return null;
  return (
    <div
      data-slot="drilldown-context"
      data-metric={metric}
      className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 bg-primary-50 px-3 py-2 text-xs text-primary-700"
    >
      <i className="fas fa-chart-line" />
      <span>来自 Dashboard 的「{METRIC_LABELS[metric] ?? metric}」指标上下文</span>
      <button
        type="button"
        data-slot="drilldown-context-clear"
        aria-label="清除下钻来源标记"
        onClick={() => patch({ [DRILLDOWN.metric]: null })}
        className="ml-auto rounded px-1.5 py-0.5 hover:bg-primary-100"
      >
        <i className="fas fa-times" />
      </button>
    </div>
  );
}

export default DrilldownContext;
