/**
 * applyLegendTemplate — Grafana "Display name / Legend" 式自定义图例名
 *
 * 面板编辑抽屉里让用户写模板，再把 Backend 生成的序列名替换成模板结果，
 * 让 Time series 图例、Stat 卡与 Table 首列使用同一个名字口径。
 * 支持：
 *   {{metric}}     面板当前指标名
 *   {{name}}       后端生成的原始序列名
 *   {{labels}}     除 __name__/metric 之外的标签，k=v 逗号连接
 *   {{<label key>}} 指定标签值，缺失时为空串（Grafana 同款空值语义）
 * 空模板或全部替换为空时保持原始名，不把图例变成空白。
 */

import type { ChartSeries } from '@/types/metric';

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** 模板输入提示，UI 与文档共用同一份口径。 */
export const LEGEND_TEMPLATE_TOKENS = ['{{metric}}', '{{name}}', '{{labels}}', '{{<label key>}}'];

export function formatSeriesLabels(labels: Record<string, string>): string {
  return Object.entries(labels)
    .filter(([key]) => key !== '__name__' && key !== 'metric')
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');
}

export function applyLegendTemplate(
  series: ChartSeries[],
  template: string | undefined,
  metric: string,
): ChartSeries[] {
  const text = (template ?? '').trim();
  if (!text || series.length === 0) return series;
  return series.map((s) => {
    const rendered = text.replace(TOKEN, (_match, rawKey: string) => {
      const key = rawKey.trim();
      if (key === 'metric') return metric || s.labels['__name__'] || s.name;
      if (key === 'name') return s.name;
      if (key === 'labels') return formatSeriesLabels(s.labels);
      return s.labels[key] ?? '';
    }).trim();
    return rendered ? { ...s, name: rendered } : s;
  });
}
