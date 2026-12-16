/**
 * 运维配置页面 - 管理全局运行时配置。
 *
 * 信息架构：按配置键的域分组；每行统一为「键/说明/状态」+「值/操作」两栏，
 * 左侧竖线（变更态轨道）编码该键的下发状态：灰=未设置、蓝=运营端已下发、
 * 琥珀=有未保存改动。优先级链只在页头说明一次，避免逐行重复。
 *
 * 优先级：本地 -D > 运营端下发 > 探针推导。若实例被本地 -D 覆盖，
 * 页面通过实例列表的「Tunnel 来源」徽标提示，避免误判下发失败。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useUrlState } from '@/hooks/useUrlState';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import { useConfirm } from '@/components/ConfirmDialog';
import PageHeader from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PageShell } from '@/components/ui/page-shell';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Skeleton } from '@/components/ui/skeleton';
import { StatCard } from '@/components/ui/stat';
import { Tabs } from '@/components/ui/tabs';
import { statusToneBg } from '@/lib/statusTone';
import { cn } from '@/lib/utils';
import { readableError } from '@/utils/readable-error';
import type { OpsConfigView, AuditEntry, EntryStatus, SchemaEntry } from '@/types/opsConfig';

/** 按 value_type 给出贴合校验器的示例，避免给数值/URL 键展示 websocket 示例。 */
const PLACEHOLDER_BY_TYPE: Record<string, string> = {
  base_url: 'https://collector.example.com',
  url: 'https://collector.example.com',
  number: '15000',
  int: '15000',
  duration: '30s',
  boolean: 'true',
  bool: 'true',
};
const placeholderFor = (valueType: string) => PLACEHOLDER_BY_TYPE[valueType] || 'Enter a value';

export default function OpsConfigPage() {
  const [view, setView] = useState<OpsConfigView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [instances, setInstances] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const { showToast } = useToast();
  const confirm = useConfirm();

  // syncDrafts=false 用于写操作后的刷新：只更新服务端状态，不覆盖其它键的未保存输入。
  const load = useCallback(async (syncDrafts = true) => {
    setLoading(true);
    setLoadError('');
    try {
      const [configData, auditEntries, opsInstances] = await Promise.all([
        apiClient.getOpsConfigs(),
        apiClient.getOpsConfigAudit(),
        apiClient.getOpsInstances(),
      ]);
      setView(configData);
      setAudit(auditEntries);
      setInstances(opsInstances);
      if (syncDrafts) {
        const next: Record<string, string> = {};
        for (const entry of configData.schema || []) {
          next[entry.key] = configData.configs?.[entry.key] || '';
        }
        setDrafts(next);
      }
    } catch {
      // 加载失败不把后端技术细节推给用户，也不落到四个零值与「暂无变更」的误导空态。
      setLoadError('配置加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const counts = (() => {
    let local = 0;
    let ops = 0;
    let derived = 0;
    let unknown = 0;
    for (const inst of instances) {
      const source = String(inst.arthas_tunnel_source || '');
      if (source === 'local') local += 1;
      else if (source === 'ops') ops += 1;
      else if (source === 'derived') derived += 1;
      else unknown += 1;
    }
    return { local, ops, derived, unknown };
  })();

  const groups = useMemo(() => {
    const byDomain = new Map<string, SchemaEntry[]>();
    for (const entry of view?.schema || []) {
      const dot = entry.key.indexOf('.');
      const domain = dot > 0 ? entry.key.slice(0, dot) : 'general';
      const bucket = byDomain.get(domain) || [];
      bucket.push(entry);
      byDomain.set(domain, bucket);
    }
    return Array.from(byDomain.entries());
  }, [view]);

  // 配置域按 schema 动态生成 Tabs：只有真实存在的域才出现（能力门控），
  // 非法 tab 回落到第一个域，当前域写回 URL 可分享/刷新还原。
  const { searchParams, patch } = useUrlState();
  const domains = groups.map(([domain]) => domain);
  const urlTab = searchParams.get('tab');
  const activeDomain = urlTab && domains.includes(urlTab) ? urlTab : domains[0] ?? '';

  const statusOf = (entry: SchemaEntry): EntryStatus => {
    const saved = view?.configs?.[entry.key] || '';
    const draft = drafts[entry.key] || '';
    if (draft !== saved) return { label: 'Unsaved', tone: 'amber' };
    if (saved) return { label: 'Applied', tone: 'blue' };
    return { label: 'Not set', tone: 'neutral' };
  };

  const dirtyCount = (view?.schema || []).filter(
    (entry) => (drafts[entry.key] || '') !== (view?.configs?.[entry.key] || ''),
  ).length;

  const save = async (key: string) => {
    const value = (drafts[key] || '').trim();
    setSaving(key);
    try {
      await apiClient.putOpsConfig(key, value);
      showToast(`Saved ${key}`, 'success');
      await load(false);
    } catch (e) {
      showToast(readableError(e, '配置保存失败，请重试'), 'error');
    } finally {
      setSaving(null);
    }
  };

  const remove = async (key: string) => {
    if (!(await confirm({ title: 'Delete ops config', message: `Delete ${key}? Probes will fall back to the derived endpoint.` }))) {
      return;
    }
    setSaving(key);
    try {
      await apiClient.deleteOpsConfig(key);
      showToast(`Deleted ${key}`, 'success');
      await load(false);
    } catch (e) {
      showToast(readableError(e, '配置删除失败，请重试'), 'error');
    } finally {
      setSaving(null);
    }
  };

  if (loading && !view) {
    return (
      <PageShell>
        <div aria-busy="true" className="space-y-3" data-slot="ops-config-loading">
          <Skeleton className="h-8 w-48 rounded-ui" />
          <Skeleton className="h-4 w-full max-w-2xl rounded-ui" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-ui" />)}
          </div>
          <Skeleton className="h-64 rounded-ui" />
        </div>
      </PageShell>
    );
  }

  const stats = [
    { label: 'Auto-derived endpoint', value: counts.derived, dotTone: 'green' as const },
    { label: 'Applied from ops', value: counts.ops, dotTone: 'blue' as const },
    { label: 'Overridden by local -D', value: counts.local, dotTone: 'amber' as const },
    { label: 'Unknown / legacy probe', value: counts.unknown, dotTone: 'neutral' as const },
  ];

  return (
    <PageShell>

        {/* 页头：复用 PageHeader 的 token 形态，与 Storage 页共用同一契约 */}
        <PageHeader
          variant="token"
          eyebrow="Control plane / runtime configuration"
          title="Ops Config"
          description="Values delivered to probes through the control plane. A local -D override wins over ops config, which wins over the derived endpoint."
          actions={
            <>
              <Badge tone="neutral">rev {view?.revision ?? '—'}</Badge>
              {dirtyCount > 0 && <Badge tone="amber">{dirtyCount} unsaved</Badge>}
            </>
          }
        />

        <div className="flex flex-wrap items-center gap-2 rounded-ui border border-line bg-surface px-4 py-3 text-xs text-ink-muted shadow-ui">
          <span className="font-medium text-ink-soft">Resolution order</span>
          <Badge tone="amber">local -D</Badge>
          <span aria-hidden="true" className="text-ink-muted">→</span>
          <Badge tone="blue">ops config</Badge>
          <span aria-hidden="true" className="text-ink-muted">→</span>
          <Badge tone="neutral">derived endpoint</Badge>
          <span className="ml-1">Local overrides are shown on the Instances page.</span>
        </div>

        {loadError && (
          <div className="flex flex-wrap items-center gap-2" data-slot="ops-config-load-error">
            <div className="min-w-[12rem] flex-1"><ErrorBanner>{loadError}</ErrorBanner></div>
            <Button variant="outline" onClick={() => void load()}>重试</Button>
          </div>
        )}

        {/* 来源分布：统一的等宽数字与语义色点，取代大号彩色数字卡片。
            加载失败时整块隐藏，四个零值不是真实的来源分布。 */}
        {!loadError && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {stats.map((stat) => (
            <StatCard key={stat.label} label={stat.label} value={stat.value} dotTone={stat.dotTone} />
          ))}
        </div>
        )}

        {/* 配置域分组：Tabs 由 schema 驱动，只渲染激活域 */}
        {groups.length > 1 && (
          <Tabs
            variant="underline"
            ariaLabel="Ops config domains"
            items={groups.map(([domain, entries]) => ({ id: domain, label: domain, badge: entries.length }))}
            value={activeDomain}
            onChange={(id) => patch({ tab: id })}
          />
        )}
        {groups.filter(([domain]) => domain === activeDomain).map(([domain, entries]) => (
          <Card key={domain}>
            <CardHeader>
              <div>
                <CardTitle>{domain}</CardTitle>
                <CardDescription>
                  {entries.length} {entries.length === 1 ? 'setting' : 'settings'} · changes are published per key
                </CardDescription>
              </div>
              <Badge tone="neutral">{domain}</Badge>
            </CardHeader>
            <CardContent className="p-0">
              <div className="divide-y divide-line">
                {entries.map((entry) => {
                  const status = statusOf(entry);
                  return (
                    <div key={entry.key} className="relative grid grid-cols-1 gap-4 px-5 py-4 lg:grid-cols-12 lg:gap-6">
                      {/* 变更态轨道：颜色直接编码下发状态 */}
                      <span
                        aria-hidden="true"
                        className={cn('absolute left-0 top-0 h-full w-[3px] rounded-l-ui', statusToneBg[status.tone])}
                      />
                      <div className="lg:col-span-5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[13px] font-medium text-ink">{entry.key}</span>
                          <Badge tone={status.tone}>{status.label}</Badge>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">{entry.description}</p>
                        <div className="mt-2 text-[11px] text-ink-muted">type · {entry.value_type}</div>
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start lg:col-span-7">
                        <Input
                          id={`ops-${entry.key}`}
                          mono
                          aria-label={`Value for ${entry.key}`}
                          className="flex-1"
                          value={drafts[entry.key] || ''}
                          placeholder={placeholderFor(entry.value_type)}
                          onChange={(e) => setDrafts({ ...drafts, [entry.key]: e.target.value })}
                        />
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            size="md"
                            disabled={saving === entry.key}
                            onClick={() => void save(entry.key)}
                          >
                            {saving === entry.key ? 'Saving…' : 'Save'}
                          </Button>
                          {view?.configs?.[entry.key] && (
                            <Button
                              variant="outline"
                              size="md"
                              disabled={saving === entry.key}
                              onClick={() => void remove(entry.key)}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        ))}

        {/* 变更记录：失败态不展示「0 entries / 暂无变更」的误导空态 */}
        {!loadError && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Recent changes</CardTitle>
              <CardDescription>Newest operator actions on this configuration</CardDescription>
            </div>
            <Badge tone="neutral">{audit.length} entries</Badge>
          </CardHeader>
          <CardContent className="p-0">
            {audit.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink-muted">
                No changes yet. Saving a key will create the first entry here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-ink-muted">
                    <tr>
                      {['Time', 'Key', 'Old', 'New', 'Operator', 'Revision'].map((heading) => (
                        <th key={heading} scope="col" className="whitespace-nowrap px-5 py-2.5 font-medium">{heading}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {audit.map((item, index) => (
                      <tr key={`${item.revision}-${index}`} className="hover:bg-canvas/60">
                        <td className="whitespace-nowrap px-5 py-2.5 text-xs text-ink-muted">
                          {new Date(item.timestamp).toLocaleString()}
                        </td>
                        <td className="px-5 py-2.5 font-mono text-xs text-ink">{item.key}</td>
                        <td className="px-5 py-2.5 font-mono text-xs text-ink-muted">{item.old_value || '—'}</td>
                        <td className="px-5 py-2.5 font-mono text-xs text-ink">{item.new_value || '—'}</td>
                        <td className="px-5 py-2.5 text-xs text-ink-muted">{item.operator || '—'}</td>
                        <td className="px-5 py-2.5 font-mono text-xs text-ink-muted">{item.revision}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
        )}
    </PageShell>
  );
}
