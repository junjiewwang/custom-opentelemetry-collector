/**
 * LogRow — 日志结果行与可展开详情
 *
 * 从旧 LogsPage 原样抽出，保持行的 DOM 与跨信号下钻链接不变。
 */

import { Link } from 'react-router-dom';
import { useId } from 'react';
import { toTraceDetail, currentReferer } from '@/lib/drilldown';
import { SEVERITY_BADGE_COLORS } from '@/types/log';
import { formatTimestamp, anyValueToDisplay } from '@/utils/trace';
import type { LogRecord } from '@/types/log';

interface LogRowProps {
  log: LogRecord;
  expanded: boolean;
  onToggle: () => void;
}

export function LogRow({ log, expanded, onToggle }: LogRowProps) {
  const timestamp = formatTimestamp(log.timeUnixNano);
  const buttonId = useId();
  const panelId = `${buttonId}-detail`;

  return (
    <div className="group" data-slot="log-result-row">
      <button
        type="button"
        id={buttonId}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        className="w-full px-4 py-2 flex items-start gap-3 text-left cursor-pointer hover:bg-canvas transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
        onClick={onToggle}
      >
        <span
          className="flex-shrink-0 px-1.5 py-0.5 text-[10px] font-bold rounded text-white mt-0.5"
          style={{ backgroundColor: SEVERITY_BADGE_COLORS[log.severityText?.toUpperCase()] || '#4b5563' }}
        >
          {log.severityText}
        </span>
        <span className="flex-shrink-0 text-xs text-ink-muted font-mono mt-0.5 w-24 sm:w-36">
          {timestamp}
        </span>
        <span className="flex-shrink-0 text-xs text-primary-700 dark:text-primary-300 font-medium mt-0.5 w-20 sm:w-32 truncate">
          {log.serviceName}
        </span>
        <span className="min-w-0 flex-1 text-sm text-ink truncate font-mono">
          {log.body}
        </span>
        <span aria-hidden="true" className="flex-shrink-0 text-ink-muted mt-0.5">
          {expanded ? '▾' : '▸'}
        </span>
      </button>

      {expanded && (
        <div id={panelId} role="region" aria-labelledby={buttonId}
          className="px-4 py-3 bg-canvas border-t border-line">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div className="min-w-0 space-y-2">
              <h4 className="font-medium text-ink-soft">元数据</h4>
              <dl className="space-y-1">
                <LogDetailField label="Log ID" value={log.id} mono />
                <LogDetailField label="Timestamp" value={timestamp} />
                <LogDetailField label="Service" value={log.serviceName} />
                <LogDetailField label="Severity" value={`${log.severityText} (${log.severityNumber})`} />
                {log.traceId && <LogDetailField label="Trace ID" value={log.traceId} mono link={toTraceDetail(log.traceId, currentReferer())} />}
                {log.spanId && <LogDetailField label="Span ID" value={log.spanId} mono />}
                {log.appId && <LogDetailField label="App ID" value={log.appId} />}
              </dl>
            </div>

            <div className="min-w-0 space-y-2">
              <h4 className="font-medium text-ink-soft">日志内容</h4>
              <pre className="text-xs bg-surface border border-line rounded p-2 overflow-auto max-h-48 whitespace-pre-wrap break-all">
                {log.body}
              </pre>
              {log.attributes && log.attributes.length > 0 && (
                <div className="mt-3 space-y-1">
                  <h4 className="font-medium text-ink-soft text-sm">Attributes</h4>
                  <div className="flex min-w-0 flex-wrap gap-1">
                    {log.attributes.map(attr => (
                      <span
                        key={attr.key}
                        className="inline-flex max-w-full min-w-0 items-center px-2 py-0.5 text-xs bg-primary-50 text-primary-700 rounded dark:bg-primary-900/30 dark:text-primary-200"
                      >
                        <span className="flex-shrink-0 font-medium">{attr.key}:</span>
                        <span className="ml-1 min-w-0 break-all">{String(anyValueToDisplay(attr.value))}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {log.resource && log.resource.length > 0 && (
                <div className="mt-3 space-y-1">
                  <h4 className="font-medium text-ink-soft text-sm">Resource</h4>
                  <div className="flex min-w-0 flex-wrap gap-1">
                    {log.resource.map(attr => (
                      <span
                        key={attr.key}
                        className="inline-flex max-w-full min-w-0 items-center px-2 py-0.5 text-xs bg-success-50 text-success-700 rounded dark:bg-success-900/30 dark:text-success-200"
                      >
                        <span className="flex-shrink-0 font-medium">{attr.key}:</span>
                        <span className="ml-1 min-w-0 break-all">{String(anyValueToDisplay(attr.value))}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function LogDetailField({ label, value, mono, link }: { label: string; value: string; mono?: boolean; link?: string }) {
  const valueClass = `min-w-0 break-all text-ink ${mono ? 'font-mono text-xs' : ''}`;
  return (
    <div className="flex min-w-0">
      <dt className="w-24 flex-shrink-0 text-ink-muted">{label}:</dt>
      <dd className={valueClass}>
        {link ? (
          // 用 router Link 而非 <a href>：BrowserRouter basename="/ui" 需要由路由补前缀。
          <Link to={link} className="text-primary-700 dark:text-primary-300 hover:underline">{value}</Link>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

export default LogRow;
