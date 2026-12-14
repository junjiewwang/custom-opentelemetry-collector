/**
 * useAppFilter — 全站共享的单选应用筛选
 *
 * 单选、默认选第一个：优先选 Applications 顺序里第一个有观测数据的应用
 * （app_id 是存储索引的路由段，没有索引的应用会让查询返回 500），
 * 没有可用数据时退回 apps[0]。
 * 选择后写 localStorage，并同步写 URL 的 app_id 保持「URL 即状态」；
 * 其他页面从同一份偏好读初值，storage 事件负责跨标签页同步。
 *
 * 优先级：URL app_id > localStorage > 默认第一个。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/api/client';
import { useUrlState, type UrlPatch } from '@/hooks/useUrlState';
import type { App } from '@/types/api';

export const APP_FILTER_STORAGE_KEY = 'otel_admin_selected_app_id';
export const APP_FILTER_EVENT = 'otel-admin-app-filter-change';

/** 管理页不渲染共享下拉，但仍读写同一份偏好，保证筛选在页面之间延续。 */
export function readAppFilterPreference(): string {
  try { return window.localStorage.getItem(APP_FILTER_STORAGE_KEY) ?? ''; } catch { return ''; }
}
export function writeAppFilterPreference(id: string): void {
  try { window.localStorage.setItem(APP_FILTER_STORAGE_KEY, id); } catch { /* 退化为 URL 状态 */ }
}

export interface AppFilter {
  apps: App[];
  appId: string;
  /** clear 让页面在一次 patch 里同时清掉依赖旧 App 的 URL 筛选键，避免两个 hook 实例各自写 URL 互相覆盖 */
  selectApp: (id: string, clear?: UrlPatch) => void;
  loading: boolean;
  /** 候选接口失败（与「没有应用」区分开） */
  error: boolean;
  retry: () => void;
}

export function useAppFilter(): AppFilter {
  const { searchParams, patch } = useUrlState();
  const urlAppId = searchParams.get('app_id') ?? '';
  const [apps, setApps] = useState<App[]>([]);
  const [appId, setAppId] = useState(() => urlAppId || readAppFilterPreference());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // 让 URL 优先的 effect 只读最新值而不依赖 appId，避免主动选择后被旧 URL 快照回滚。
  const appIdRef = useRef(appId);
  appIdRef.current = appId;

  // 候选来自真实 Applications；有观测数据的集合来自 disk-usage/daily 的 byApp。
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      apiClient.getApps().then(list => ({ list, ok: true })).catch(() => ({ list: [] as App[], ok: false })),
      apiClient.getStorageDailyUsage().catch(() => null),
    ]).then(([appsResult, usage]) => {
      if (cancelled) return;
      const list = appsResult.list;
      setApps(list);
      setError(!appsResult.ok);
      setLoading(false);
      const withData = new Set((usage?.points ?? []).flatMap(p => Object.keys(p.byApp ?? {})));
      setAppId(current => {
        if (current && list.some(a => a.id === current)) return current;
        const fallback = list.find(a => withData.has(a.id))?.id ?? list[0]?.id ?? '';
        if (fallback) writeAppFilterPreference(fallback);
        return fallback;
      });
    });
    return () => { cancelled = true; };
  }, [reloadKey]);

  // 深链/刷新时 URL 优先，并把该值固化成后续页面的共享偏好。
  // 依赖只有 urlAppId：selectApp 已经同时改 state 与 URL，若把 appId 也放进依赖，
  // searchParams 尚未更新的那一帧会用旧 URL 把新选择回滚。
  useEffect(() => {
    if (!urlAppId) return;
    writeAppFilterPreference(urlAppId);
    if (urlAppId !== appIdRef.current) setAppId(urlAppId);
  }, [urlAppId]);

  // 默认选中也写回 URL，让分享链接带上同一个筛选条件；条件收敛，不会循环 patch。
  useEffect(() => {
    if (!appId || urlAppId === appId || loading) return;
    patch({ app_id: appId });
  }, [appId, urlAppId, loading, patch]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === APP_FILTER_STORAGE_KEY && e.newValue) setAppId(e.newValue);
    };
    const onChange = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) setAppId(id);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(APP_FILTER_EVENT, onChange);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(APP_FILTER_EVENT, onChange);
    };
  }, []);

  const selectApp = useCallback((id: string, clear?: UrlPatch) => {
    if (!id) return;
    setAppId(id);
    writeAppFilterPreference(id);
    patch({ ...(clear ?? {}), app_id: id });
    window.dispatchEvent(new CustomEvent(APP_FILTER_EVENT, { detail: id }));
  }, [patch]);

  const retry = useCallback(() => setReloadKey(k => k + 1), []);

  return { apps, appId, selectApp, loading, error, retry };
}

export default useAppFilter;
