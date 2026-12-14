/**
 * MetricFacetSidebar — Metrics 页左栏筛选维度
 *
 * 与 Traces/Logs 的左栏同构：一个扁平「筛选条件」组，每个维度自带已选值、
 * 键入即过滤的搜索与点击即写即查。query 视图选指标名，RED 视图选服务，
 * 避免右侧面板再放一个重复的 Service 选择器。
 */

import { TraceFacetGroup } from '@/features/traces/TraceFacetGroup';
import { FilterGroup } from '@/components/ui/filter-group';

export interface MetricFacetSidebarProps {
  view: 'query' | 'red';
  metricNames: string[];
  selectedMetric: string;
  onPickMetric: (name: string) => void;
  services: string[];
  selectedService: string;
  onPickService: (name: string) => void;
}

export function MetricFacetSidebar({
  view, metricNames, selectedMetric, onPickMetric, services, selectedService, onPickService,
}: MetricFacetSidebarProps) {
  return (
    <div
      className="w-full lg:w-[300px] lg:flex-shrink-0 lg:sticky lg:top-6 lg:max-h-[calc(100vh-260px)] lg:overflow-y-auto lg:pr-1"
      data-slot="metric-filter-sidebar"
    >
      <div className="bg-surface rounded-xl shadow-sm border border-line p-6 mb-6">
        <FilterGroup title="筛选条件">
          <div className="grid grid-cols-1 gap-3">
            {view === 'query' ? (
              <TraceFacetGroup
                facetKey="metric"
                label="Metric"
                options={metricNames}
                selected={selectedMetric}
                onSelect={value => onPickMetric(value ?? '')}
                emptyText="暂无候选指标"
                maxVisible={20}
              />
            ) : (
              <TraceFacetGroup
                facetKey="service"
                label="Service"
                options={services}
                selected={selectedService}
                onSelect={value => onPickService(value ?? '')}
                emptyText="暂无候选服务"
              />
            )}
            <p className="text-[11px] leading-relaxed text-ink-faint">
              {view === 'query'
                ? '聚合函数、分组标签与填充策略在上方查询栏设置；指标较多时请用上方搜索框。'
                : 'RED 面板使用预设指标，选中服务后自动加载 6 个面板。'}
            </p>
          </div>
        </FilterGroup>
      </div>
    </div>
  );
}

export default MetricFacetSidebar;
