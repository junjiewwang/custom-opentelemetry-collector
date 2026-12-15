/**
 * Dashboard 页面 - 统计概览 + Quick Actions
 * 
 * 从旧版 Alpine.js dashboard.html 迁移。
 */

import type { ReactNode } from 'react';
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '@/api/client';
import PageHeader from '@/components/PageHeader';
import { useAutoRefresh } from '@/features/metrics/hooks/useAutoRefresh';
import { useAsync } from '@/hooks/useAsync';
import { buildDrilldown, currentReferer, DRILLDOWN } from '@/lib/drilldown';
import type { DashboardOverview } from '@/types/api';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner } from '@/components/ui/error-banner';
import { PageStateBoundary } from '@/components/ui/page-state-boundary';
import { Button } from '@/components/ui/button';
import { ObservabilityOverview } from '@/features/dashboard/components/ObservabilityOverview';
import { useObservabilityOverview } from '@/features/dashboard/hooks/useObservabilityOverview';
import { useTimeRange } from '@/features/metrics/hooks/useTimeRange';
import { useUrlState } from '@/hooks/useUrlState';
import PageTimeControls from '@/components/PageTimeControls';
import AppFilterSelect from '@/components/AppFilterSelect';
import { useAppFilter } from '@/hooks/useAppFilter';

/** Quick Action 配置 */
const QUICK_ACTIONS = [
  { label: 'Applications', icon: 'fas fa-cube', path: '/apps', color: 'bg-primary-600 hover:bg-primary-700 text-white' },
  { label: 'Instances', icon: 'fas fa-server', path: '/instances', color: 'bg-canvas text-ink-soft hover:bg-line-strong' },
  { label: 'Instrumentation', icon: 'fas fa-wave-square', path: '/instrumentation', color: 'bg-canvas text-ink-soft hover:bg-line-strong' },
  { label: 'Traces', icon: 'fas fa-route', path: '/traces', color: 'bg-canvas text-ink-soft hover:bg-line-strong' },
  { label: 'Metrics', icon: 'fas fa-chart-line', path: '/metrics', color: 'bg-canvas text-ink-soft hover:bg-line-strong' },
  { label: 'Storage', icon: 'fas fa-database', path: '/storage', color: 'bg-canvas text-ink-soft hover:bg-line-strong' },
];

/**
 * 概览指标卡 → 下钻目标：卡片数字点击产出带上下文的跳转，path 是落点，
 * metric 是随链接分享的上下文标记，referer 由 buildDrilldown 统一注入。
 */
interface StatCardConfig {
  key: keyof DashboardOverview;
  metric: string;
  label: string;
  path: string;
  icon: string;
  iconBg: string;
  iconColor: string;
  valueClass: string;
  footer?: (data: DashboardOverview) => ReactNode;
}

const STAT_CARDS: StatCardConfig[] = [
  {
    key: 'total_apps', metric: 'total_apps', label: 'Total Apps', path: '/apps',
    icon: 'fas fa-cube', iconBg: 'bg-primary-100 dark:bg-primary-900/40', iconColor: 'text-primary-700 dark:text-primary-300', valueClass: 'text-ink',
  },
  {
    key: 'online_instances', metric: 'online_instances', label: 'Online Instances', path: '/instances',
    icon: 'fas fa-server', iconBg: 'bg-success-100 dark:bg-success-900/40', iconColor: 'text-success-700 dark:text-success-300', valueClass: 'text-success-700 dark:text-success-300',
    footer: d => (
      <div className="flex gap-4 text-sm">
        <span className="text-ink-muted">Total: <span className="text-ink-soft">{d.total_instances}</span></span>
        <span className="text-danger-700 dark:text-danger-300">Offline: {d.total_instances - d.online_instances}</span>
      </div>
    ),
  },
  {
    key: 'total_services', metric: 'total_services', label: 'Total Services', path: '/services',
    icon: 'fas fa-sitemap', iconBg: 'bg-primary-100 dark:bg-primary-900/40', iconColor: 'text-primary-700 dark:text-primary-300', valueClass: 'text-ink',
  },
  {
    key: 'pending_tasks', metric: 'pending_tasks', label: 'Pending Tasks', path: '/instances',
    icon: 'fas fa-tasks', iconBg: 'bg-warning-100 dark:bg-warning-900/40', iconColor: 'text-warning-700 dark:text-warning-300', valueClass: 'text-warning-700 dark:text-warning-300',
    footer: d => d.running_tasks > 0
      ? <div className="text-sm text-primary-700 dark:text-primary-300">Running: {d.running_tasks}</div>
      : null,
  },
];

/** 与改动前一致的 4 卡骨架，交给 PageStateBoundary 复用，保持视觉基线不变。 */
function StatCardSkeleton() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="bg-surface rounded-xl shadow-sm p-6 border border-line">
          <div className="flex items-center justify-between">
            <div className="space-y-3 flex-1">
              <Skeleton className="h-3.5 rounded w-24" />
              <Skeleton className="h-8 rounded w-16" />
            </div>
            <Skeleton className="w-12 h-12 rounded-lg flex-shrink-0" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function DashboardPage() {
  const navigate = useNavigate();

  // 页面级异步状态统一交给 useAsync：竞态序号 / 卸载保护 / ApiError 归一化都在这里，
  // 页面只负责把状态映射到 ErrorBanner、PageStateBoundary 与卡片。
  const { data: dashboard, loading, error, execute, retry } = useAsync<DashboardOverview>(
    () => apiClient.getDashboard(),
    { immediate: true },
  );

  // 全站共享的单选应用筛选；时间范围与其余观察页共用单一事实源并写回 URL。
  const { searchParams, patch } = useUrlState();
  const { apps, appId, selectApp, loading: appsLoading, error: appsError, retry: retryApps } = useAppFilter();
  const { timeRange, setTimeRange, params: timeParams } = useTimeRange(
    searchParams.get(DRILLDOWN.range) || '24h',
  );
  const changeTimeRange = useCallback((value: string) => {
    setTimeRange(value);
    patch({ [DRILLDOWN.range]: value });
  }, [patch]);

  // 一个刷新 trigger 同时驱动计数卡与概览区，避免两套重取时序。
  const overview = useObservabilityOverview(timeParams, appId, !appsLoading);
  // 下半部分旧区块默认折叠，保持「胶囊 → 图表 → Top5 → 下钻」的信息层次
  const [legacyOpen, setLegacyOpen] = useState(false);
  const refreshCallback = useCallback(() => {
    void execute();
    overview.refresh();
  }, [execute, overview.refresh]);
  const { interval: refreshInterval, setInterval: setRefreshInterval } = useAutoRefresh(refreshCallback, '30s');

  return (
    <div>
      <PageHeader
        title="Dashboard Overview"
        icon="fas fa-chart-pie"
        actions={
          <PageTimeControls
            leading={<AppFilterSelect apps={apps} value={appId} loading={appsLoading} error={appsError} onRetry={retryApps} onChange={selectApp} />}
            value={timeRange}
            onChange={changeTimeRange}
            onRefresh={refreshCallback}
            refreshInterval={refreshInterval}
            onRefreshIntervalChange={setRefreshInterval}
          />
        }
      />

      {error && (
        <div className="mb-6" data-slot="dashboard-error">
          <ErrorBanner onDismiss={retry} dismissLabel="重试">
            概览加载失败：{error.message}
            {error.requestId && <span className="ml-2 text-xs opacity-75">({error.requestId})</span>}
          </ErrorBanner>
        </div>
      )}

      {/* 统计卡片 — 概览→下钻契约：点击带来源 referer 与指标上下文 */}
      <PageStateBoundary
        loading={loading && !dashboard}
        empty={!loading && !error && !dashboard}
        skeleton={<StatCardSkeleton />}
        emptyState={
          <div className="flex flex-col items-center gap-3 py-6">
            <span className="text-sm text-ink-muted">暂无概览数据</span>
            <Button size="sm" variant="outline" onClick={retry}>重新加载</Button>
          </div>
        }
      >
        {error ? (
          <div className="mb-8 rounded-ui border border-line bg-surface p-6 text-sm text-ink-muted"
            data-slot="dashboard-stats-unavailable">
            概览数据暂不可用，请点击上方「重试」。
          </div>
        ) : (
          <>
          <div className="mb-2 text-xs text-ink-muted" data-slot="dashboard-stats-scope">
            全局控制面统计 · 不随顶部应用筛选变化
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
            {STAT_CARDS.map(card => (
              <div
                key={card.key}
                role="button"
                tabIndex={0}
                data-slot="dashboard-stat-card"
                data-metric={card.metric}
                onClick={() => navigate(buildDrilldown(card.path, {}, currentReferer()))}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(buildDrilldown(card.path, {
                      [DRILLDOWN.metric]: card.metric,
                    }, currentReferer()));
                  }
                }}
                className="bg-surface rounded-xl shadow-sm p-6 border border-line hover:shadow-md transition-shadow cursor-pointer content-fade-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-ink-muted text-sm">{card.label}</p>
                    <p className={`text-3xl font-bold ${card.valueClass}`}>
                      {dashboard?.[card.key] ?? 0}
                    </p>
                  </div>
                  <div className={`w-12 h-12 ${card.iconBg} rounded-lg flex items-center justify-center`}>
                    <i className={`${card.icon} ${card.iconColor} text-xl`} />
                  </div>
                </div>
                {card.footer && dashboard && <div className="mt-3">{card.footer(dashboard)}</div>}
              </div>
            ))}
          </div>
          </>
        )}
      </PageStateBoundary>

      {/* 健康度胶囊 → 图表 → Top5 → 下钻（全部基于真实后端数据） */}
      <ObservabilityOverview
        data={overview.data}
        loading={overview.loading}
        error={overview.error}
        onRetry={overview.refresh}
        timeRange={timeRange}
      />

      {/* 下半部分：旧区块默认折叠，避免与概览信息层次争抢首屏 */}
      <section className="mb-6" data-slot="dashboard-legacy-section">
        <button
          type="button"
          data-slot="dashboard-legacy-toggle"
          aria-expanded={legacyOpen}
          onClick={() => setLegacyOpen(v => !v)}
          className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft hover:bg-canvas"
        >
          <i className="fas fa-cog text-ink-muted" />
          系统信息与快捷入口
          <i className={`fas fa-chevron-${legacyOpen ? 'up' : 'down'} ml-auto text-[10px] text-ink-muted`} />
        </button>
        {legacyOpen && (
          <>
      {/* 下半部分：Quick Actions + 系统信息 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Quick Actions — 占 2 列 */}
        <div className="lg:col-span-2 bg-surface rounded-xl shadow-sm p-6 border border-line">
          <h3 className="text-lg font-semibold text-ink mb-4 flex items-center gap-2">
            <i className="fas fa-bolt text-warning-600 dark:text-warning-300" />
            Quick Actions
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {QUICK_ACTIONS.map((action) => (
              <button
                key={action.label}
                onClick={() => navigate(action.path)}
                className={`px-4 py-3 rounded-lg transition flex items-center gap-2.5 text-sm font-medium ${action.color}`}
              >
                <i className={action.icon} />
                {action.label}
              </button>
            ))}
          </div>
        </div>

        {/* 系统信息 — 占 1 列 */}
        <div className="bg-surface rounded-xl shadow-sm p-6 border border-line">
          <h3 className="text-lg font-semibold text-ink mb-4 flex items-center gap-2">
            <i className="fas fa-info-circle text-primary-600 dark:text-primary-300" />
            System Info
          </h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Status</span>
              <span className="flex items-center gap-1.5 text-success-700 dark:text-success-300 font-medium">
                <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
                Healthy
              </span>
            </div>
            <div className="border-t border-line" />
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Apps</span>
              <span className="text-ink-soft font-medium">{dashboard?.total_apps ?? 0}</span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Instances</span>
              <span className="text-ink-soft font-medium">
                <span className="text-success-700 dark:text-success-300">{dashboard?.online_instances ?? 0}</span>
                <span className="text-ink-muted mx-1">/</span>
                {dashboard?.total_instances ?? 0}
              </span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Services</span>
              <span className="text-ink-soft font-medium">{dashboard?.total_services ?? 0}</span>
            </div>
            <div className="border-t border-line" />
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Auto Refresh</span>
              <span className="text-ink-soft font-medium">30s</span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-muted">Version</span>
              <span className="text-ink-muted font-mono text-xs">v1.0.0</span>
            </div>
          </div>
        </div>
      </div>

      {/* 健康度概览 */}
      <div className="mt-6 bg-surface rounded-xl shadow-sm p-6 border border-line">
        <h3 className="text-lg font-semibold text-ink mb-4 flex items-center gap-2">
          <i className="fas fa-heartbeat text-danger-600 dark:text-danger-300" />
          Health Overview
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Instance 健康度 */}
          <div className="bg-canvas rounded-lg p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-ink-soft">Instance Health</span>
              <span className="text-sm font-bold text-success-700 dark:text-success-300">
                {dashboard?.total_instances
                  ? Math.round(((dashboard?.online_instances ?? 0) / dashboard.total_instances) * 100)
                  : 0}%
              </span>
            </div>
            <div className="w-full bg-line rounded-full h-2">
              <div
                className="bg-green-500 h-2 rounded-full transition-all duration-500"
                style={{
                  width: `${
                    dashboard?.total_instances
                      ? Math.round(((dashboard?.online_instances ?? 0) / dashboard.total_instances) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <p className="text-xs text-ink-muted mt-1.5">
              {dashboard?.online_instances ?? 0} online / {dashboard?.total_instances ?? 0} total
            </p>
          </div>

          {/* Task 成功率 */}
          <div className="bg-canvas rounded-lg p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-ink-soft">Task Queue</span>
              <span className="text-sm font-bold text-warning-700 dark:text-warning-300">
                {dashboard?.pending_tasks ?? 0} pending
              </span>
            </div>
            <div className="flex gap-2 mt-1">
              {(dashboard?.running_tasks ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-primary-100 px-2 py-0.5 text-xs font-medium text-primary-800 dark:bg-primary-900/40 dark:text-primary-200">
                  <i className="fas fa-spinner fa-spin text-[10px]" />
                  {dashboard?.running_tasks} running
                </span>
              )}
              {(dashboard?.pending_tasks ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-warning-100 px-2 py-0.5 text-xs font-medium text-warning-800 dark:bg-warning-900/40 dark:text-warning-200">
                  <i className="fas fa-clock text-[10px]" />
                  {dashboard?.pending_tasks} pending
                </span>
              )}
              {(dashboard?.pending_tasks ?? 0) === 0 && (dashboard?.running_tasks ?? 0) === 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-success-100 px-2 py-0.5 text-xs font-medium text-success-800 dark:bg-success-900/40 dark:text-success-200">
                  <i className="fas fa-check text-[10px]" />
                  All clear
                </span>
              )}
            </div>
          </div>

          {/* Observability 状态 */}
          <div className="bg-canvas rounded-lg p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-ink-soft">Observability</span>
            </div>
            <div className="space-y-1.5">
              <button onClick={() => navigate('/traces')} className="w-full flex items-center gap-2 text-xs text-ink-soft hover:text-primary-600 transition-colors">
                <i className="fas fa-route w-4 text-center" />
                <span>Traces — Distributed Tracing</span>
                <i className="fas fa-chevron-right text-[10px] ml-auto text-ink-muted" />
              </button>
              <button onClick={() => navigate('/metrics')} className="w-full flex items-center gap-2 text-xs text-ink-soft hover:text-primary-600 transition-colors">
                <i className="fas fa-chart-line w-4 text-center" />
                <span>Metrics — 面板网格</span>
                <i className="fas fa-chevron-right text-[10px] ml-auto text-ink-muted" />
              </button>
              <button onClick={() => navigate('/services')} className="w-full flex items-center gap-2 text-xs text-ink-soft hover:text-primary-600 transition-colors">
                <i className="fas fa-project-diagram w-4 text-center" />
                <span>Services — Registry &amp; Config</span>
                <i className="fas fa-chevron-right text-[10px] ml-auto text-ink-muted" />
              </button>
            </div>
          </div>
        </div>
      </div>
          </>
        )}
      </section>
    </div>
  );
}
