/**
 * TraceStatisticsView — Trace 统计视图
 *
 * 功能：
 * - 按 Service 维度统计 Span Count / Avg / Min / Max Duration / Error Count / Error Rate
 * - 按 Operation 维度统计 Count / Avg / Min / Max Duration / Error Count
 * - Tab 切换两种维度
 * - 表头 sticky，内容区可滚动
 * - Error Rate > 0 的行高亮红色背景
 */

import { useState, useMemo } from 'react';
import type { OTelTrace, OTelSpan } from '@/types/trace';
import { formatDuration, getServiceColor } from '@/utils/trace';

interface TraceViewProps {
  trace: OTelTrace;
}

// ============================================================================
// 统计数据类型
// ============================================================================

interface ServiceStats {
  service: string;
  spanCount: number;
  totalDuration: number;
  avgDuration: number;
  minDuration: number;
  maxDuration: number;
  errorCount: number;
  errorRate: number;
}

interface OperationStats {
  service: string;
  operation: string;
  count: number;
  totalDuration: number;
  avgDuration: number;
  minDuration: number;
  maxDuration: number;
  errorCount: number;
}

type TabType = 'service' | 'operation';

// ============================================================================
// 工具函数
// ============================================================================

/** 判断 span 是否有错误 */
function isSpanError(span: OTelSpan): boolean {
  return span.status?.code === 'STATUS_CODE_ERROR';
}

/** 获取 span 的 duration 纳秒值 */
function getSpanDurationNano(span: OTelSpan): number {
  return Number(span.durationNano) || (Number(span.endTimeUnixNano) - Number(span.startTimeUnixNano));
}

// ============================================================================
// 主组件
// ============================================================================

export default function TraceStatisticsView({ trace }: TraceViewProps) {
  const [activeTab, setActiveTab] = useState<TabType>('service');

  // 按 Service 维度统计
  const serviceStats = useMemo<ServiceStats[]>(() => {
    const map = new Map<
      string,
      { count: number; total: number; min: number; max: number; errors: number }
    >();

    for (const span of trace.spans) {
      const svc = span.serviceName || 'unknown';
      const duration = getSpanDurationNano(span);

      const entry = map.get(svc) ?? {
        count: 0,
        total: 0,
        min: Infinity,
        max: 0,
        errors: 0,
      };

      entry.count++;
      entry.total += duration;
      entry.min = Math.min(entry.min, duration);
      entry.max = Math.max(entry.max, duration);
      if (isSpanError(span)) entry.errors++;

      map.set(svc, entry);
    }

    return Array.from(map.entries())
      .map(([service, s]) => ({
        service,
        spanCount: s.count,
        totalDuration: s.total,
        avgDuration: s.count > 0 ? s.total / s.count : 0,
        minDuration: s.min === Infinity ? 0 : s.min,
        maxDuration: s.max,
        errorCount: s.errors,
        errorRate: s.count > 0 ? s.errors / s.count : 0,
      }))
      .sort((a, b) => b.avgDuration - a.avgDuration);
  }, [trace]);

  // 按 Operation 维度统计
  const operationStats = useMemo<OperationStats[]>(() => {
    const map = new Map<
      string,
      { service: string; operation: string; count: number; total: number; min: number; max: number; errors: number }
    >();

    for (const span of trace.spans) {
      const svc = span.serviceName || 'unknown';
      const key = `${svc}::${span.name}`;
      const duration = getSpanDurationNano(span);

      const entry = map.get(key) ?? {
        service: svc,
        operation: span.name,
        count: 0,
        total: 0,
        min: Infinity,
        max: 0,
        errors: 0,
      };

      entry.count++;
      entry.total += duration;
      entry.min = Math.min(entry.min, duration);
      entry.max = Math.max(entry.max, duration);
      if (isSpanError(span)) entry.errors++;

      map.set(key, entry);
    }

    return Array.from(map.values())
      .map((s) => ({
        service: s.service,
        operation: s.operation,
        count: s.count,
        totalDuration: s.total,
        avgDuration: s.count > 0 ? s.total / s.count : 0,
        minDuration: s.min === Infinity ? 0 : s.min,
        maxDuration: s.max,
        errorCount: s.errors,
      }))
      .sort((a, b) => b.count - a.count);
  }, [trace]);

  // 空状态
  if (!trace.spans || trace.spans.length === 0) {
    return (
      <div className="bg-surface rounded-xl shadow-sm border border-line p-4">
        <div className="flex flex-col items-center justify-center py-16 text-ink-muted">
          <i className="fas fa-chart-bar text-3xl mb-3" />
          <p className="text-sm">No data</p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-surface rounded-xl shadow-sm border border-line p-4">
      {/* Tab 切换 */}
      <div className="flex items-center gap-1 mb-4 border-b border-line pb-3" role="tablist" aria-label="统计维度">
        <TabButton
          active={activeTab === 'service'}
          label="By Service"
          icon="fas fa-server"
          onClick={() => setActiveTab('service')}
        />
        <TabButton
          active={activeTab === 'operation'}
          label="By Operation"
          icon="fas fa-cogs"
          onClick={() => setActiveTab('operation')}
        />
      </div>

      {/* 表格内容 */}
      {activeTab === 'service' ? (
        <ServiceTable data={serviceStats} />
      ) : (
        <OperationTable data={operationStats} />
      )}
    </div>
  );
}

// ============================================================================
// TabButton
// ============================================================================

function TabButton({
  active,
  label,
  icon,
  onClick,
}: {
  active: boolean;
  label: string;
  icon: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
        active
          ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200 font-medium'
          : 'text-ink-muted hover:text-ink hover:bg-canvas'
      }`}
    >
      <i aria-hidden="true" className={icon} />
      {label}
    </button>
  );
}

// ============================================================================
// ServiceTable
// ============================================================================

function ServiceTable({ data }: { data: ServiceStats[] }) {
  return (
    <div className="overflow-auto max-h-[500px] rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-canvas">
          <tr className="border-b border-line">
            <th className="text-left px-4 py-2.5 font-semibold text-ink-soft">Service</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Span Count</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Avg Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Min Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Max Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Error Count</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Error Rate</th>
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr
              key={row.service}
              className={`border-b border-line transition-colors hover:bg-canvas ${
                row.errorRate > 0 ? 'bg-danger-50 hover:bg-danger-100 dark:bg-danger-900/30 dark:hover:bg-danger-900/40' : ''
              }`}
            >
              <td className="px-4 py-2.5">
                <span className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: getServiceColor(row.service) }}
                  />
                  <span className="font-medium text-ink-soft">{row.service}</span>
                </span>
              </td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">{row.spanCount}</td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums font-medium">
                {formatDuration(Math.round(row.avgDuration))}
              </td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">
                {formatDuration(row.minDuration)}
              </td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">
                {formatDuration(row.maxDuration)}
              </td>
              <td className="text-right px-4 py-2.5 tabular-nums">
                <span className={row.errorCount > 0 ? 'text-danger-700 dark:text-danger-300 font-semibold' : 'text-ink-muted'}>
                  {row.errorCount}
                </span>
              </td>
              <td className="text-right px-4 py-2.5 tabular-nums">
                <span className={row.errorRate > 0 ? 'text-danger-700 dark:text-danger-300 font-semibold' : 'text-ink-muted'}>
                  {(row.errorRate * 100).toFixed(1)}%
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ============================================================================
// OperationTable
// ============================================================================

function OperationTable({ data }: { data: OperationStats[] }) {
  return (
    <div className="overflow-auto max-h-[500px] rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-canvas">
          <tr className="border-b border-line">
            <th className="text-left px-4 py-2.5 font-semibold text-ink-soft">Service</th>
            <th className="text-left px-4 py-2.5 font-semibold text-ink-soft">Operation</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Count</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Avg Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Min Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Max Duration</th>
            <th className="text-right px-4 py-2.5 font-semibold text-ink-soft">Error Count</th>
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr
              key={`${row.service}::${row.operation}`}
              className={`border-b border-line transition-colors hover:bg-canvas ${
                row.errorCount > 0 ? 'bg-danger-50 hover:bg-danger-100 dark:bg-danger-900/30 dark:hover:bg-danger-900/40' : ''
              }`}
            >
              <td className="px-4 py-2.5">
                <span className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: getServiceColor(row.service) }}
                  />
                  <span className="font-medium text-ink-soft">{row.service}</span>
                </span>
              </td>
              <td className="px-4 py-2.5 text-ink-soft font-mono text-xs">{row.operation}</td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums font-medium">{row.count}</td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">
                {formatDuration(Math.round(row.avgDuration))}
              </td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">
                {formatDuration(row.minDuration)}
              </td>
              <td className="text-right px-4 py-2.5 text-ink-soft tabular-nums">
                {formatDuration(row.maxDuration)}
              </td>
              <td className="text-right px-4 py-2.5 tabular-nums">
                <span className={row.errorCount > 0 ? 'text-danger-700 dark:text-danger-300 font-semibold' : 'text-ink-muted'}>
                  {row.errorCount}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
