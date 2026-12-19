/**
 * ServiceInstancesTab — 服务实例列表 Tab
 *
 * 展示指定服务下的所有实例，支持状态筛选和基本信息展示。
 * 点击实例可跳转到 Instances 页面进行详细管理。
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '@/api/client';
import { readableError } from '@/utils/readable-error';
import { resolveInstancePid } from '@/utils/instance';
import EmptyState from '@/components/EmptyState';
import { Button } from '@/components/ui/button';
import { ErrorBanner } from '@/components/ui/error-banner';
import { PageStateBoundary } from '@/components/ui/page-state-boundary';
import type { Instance } from '@/types/api';

// ── Props ──────────────────────────────────────────────

interface ServiceInstancesTabProps {
  appId: string;
  serviceName: string;
}

// ── 工具函数 ──────────────────────────────────────────

function formatRelativeTime(ts: number): string {
  if (!ts) return '-';
  const ms = ts < 10000000000 ? ts * 1000 : ts;
  const diff = Date.now() - ms;
  if (diff < 0) return '-';
  if (diff < 30_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleString('zh-CN');
}

function formatUptime(ts: number): string {
  if (!ts) return '-';
  const ms = ts < 10000000000 ? ts * 1000 : ts;
  const diff = Date.now() - ms;
  if (diff < 0) return '-';
  const secs = Math.floor(diff / 1000);
  const mins = Math.floor(secs / 60);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days > 0) return `${days}d ${hrs % 24}h`;
  if (hrs > 0) return `${hrs}h ${mins % 60}m`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
}

// ── 状态筛选 ──────────────────────────────────────────

type StatusFilter = 'all' | 'online' | 'offline';

const FILTER_COLORS: Record<StatusFilter, { active: string; dot: string }> = {
  all: {
    active: 'text-primary-700 bg-primary-50 ring-primary-200 dark:text-primary-200 dark:bg-primary-900/40 dark:ring-primary-800',
    dot: 'bg-ink-muted',
  },
  online: {
    active: 'text-success-700 bg-success-50 ring-success-200 dark:text-success-200 dark:bg-success-900/40 dark:ring-success-800',
    dot: 'bg-success-500',
  },
  offline: { active: 'text-ink-soft bg-canvas ring-line-strong', dot: 'bg-line-strong' },
};

// ── 主组件 ──────────────────────────────────────────────

export default function ServiceInstancesTab({ appId, serviceName }: ServiceInstancesTabProps) {
  const navigate = useNavigate();

  const [instances, setInstances] = useState<Instance[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const loadInstances = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await apiClient.getInstances('', {
        app_id: appId,
        service_name: serviceName,
      });
      setInstances(data);
    } catch (e) {
      // 与全站失败态同口径：带 status 的后端消息保留排查线索，客户端异常不暴露技术细节。
      const detail = readableError(e, '');
      setLoadError(detail ? `实例列表加载失败：${detail}` : '实例列表加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [appId, serviceName]);

  useEffect(() => {
    loadInstances();
  }, [loadInstances]);

  // ── 过滤 ──────────────────────────────────────────

  const filteredInstances = useMemo(() => {
    if (statusFilter === 'online') return instances.filter(i => i.status?.state === 'online');
    if (statusFilter === 'offline') return instances.filter(i => i.status?.state !== 'online');
    return instances;
  }, [instances, statusFilter]);

  const stats = useMemo(() => {
    let online = 0;
    for (const inst of instances) {
      if (inst.status?.state === 'online') online++;
    }
    return { total: instances.length, online, offline: instances.length - online };
  }, [instances]);

  // ── Render ──────────────────────────────────────────

  return (
    <div className="space-y-3" aria-busy={loading || undefined}>
      {/* 失败态：可播报的中文语境 + 就地重试；旧数据仍保留在下方 */}
      {loadError && (
        <div className="flex flex-wrap items-center gap-2" data-slot="service-instances-load-error">
          <div className="min-w-[12rem] flex-1"><ErrorBanner>{loadError}</ErrorBanner></div>
          <Button variant="outline" size="sm" onClick={loadInstances}>重试</Button>
        </div>
      )}

      <PageStateBoundary
        loading={loading && instances.length === 0}
        empty={!loadError && instances.length === 0}
        emptyState={
          <EmptyState
            icon="fas fa-server"
            title="No Instances"
            description="This service has no registered instances."
            size="sm"
            action={<Button size="sm" variant="outline" onClick={() => navigate('/instances')}>查看实例列表</Button>}
          />
        }
      >
      {!loadError || instances.length > 0 ? (
      <div className="space-y-3">
      {/* 顶部统计 + 筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2" role="group" aria-label="实例状态筛选">
          {(['all', 'online', 'offline'] as StatusFilter[]).map(filter => {
            const count = filter === 'all' ? stats.total : filter === 'online' ? stats.online : stats.offline;
            const isActive = statusFilter === filter;
            return (
              <button
                key={filter}
                type="button"
                onClick={() => setStatusFilter(filter)}
                aria-label={`${filter}: ${count}`}
                aria-pressed={isActive}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium transition select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                  isActive ? `${FILTER_COLORS[filter].active} ring-1` : 'text-ink-muted hover:text-ink hover:bg-canvas'
                }`}
              >
                <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${isActive ? FILTER_COLORS[filter].dot : 'bg-line-strong'}`} />
                <span className="capitalize">{filter}</span>
                <span className="font-bold tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={loadInstances}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-canvas transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            title="Refresh"
            aria-label="刷新实例"
          >
            <i aria-hidden="true" className={`fas fa-sync-alt text-[10px] ${loading ? 'fa-spin' : ''}`} />
          </button>
          <button
            onClick={() => navigate('/instances')}
            className="text-[10px] text-primary-700 hover:text-primary-800 dark:text-primary-200 dark:hover:text-primary-100 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            title="Go to Instances page"
          >
            <i aria-hidden="true" className="fas fa-external-link-alt mr-1 text-[8px]" />Full View
          </button>
        </div>
      </div>

      {/* 实例列表 */}
      <div className="space-y-1.5">
        {filteredInstances.map(inst => {
          const isOnline = inst.status?.state === 'online';
          const pid = resolveInstancePid(inst);
          return (
            <div
              key={inst.agent_id}
              className="flex items-center gap-3 px-3 py-2.5 bg-canvas border border-line rounded-lg hover:bg-canvas/80 transition group"
            >
              {/* 状态图标 */}
              <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                isOnline ? 'bg-success-50 text-success-600 dark:bg-success-900/40 dark:text-success-200' : 'bg-surface text-ink-muted'
              }`}>
                <i aria-hidden="true" className="fas fa-server text-xs" />
              </div>

              {/* 主信息 */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold text-ink-soft truncate">
                    {inst.hostname || inst.agent_id.substring(0, 12)}
                  </span>
                  <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${isOnline ? 'bg-success-500' : 'bg-line-strong'}`} />
                  <span className="text-[9px] text-ink-muted font-mono truncate">{inst.ip || '0.0.0.0'}</span>
                </div>
                <div className="flex items-center gap-2 mt-0.5 text-[9px] text-ink-muted">
                  <span>v{inst.version || '?'}</span>
                  <span aria-hidden="true" className="text-ink-muted">·</span>
                  <span data-slot="service-instance-pid"
                    title={pid.source === 'metadata' ? 'PID 来自 metadata process.pid' : undefined}>
                    PID {pid.value || '?'}
                  </span>
                  <span aria-hidden="true" className="text-ink-muted">·</span>
                  <span>up {formatUptime(inst.start_time)}</span>
                </div>
              </div>

              {/* 右侧：心跳时间 */}
              <div className="text-right flex-shrink-0">
                <div className="text-[9px] text-ink-muted">
                  <i aria-hidden="true" className="fas fa-heartbeat text-[8px] mr-0.5" />
                  {formatRelativeTime(inst.last_heartbeat)}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {filteredInstances.length === 0 && (
        <EmptyState
          icon="fas fa-filter"
          title="No matching instances"
          description="Try changing the status filter."
          size="sm"
        />
      )}
    </div>
      ) : null}
    </PageStateBoundary>
    </div>
  );
}
