/**
 * useQueryHistory — Metric Query 页的 Grafana Explore「Query history」口径
 *
 * 只在用户显式提交（Run Query / 选中指标 / Code 运行）时记一条；
 * 自动刷新、时间范围变化、深链恢复的 silent 重查不污染历史。
 * 记录按 Application 隔离（与页头单选应用、指标候选同应用口径一致），
 * 星标、搜索、排序与重跑都在本地完成，不新增后端接口。
 */

import { useCallback, useState } from 'react';

const HISTORY_KEY = 'otel_admin_metric_query_history';
const MAX_ENTRIES = 100;

export interface QueryHistoryEntry {
  id: string;
  appId: string;
  ts: number;
  metric: string;
  labels: string;
  aggregation: string;
  step: string;
  service: string;
  groupBy: string;
  fill: string;
  mode: 'builder' | 'code';
  /** Code 模式的原始等价表达式，仅用于还原编辑器与 URL */
  raw: string;
  starred: boolean;
}

export type RecordedQuery = Omit<QueryHistoryEntry, 'id' | 'appId' | 'ts' | 'starred'>;

const str = (v: unknown, max = 256) => typeof v === 'string' ? v.slice(0, max) : '';

export function signature(e: Pick<QueryHistoryEntry, keyof RecordedQuery | 'appId'>): string {
  return [e.appId, e.mode, e.raw, e.metric, e.labels, e.aggregation,
    e.step, e.service, e.groupBy, e.fill].join('\u0001');
}

function readHistory(): QueryHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is QueryHistoryEntry => {
      if (!x || typeof x !== 'object') return false;
      const e = x as Partial<QueryHistoryEntry>;
      return typeof e.id === 'string' && typeof e.appId === 'string'
        && typeof e.ts === 'number' && Number.isFinite(e.ts) && typeof e.metric === 'string' && !!e.metric.trim();
    }).map((e): QueryHistoryEntry => ({
      id: e.id, appId: e.appId, ts: e.ts, metric: str(e.metric),
      labels: str(e.labels), aggregation: str(e.aggregation, 32), step: str(e.step, 32),
      service: str(e.service, 128), groupBy: str(e.groupBy, 256), fill: str(e.fill, 32),
      mode: e.mode === 'code' ? 'code' : 'builder', raw: str(e.raw, 512),
      starred: e.starred === true,
    })).sort((a, b) => b.ts - a.ts).slice(0, MAX_ENTRIES);
  } catch { return []; } // 隐私模式 / 损坏 JSON 时退到空历史
}

function writeHistory(entries: QueryHistoryEntry[]) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(entries)); } catch { /* 只读 localStorage 时仅保留内存态 */ }
}

/** 星标条目不受容量裁剪影响：Grafana 的 Starred 是用户主动保留的查询。 */
function trim(entries: QueryHistoryEntry[]): QueryHistoryEntry[] {
  const sorted = entries.slice().sort((a, b) => b.ts - a.ts);
  const starred = sorted.filter(e => e.starred);
  const rest = sorted.filter(e => !e.starred).slice(0, Math.max(0, MAX_ENTRIES - starred.length));
  return [...starred, ...rest].sort((a, b) => b.ts - a.ts);
}

export function useQueryHistory(appId: string) {
  const [all, setAll] = useState<QueryHistoryEntry[]>(readHistory);

  const update = useCallback((fn: (prev: QueryHistoryEntry[]) => QueryHistoryEntry[]) => {
    setAll(prev => { const next = fn(prev); writeHistory(next); return next; });
  }, []);

  /** 同一口径重复提交只更新时间（不刷屏），星标状态保留。 */
  const record = useCallback((query: RecordedQuery) => {
    if (!appId || !query.metric.trim()) return;
    const base: QueryHistoryEntry = {
      ...query, appId, ts: Date.now(),
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, starred: false,
    };
    update(prev => {
      const sig = signature(base);
      const old = prev.find(e => signature(e) === sig);
      const rest = prev.filter(e => signature(e) !== sig);
      return trim([{ ...base, starred: old?.starred ?? false }, ...rest]);
    });
  }, [appId, update]);

  const toggleStar = useCallback((id: string) =>
    update(prev => prev.map(e => e.id === id ? { ...e, starred: !e.starred } : e)), [update]);
  const remove = useCallback((id: string) => update(prev => prev.filter(e => e.id !== id)), [update]);
  /** Clear 只清当前 Application 的历史，不动其它 App 的记录。 */
  const clear = useCallback(() => update(prev => prev.filter(e => e.appId !== appId)), [appId, update]);

  return { entries: all.filter(e => e.appId === appId), record, toggleStar, remove, clear };
}

export default useQueryHistory;
