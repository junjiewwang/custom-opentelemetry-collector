/**
 * Storage Admin 页面 - 存储管理与状态监控
 *
 * 功能：
 * - 存储健康状态概览
 * - 磁盘使用量（总量/已用/可用 + 按信号类型分布）
 * - 按天存储用量趋势图（按 App 分线，按信号分线）
 * - 索引列表（名称、文档数、大小、信号类型）
 * - 数据清除操作
 *
 * 注意：保留策略（retention）已移至 App 配置页面管理，属于业务配置而非存储运维。
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { apiClient } from '@/api/client';
import type { App } from '@/types/api';
import type {
  StorageStatus,
  StorageHealth,
  DiskUsage,
  IndexInfo,
  SignalType,
  DailyStorageResponse,
} from '@/types/storage';
import { formatBytes, DAILY_RANGES } from '@/types/storage';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import PageHeader from '@/components/PageHeader';
import type { ChartSeries } from '@/types/metric';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { PageShell } from '@/components/ui/page-shell';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Skeleton } from '@/components/ui/skeleton';
import { StatValue } from '@/components/ui/stat';
import { cn } from '@/lib/utils';

// ============================================================================
// Component
// ============================================================================

export default function StorageAdminPage() {
  // ========================================================================
  // State
  // ========================================================================

  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [diskUsage, setDiskUsage] = useState<DiskUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [available, setAvailable] = useState<boolean | null>(null);

  // Apps
  const [apps, setApps] = useState<App[]>([]);
  const [selectedAppId, setSelectedAppId] = useState('');

  // Daily usage chart
  const [dailyData, setDailyData] = useState<DailyStorageResponse | null>(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState('');
  const [dailyRangeDays, setDailyRangeDays] = useState(7);

  // ========================================================================
  // Load data
  // ========================================================================

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const results = await Promise.allSettled([
        apiClient.getStorageStatus(),
        apiClient.getStorageHealth(),
        apiClient.getStorageDiskUsage(),
        apiClient.getApps(),
      ]);
      const [statusRes, healthRes, diskRes, appsRes] = results;

      // 503 表示扩展未启用，是已知状态而非错误；提前返回避免误报。
      if (statusRes.status === 'rejected' && (statusRes.reason as { status?: number })?.status === 503) {
        setAvailable(false);
        return;
      }

      // 可选接口失败时仍保留已拿到的数据，但错误必须可见。
      // 索引列表先做形状归一化，畸形响应用空列表表达而非整页白屏。
      if (statusRes.status === 'fulfilled') {
        const s = statusRes.value;
        setStatus(s && typeof s === 'object'
          ? { ...s, indices: Array.isArray(s.indices) ? s.indices.filter(i => i && typeof i === 'object') : [] }
          : null);
      }
      if (healthRes.status === 'fulfilled') setHealth(healthRes.value);
      if (diskRes.status === 'fulfilled') setDiskUsage(diskRes.value);
      if (appsRes.status === 'fulfilled') setApps(Array.isArray(appsRes.value) ? appsRes.value : []);
      setAvailable(true);

      // allSettled 本身不会 reject，显式把首个失败交给 catch 统一处理，避免静默吞错。
      const failure = results.find(r => r.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    } catch (err: unknown) {
      // 与按天用量同一口径：带 status 的后端消息保留排查线索，但前置中文语境；
      // 客户端解析/网络异常统一不把技术细节推给用户。
      const e = err as { status?: number; message?: string };
      const readable = typeof e.status === 'number' && e.message && e.message !== 'Request failed';
      setError(readable && e.message
        ? `存储状态加载失败：${e.message}`
        : '存储状态加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Load daily usage data when range or app changes
  const loadDailyUsage = useCallback(async () => {
    setDailyLoading(true);
    setDailyError('');
    try {
      const end = new Date();
      const start = new Date(end.getTime() - dailyRangeDays * 24 * 60 * 60 * 1000);
      const resp = await apiClient.getStorageDailyUsage({
        start: start.toISOString(),
        end: end.toISOString(),
        appId: selectedAppId || undefined,
      });
      // 只有形状合规的按天用量才进入图表，畸形响应用空态表达而非整页白屏。
      setDailyData(resp && Array.isArray(resp.points)
        ? { ...resp, points: resp.points.filter(p => p && typeof p === 'object') }
        : null);
    } catch (err: unknown) {
      // 客户端解析/网络异常与客户端生成的 Request failed 都不把技术细节推给用户。
      const e = err as { status?: number; message?: string };
      const readable = typeof e.status === 'number' && e.message && e.message !== 'Request failed';
      setDailyError(readable && e.message
        ? `按天用量加载失败：${e.message}`
        : '按天用量加载失败，请重试');
    } finally {
      setDailyLoading(false);
    }
  }, [dailyRangeDays, selectedAppId]);

  useEffect(() => {
    if (available) {
      loadDailyUsage();
    }
  }, [available, loadDailyUsage]);

  // ========================================================================
  // Handlers
  // ========================================================================

  const handleRefresh = useCallback(() => {
    void loadData();
    if (available) void loadDailyUsage();
  }, [loadData, loadDailyUsage, available]);

  // ========================================================================
  // Render: Not Available
  // ========================================================================

  if (available === false) {
    return (
      <div className="min-h-full bg-canvas p-6 lg:p-8">
        <Card className="mx-auto max-w-2xl border-warning-100 bg-warning-50 p-5">
          <div className="flex items-center gap-2">
            <Badge tone="amber">Unavailable</Badge>
            <CardTitle>存储管理不可用</CardTitle>
          </div>
          <CardDescription className="mt-2 text-warning-700">
            存储管理需要配置 <code className="rounded bg-warning-100 px-1 font-mono text-xs">observability.storage_extension</code>。
            请确保 observabilitystorageext 扩展已启用并正确配置。
          </CardDescription>
        </Card>
      </div>
    );
  }

  if (loading) {
    return (
      <PageShell>
        <div aria-busy="true" className="space-y-3" data-slot="storage-loading">
          <Skeleton className="h-8 w-48 rounded-ui" />
          <Skeleton className="h-4 w-full max-w-2xl rounded-ui" />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[0, 1, 2].map(i => <Skeleton key={i} className="h-28 rounded-ui" />)}
          </div>
          <Skeleton className="h-64 rounded-ui" />
        </div>
      </PageShell>
    );
  }

  // ========================================================================
  // Render
  // ========================================================================

  return (
    <PageShell>
      {/* Page Header */}
      <PageHeader
        variant="token"
        eyebrow="Observability / storage operations"
        title="存储管理"
        description="后端健康、磁盘用量与索引分布。保留策略按 App 在应用配置页面管理。"
        actions={
          <>
            {apps.length > 0 && (
              <Select
                aria-label="Filter by app"
                value={selectedAppId}
                onChange={e => setSelectedAppId(e.target.value)}
              >
                <option value="">全部 App</option>
                {apps.map(a => (
                  <option key={a.id} value={a.id}>{a.name || a.id}</option>
                ))}
              </Select>
            )}
            <Button variant="outline" size="sm" className="h-9" onClick={handleRefresh}>刷新</Button>
          </>
        }
      />

      {/* Error：横幅保留排查线索，同时给出就地重试入口。 */}
      {error && (
        <div className="flex flex-wrap items-center gap-2" data-slot="storage-load-error">
          <div className="min-w-[12rem] flex-1"><ErrorBanner onDismiss={() => setError('')}>{error}</ErrorBanner></div>
          <Button variant="outline" onClick={handleRefresh}>重试</Button>
        </div>
      )}
      {dailyError && (
        <ErrorBanner onDismiss={() => setDailyError('')}>
          {dailyError}
        </ErrorBanner>
      )}

      {/* Health + Overview Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs font-medium text-ink-muted">健康状态</div>
          <div className="mt-2 flex items-center gap-2">
            <span aria-hidden="true" className={cn('h-2 w-2 rounded-full',
              !health ? 'bg-line-strong' : health.healthy ? 'bg-success-500' : 'bg-danger-500')} />
            <Badge tone={!health ? 'neutral' : health.healthy ? 'green' : 'red'}>
              {!health ? '未知' : health.healthy ? '健康' : '异常'}
            </Badge>
          </div>
          {health?.latency_ms !== undefined && (
            <p className="mt-2 font-mono text-xs text-ink-muted">latency · {health.latency_ms}ms</p>
          )}
        </Card>

        <Card className="p-4">
          <div className="text-xs font-medium text-ink-muted">存储后端</div>
          <div className="mt-2 truncate font-mono text-lg font-semibold text-ink">{status?.provider || '—'}</div>
          {status?.version && <p className="mt-1 font-mono text-xs text-ink-muted">v{status.version}</p>}
        </Card>

        <Card className="p-4">
          <div className="text-xs font-medium text-ink-muted">磁盘使用</div>
          {diskUsage ? (
            <>
              <div className="mt-2 font-mono text-sm font-semibold tabular-nums text-ink">
                {formatBytes(diskUsage.usedBytes)} / {formatBytes(diskUsage.totalBytes)}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-line">
                <div
                  className="h-full rounded-full bg-primary-600 transition-all"
                  style={{ width: `${diskUsage.totalBytes > 0 ? (diskUsage.usedBytes / diskUsage.totalBytes * 100) : 0}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-ink-muted">可用 {formatBytes(diskUsage.availableBytes)}</p>
            </>
          ) : (
            <p className="mt-2 text-ink-muted">—</p>
          )}
        </Card>
      </div>

      {/* Disk Usage by Signal */}
      {diskUsage?.bySignal && Object.keys(diskUsage.bySignal).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>按信号类型分布</CardTitle>
            <Badge tone="neutral">3 signals</Badge>
          </CardHeader>
          <CardContent className="grid grid-cols-3 gap-4">
            {(['trace', 'metric', 'log'] as SignalType[]).map(signal => (
              <StatValue
                key={signal}
                label={signal}
                value={diskUsage.bySignal?.[signal] ? formatBytes(diskUsage.bySignal[signal]) : '—'}
              />
            ))}
          </CardContent>
        </Card>
      )}

      {/* Daily Storage Usage Chart */}
      <DailyUsageSection
        data={dailyData}
        loading={dailyLoading}
        rangeDays={dailyRangeDays}
        onRangeChange={setDailyRangeDays}
        appName={selectedAppId ? (apps.find(a => a.id === selectedAppId)?.name || selectedAppId) : undefined}
        apps={apps}
      />

      {/* Indices Table */}
      {Array.isArray(status?.indices) && status.indices.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>索引列表</CardTitle>
            <Badge tone="neutral">{status.indices.length} indices</Badge>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-canvas text-[11px] uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-medium">名称</th>
                    <th scope="col" className="px-5 py-2.5 font-medium">信号类型</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">文档数</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">大小</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {status.indices.map((idx: IndexInfo) => (
                    <tr key={idx.name} className="hover:bg-canvas/60">
                      <td className="px-5 py-2.5 font-mono text-xs text-ink">{idx.name}</td>
                      <td className="px-5 py-2.5"><SignalBadge signal={idx.signal} /></td>
                      <td className="px-5 py-2.5 text-right font-mono text-xs text-ink-soft">
                        {Number(idx.docsCount ?? 0).toLocaleString()}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono text-xs text-ink-soft">
                        {formatBytes(idx.sizeBytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}

// ============================================================================
// Helper Components
// ============================================================================

// ============================================================================
// DailyUsageSection
// ============================================================================

interface DailyUsageSectionProps {
  data: DailyStorageResponse | null;
  loading: boolean;
  rangeDays: number;
  onRangeChange: (days: number) => void;
  appName?: string;
  apps?: App[];
}

function DailyUsageSection({ data, loading, rangeDays, onRangeChange, appName, apps }: DailyUsageSectionProps) {
  const appNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    apps?.forEach(a => { m[a.id] = a.name || a.id; });
    return m;
  }, [apps]);

  const series: ChartSeries[] = useMemo(() => {
    if (!data || !Array.isArray(data.points) || data.points.length === 0) return [];
    const points = data.points.filter(p => p && typeof p === 'object');

    if (appName) {
      // Specific App → one line per signal
      const signals = ['trace', 'metric', 'log'];
      return signals
        .filter(signal => points.some(p => (p.bySignal?.[signal] ?? 0) > 0))
        .map(signal => ({
          name: `${appName} - ${signal}`,
          labels: {},
          data: points.map(p => ({
            time: new Date(p.date).getTime(),
            value: p.bySignal?.[signal] ?? 0,
          })),
        }));
    }

    // All Apps → one line per app (show as "appId (名称)")
    const appIds = new Set<string>();
    points.forEach(p => Object.keys(p.byApp || {}).forEach(id => appIds.add(id)));
    return Array.from(appIds).sort().map(appId => ({
      name: appNameMap[appId] ? `${appId} (${appNameMap[appId]})` : appId,
      labels: {},
      data: points.map(p => ({
        time: new Date(p.date).getTime(),
        value: p.byApp?.[appId] ?? 0,
      })),
    }));
  }, [data, appName, appNameMap]);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>按天存储用量</CardTitle>
          {appName && <Badge tone="blue">{appName}</Badge>}
        </div>
        <div className="flex gap-1" role="group" aria-label="Time range">
          {DAILY_RANGES.map(r => (
            <Button
              key={r.days}
              size="sm"
              variant={rangeDays === r.days ? 'default' : 'ghost'}
              aria-pressed={rangeDays === r.days}
              className="h-7 px-2.5 text-xs"
              onClick={() => onRangeChange(r.days)}
            >
              {r.label}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <TimeSeriesChart
          series={series}
          chartType="area"
          unit="bytes"
          height={200}
          loading={loading}
        />
      </CardContent>
    </Card>
  );
}

// ============================================================================
// SignalBadge
// ============================================================================

function SignalBadge({ signal }: { signal: SignalType }) {
  const tones: Record<string, 'blue' | 'green' | 'neutral'> = {
    trace: 'blue',
    metric: 'green',
    log: 'neutral',
  };
  return <Badge tone={tones[signal] ?? 'neutral'}>{signal}</Badge>;
}
