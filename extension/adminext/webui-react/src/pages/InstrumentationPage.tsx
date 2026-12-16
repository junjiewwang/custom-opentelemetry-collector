import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiClient } from '@/api/client';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import InstrumentationRuleEditor, { type InstrumentationRuleEditorPayload } from '@/components/InstrumentationRuleEditor';
import SearchableSelect, { type SelectOption } from '@/components/SearchableSelect';
import { readAppFilterPreference, writeAppFilterPreference } from '@/hooks/useAppFilter';
import { useConfirm } from '@/components/ConfirmDialog';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Button } from '@/components/ui/button';
import { readableError } from '@/utils/readable-error';
import { useToast } from '@/contexts/ToastContext';
import type { App, Instance, ServiceDetail } from '@/types/api';
import type {
  InstrumentationAuditAction,
  InstrumentationAuditSource,
  InstrumentationAuditStatus,
  InstrumentationInstrumentType,
  InstrumentationRule,
  InstrumentationRuleAuditEntry,
  InstrumentationRuleDesiredState,
  InstrumentationRuntimeDriftReason,
  InstrumentationRuleRuntimeSnapshot,
  InstrumentationRuleRuntimeSnapshotTarget,
  InstrumentationRuleTargetStatus,
  InstrumentationRuntimeRefreshStatus,
  InstrumentationTargetState,
} from '@/types/instrumentation';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';

type RuleStateFilter = 'all' | InstrumentationRuleDesiredState;
type RuleTypeFilter = 'all' | InstrumentationInstrumentType;

const RULE_STATE_FILTERS: { value: RuleStateFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'deleted', label: 'Deleted' },
];

const RULE_TYPE_FILTERS: { value: RuleTypeFilter; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'trace', label: 'Trace' },
  { value: 'metric', label: 'Metric' },
  { value: 'log', label: 'Log' },
];

function formatTimestamp(ts?: number): string {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN');
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return '-';
  const diff = Date.now() - ts;
  if (diff < 30_000) return 'just now';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatTimestamp(ts);
}

function ruleStatusClass(status: string): string {
  switch (status) {
    case 'success':
      return 'bg-success-50 text-success-700 ring-success-200 dark:bg-success-900/30 dark:text-success-300 dark:ring-success-800';
    case 'running':
      return 'bg-primary-50 text-primary-700 ring-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:ring-primary-800';
    case 'partial_success':
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
    case 'failed':
      return 'bg-danger-50 text-danger-700 ring-danger-200 dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800';
    default:
      return 'bg-canvas text-ink-soft ring-line';
  }
}

function targetStateClass(state: InstrumentationTargetState): string {
  switch (state) {
    case 'applied':
    case 'removed':
      return 'bg-success-50 text-success-700 ring-success-200 dark:bg-success-900/30 dark:text-success-300 dark:ring-success-800';
    case 'running':
      return 'bg-primary-50 text-primary-700 ring-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:ring-primary-800';
    case 'dispatched':
    case 'pending':
      return 'bg-canvas text-ink-soft ring-line';
    case 'offline':
      return 'bg-canvas text-ink-soft ring-line';
    case 'expired':
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
    case 'failed':
      return 'bg-danger-50 text-danger-700 ring-danger-200 dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800';
    default:
      return 'bg-canvas text-ink-soft ring-line';
  }
}

const OFFLINE_STATES: InstrumentationTargetState[] = ['offline', 'expired'];
const COMPLETED_STATES: InstrumentationTargetState[] = ['removed'];

function isOfflineTarget(target: InstrumentationRuleTargetStatus): boolean {
  return OFFLINE_STATES.includes(target.state);
}

function isCompletedTarget(target: InstrumentationRuleTargetStatus): boolean {
  return COMPLETED_STATES.includes(target.state);
}

function isActiveTarget(target: InstrumentationRuleTargetStatus): boolean {
  return !isOfflineTarget(target) && !isCompletedTarget(target);
}

/** Target Status 表格行 */
function TargetRow({ target }: { target: InstrumentationRuleTargetStatus }) {
  return (
    <tr className="align-top">
      <td className="px-4 py-3">
        <div className="font-medium text-ink break-all">{target.agent_id}</div>
        <div className="text-xs text-ink-muted mt-1">desired: {target.desired_state}</div>
      </td>
      <td className="px-4 py-3 text-ink-soft">
        <div>{target.hostname || '-'}</div>
        <div className="text-xs text-ink-muted mt-1">{target.ip || '-'}</div>
      </td>
      <td className="px-4 py-3">
        <span className={`inline-flex px-2 py-1 rounded-full text-[11px] font-semibold ring-1 ${targetStateClass(target.state)}`}>
          {target.state}
        </span>
        {target.task_status && (
          <div className="text-xs text-ink-muted mt-1">task: {target.task_status}</div>
        )}
      </td>
      <td className="px-4 py-3 text-ink-soft">
        <div>{target.task_type || '-'}</div>
        <div className="text-xs text-ink-muted mt-1 break-all">{target.task_id || '-'}</div>
        <div className="text-xs text-ink-muted mt-1">dispatch: {formatRelativeTime(target.last_dispatch_at_millis)}</div>
      </td>
      <td className="px-4 py-3 text-ink-muted max-w-xs">
        <div className="break-words text-xs leading-5">{target.last_error_message || '-'}</div>
      </td>
      <td className="px-4 py-3 text-ink-muted whitespace-nowrap">
        {formatRelativeTime(target.updated_at_millis)}
      </td>
    </tr>
  );
}

/** 折叠分组行 */
function CollapsibleGroupRow({
  expanded,
  onToggle,
  icon,
  iconColor,
  label,
  count,
  hint,
}: {
  expanded: boolean;
  onToggle: () => void;
  icon: string;
  iconColor: string;
  label: string;
  count: number;
  hint?: string;
}) {
  return (
    <tr className="bg-canvas/60">
      <td colSpan={6} className="px-4 py-2">
        <button
          onClick={onToggle}
          className="flex items-center gap-2 text-xs font-medium text-ink-muted hover:text-ink-soft transition-colors w-full"
        >
          <i className={`fas fa-chevron-right text-[10px] transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`} />
          <i className={`${icon} ${iconColor}`} />
          <span>{label} ({count})</span>
          {hint && <span className="ml-1 text-ink-muted font-normal">— {hint}</span>}
          <span className="ml-auto text-ink-muted font-normal">
            {expanded ? 'click to collapse' : 'click to expand'}
          </span>
        </button>
      </td>
    </tr>
  );
}

/** Target Status 三段分组表格：Active → Completed/Removed → Offline/Expired */
function TargetStatusTable({ targets, rulePaused }: { targets: InstrumentationRuleTargetStatus[]; rulePaused?: boolean }) {
  const [completedExpanded, setCompletedExpanded] = useState(false);
  const [offlineExpanded, setOfflineExpanded] = useState(false);

  const activeTargets = useMemo(() => targets.filter(isActiveTarget), [targets]);
  const completedTargets = useMemo(() => targets.filter(isCompletedTarget), [targets]);
  const offlineTargets = useMemo(() => targets.filter(isOfflineTarget), [targets]);

  // 最近一次 completed target 的活动时间
  const completedHint = useMemo(() => {
    if (completedTargets.length === 0) return undefined;
    const latest = Math.max(...completedTargets.map(t => t.updated_at_millis));
    return `last activity: ${formatRelativeTime(latest)}`;
  }, [completedTargets]);

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-line text-sm">
        <thead className="bg-canvas/80">
          <tr className="text-left text-xs uppercase tracking-wide text-ink-muted">
            <th className="px-4 py-3 font-medium">Agent</th>
            <th className="px-4 py-3 font-medium">Host</th>
            <th className="px-4 py-3 font-medium">State</th>
            <th className="px-4 py-3 font-medium">Task</th>
            <th className="px-4 py-3 font-medium">Error</th>
            <th className="px-4 py-3 font-medium">Updated</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line bg-surface">
          {/* ── Active Targets ── */}
          {activeTargets.length > 0 ? (
            activeTargets.map(target => (
              <TargetRow key={`${target.rule_id}:${target.agent_id}`} target={target} />
            ))
          ) : (
            <tr>
              <td colSpan={6} className="px-4 py-6 text-center">
                <div className="text-ink-muted text-sm">
                  <i className="fas fa-info-circle mr-2" />
                  {rulePaused
                    ? 'Rule is paused — all targets have been uninstrumented'
                    : 'No active targets'
                  }
                </div>
              </td>
            </tr>
          )}

          {/* ── Completed / Removed ── */}
          {completedTargets.length > 0 && (
            <>
              <CollapsibleGroupRow
                expanded={completedExpanded}
                onToggle={() => setCompletedExpanded(!completedExpanded)}
                icon="fas fa-check-circle"
                iconColor="text-ink-muted"
                label="Completed / Removed"
                count={completedTargets.length}
                hint={completedHint}
              />
              {completedExpanded && completedTargets.map(target => (
                <TargetRow key={`${target.rule_id}:${target.agent_id}`} target={target} />
              ))}
            </>
          )}

          {/* ── Offline / Expired ── */}
          {offlineTargets.length > 0 && (
            <>
              <CollapsibleGroupRow
                expanded={offlineExpanded}
                onToggle={() => setOfflineExpanded(!offlineExpanded)}
                icon="fas fa-plug-circle-xmark"
                iconColor="text-ink-muted"
                label="Offline / Expired"
                count={offlineTargets.length}
              />
              {offlineExpanded && offlineTargets.map(target => (
                <TargetRow key={`${target.rule_id}:${target.agent_id}`} target={target} />
              ))}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ─── Health Summary Bar ──────────────────────────────────────────────────────

interface HealthSummaryBarProps {
  rule: InstrumentationRule;
  runtimeSnapshot: InstrumentationRuleRuntimeSnapshot | null;
}

function HealthSummaryBar({ rule, runtimeSnapshot }: HealthSummaryBarProps) {
  const { summary } = rule;

  // Active targets = total - offline - expired (removed are "completed", not active)
  // For progress bar we use active scope only
  // 后端缺字段/畸形数值一律按 0 处理，避免把 NaN 写进页面文案与进度条宽度。
  const finite = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const appliedTargets = finite(summary.applied_targets);
  const runningTargets = finite(summary.running_targets);
  const pendingTargets = finite(summary.pending_targets);
  const failedTargets = finite(summary.failed_targets);
  const totalTargets = finite(summary.total_targets);
  const activeTotal = appliedTargets + runningTargets + pendingTargets + failedTargets;
  const denominator = activeTotal || 1; // avoid divide by zero

  // Segment widths (percentage) — based on active targets only
  const applied = (appliedTargets / denominator) * 100;
  const running = ((runningTargets + pendingTargets) / denominator) * 100;
  const failed = (failedTargets / denominator) * 100;

  // Coverage: applied out of active targets
  const coveragePercent = activeTotal > 0 ? Math.round((appliedTargets / activeTotal) * 100) : 0;

  // Inactive counts for context
  const inactiveCount = Math.max(0, totalTargets - activeTotal);

  // Determine health verdict
  let verdict: { label: string; color: string; icon: string };
  if (rule.desired_state === 'paused') {
    verdict = { label: 'Paused', color: 'text-warning-700 dark:text-warning-300', icon: 'fas fa-pause-circle' };
  } else if (rule.desired_state === 'deleted') {
    verdict = { label: 'Deleted', color: 'text-ink-muted', icon: 'fas fa-trash' };
  } else if (failedTargets > 0) {
    verdict = { label: 'Degraded', color: 'text-danger-700 dark:text-danger-300', icon: 'fas fa-exclamation-circle' };
  } else if (activeTotal === 0) {
    verdict = { label: 'No Active Targets', color: 'text-ink-muted', icon: 'fas fa-minus-circle' };
  } else if (coveragePercent === 100) {
    verdict = { label: 'Healthy', color: 'text-success-700 dark:text-success-300', icon: 'fas fa-check-circle' };
  } else if (coveragePercent >= 50) {
    verdict = { label: 'Partial', color: 'text-warning-700 dark:text-warning-300', icon: 'fas fa-exclamation-triangle' };
  } else {
    verdict = { label: 'Low Coverage', color: 'text-warning-700 dark:text-warning-300', icon: 'fas fa-minus-circle' };
  }

  return (
    <div className="rounded-xl border border-line bg-gradient-to-r from-canvas/60 to-surface px-5 py-4">
      <div className="flex items-center justify-between mb-3">
        {/* Verdict */}
        <div className="flex items-center gap-2">
          <i className={`${verdict.icon} ${verdict.color}`} />
          <span className={`text-sm font-semibold ${verdict.color}`}>{verdict.label}</span>
          <span className="text-xs text-ink-muted ml-2">
            {appliedTargets}/{activeTotal} active applied
          </span>
          {inactiveCount > 0 && (
            <span className="text-[10px] text-ink-muted ml-1">
              (+{inactiveCount} inactive)
            </span>
          )}
        </div>

        {/* Coverage badge + last reconcile */}
        <div className="flex items-center gap-3">
          {activeTotal > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-primary-50 text-primary-700 text-[11px] font-bold ring-1 ring-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:ring-primary-800">
              {coveragePercent}% coverage
            </span>
          )}
          {runtimeSnapshot && (
            <span className="text-[11px] text-ink-muted">
              <i className="fas fa-clock mr-1" />
              snapshot {formatRelativeTime(runtimeSnapshot.generated_at_millis)}
            </span>
          )}
        </div>
      </div>

      {/* Segmented progress bar — active targets only */}
      <div className="w-full h-2.5 rounded-full bg-canvas overflow-hidden flex">
        {applied > 0 && (
          <div
            className="h-full bg-success-500 transition-all duration-500"
            style={{ width: `${applied}%` }}
            title={`Applied: ${appliedTargets}`}
          />
        )}
        {running > 0 && (
          <div
            className="h-full bg-primary-400 transition-all duration-500"
            style={{ width: `${running}%` }}
            title={`Running/Pending: ${runningTargets + pendingTargets}`}
          />
        )}
        {failed > 0 && (
          <div
            className="h-full bg-danger-500 transition-all duration-500"
            style={{ width: `${failed}%` }}
            title={`Failed: ${failedTargets}`}
          />
        )}
      </div>

      {/* Legend */}
      <div className="flex items-center gap-4 mt-2 text-[10px] text-ink-muted">
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-success-500" />Applied ({appliedTargets})</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-primary-400" />Running/Pending ({runningTargets + pendingTargets})</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-danger-500" />Failed ({failedTargets})</span>
        {inactiveCount > 0 && (
          <span className="flex items-center gap-1 ml-auto"><span className="w-2 h-2 rounded-full bg-line-strong" />Inactive ({inactiveCount})</span>
        )}
      </div>
    </div>
  );
}

// ─── Detail Tabs ─────────────────────────────────────────────────────────────

type DetailTab = 'targets' | 'runtime' | 'config' | 'audit';

interface DetailTabsProps {
  rule: InstrumentationRule;
  selectedApp: App | null;
  targets: InstrumentationRuleTargetStatus[];
  targetsLoading: boolean;
  runtimeSnapshot: InstrumentationRuleRuntimeSnapshot | null;
  runtimeSnapshotLoading: boolean;
}

function DetailTabs({ rule, selectedApp, targets, targetsLoading, runtimeSnapshot, runtimeSnapshotLoading }: DetailTabsProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('targets');

  const activeTargetCount = useMemo(() => targets.filter(isActiveTarget).length, [targets]);

  const tabs: { key: DetailTab; label: string; icon: string; badge?: number }[] = [
    { key: 'targets', label: 'Targets', icon: 'fas fa-crosshairs', badge: activeTargetCount || targets.length },
    { key: 'runtime', label: 'Runtime', icon: 'fas fa-satellite-dish', badge: runtimeSnapshot?.targets.length },
    { key: 'config', label: 'Config & Op', icon: 'fas fa-sliders-h' },
    { key: 'audit', label: 'Audit', icon: 'fas fa-history', badge: rule.recent_audits?.length },
  ];

  return (
    <div className="rounded-xl border border-line bg-surface overflow-hidden">
      {/* Tab bar */}
      <Tabs
        variant="compact"
        ariaLabel="Rule detail sections"
        items={tabs.map(tab => ({ id: tab.key, label: tab.label, icon: tab.icon, badge: tab.badge }))}
        value={activeTab}
        onChange={(id) => setActiveTab(id as DetailTab)}
      />

      {/* Tab panels */}
      <div className="p-4">
        {activeTab === 'targets' && (
          <TabPanelTargets targets={targets} loading={targetsLoading} rulePaused={rule.desired_state === 'paused'} />
        )}
        {activeTab === 'runtime' && (
          <TabPanelRuntime snapshot={runtimeSnapshot} loading={runtimeSnapshotLoading} />
        )}
        {activeTab === 'config' && (
          <TabPanelConfig rule={rule} selectedApp={selectedApp} />
        )}
        {activeTab === 'audit' && (
          <TabPanelAudit audits={rule.recent_audits} />
        )}
      </div>
    </div>
  );
}

// ─── Tab Panel: Targets ──────────────────────────────────────────────────────

function TabPanelTargets({ targets, loading, rulePaused }: { targets: InstrumentationRuleTargetStatus[]; loading: boolean; rulePaused?: boolean }) {
  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-lg" />
        ))}
      </div>
    );
  }

  if (targets.length === 0) {
    return (
      <div className="text-center py-8 text-ink-muted text-sm">
        <i className="fas fa-crosshairs text-2xl mb-2 block" />
        No targets yet
      </div>
    );
  }

  return <TargetStatusTable targets={targets} rulePaused={rulePaused} />;
}

// ─── Tab Panel: Runtime Snapshot ─────────────────────────────────────────────

function TabPanelRuntime({ snapshot, loading }: { snapshot: InstrumentationRuleRuntimeSnapshot | null; loading: boolean }) {
  const [showOffline, setShowOffline] = React.useState(false);

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-lg" />
        ))}
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="text-center py-8 text-ink-muted text-sm">
        <i className="fas fa-satellite-dish text-2xl mb-2 block" />
        No runtime snapshot available
      </div>
    );
  }

  const { summary: s, targets: snapshotTargets } = snapshot;

  // Split targets into reachable (online) vs offline groups
  const isOfflineTarget = (t: InstrumentationRuleRuntimeSnapshotTarget) =>
    t.controlplane_state === 'offline' || t.controlplane_state === 'expired' ||
    (t.last_refresh_status === 'skipped' && t.last_error_message === 'agent is offline');

  const reachableTargets = snapshotTargets.filter(t => !isOfflineTarget(t));
  const offlineTargets = snapshotTargets.filter(t => isOfflineTarget(t));

  return (
    <div className="space-y-4">
      {/* Summary metrics — scoped to reachable targets only */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <RuntimeMetric label="Reachable" value={s.reachable_targets || reachableTargets.length} />
        <RuntimeMetric label="Effective" value={s.effective_targets} color="text-success-700 dark:text-success-300" />
        <RuntimeMetric label="Drifted" value={s.drifted_targets} color="text-warning-700 dark:text-warning-300" />
        <RuntimeMetric label="Missing" value={s.missing_targets} color="text-danger-700 dark:text-danger-300" />
      </div>

      {/* Reachable targets table */}
      {reachableTargets.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-line text-xs">
            <thead className="bg-canvas/80">
              <tr className="text-left uppercase tracking-wide text-ink-muted">
                <th className="px-3 py-2 font-medium">Agent</th>
                <th className="px-3 py-2 font-medium">Effective</th>
                <th className="px-3 py-2 font-medium">Refresh</th>
                <th className="px-3 py-2 font-medium">Drift</th>
                <th className="px-3 py-2 font-medium">Diagnostic</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {reachableTargets.map(t => (
                <RuntimeTargetRow key={t.agent_id} target={t} isOffline={false} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {reachableTargets.length === 0 && (
        <div className="text-center py-4 text-ink-muted text-xs">
          <i className="fas fa-satellite-dish mr-1" />
          No reachable agents — all targets are offline
        </div>
      )}

      {/* Offline targets — collapsible */}
      {offlineTargets.length > 0 && (
        <div className="border-t border-line pt-3">
          <button
            onClick={() => setShowOffline(!showOffline)}
            className="flex items-center gap-2 text-xs text-ink-muted hover:text-ink transition-colors"
          >
            <i className={`fas fa-chevron-${showOffline ? 'down' : 'right'} text-[9px]`} />
            <i className="fas fa-wifi-slash text-[10px] opacity-60" />
            <span>Offline / Expired ({offlineTargets.length})</span>
            <span className="text-[10px] italic ml-1">— stale data, agent unreachable</span>
          </button>
          {showOffline && (
            <div className="mt-2 overflow-x-auto">
              <table className="min-w-full divide-y divide-line text-xs opacity-60">
                <thead className="bg-canvas/50">
                  <tr className="text-left uppercase tracking-wide text-ink-muted">
                    <th className="px-3 py-2 font-medium">Agent</th>
                    <th className="px-3 py-2 font-medium">Effective</th>
                    <th className="px-3 py-2 font-medium">Refresh</th>
                    <th className="px-3 py-2 font-medium">Drift</th>
                    <th className="px-3 py-2 font-medium">Diagnostic</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {offlineTargets.map(t => (
                    <RuntimeTargetRow key={t.agent_id} target={t} isOffline={true} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RuntimeTargetRow({ target: t, isOffline }: { target: InstrumentationRuleRuntimeSnapshotTarget; isOffline: boolean }) {
  return (
    <tr className={isOffline ? 'opacity-70' : 'hover:bg-canvas/50'}>
      <td className="px-3 py-2">
        <div className={`font-medium ${isOffline ? 'text-ink-muted' : 'text-ink-soft'}`}>{t.agent_id}</div>
        <div className="text-ink-muted">{t.hostname || t.ip || '-'}</div>
      </td>
      <td className="px-3 py-2">
        {isOffline ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-canvas text-ink-muted ring-1 ring-line text-[10px] font-semibold">
            <i className="fas fa-minus text-[8px]" /> offline
          </span>
        ) : t.is_effective ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-50 text-success-700 ring-1 ring-success-200 text-[10px] font-semibold dark:bg-success-900/30 dark:text-success-300 dark:ring-success-800">
            <i className="fas fa-check text-[8px]" /> yes
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-danger-50 text-danger-700 ring-1 ring-danger-200 text-[10px] font-semibold dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800">
            <i className="fas fa-times text-[8px]" /> no
          </span>
        )}
      </td>
      <td className="px-3 py-2">
        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1 ${runtimeRefreshStatusClass(t.last_refresh_status)}`}>
          {t.last_refresh_status || 'idle'}
        </span>
      </td>
      <td className="px-3 py-2">
        {!isOffline && t.drift_reasons && t.drift_reasons.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {t.drift_reasons.map(reason => (
              <span key={reason} className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1 ${driftReasonClass(reason)}`}>
                {formatDriftReason(reason)}
              </span>
            ))}
          </div>
        ) : (
          <span className="text-ink-muted">-</span>
        )}
      </td>
      <td className="px-3 py-2 text-ink-muted max-w-[200px]">
        <div className="truncate">{t.diagnostic_message || t.last_error_message || '-'}</div>
      </td>
    </tr>
  );
}

function RuntimeMetric({ label, value, color = 'text-ink' }: { label: string; value: number; color?: string }) {
  return (
    <div className="rounded-lg border border-line bg-canvas/40 px-3 py-2 text-center">
      <div className={`text-lg font-bold ${color}`}>{value}</div>
      <div className="text-[10px] text-ink-muted mt-0.5">{label}</div>
    </div>
  );
}

// ─── Tab Panel: Config & Operation ───────────────────────────────────────────

function TabPanelConfig({ rule, selectedApp }: { rule: InstrumentationRule; selectedApp: App | null }) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Rule Configuration */}
      <div className="rounded-lg border border-line bg-canvas/30 p-4">
        <h4 className="text-xs font-semibold text-ink-soft uppercase tracking-wide mb-3">
          <i className="fas fa-cog mr-2 text-ink-muted" />Rule Configuration
        </h4>
        <dl className="space-y-2 text-xs">
          <ConfigRow label="Class" value={rule.class_name} />
          <ConfigRow label="Method" value={rule.method_name} />
          <ConfigRow label="Type" value={rule.instrument_type} />
          <ConfigRow label="Scope" value={rule.scope_type} />
          {rule.span_name && <ConfigRow label="Span Name" value={rule.span_name} />}
          {rule.parameter_types && <ConfigRow label="Params" value={rule.parameter_types} />}
          {rule.capture_args && <ConfigRow label="Capture Args" value={rule.capture_args} />}
          {rule.capture_return && <ConfigRow label="Capture Return" value={rule.capture_return} />}
          {rule.force && <ConfigRow label="Force" value="Yes" />}
          <ConfigRow label="App" value={selectedApp?.name || rule.app_id} />
          <ConfigRow label="Service" value={rule.service_name} />
          <ConfigRow label="Created" value={formatTimestamp(rule.created_at_millis)} />
          <ConfigRow label="Updated" value={formatTimestamp(rule.updated_at_millis)} />
        </dl>
      </div>

      {/* Last Operation */}
      <div className="rounded-lg border border-line bg-canvas/30 p-4">
        <h4 className="text-xs font-semibold text-ink-soft uppercase tracking-wide mb-3">
          <i className="fas fa-play-circle mr-2 text-ink-muted" />Last Operation
        </h4>
        {rule.last_operation ? (
          <dl className="space-y-2 text-xs">
            <ConfigRow label="Type" value={rule.last_operation.type} />
            <ConfigRow label="Status" value={rule.last_operation.status} />
            <ConfigRow label="Started" value={formatTimestamp(rule.last_operation.started_at_millis)} />
            {rule.last_operation.completed_at_millis && (
              <ConfigRow label="Completed" value={formatTimestamp(rule.last_operation.completed_at_millis)} />
            )}
            <ConfigRow label="Total" value={String(rule.last_operation.total_targets)} />
            <ConfigRow label="Applied" value={String(rule.last_operation.applied_targets)} />
            <ConfigRow label="Failed" value={String(rule.last_operation.failed_targets)} />
          </dl>
        ) : (
          <p className="text-ink-muted text-xs italic">No operations recorded yet.</p>
        )}
      </div>
    </div>
  );
}

function ConfigRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-2">
      <dt className="w-24 flex-shrink-0 text-ink-muted font-medium">{label}</dt>
      <dd className="text-ink-soft break-all">{value}</dd>
    </div>
  );
}

// ─── Tab Panel: Audit Log ────────────────────────────────────────────────────

function TabPanelAudit({ audits }: { audits?: InstrumentationRuleAuditEntry[] }) {
  if (!audits || audits.length === 0) {
    return (
      <div className="text-center py-8 text-ink-muted text-sm">
        <i className="fas fa-history text-2xl mb-2 block" />
        No audit entries yet
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      {audits.map(entry => (
        <div key={entry.audit_id} className="flex items-start gap-3 py-2.5 px-3 rounded-lg hover:bg-canvas/60 transition">
          {/* Timeline dot */}
          <div className="flex-shrink-0 mt-1">
            <span className={`w-2.5 h-2.5 rounded-full inline-block ring-2 ring-white ${
              entry.status === 'success' ? 'bg-success-500' : entry.status === 'failed' ? 'bg-danger-500' : 'bg-warning-400'
            }`} />
          </div>
          {/* Content */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1 ${auditStatusClass(entry.status)}`}>
                {entry.status}
              </span>
              <span className="text-xs font-medium text-ink-soft">{formatAuditAction(entry.action)}</span>
              <span className="text-[10px] text-ink-muted px-1.5 py-0.5 rounded bg-canvas">
                {formatAuditSource(entry.source)}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-3 text-[11px] text-ink-muted">
              {entry.agent_id && <span><i className="fas fa-server mr-1" />{entry.agent_id}</span>}
              <span><i className="fas fa-clock mr-1" />{formatTimestamp(entry.created_at_millis)}</span>
            </div>
            {entry.message && (
              <p className="mt-1 text-xs text-ink-muted break-all">{entry.message}</p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Helper Functions ────────────────────────────────────────────────────────

function runtimeRefreshStatusClass(status?: InstrumentationRuntimeRefreshStatus): string {
  switch (status) {
    case 'success':
      return 'bg-success-50 text-success-700 ring-success-200 dark:bg-success-900/30 dark:text-success-300 dark:ring-success-800';
    case 'failed':
    case 'timeout':
      return 'bg-danger-50 text-danger-700 ring-danger-200 dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800';
    case 'skipped':
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
    default:
      return 'bg-canvas text-ink-soft ring-line';
  }
}

function driftReasonClass(reason: InstrumentationRuntimeDriftReason): string {
  switch (reason) {
    case 'missing':
      return 'bg-danger-50 text-danger-700 ring-danger-200 dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800';
    case 'ineffective':
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
    case 'deleted_residual':
    case 'paused_residual':
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
    case 'instrumentation_unavailable':
    case 'enhancement_unavailable':
      return 'bg-canvas text-ink-soft ring-line';
    default:
      return 'bg-canvas text-ink-soft ring-line';
  }
}

function formatDriftReason(reason: InstrumentationRuntimeDriftReason): string {
  switch (reason) {
    case 'missing':
      return 'missing';
    case 'ineffective':
      return 'ineffective';
    case 'deleted_residual':
      return 'deleted residual';
    case 'paused_residual':
      return 'paused residual';
    case 'instrumentation_unavailable':
      return 'instrumentation unavailable';
    case 'enhancement_unavailable':
      return 'enhancement unavailable';
    default:
      return reason;
  }
}

function auditStatusClass(status: InstrumentationAuditStatus): string {
  switch (status) {
    case 'success':
      return 'bg-success-50 text-success-700 ring-success-200 dark:bg-success-900/30 dark:text-success-300 dark:ring-success-800';
    case 'failed':
      return 'bg-danger-50 text-danger-700 ring-danger-200 dark:bg-danger-900/30 dark:text-danger-300 dark:ring-danger-800';
    default:
      return 'bg-warning-50 text-warning-700 ring-warning-200 dark:bg-warning-900/30 dark:text-warning-300 dark:ring-warning-800';
  }
}

function formatAuditAction(action: InstrumentationAuditAction): string {
  switch (action) {
    case 'target_discovered':
      return 'target discovered';
    case 'target_pruned':
      return 'target pruned';
    default:
      return action;
  }
}

function formatAuditSource(source: InstrumentationAuditSource): string {
  return source === 'reconcile' ? 'reconcile' : 'manual';
}

function summarizeRule(rule: InstrumentationRule): string {
  return `${rule.class_name}.${rule.method_name}`;
}

export default function InstrumentationPage() {
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialAppIdRef = useRef(searchParams.get('app_id') || '');
  const initialServiceNameRef = useRef(searchParams.get('service_name') || '');

  const [apps, setApps] = useState<App[]>([]);
  const [services, setServices] = useState<ServiceDetail[]>([]);
  const [availableAgents, setAvailableAgents] = useState<Instance[]>([]);
  const [rules, setRules] = useState<InstrumentationRule[]>([]);
  const [targets, setTargets] = useState<InstrumentationRuleTargetStatus[]>([]);
  const [runtimeSnapshot, setRuntimeSnapshot] = useState<InstrumentationRuleRuntimeSnapshot | null>(null);

  const [appsLoading, setAppsLoading] = useState(false);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState('');
  const [targetsLoading, setTargetsLoading] = useState(false);
  const [runtimeSnapshotLoading, setRuntimeSnapshotLoading] = useState(false);
  const [runtimeSnapshotRefreshing, setRuntimeSnapshotRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [selectedAppId, setSelectedAppId] = useState('');
  const [selectedServiceName, setSelectedServiceName] = useState('');
  const [selectedRule, setSelectedRule] = useState<InstrumentationRule | null>(null);

  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<RuleStateFilter>('all');
  const [typeFilter, setTypeFilter] = useState<RuleTypeFilter>('all');
  const [unconfirmedOnly, setUnconfirmedOnly] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<InstrumentationRule | null>(null);

  const loadTargets = useCallback(async (ruleId: string) => {
    setTargetsLoading(true);
    try {
      const data = await apiClient.getInstrumentationTargets(ruleId);
      setTargets(data);
    } catch (e) {
      showToast('目标状态加载失败，请重试', 'error');
      setTargets([]);
    } finally {
      setTargetsLoading(false);
    }
  }, [showToast]);

  const loadRuntimeSnapshot = useCallback(async (ruleId: string, force = false) => {
    if (!ruleId) {
      setRuntimeSnapshot(null);
      return;
    }

    if (force) setRuntimeSnapshotRefreshing(true);
    else setRuntimeSnapshotLoading(true);

    try {
      const data = force
        ? await apiClient.refreshInstrumentationRuntimeSnapshot(ruleId)
        : await apiClient.getInstrumentationRuntimeSnapshot(ruleId);
      setRuntimeSnapshot(data);
    } catch (e) {
      showToast('运行时快照加载失败，请重试', 'error');
      if (!force) setRuntimeSnapshot(null);
    } finally {
      if (force) setRuntimeSnapshotRefreshing(false);
      else setRuntimeSnapshotLoading(false);
    }
  }, [showToast]);

  const loadRules = useCallback(async (appId: string, serviceName?: string) => {
    if (!appId) {
      setRules([]);
      setSelectedRule(null);
      return;
    }

    setRulesLoading(true);
    setRulesError('');
    try {
      const data = await apiClient.listInstrumentationRules({
        app_id: appId,
        service_name: serviceName || undefined,
        include_deleted: true,
      });
      setRules(data);
      setSelectedRule(prev => {
        if (prev) {
          return data.find(item => item.rule_id === prev.rule_id) || (data[0] ?? null);
        }
        return data[0] ?? null;
      });
    } catch (e) {
      setRulesError('规则列表加载失败，请重试');
      setRules([]);
      setSelectedRule(null);
    } finally {
      setRulesLoading(false);
    }
  }, [showToast]);

  const loadAvailableAgents = useCallback(async (appId: string, serviceName?: string) => {
    if (!appId || !serviceName) {
      setAvailableAgents([]);
      return;
    }
    try {
      const data = await apiClient.getInstances('', {
        status: 'all',
        app_id: appId,
        service_name: serviceName,
      });
      setAvailableAgents(data);
    } catch (e) {
      showToast('可用实例加载失败，请重试', 'error');
      setAvailableAgents([]);
    }
  }, [showToast]);

  const loadServices = useCallback(async (appId: string, preferredServiceName?: string) => {
    if (!appId) {
      setServices([]);
      setSelectedServiceName('');
      setAvailableAgents([]);
      setRules([]);
      setSelectedRule(null);
      return;
    }

    setServicesLoading(true);
    try {
      const serviceList = await apiClient.getAppServices(appId);
      setServices(serviceList);
      if (serviceList.length === 0) {
        setSelectedServiceName('');
        setAvailableAgents([]);
        setRules([]);
        setSelectedRule(null);
        return;
      }

      const preferred = preferredServiceName && serviceList.some(item => item.service_name === preferredServiceName)
        ? preferredServiceName
        : serviceList[0]!.service_name;

      setSelectedServiceName(preferred);
      await Promise.all([
        loadRules(appId, preferred),
        loadAvailableAgents(appId, preferred),
      ]);
    } catch (e) {
      showToast('服务列表加载失败，请重试', 'error');
      setServices([]);
      setSelectedServiceName('');
      setAvailableAgents([]);
      setRules([]);
      setSelectedRule(null);
    } finally {
      setServicesLoading(false);
    }
  }, [loadAvailableAgents, loadRules, showToast]);

  const loadApps = useCallback(async () => {
    setAppsLoading(true);
    try {
      const appList = await apiClient.getApps();
      setApps(appList);
      if (appList.length === 0) {
        setSelectedAppId('');
        setServices([]);
        setSelectedServiceName('');
        setRules([]);
        setSelectedRule(null);
        return;
      }

      // 深链 app_id 优先，其次复用全站共享的筛选偏好，最后默认第一个 Applications。
      const saved = readAppFilterPreference();
      const preferredAppId = initialAppIdRef.current && appList.some(item => item.id === initialAppIdRef.current)
        ? initialAppIdRef.current
        : (saved && appList.some(item => item.id === saved) ? saved : appList[0]!.id);
      const preferredServiceName = initialServiceNameRef.current || undefined;

      initialAppIdRef.current = '';
      initialServiceNameRef.current = '';

      setSelectedAppId(preferredAppId);
      await loadServices(preferredAppId, preferredServiceName);
    } catch (e) {
      showToast('应用列表加载失败，请重试', 'error');
    } finally {
      setAppsLoading(false);
    }
  }, [loadServices, showToast]);

  useEffect(() => {
    loadApps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const currentAppId = searchParams.get('app_id') || '';
    const currentServiceName = searchParams.get('service_name') || '';
    if (currentAppId === selectedAppId && currentServiceName === selectedServiceName) {
      return;
    }

    const next = new URLSearchParams(searchParams);
    if (selectedAppId) next.set('app_id', selectedAppId);
    else next.delete('app_id');

    if (selectedServiceName) next.set('service_name', selectedServiceName);
    else next.delete('service_name');

    setSearchParams(next, { replace: true });
  }, [searchParams, selectedAppId, selectedServiceName, setSearchParams]);

  useEffect(() => {
    if (selectedRule?.rule_id) {
      void Promise.all([
        loadTargets(selectedRule.rule_id),
        loadRuntimeSnapshot(selectedRule.rule_id),
      ]);
      return;
    }
    setTargets([]);
    setRuntimeSnapshot(null);
  }, [loadRuntimeSnapshot, loadTargets, selectedRule?.rule_id, selectedRule?.updated_at_millis]);

  const appOptions = useMemo<SelectOption[]>(() => apps.map(app => ({
    value: app.id,
    label: app.name || app.id,
    description: `${app.service_count ?? 0} services`,
  })), [apps]);

  const serviceOptions = useMemo<SelectOption[]>(() => services.map(service => ({
    value: service.service_name,
    label: service.service_name,
    description: `${service.instance_count} instances`,
  })), [services]);

  const filteredRules = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rules.filter(rule => {
      if (stateFilter !== 'all' && rule.desired_state !== stateFilter) return false;
      if (typeFilter !== 'all' && rule.instrument_type !== typeFilter) return false;
      if (unconfirmedOnly && (rule.desired_state !== 'deleted' || rule.uninstall_confirmed)) return false;
      if (!query) return true;
      return [
        rule.name,
        rule.description,
        rule.class_name,
        rule.method_name,
        rule.span_name,
        rule.instrument_type,
      ].some(field => (field || '').toLowerCase().includes(query));
    });
  }, [rules, search, stateFilter, typeFilter, unconfirmedOnly]);

  const counts = useMemo(() => ({
    total: rules.length,
    active: rules.filter(rule => rule.desired_state === 'active').length,
    paused: rules.filter(rule => rule.desired_state === 'paused').length,
    deleted: rules.filter(rule => rule.desired_state === 'deleted').length,
    unconfirmed: rules.filter(rule => rule.desired_state === 'deleted' && !rule.uninstall_confirmed).length,
  }), [rules]);

  const selectedApp = useMemo(
    () => apps.find(app => app.id === selectedAppId) || null,
    [apps, selectedAppId],
  );

  const selectedService = useMemo(
    () => services.find(service => service.service_name === selectedServiceName) || null,
    [services, selectedServiceName],
  );

  const handleAppChange = useCallback(async (appId: string) => {
    if (!appId) return;
    setSelectedAppId(appId);
    writeAppFilterPreference(appId);
    setSelectedServiceName('');
    setSelectedRule(null);
    await loadServices(appId);
  }, [loadServices]);

  const handleServiceChange = useCallback(async (serviceName: string) => {
    if (!serviceName) return;
    setSelectedServiceName(serviceName);
    setSelectedRule(null);
    await Promise.all([
      loadRules(selectedAppId, serviceName),
      loadAvailableAgents(selectedAppId, serviceName),
    ]);
  }, [loadAvailableAgents, loadRules, selectedAppId]);

  const handleRefresh = useCallback(async () => {
    if (!selectedAppId) {
      await loadApps();
      return;
    }
    await Promise.all([
      loadServices(selectedAppId, selectedServiceName || undefined),
      selectedRule?.rule_id ? loadTargets(selectedRule.rule_id) : Promise.resolve(),
      selectedRule?.rule_id ? loadRuntimeSnapshot(selectedRule.rule_id) : Promise.resolve(),
    ]);
  }, [loadApps, loadRuntimeSnapshot, loadServices, loadTargets, selectedAppId, selectedRule?.rule_id, selectedServiceName]);

  const openCreateRule = () => {
    setEditingRule(null);
    setEditorOpen(true);
  };

  const openEditRule = (rule: InstrumentationRule) => {
    setEditingRule(rule);
    setEditorOpen(true);
  };

  const handleEditorSubmit = useCallback(async (payload: InstrumentationRuleEditorPayload) => {
    setSubmitting(true);
    try {
      const savedRule = editingRule
        ? await apiClient.updateInstrumentationRule(editingRule.rule_id, payload as never)
        : await apiClient.createInstrumentationRule(payload as never);

      showToast(editingRule ? 'Instrumentation rule updated' : 'Instrumentation rule created', 'success');
      setEditorOpen(false);
      setEditingRule(null);
      await loadRules(savedRule.app_id, savedRule.service_name);
      setSelectedRule(savedRule);
      await loadTargets(savedRule.rule_id);
    } catch (e) {
      showToast(readableError(e, '规则保存失败，请重试'), 'error');
    } finally {
      setSubmitting(false);
    }
  }, [editingRule, loadRules, loadTargets, showToast]);

  const handlePauseRule = useCallback(async (rule: InstrumentationRule) => {
    const ok = await confirm({
      title: 'Pause Instrumentation Rule',
      message: `Pause rule "${rule.name || summarizeRule(rule)}" and dispatch remove tasks to current targets?`,
      confirmText: 'Pause',
    });
    if (!ok) return;

    try {
      const updated = await apiClient.pauseInstrumentationRule(rule.rule_id);
      showToast('Instrumentation rule paused', 'success');
      await loadRules(updated.app_id, updated.service_name);
      setSelectedRule(updated);
      await Promise.all([
        loadTargets(updated.rule_id),
        loadRuntimeSnapshot(updated.rule_id),
      ]);
    } catch (e) {
      showToast(readableError(e, '规则暂停失败，请重试'), 'error');
    }
  }, [confirm, loadRules, showToast]);

  const handleResumeRule = useCallback(async (rule: InstrumentationRule) => {
    try {
      const updated = await apiClient.resumeInstrumentationRule(rule.rule_id);
      showToast('Instrumentation rule resumed', 'success');
      await loadRules(updated.app_id, updated.service_name);
      setSelectedRule(updated);
    } catch (e) {
      showToast(readableError(e, '规则恢复失败，请重试'), 'error');
    }
  }, [loadRules, showToast]);

  const handleDeleteRule = useCallback(async (rule: InstrumentationRule) => {
    const ok = await confirm({
      title: 'Delete Instrumentation Rule',
      message: `Delete rule "${rule.name || summarizeRule(rule)}"? Existing targets will receive remove tasks and the rule will stay visible as deleted history.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      const updated = await apiClient.deleteInstrumentationRule(rule.rule_id);
      showToast('Instrumentation rule deleted', 'success');
      await loadRules(updated.app_id, updated.service_name);
      setSelectedRule(updated);
    } catch (e) {
      showToast(readableError(e, '规则删除失败，请重试'), 'error');
    }
  }, [confirm, loadRules, showToast]);

  const handleVerifyUninstall = useCallback(async (rule: InstrumentationRule) => {
    try {
      const updated = await apiClient.verifyInstrumentationUninstall(rule.rule_id);
      showToast(
        updated.uninstall_confirmed ? 'Uninstall evidence confirmed' : 'Uninstall evidence still missing',
        updated.uninstall_confirmed ? 'success' : 'error',
      );
      await loadRules(updated.app_id, updated.service_name);
      setSelectedRule(updated);
    } catch (e) {
      showToast(readableError(e, '卸载验证失败，请重试'), 'error');
    }
  }, [loadRules, showToast]);

  const handlePurgeRule = useCallback(async (rule: InstrumentationRule) => {
    const ok = await confirm({
      title: 'Purge Instrumentation Rule',
      message: `Permanently remove deleted rule "${rule.name || summarizeRule(rule)}" and its targets? This cannot be undone${rule.uninstall_confirmed ? '' : ' and uninstall evidence is still missing'}.`,
      confirmText: 'Purge',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await apiClient.purgeInstrumentationRule(rule.rule_id, 'purged from instrumentation console');
      showToast('Instrumentation rule purged', 'success');
      setSelectedRule(null);
      await loadRules(rule.app_id, rule.service_name);
    } catch (e) {
      showToast(readableError(e, '规则清除失败，请重试'), 'error');
    }
  }, [confirm, loadRules, showToast]);

  return (
    <div className="flex flex-col h-full" aria-busy={appsLoading || servicesLoading || rulesLoading || undefined}>
      <PageHeader
        compact
        title="Instrumentation"
        description="Rule-centric dynamic instrumentation workbench"
        className="flex-shrink-0 pb-2"
        actions={
          <>
            <div className="w-px h-8 bg-line flex-shrink-0" />
            <SearchableSelect
              options={appOptions}
              value={selectedAppId}
              onChange={handleAppChange}
              placeholder="Select App"
              searchKeys={['label', 'description']}
              loading={appsLoading}
              className="w-full sm:w-48"
            />
            <SearchableSelect
              options={serviceOptions}
              value={selectedServiceName}
              onChange={handleServiceChange}
              placeholder="Select Service"
              searchKeys={['label', 'description']}
              loading={servicesLoading}
              disabled={!selectedAppId || serviceOptions.length === 0}
              className="w-full sm:w-56"
            />
            <div className="hidden xl:flex items-center gap-2 text-[11px] text-ink-muted">
              <span className="px-2 py-1 rounded-full bg-surface border border-line">{counts.total} rules</span>
              <span className="px-2 py-1 rounded-full bg-success-50 text-success-700 border border-success-100 dark:bg-success-900/30 dark:text-success-300 dark:border-success-800">{counts.active} active</span>
              <span className="px-2 py-1 rounded-full bg-warning-50 text-warning-700 border border-warning-100 dark:bg-warning-900/30 dark:text-warning-300 dark:border-warning-800">{counts.paused} paused</span>
              <span className="px-2 py-1 rounded-full bg-canvas text-ink-soft border border-line">{counts.deleted} deleted</span>
            </div>
            <button
              onClick={handleRefresh}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-canvas transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              title="Refresh"
              aria-label="Refresh"
            >
              <i className={`fas fa-sync-alt text-xs ${(appsLoading || servicesLoading || rulesLoading || targetsLoading) ? 'fa-spin' : ''}`} />
            </button>
            <button
              onClick={openCreateRule}
              disabled={!selectedAppId || !selectedServiceName}
              className="px-4 py-2 rounded-lg bg-primary-600 text-white text-sm font-medium hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition flex items-center gap-2 whitespace-nowrap flex-shrink-0"
            >
              <i className="fas fa-plus text-xs" />
              <span>New Rule</span>
            </button>
          </>
        }
      />

      <div className="flex flex-1 flex-col gap-2.5 min-h-0 lg:flex-row">
        {/* 窄屏堆叠并限高，让详情区保持可读 */}
        <div className="w-full max-h-[45vh] flex-shrink-0 flex flex-col bg-surface border border-line/80 rounded-xl overflow-hidden lg:w-[360px] lg:max-h-none">
          <div className="p-3 border-b border-line space-y-3">
            <div className="relative">
              <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted text-[10px]" />
              <input
                type="text"
                id="rule-search"
                aria-label="Search rules"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search by rule, class, method..."
                className="w-full pl-8 pr-3 py-2 border border-line rounded-lg focus:ring-2 focus:ring-primary-500/30 focus:border-primary-400 text-xs text-ink bg-canvas/50 placeholder:text-ink-muted transition"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {RULE_STATE_FILTERS.map(item => {
                const active = stateFilter === item.value;
                return (
                  <button
                    key={item.value}
                    onClick={() => setStateFilter(item.value)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition ${active ? 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-800' : 'bg-surface text-ink-muted border-line hover:bg-canvas'}`}
                  >
                    {item.label}
                  </button>
                );
              })}
              <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border border-warning-200 bg-warning-50 text-warning-700 cursor-pointer dark:bg-warning-900/30 dark:text-warning-300 dark:border-warning-800">
                <input
                  type="checkbox"
                  checked={unconfirmedOnly}
                  onChange={e => setUnconfirmedOnly(e.target.checked)}
                  className="rounded"
                />
                Unconfirmed ({counts.unconfirmed})
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              {RULE_TYPE_FILTERS.map(item => {
                const active = typeFilter === item.value;
                return (
                  <button
                    key={item.value}
                    onClick={() => setTypeFilter(item.value)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition ${active ? 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-800' : 'bg-surface text-ink-muted border-line hover:bg-canvas'}`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {rulesError && (
              <div className="p-3" data-slot="instrumentation-rules-error">
                <ErrorBanner>{rulesError}</ErrorBanner>
                <Button variant="outline" size="sm" className="mt-2 w-full"
                  onClick={() => void loadRules(selectedAppId, selectedServiceName || undefined)}>重试</Button>
              </div>
            )}
            {!selectedAppId ? (
              <EmptyState
                size="md"
                icon="fas fa-cube"
                iconBg="bg-primary-50 dark:bg-primary-900/30 dark:text-primary-200"
                iconColor="text-primary-300"
                title="No Application Selected"
                description="请选择应用后再查看动态增强规则。"
                className="px-6"
              />
            ) : !selectedServiceName ? (
              <EmptyState
                size="md"
                icon="fas fa-sitemap"
                iconBg="bg-warning-50 dark:bg-warning-900/30 dark:text-warning-300"
                iconColor="text-warning-300"
                title="No Service Selected"
                description="当前应用下还没有可用服务，或请先选择一个服务。"
                className="px-6"
              />
            ) : rulesError ? null : rulesLoading ? (
              <div className="p-3 space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="rounded-xl border border-line p-3 space-y-2">
                    <Skeleton className="h-3 rounded w-2/3" />
                    <Skeleton className="h-2.5 rounded w-1/2" />
                    <Skeleton className="h-2 rounded w-full" />
                  </div>
                ))}
              </div>
            ) : filteredRules.length === 0 ? (
              <EmptyState
                size="md"
                icon="fas fa-wave-square"
                iconBg="bg-primary-50 dark:bg-primary-900/30 dark:text-primary-200"
                iconColor="text-primary-300"
                title="No Rules Found"
                description={search || stateFilter !== 'all' || typeFilter !== 'all' ? '调整筛选条件后重试。' : '当前服务还没有动态增强规则。'}
                action={
                  !search && stateFilter === 'all' && typeFilter === 'all' ? (
                    <button
                      onClick={openCreateRule}
                      className="px-4 py-2 rounded-lg bg-primary-600 text-white text-sm font-medium hover:bg-primary-700 transition"
                    >
                      Create first rule
                    </button>
                  ) : undefined
                }
                className="px-6"
              />
            ) : (
              <div className="p-2.5 space-y-2">
                {filteredRules.map(rule => {
                  const isSelected = selectedRule?.rule_id === rule.rule_id;
                  return (
                    <button
                      key={rule.rule_id}
                      data-slot="instrumentation-rule-card"
                      onClick={() => setSelectedRule(rule)}
                      className={`w-full text-left rounded-xl border px-3 py-3 transition ${isSelected ? 'border-primary-300 bg-primary-50/70 shadow-sm dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-800' : 'border-line hover:border-line hover:bg-canvas/70'}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-ink truncate max-w-[200px]">{rule.name || summarizeRule(rule)}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1 ${ruleStatusClass(rule.summary.status)}`}>
                              {rule.summary.status}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-surface text-ink-soft ring-1 ring-line">
                              {rule.instrument_type}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-ink-soft truncate">{summarizeRule(rule)}</p>
                          <div className="mt-2 flex items-center gap-3 text-[11px] text-ink-soft flex-wrap">
                            <span>{rule.desired_state}</span>
                            <span>{rule.summary.applied_targets}/{rule.summary.total_targets} applied</span>
                            <span>{formatRelativeTime(rule.updated_at_millis)}</span>
                          </div>
                        </div>
                        <div className="flex-shrink-0 w-9 h-9 rounded-lg bg-surface/80 border border-line flex items-center justify-center text-ink-muted">
                          <i className="fas fa-wave-square text-sm" />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="min-h-[420px] flex-1 min-w-0 flex flex-col bg-surface border border-line/80 rounded-xl overflow-hidden">
          {selectedRule ? (
            <>
              <div className="border-b border-line px-5 py-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg font-bold text-ink truncate">{selectedRule.name || summarizeRule(selectedRule)}</h3>
                      <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ring-1 ${ruleStatusClass(selectedRule.summary.status)}`}>
                        {selectedRule.summary.status}
                      </span>
                      <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-canvas text-ink-soft ring-1 ring-line">
                        {selectedRule.desired_state}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-ink-muted break-all">{summarizeRule(selectedRule)}</p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-muted">
                      <span>App: {selectedApp?.name || selectedRule.app_id}</span>
                      <span>Service: {selectedRule.service_name}</span>
                      <span>Scope: {selectedRule.scope_type}</span>
                      <span>Updated: {formatTimestamp(selectedRule.updated_at_millis)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    <button
                      onClick={() => void loadRuntimeSnapshot(selectedRule.rule_id, true)}
                      disabled={runtimeSnapshotRefreshing}
                      className="px-3 py-2 rounded-lg border border-primary-200 bg-primary-50 text-primary-700 text-sm font-medium hover:bg-primary-100 disabled:opacity-50 disabled:cursor-not-allowed transition dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-800 dark:hover:bg-primary-900/50"
                    >
                      <i className={`fas fa-satellite-dish mr-2 text-xs ${runtimeSnapshotRefreshing ? 'fa-spin' : ''}`} />Refresh Snapshot
                    </button>

                    {selectedRule.desired_state === 'active' ? (
                      <button
                        onClick={() => handlePauseRule(selectedRule)}
                        className="px-3 py-2 rounded-lg border border-warning-200 bg-warning-50 text-warning-700 text-sm font-medium hover:bg-warning-100 transition dark:bg-warning-900/30 dark:text-warning-300 dark:border-warning-800 dark:hover:bg-warning-900/50"
                      >
                        <i className="fas fa-pause mr-2 text-xs" />Pause
                      </button>
                    ) : selectedRule.desired_state !== 'deleted' ? (
                      <button
                        onClick={() => handleResumeRule(selectedRule)}
                        className="px-3 py-2 rounded-lg border border-success-200 bg-success-50 text-success-700 text-sm font-medium hover:bg-success-100 transition dark:bg-success-900/30 dark:text-success-300 dark:border-success-800 dark:hover:bg-success-900/50"
                      >
                        <i className="fas fa-play mr-2 text-xs" />Resume
                      </button>
                    ) : null}

                    {selectedRule.desired_state !== 'deleted' && (
                      <button
                        onClick={() => openEditRule(selectedRule)}
                        className="px-3 py-2 rounded-lg border border-line bg-surface text-ink-soft text-sm font-medium hover:bg-canvas transition"
                      >
                        <i className="fas fa-pen mr-2 text-xs" />Edit
                      </button>
                    )}

                    <button
                      onClick={() => handleDeleteRule(selectedRule)}
                      disabled={selectedRule.desired_state === 'deleted'}
                      className="px-3 py-2 rounded-lg border border-danger-200 bg-danger-50 text-danger-700 text-sm font-medium hover:bg-danger-100 disabled:opacity-50 disabled:cursor-not-allowed transition dark:bg-danger-900/30 dark:text-danger-300 dark:border-danger-800 dark:hover:bg-danger-900/50"
                    >
                      <i className="fas fa-trash-alt mr-2 text-xs" />Delete
                    </button>

                    {selectedRule.desired_state === 'deleted' && (
                      <>
                        <span className={`px-2 py-1 rounded text-[11px] font-medium ${selectedRule.uninstall_confirmed ? 'bg-success-50 text-success-700 dark:bg-success-900/30 dark:text-success-300' : 'bg-warning-50 text-warning-700 dark:bg-warning-900/30 dark:text-warning-300'}`}>
                          {selectedRule.uninstall_confirmed
                            ? `Evidence: ${selectedRule.uninstall_evidence_source || 'confirmed'}`
                            : 'Evidence: missing'}
                        </span>
                        <button
                          onClick={() => handleVerifyUninstall(selectedRule)}
                          className="px-3 py-2 rounded-lg border border-line bg-surface text-ink-soft text-sm font-medium hover:bg-canvas transition"
                        >
                          <i className="fas fa-sync mr-2 text-xs" />Verify
                        </button>
                        <button
                          onClick={() => handlePurgeRule(selectedRule)}
                          className="px-3 py-2 rounded-lg border border-danger-300 bg-danger-50 text-danger-700 text-sm font-medium hover:bg-danger-100 transition dark:bg-danger-900/30 dark:text-danger-300 dark:border-danger-800 dark:hover:bg-danger-900/50"
                        >
                          <i className="fas fa-eraser mr-2 text-xs" />Purge
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                {/* ===== Health Summary Bar ===== */}
                <HealthSummaryBar rule={selectedRule} runtimeSnapshot={runtimeSnapshot} />

                {/* ===== Detail Tabs ===== */}
                <DetailTabs
                  rule={selectedRule}
                  selectedApp={selectedApp}
                  targets={targets}
                  targetsLoading={targetsLoading}
                  runtimeSnapshot={runtimeSnapshot}
                  runtimeSnapshotLoading={runtimeSnapshotLoading}
                />
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-8">
              <EmptyState
                size="lg"
                icon="fas fa-wave-square"
                iconBg="bg-primary-50 dark:bg-primary-900/30 dark:text-primary-200"
                iconColor="text-primary-300"
                title="Select an Instrumentation Rule"
                description={selectedService ? `当前服务 ${selectedService.service_name} 的规则会显示在这里，可查看配置、最近操作与目标实例状态。` : '先选择应用和服务，然后创建或选择一个动态增强规则。'}
                action={selectedAppId && selectedServiceName ? (
                  <button
                    onClick={openCreateRule}
                    className="px-4 py-2 rounded-lg bg-primary-600 text-white text-sm font-medium hover:bg-primary-700 transition"
                  >
                    Create Rule
                  </button>
                ) : undefined}
              />
            </div>
          )}
        </div>
      </div>

      <InstrumentationRuleEditor
        isOpen={editorOpen}
        mode={editingRule ? 'edit' : 'create'}
        appId={selectedAppId}
        serviceName={selectedServiceName}
        availableAgents={availableAgents}
        submitting={submitting}
        rule={editingRule}
        onClose={() => {
          if (submitting) return;
          setEditorOpen(false);
          setEditingRule(null);
        }}
        onSubmit={handleEditorSubmit}
      />
    </div>
  );
}
