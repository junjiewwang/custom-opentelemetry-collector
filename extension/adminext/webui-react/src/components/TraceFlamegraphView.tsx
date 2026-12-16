/**
 * TraceFlamegraphView — 火焰图视图
 *
 * 功能：
 * - 使用 div 绝对定位实现横向堆叠火焰图
 * - 每层一行，span 按 startTime 排列
 * - 宽度 = durationNano / traceDurationNano * 100%
 * - 左偏移 = (startTimeNano - traceStartNano) / traceDurationNano * 100%
 * - 颜色按 service 着色（getServiceColor）
 * - 错误 span 红色边框标记
 * - Tooltip: Service::Operation, Duration, Status
 * - 支持缩放和水平滚动
 */

import { useMemo, useState, useRef, useCallback } from 'react';
import type { OTelTrace, OTelSpan } from '@/types/trace';
import { buildSpanTree, formatDuration, getServiceColor, getServiceTextColor } from '@/utils/trace';
import type { SpanTreeNode } from '@/types/trace';

interface TraceViewProps {
  trace: OTelTrace;
}

// ============================================================================
// 类型
// ============================================================================

interface FlatRow {
  span: OTelSpan;
  serviceName: string;
  depth: number;
  offsetPercent: number;
  widthPercent: number;
  hasError: boolean;
}

interface TooltipData {
  x: number;
  y: number;
  serviceName: string;
  operationName: string;
  durationNano: number;
  hasError: boolean;
}

// ============================================================================
// 工具函数
// ============================================================================

const ROW_HEIGHT = 24;
const ROW_GAP = 2;

function isSpanError(span: OTelSpan): boolean {
  return span.status?.code === 'STATUS_CODE_ERROR';
}

/** 将 span 树扁平化为行数据 */
function flattenTree(
  nodes: SpanTreeNode[],
  traceStartNano: number,
  traceDurationNano: number,
): FlatRow[] {
  const rows: FlatRow[] = [];

  function walk(node: SpanTreeNode) {
    const spanStartNano = Number(node.span.startTimeUnixNano);
    const spanDurationNano = Number(node.span.durationNano) || (Number(node.span.endTimeUnixNano) - spanStartNano);

    rows.push({
      span: node.span,
      serviceName: node.span.serviceName || 'unknown',
      depth: node.depth,
      offsetPercent:
        traceDurationNano > 0
          ? ((spanStartNano - traceStartNano) / traceDurationNano) * 100
          : 0,
      widthPercent:
        traceDurationNano > 0
          ? Math.max((spanDurationNano / traceDurationNano) * 100, 0.2) // 最小 0.2% 保证可见
          : 0,
      hasError: isSpanError(node.span),
    });
    for (const child of node.children) {
      walk(child);
    }
  }

  for (const root of nodes) {
    walk(root);
  }
  return rows;
}

// ============================================================================
// 主组件
// ============================================================================

export default function TraceFlamegraphView({ trace }: TraceViewProps) {
  const [zoom, setZoom] = useState(1);
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const spanTree = useMemo(() => buildSpanTree(trace), [trace]);

  // 计算 trace 时间范围（纳秒）
  const { traceStartNano, traceDurationNano } = useMemo(() => {
    let start = Infinity;
    let end = 0;
    for (const span of trace.spans) {
      const spanStart = Number(span.startTimeUnixNano);
      const spanEnd = Number(span.endTimeUnixNano);
      start = Math.min(start, spanStart);
      end = Math.max(end, spanEnd);
    }
    return { traceStartNano: start, traceDurationNano: end - start };
  }, [trace]);

  // 扁平化行数据
  const rows = useMemo(
    () => flattenTree(spanTree, traceStartNano, traceDurationNano),
    [spanTree, traceStartNano, traceDurationNano],
  );

  // 计算最大深度
  const maxDepth = useMemo(() => {
    let max = 0;
    for (const row of rows) {
      if (row.depth > max) max = row.depth;
    }
    return max;
  }, [rows]);

  const handleMouseEnter = useCallback(
    (row: FlatRow, e: React.MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const spanStartNano = Number(row.span.startTimeUnixNano);
      const durationNano = Number(row.span.durationNano) || (Number(row.span.endTimeUnixNano) - spanStartNano);
      setTooltip({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        serviceName: row.serviceName,
        operationName: row.span.name,
        durationNano,
        hasError: row.hasError,
      });
    },
    [],
  );

  const handleMouseLeave = useCallback(() => {
    setTooltip(null);
  }, []);

  // 空状态
  if (!trace.spans || trace.spans.length === 0) {
    return (
      <div className="bg-surface rounded-xl shadow-sm border border-line p-4">
        <div className="flex flex-col items-center justify-center py-16 text-ink-muted">
          <i className="fas fa-fire text-3xl mb-3" />
          <p className="text-sm">No data</p>
        </div>
      </div>
    );
  }

  const totalHeight = (maxDepth + 1) * (ROW_HEIGHT + ROW_GAP);

  return (
    <div className="bg-surface rounded-xl shadow-sm border border-line p-4">
      {/* 工具栏 */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-semibold text-ink-soft flex items-center gap-1.5">
            <i className="fas fa-fire text-warning-500 dark:text-warning-300" />
            Flamegraph
          </h4>
          <span className="text-xs text-ink-muted">
            {trace.spans.length} spans · {formatDuration(traceDurationNano)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(1, z / 1.5))}
            className="px-2 py-1 text-xs text-ink-muted hover:bg-canvas rounded transition"
            title="Zoom Out"
          >
            <i className="fas fa-search-minus" />
          </button>
          <span className="text-xs text-ink-muted w-12 text-center tabular-nums">
            {zoom.toFixed(1)}x
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(20, z * 1.5))}
            className="px-2 py-1 text-xs text-ink-muted hover:bg-canvas rounded transition"
            title="Zoom In"
          >
            <i className="fas fa-search-plus" />
          </button>
          <button
            onClick={() => setZoom(1)}
            className="px-2 py-1 text-xs text-ink-muted hover:bg-canvas rounded transition ml-1"
            title="Reset Zoom"
          >
            <i className="fas fa-undo" />
          </button>
        </div>
      </div>

      {/* 时间轴标尺 */}
      <div className="flex items-center justify-between text-[10px] text-ink-muted mb-1 px-1">
        <span>0</span>
        <span>{formatDuration(traceDurationNano / 4)}</span>
        <span>{formatDuration(traceDurationNano / 2)}</span>
        <span>{formatDuration((traceDurationNano * 3) / 4)}</span>
        <span>{formatDuration(traceDurationNano)}</span>
      </div>

      {/* 火焰图容器 */}
      <div
        ref={containerRef}
        className="relative overflow-auto border border-line rounded-lg bg-canvas/50"
        style={{ maxHeight: Math.min(totalHeight + 20, 500) }}
      >
        <div
          className="relative"
          style={{
            width: `${zoom * 100}%`,
            height: totalHeight,
            minWidth: '100%',
          }}
        >
          {rows.map((row) => (
            <div
              key={row.span.spanId}
              className={`absolute rounded-sm text-[10px] leading-tight truncate px-1 cursor-pointer transition-opacity hover:opacity-90 flex items-center ${
                row.hasError ? 'ring-2 ring-danger-500 ring-inset' : ''
              }`}
              style={{
                left: `${row.offsetPercent}%`,
                width: `${row.widthPercent}%`,
                top: row.depth * (ROW_HEIGHT + ROW_GAP),
                height: ROW_HEIGHT,
                backgroundColor: getServiceColor(row.serviceName),
                color: getServiceTextColor(row.serviceName),
                minWidth: 3,
              }}
              onMouseEnter={(e) => handleMouseEnter(row, e)}
              onMouseLeave={handleMouseLeave}
            >
              <span className="truncate">
                {row.serviceName}::{row.span.name}
              </span>
            </div>
          ))}
        </div>

        {/* Tooltip */}
        {tooltip && (
          <div
            className="absolute z-30 bg-gray-900 text-white text-xs rounded-lg px-3 py-2 shadow-xl pointer-events-none"
            style={{
              left: Math.min(tooltip.x + 10, (containerRef.current?.clientWidth ?? 300) - 200),
              top: tooltip.y + 10,
            }}
          >
            <div className="font-medium">
              {tooltip.serviceName}::{tooltip.operationName}
            </div>
            <div className="flex items-center gap-3 mt-1 text-gray-300">
              <span>{formatDuration(tooltip.durationNano)}</span>
              {tooltip.hasError ? (
                <span className="text-danger-300 font-semibold">ERROR</span>
              ) : (
                <span className="text-success-300">OK</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 图例 */}
      <div className="flex items-center gap-3 mt-3 flex-wrap">
        {Array.from(
          new Set(rows.map((r) => r.serviceName)),
        ).map((svc) => (
          <span key={svc} className="flex items-center gap-1 text-[10px]">
            <span
              className="w-3 h-2 rounded-sm flex-shrink-0"
              style={{ backgroundColor: getServiceColor(svc) }}
            />
            <span className="text-ink-muted">{svc}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
