/**
 * QueryHistoryDrawer — Grafana Explore「Query history」式查询历史抽屉
 *
 * 真实 Grafana 12.2 的口径（`explore.bf3d9a70cdfcc91fa967.js` 的 i18n）：
 * `Query history` / `Starred` 页签、`Filter history`（数据源 chip）、
 * `Search queries`、`Newest first`、`today` / `two weeks ago` 时间分组，
 * 以及每行的 `Star query` / `Unstar query` / `Run query` / `Delete query`。
 * 这里把数据源 chip 换成当前 Application（自有查询层按 App 隔离），
 * 其余控件与键盘语义保持一致；抽屉复用 DetailDrawer 的焦点陷阱与 Esc。
 */

import { useMemo, useState } from 'react';
import DetailDrawer from '@/components/DetailDrawer';
import { Tabs } from '@/components/ui/tabs';
import { buildExpr } from '../utils/expr';
import type { QueryHistoryEntry } from '../hooks/useQueryHistory';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
const btn = `rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft hover:bg-line ${RING}`;

export interface QueryHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  entries: QueryHistoryEntry[];
  appName: string;
  onRun: (entry: QueryHistoryEntry) => void;
  onToggleStar: (id: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function displayExpr(e: QueryHistoryEntry): string {
  return e.mode === 'code' && e.raw.trim() ? e.raw.trim() : buildExpr(e.metric, e.labels, e.aggregation);
}
function searchText(e: QueryHistoryEntry): string {
  return [displayExpr(e), e.metric, e.labels, e.service, e.groupBy, e.step, e.fill].join(' ').toLowerCase();
}
function groupOf(ts: number, now: number): 'today' | 'earlier' {
  const a = new Date(ts), b = new Date(now);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
    ? 'today' : 'earlier';
}

export default function QueryHistoryDrawer({ open, onClose, entries, appName,
  onRun, onToggleStar, onRemove, onClear }: QueryHistoryDrawerProps) {
  const [tab, setTab] = useState<'history' | 'starred'>('history');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const now = Date.now();
  const starredCount = entries.filter(e => e.starred).length;

  const visible = useMemo(() => entries
    .filter(e => tab === 'starred' ? e.starred : true)
    .filter(e => !search.trim() || searchText(e).includes(search.trim().toLowerCase()))
    .sort((a, b) => sort === 'newest' ? b.ts - a.ts : a.ts - b.ts),
  [entries, tab, search, sort]);
  const groups = useMemo(() => {
    const g: { key: 'today' | 'earlier'; label: string; items: QueryHistoryEntry[] }[] = [
      { key: 'today', label: 'Today', items: [] },
      { key: 'earlier', label: 'Earlier', items: [] },
    ];
    for (const e of visible) g.find(x => x.key === groupOf(e.ts, now))!.items.push(e);
    return g.filter(x => x.items.length > 0);
    // 分组边界只随列表/当前时刻变化；抽屉打开期间按打开时刻判定即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return (
    <DetailDrawer open={open} onClose={onClose} title="Query history" subtitle={appName || '当前应用'}
      width="lg" backdropClassName="bg-black/40" dataSlot="query-history-dialog" bodyClassName="px-4 py-3"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-ink-muted">只记录当前 Application 的显式查询</span>
          <button type="button" data-slot="query-history-clear" onClick={onClear}
            disabled={entries.length === 0} aria-label="Clear query history"
            className={`rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink-soft hover:bg-line-strong disabled:opacity-40 ${RING}`}>
            Clear history
          </button>
        </div>
      }>
      {open && (
        <div className="flex flex-col gap-3" data-slot="query-history-drawer">
          <Tabs variant="underline" ariaLabel="Query history views" value={tab}
            items={[{ id: 'history', label: 'Query history', icon: 'fas fa-history', badge: entries.length },
              { id: 'starred', label: 'Starred', icon: 'fas fa-star', badge: starredCount }]}
            onChange={id => setTab(id === 'starred' ? 'starred' : 'history')} />

          <div className="flex flex-wrap items-center gap-2" data-slot="query-history-filters">
            <span className="text-[11px] text-ink-muted">Filter history</span>
            <span className="max-w-[180px] truncate rounded-md border border-line bg-canvas px-2 py-1 text-[11px] text-ink-soft"
              title={appName} data-slot="query-history-app">{appName || '当前应用'}</span>
            <input type="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search queries" aria-label="Search queries" data-slot="query-history-search"
              className={`min-w-0 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink sm:w-auto sm:flex-1 ${RING}`} />
            <select value={sort} onChange={e => setSort(e.target.value as 'newest' | 'oldest')}
              aria-label="Sort query history" data-slot="query-history-sort"
              className={`ml-auto rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink-soft sm:ml-0 ${RING}`}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </div>

          <p className="text-[11px] text-ink-muted" role="status" aria-live="polite"
            data-slot="query-history-summary" data-count={visible.length} data-tab={tab}>
            {visible.length} {visible.length === 1 ? 'query' : 'queries'}{tab === 'starred' ? ' · Starred' : ''}
          </p>

          {visible.length === 0 ? (
            <p className="py-8 text-center text-xs text-ink-muted" role="status" data-slot="query-history-empty">
              {tab === 'starred' ? '还没有星标查询，点行内 Star query 收藏常用口径'
                : search.trim() ? '没有匹配的历史查询' : '运行一次查询后，这里会记录当前应用的查询口径'}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {groups.map(group => (
                <section key={group.key} role="group" aria-label={group.label}
                  data-slot="query-history-group" data-group={group.key}>
                  <h4 className="mb-1.5 text-[11px] font-medium text-ink-muted">{group.label}</h4>
                  <ul className="flex flex-col gap-2">
                    {group.items.map(e => {
                      const expr = displayExpr(e);
                      const extras = [
                        e.step ? `step ${e.step}` : '', e.groupBy ? `by ${e.groupBy}` : '',
                        e.service ? `service ${e.service}` : '',
                        e.fill && e.fill !== 'null' ? `fill ${e.fill}` : '',
                        e.mode === 'code' ? 'Code' : '',
                      ].filter(Boolean);
                      return (
                        <li key={e.id} data-slot="query-history-item" data-entry-id={e.id}
                          data-starred={e.starred ? 'true' : 'false'} data-mode={e.mode}
                          className="rounded-lg border border-line bg-surface p-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <code className="block truncate text-xs text-ink" title={expr}>{expr}</code>
                              <p className="mt-1 text-[10px] text-ink-muted">
                                {new Date(e.ts).toLocaleString()}{extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}
                              </p>
                            </div>
                            <button type="button" data-slot="query-history-star" onClick={() => onToggleStar(e.id)}
                              aria-label={e.starred ? 'Unstar query' : 'Star query'}
                              aria-pressed={e.starred} title={e.starred ? 'Unstar query' : 'Star query'}
                              className={`rounded-md px-1.5 py-1 text-xs ${RING} ${e.starred ? 'text-primary-600' : 'text-ink-muted hover:bg-canvas'}`}>
                              <i aria-hidden="true" className={e.starred ? 'fas fa-star' : 'far fa-star'} />
                            </button>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2" data-slot="query-history-actions">
                            <button type="button" data-slot="query-history-run" onClick={() => { onRun(e); onClose(); }}
                              aria-label="Run query" className={btn} title="Run query">
                              <i aria-hidden="true" className="fas fa-play mr-1 text-[10px]" />Run query
                            </button>
                            <button type="button" data-slot="query-history-delete" onClick={() => onRemove(e.id)}
                              aria-label="Delete query" className={btn} title="Delete query">
                              <i aria-hidden="true" className="fas fa-trash-alt mr-1 text-[10px]" />Delete
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </DetailDrawer>
  );
}
