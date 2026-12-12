/**
 * useUrlState — URL 即状态的最小读写契约
 *
 * 参考 tapm-web `src/utils/url.ts` 的 updateUrlQuery：筛选条件、选中行、深链参数
 * 都落在 URL 上，页面刷新与分享不会丢失上下文。
 *
 * patch 只改动传入的键，保留调用方未管理的参数（如 referer），
 * 默认 replace 以免每次筛选调整都往历史栈里塞一条记录。
 */

import { useCallback } from 'react';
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

  const patch = useCallback((changes: UrlPatch, options?: { replace?: boolean }) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined || value === null || value === '') next.delete(key);
        else next.set(key, String(value));
      }
      return next;
    }, { replace: options?.replace ?? true });
  }, [setSearchParams]);

  return { searchParams, read, patch };
}

export default useUrlState;
