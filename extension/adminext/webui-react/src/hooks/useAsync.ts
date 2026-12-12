/**
 * useAsync — 页面级异步状态边界
 *
 * 参考 tapm-web 的 *Hooks.ts(x) 分层（UI 文件不含请求）与 useDeepCompareEffect 的重取语义：
 * 把散落在各页面的 setLoading / try-catch / as { message?: string } 三件套收敛为一处。
 *
 * 能力：
 * - 递增序号防竞态：只有最后一次 execute 的结果能写入 state；
 * - 卸载后不再 setState（StrictMode 双挂载也安全）；
 * - 错误统一归一化为 ApiError（status / message / code / requestId）；
 * - execute 引用稳定，可直接交给 useAutoRefresh 等定时回调，不会重挂 timer。
 *
 * 分层与 PageStateBoundary 一致：本 hook 只产出状态，不负责渲染；
 * error 由页面的 ErrorBanner / showToast 决定，loading/empty 交给边界组件。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError } from '@/types/api';

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: ApiError | null;
}

export interface UseAsyncReturn<T> extends AsyncState<T> {
  /** 手动触发；返回数据或 null（失败/被后续请求覆盖时）。 */
  execute: () => Promise<T | null>;
  /** 使用同一 task 重试，语义同 execute。 */
  retry: () => void;
}

/** 把任意抛出值归一化为稳定的错误契约。 */
export function normalizeError(e: unknown): ApiError {
  if (e && typeof e === 'object') {
    const { status, message, code, requestId } = e as Partial<ApiError>;
    return {
      status: typeof status === 'number' ? status : 0,
      message: typeof message === 'string' && message ? message : 'Request failed',
      code: typeof code === 'string' ? code : undefined,
      requestId: typeof requestId === 'string' ? requestId : undefined,
    };
  }
  return { status: 0, message: typeof e === 'string' && e ? e : 'Request failed' };
}

export function useAsync<T>(
  task: () => Promise<T>,
  options: { immediate?: boolean } = {},
): UseAsyncReturn<T> {
  const { immediate = false } = options;
  const [state, setState] = useState<AsyncState<T>>({ data: null, loading: false, error: null });
  const seq = useRef(0);
  const mounted = useRef(true);
  const taskRef = useRef(task);

  useEffect(() => { taskRef.current = task; }, [task]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; seq.current += 1; };
  }, []);

  const execute = useCallback(async (): Promise<T | null> => {
    const id = ++seq.current;
    if (mounted.current) setState(prev => ({ ...prev, loading: true, error: null }));
    try {
      const data = await taskRef.current();
      if (mounted.current && id === seq.current) setState({ data, loading: false, error: null });
      return data;
    } catch (e: unknown) {
      if (mounted.current && id === seq.current) {
        setState(prev => ({ ...prev, loading: false, error: normalizeError(e) }));
      }
      return null;
    }
  }, []);

  const retry = useCallback(() => { void execute(); }, [execute]);

  useEffect(() => {
    if (immediate) void execute();
  }, [immediate, execute]);

  return { ...state, execute, retry };
}

export default useAsync;
