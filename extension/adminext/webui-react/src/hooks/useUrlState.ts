/**
 * useUrlState — URL 即状态的最小读写契约
 *
 * 参考 tapm-web `src/utils/url.ts` 的 updateUrlQuery：筛选条件、选中行、深链参数
 * 都落在 URL 上，页面刷新与分享不会丢失上下文。
 *
 * patch 只改动传入的键，保留调用方未管理的参数（如 referer），
 * 默认 replace 以免每次筛选调整都往历史栈里塞一条记录。
 */

import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

export type UrlPatch = Record<string, string | number | boolean | undefined | null>;

export interface UseUrlStateReturn {
  searchParams: URLSearchParams;
  read: (key: string) => string | null;
  patch: (changes: UrlPatch, options?: { replace?: boolean }) => void;
}

export function useUrlState(): UseUrlStateReturn {
  const [searchParams, setSearchParams] = useSearchParams();

  const read = useCallback((key: string) => searchParams.get(key), [searchParams]);

  // react-router 的函数式 setSearchParams 基于渲染时的 location 快照：
  // 同一渲染周期内连续 patch 时，后一次会覆盖前一次写入的键。
  // 用 window.location.search（history 已更新）作基准 + pending 累积来消除这个竞态。
  const pendingRef = useRef<URLSearchParams | null>(null);
  useEffect(() => { pendingRef.current = null; }, [searchParams]);

  const patch = useCallback((changes: UrlPatch, options?: { replace?: boolean }) => {
    const next = new URLSearchParams(pendingRef.current ?? window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined || value === null || value === '') next.delete(key);
      else next.set(key, String(value));
    }
    pendingRef.current = next;
    setSearchParams(next, { replace: options?.replace ?? true });
  }, [setSearchParams]);

  return { searchParams, read, patch };
}

export default useUrlState;
