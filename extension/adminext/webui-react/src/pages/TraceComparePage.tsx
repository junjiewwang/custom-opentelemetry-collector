/**
 * TraceComparePage — Trace 比较页面
 *
 * 路由: /traces/compare?traceA={id}&traceB={id}
 *
 * 功能：
 * - 从 URL 参数获取 traceA 和 traceB 的 ID
 * - 调用 apiClient.getTrace() 获取两个 Trace 数据
 * - 加载完成后渲染 TraceDiffView
 * - 如果只有一个 ID，提示用户输入第二个
 * - 手动输入 Trace ID 的输入框（两个），支持粘贴
 */

import { useState, useEffect, useCallback } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { apiClient } from '@/api/client';
import type { OTelTrace } from '@/types/trace';
import TraceDiffView from '@/components/TraceDiffView';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Button } from '@/components/ui/button';

export default function TraceComparePage() {
  const [searchParams, setSearchParams] = useSearchParams();

  // Input fields
  const [inputA, setInputA] = useState(searchParams.get('traceA') ?? '');
  const [inputB, setInputB] = useState(searchParams.get('traceB') ?? '');

  // Loaded trace data
  const [traceA, setTraceA] = useState<OTelTrace | null>(null);
  const [traceB, setTraceB] = useState<OTelTrace | null>(null);

  // Loading / error state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // ========================================================================
  // Fetch traces
  // ========================================================================

  const fetchTrace = useCallback(async (traceID: string): Promise<OTelTrace> => {
    const trace = await apiClient.getTrace(traceID);
    if (!trace || !trace.spans || trace.spans.length === 0) {
      throw new Error('未找到指定链路，请检查 Trace ID');
    }
    return trace;
  }, []);

  const doCompare = useCallback(async (idA: string, idB: string) => {
    if (!idA.trim() || !idB.trim()) {
      setError('请输入两个 Trace ID');
      return;
    }

    if (idA.trim() === idB.trim()) {
      setError('请输入两个不同的 Trace ID');
      return;
    }

    setLoading(true);
    setError('');
    setTraceA(null);
    setTraceB(null);

    try {
      const [tA, tB] = await Promise.all([
        fetchTrace(idA.trim()),
        fetchTrace(idB.trim()),
      ]);
      setTraceA(tA);
      setTraceB(tB);

      // 同步 URL
      setSearchParams({ traceA: idA.trim(), traceB: idB.trim() }, { replace: true });
    } catch {
      // 页面级对比失败不把后端技术串推给用户，统一为可操作的中文文案。
      setError('链路对比加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [fetchTrace, setSearchParams]);

  // ========================================================================
  // 自动加载（URL 参数带有两个 ID 时）
  // ========================================================================

  useEffect(() => {
    const idA = searchParams.get('traceA');
    const idB = searchParams.get('traceB');
    if (idA && idB) {
      setInputA(idA);
      setInputB(idB);
      doCompare(idA, idB);
    }
    // 只在组件挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ========================================================================
  // Handlers
  // ========================================================================

  const handleCompare = () => {
    doCompare(inputA, inputB);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleCompare();
    }
  };

  const handleSwap = () => {
    setInputA(inputB);
    setInputB(inputA);
    if (traceA && traceB) {
      setTraceA(traceB);
      setTraceB(traceA);
      setSearchParams({ traceA: inputB, traceB: inputA }, { replace: true });
    }
  };

  // ========================================================================
  // Render
  // ========================================================================

  return (
    <div className="fade-in" aria-busy={loading || undefined}>
      {/* Page Header */}
      <PageHeader
        title="Compare Traces"
        icon="fas fa-columns"
        description="Compare two traces side-by-side to identify performance differences"
        leading={
          <Link
            to="/traces"
            className="text-ink-muted hover:text-ink transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
            title="Back to Traces"
            aria-label="Back to Traces"
          >
            <i className="fas fa-arrow-left" />
          </Link>
        }
      />

      {/* Input Panel */}
      <div className="bg-surface rounded-xl shadow-sm border border-line p-6 mb-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          {/* Trace A Input */}
          <div className="w-full sm:flex-1">
            <label htmlFor="trace-compare-a" className="block text-sm font-medium text-ink-soft mb-1">
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true" className="w-2.5 h-2.5 bg-primary-400 rounded-sm" />
                Trace A
              </span>
            </label>
            <input
              id="trace-compare-a"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={inputA}
              onChange={(e) => setInputA(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter Trace ID (e.g. abc123...)"
              className="w-full px-3 py-2 border border-line rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>

          {/* Swap Button */}
          <button
            onClick={handleSwap}
            className="self-center p-2 text-ink-muted hover:text-ink hover:bg-canvas rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 sm:mb-0.5"
            title="Swap A ↔ B"
            aria-label="Swap A and B"
          >
            <i className="fas fa-exchange-alt" />
          </button>

          {/* Trace B Input */}
          <div className="w-full sm:flex-1">
            <label htmlFor="trace-compare-b" className="block text-sm font-medium text-ink-soft mb-1">
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true" className="w-2.5 h-2.5 bg-secondary-400 rounded-sm" />
                Trace B
              </span>
            </label>
            <input
              id="trace-compare-b"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={inputB}
              onChange={(e) => setInputB(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter Trace ID (e.g. def456...)"
              className="w-full px-3 py-2 border border-line rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>

          {/* Compare Button */}
          <button
            onClick={handleCompare}
            disabled={loading || !inputA.trim() || !inputB.trim()}
            className="w-full justify-center px-6 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition flex items-center gap-2 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 sm:w-auto sm:flex-shrink-0"
          >
            {loading ? (
              <i className="fas fa-spinner fa-spin" />
            ) : (
              <i className="fas fa-columns" />
            )}
            <span>{loading ? 'Loading...' : 'Compare'}</span>
          </button>
        </div>

        {/* Error */}
        {error && (
          <div className="mt-4 flex flex-wrap items-center gap-2" data-slot="trace-compare-error">
            <div className="min-w-[12rem] flex-1"><ErrorBanner>{error}</ErrorBanner></div>
            <Button variant="outline" onClick={handleCompare} disabled={loading || !inputA.trim() || !inputB.trim()}>重试</Button>
          </div>
        )}
      </div>

      {/* Loading State */}
      {loading && (
        <div role="status" data-slot="trace-compare-loading" className="bg-surface rounded-xl shadow-sm border border-line p-12 text-center">
          <i className="fas fa-spinner fa-spin text-3xl text-primary-400 mb-4" />
          <p className="text-ink-muted">Loading traces for comparison...</p>
        </div>
      )}

      {/* Diff View */}
      {!loading && traceA && traceB && (
        <TraceDiffView
          traceA={traceA}
          traceB={traceB}
          onClose={() => {
            setTraceA(null);
            setTraceB(null);
            // 关闭按钮随之卸载，把焦点交回输入面板，避免落到 body 丢掉键盘上下文。
            requestAnimationFrame(() => document.getElementById('trace-compare-a')?.focus());
          }}
        />
      )}

      {/* Empty State — no IDs provided */}
      {!loading && !traceA && !traceB && !error && (
        <div className="bg-surface rounded-xl shadow-sm border border-line">
          <EmptyState
            icon="fas fa-columns"
            iconColor="text-primary-300"
            iconBg="bg-primary-50"
            title="Compare Two Traces"
            description={
              <span>
                Enter two Trace IDs above and click <strong>Compare</strong> to view a side-by-side diff.
                You can also navigate here from the Traces list by copying Trace IDs.
              </span>
            }
            size="lg"
          />
        </div>
      )}
    </div>
  );
}
