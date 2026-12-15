/**
 * TraceMinimap — Timeline 视图顶部的鸟瞰图
 *
 * 用每个 span 相对 trace 起止时间的位置画迷你瀑布，点击某个条即定位到
 * 虚拟列表对应行并展开其详情，避免长链路里只能靠滚动找 span。
 */

import type { SpanTreeNode } from '@/types/trace';
import { getServiceColor } from '@/utils/trace';

export interface TraceMinimapProps {
  spans: SpanTreeNode[];
  traceDurationNano: number;
  onPick: (index: number) => void;
}

export function TraceMinimap({ spans, traceDurationNano, onPick }: TraceMinimapProps) {
  if (spans.length === 0 || traceDurationNano <= 0) return null;
  return (
    <div
      data-slot="trace-minimap"
      className="flex-shrink-0 border-b border-line bg-canvas/60 px-4 lg:px-5 py-2"
    >
      <div className="mb-1 flex items-center justify-between text-[10px] text-ink-muted">
        <span>鸟瞰图</span>
        <span>{spans.length} spans</span>
      </div>
      <div className="relative h-7 overflow-hidden rounded bg-surface">
        {spans.map((node, index) => {
          const left = Math.max(0, Math.min(99, (node.relativeStartNano / traceDurationNano) * 100));
          const width = Math.max(0.8, Math.min(100 - left, node.percentOfTrace));
          const hasError = node.span.status?.code === 'STATUS_CODE_ERROR';
          return (
            <button
              key={node.span.spanId}
              type="button"
              data-slot="trace-minimap-bar"
              data-span-index={index}
              title={`${node.span.name} · 点击定位`}
              onClick={() => onPick(index)}
              className="absolute h-1.5 rounded-sm opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              style={{
                left: `${left}%`,
                width: `${width}%`,
                top: `${2 + (node.depth % 4) * 6}px`,
                backgroundColor: hasError ? '#ef4444' : getServiceColor(node.span.serviceName || node.span.name),
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export default TraceMinimap;
