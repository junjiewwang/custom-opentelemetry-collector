/**
 * Tenants 页面 - 多租户管理（租户 CRUD + 读路径 API Key 管理）
 *
 * 参照 AppsPage 的交互模式：表格 + 创建/编辑模态框 + Key 管理模态框。
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs } from '@/components/ui/tabs';
import { Select } from '@/components/ui/select';
import { ErrorBanner } from '@/components/ui/error-banner';
import { cn } from '@/lib/utils';
import type { Tenant, TenantAPIKey, TenantObservabilityQueryConfig } from '@/types/api';

type QueryLimitKey = 'query_timeout' | 'max_time_range' | 'metric_series' | 'traces' | 'logs' | 'log_context_lines';

const QUERY_LIMIT_FIELDS: { key: QueryLimitKey; label: string; kind: 'number' | 'text'; hint: string }[] = [
  { key: 'query_timeout', label: 'Query timeout (s)', kind: 'number', hint: '20' },
  { key: 'max_time_range', label: 'Max time range', kind: 'text', hint: '24h' },
  { key: 'metric_series', label: 'Metric series', kind: 'number', hint: '50' },
  { key: 'traces', label: 'Traces', kind: 'number', hint: '20' },
  { key: 'logs', label: 'Logs', kind: 'number', hint: '100' },
  { key: 'log_context_lines', label: 'Log context lines', kind: 'number', hint: '50' },
];

const allQueryInherited = (): Record<QueryLimitKey, boolean> => ({
  query_timeout: true, max_time_range: true, metric_series: true,
  traces: true, logs: true, log_context_lines: true,
});

const emptyQueryValues = (): Record<QueryLimitKey, string> => ({
  query_timeout: '', max_time_range: '', metric_series: '',
  traces: '', logs: '', log_context_lines: '',
});

/** 后端错误信封里的可读文案才展示；客户端/网络异常统一收敛为可操作文案。 */
const readableError = (e: unknown, fallback: string): string => {
  const err = e as { status?: number; message?: string };
  return typeof err.status === 'number' && err.message && err.message !== 'Request failed'
    ? err.message
    : fallback;
};

/** 模态键盘边界：初始焦点、Tab 循环、Esc 关闭、关闭后归还焦点。 */
function useDialogKeyboard(open: boolean, onClose: () => void) {
  const restoreRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    const focusables = () => [...(dialog?.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ) ?? [])].filter(e => !e.hasAttribute('disabled') && e.getBoundingClientRect().width > 0);
    const raf = requestAnimationFrame(() => (focusables()[0] ?? dialog)?.focus());
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) { e.preventDefault(); dialog?.focus(); return; }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement;
      if (!dialog?.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus();
    };
  }, [open, onClose]);
}

export default function TenantsPage() {
  const { showToast } = useToast();

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // 创建 / 编辑模态框
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editTenant, setEditTenant] = useState<Tenant | null>(null);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formStatus, setFormStatus] = useState<'active' | 'disabled'>('active');
  const [formInstrumentation, setFormInstrumentation] = useState(true);
  const [formInstrumentationInherit, setFormInstrumentationInherit] = useState(true);
  const [formQueryInheritAll, setFormQueryInheritAll] = useState(true);
  const [formQueryDefaults, setFormQueryDefaults] = useState<Record<QueryLimitKey, boolean>>(allQueryInherited);
  const [formQueryValues, setFormQueryValues] = useState<Record<QueryLimitKey, string>>(emptyQueryValues);
  const [editTab, setEditTab] = useState<'basic' | 'capabilities' | 'query'>('basic');

  // Key 管理模态框
  const [keysTenant, setKeysTenant] = useState<Tenant | null>(null);
  const [keys, setKeys] = useState<TenantAPIKey[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyType, setKeyType] = useState<'tk' | 'ok'>('tk');
  const [keyInstrumentationWrite, setKeyInstrumentationWrite] = useState(false);
  const [keyMetricRead, setKeyMetricRead] = useState(false);
  const [keyTraceRead, setKeyTraceRead] = useState(false);
  const [keyLogRead, setKeyLogRead] = useState(false);
  const [newPlainKey, setNewPlainKey] = useState<string | null>(null);

  const closeForm = useCallback(() => { setShowCreateModal(false); setEditTenant(null); }, []);
  const closeKeys = useCallback(() => { setKeysTenant(null); setNewPlainKey(null); }, []);
  const formOpen = showCreateModal || !!editTenant;
  useDialogKeyboard(formOpen, closeForm);
  useDialogKeyboard(!!keysTenant, closeKeys);

  const loadTenants = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setTenants(await apiClient.getTenants());
    } catch {
      // 列表加载失败不把后端技术细节推给用户，也不落到「无租户」的误导空态。
      setLoadError('租户列表加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTenants();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ========================================================================
  // Tenant CRUD
  // ========================================================================

  const openCreate = () => {
    setFormName('');
    setFormDesc('');
    setFormStatus('active');
    setFormInstrumentation(true);
    setFormInstrumentationInherit(true);
    setFormQueryInheritAll(true);
    setFormQueryDefaults(allQueryInherited());
    setFormQueryValues(emptyQueryValues());
    setEditTab('basic');
    setShowCreateModal(true);
  };

  const openEdit = (t: Tenant) => {
    setEditTenant(t);
    setFormName(t.name);
    setFormDesc(t.description || '');
    setFormStatus(t.status);
    const capability = t.capabilities?.dynamic_instrumentation;
    setFormInstrumentationInherit(capability === undefined);
    setFormInstrumentation(capability ?? true);

    const query = t.capabilities?.observability_query;
    const defaults = allQueryInherited();
    const values = emptyQueryValues();
    if (query) {
      for (const field of QUERY_LIMIT_FIELDS) {
        const override = query[field.key];
        if (override !== undefined && override !== null) {
          defaults[field.key] = false;
          values[field.key] = String(override);
        }
      }
    }
    setFormQueryInheritAll(!query);
    setFormQueryDefaults(defaults);
    setFormQueryValues(values);
    setEditTab('basic');
  };

  const submitCreate = async () => {
    if (!formName.trim()) {
      showToast('租户名称不能为空', 'error');
      return;
    }
    try {
      await apiClient.createTenant({ name: formName.trim(), description: formDesc.trim() || undefined });
      showToast('Tenant created', 'success');
      setShowCreateModal(false);
      loadTenants();
    } catch (e: unknown) {
      showToast(readableError(e, '租户创建失败，请重试'), 'error');
    }
  };

  const submitEdit = async () => {
    if (!editTenant || !formName.trim()) {
      showToast('租户名称不能为空', 'error');
      return;
    }
    let observabilityQuery: TenantObservabilityQueryConfig | undefined;
    if (!formQueryInheritAll) {
      const overrides: TenantObservabilityQueryConfig = {};
      for (const field of QUERY_LIMIT_FIELDS) {
        if (formQueryDefaults[field.key]) continue;
        const raw = formQueryValues[field.key].trim();
        if (!raw) {
          showToast(`${field.label} 未继承时必须填写`, 'error');
          return;
        }
        if (field.kind === 'number') {
          const parsed = Number(raw);
          if (!Number.isInteger(parsed) || parsed <= 0) {
            showToast(`${field.label} 必须为正整数`, 'error');
            return;
          }
          Object.assign(overrides, { [field.key]: parsed });
        } else {
          Object.assign(overrides, { [field.key]: raw });
        }
      }
      observabilityQuery = overrides;
    }
    try {
      await apiClient.updateTenant(editTenant.id, {
        name: formName.trim(),
        description: formDesc.trim() || undefined,
        status: formStatus,
        dynamic_instrumentation: formInstrumentationInherit ? undefined : formInstrumentation,
        clear_dynamic_instrumentation: formInstrumentationInherit,
        observability_query: observabilityQuery,
        clear_observability_query: formQueryInheritAll,
      });
      showToast('Tenant updated', 'success');
      setEditTenant(null);
      loadTenants();
    } catch (e: unknown) {
      showToast(readableError(e, '租户更新失败，请重试'), 'error');
    }
  };

  const deleteTenant = async (t: Tenant) => {
    if (!window.confirm(`Delete tenant "${t.name}"? Only empty tenants can be deleted.`)) return;
    try {
      await apiClient.deleteTenant(t.id);
      showToast('Tenant deleted', 'success');
      loadTenants();
    } catch (e: unknown) {
      showToast(readableError(e, '租户删除失败，请重试'), 'error');
    }
  };

  // ========================================================================
  // API Key management
  // ========================================================================

  const openKeys = async (t: Tenant) => {
    setKeysTenant(t);
    setNewPlainKey(null);
    setKeyName('');
    setKeyType('tk');
    setKeyInstrumentationWrite(false);
    setKeyMetricRead(false);
    setKeyTraceRead(false);
    setKeyLogRead(false);
    setKeysLoading(true);
    try {
      setKeys(await apiClient.getTenantKeys(t.id));
    } catch (e: unknown) {
      showToast(readableError(e, '密钥列表加载失败，请重试'), 'error');
    } finally {
      setKeysLoading(false);
    }
  };

  const createKey = async () => {
    if (!keysTenant || !keyName.trim()) {
      showToast('密钥名称不能为空', 'error');
      return;
    }
    const scopes: string[] = [];
    if (keyInstrumentationWrite) scopes.push('instrumentation:write');
    if (keyMetricRead) scopes.push('metric:read');
    if (keyTraceRead) scopes.push('trace:read');
    if (keyLogRead) scopes.push('log:read');
    try {
      const resp = await apiClient.createTenantKey(keysTenant.id, {
        name: keyName.trim(),
        key_type: keyType,
        scopes,
      });
      // 明文仅返回一次，醒目展示
      setNewPlainKey(resp.key);
      setKeyName('');
      setKeys(await apiClient.getTenantKeys(keysTenant.id));
    } catch (e: unknown) {
      showToast(readableError(e, '密钥创建失败，请重试'), 'error');
    }
  };

  const revokeKey = async (k: TenantAPIKey) => {
    if (!keysTenant || !window.confirm(`Revoke key "${k.name}"? This cannot be undone.`)) return;
    try {
      await apiClient.revokeTenantKey(keysTenant.id, k.id);
      showToast('Key revoked', 'success');
      setKeys(await apiClient.getTenantKeys(keysTenant.id));
    } catch (e: unknown) {
      showToast(readableError(e, '密钥撤销失败，请重试'), 'error');
    }
  };

  const formatDate = (s: string) => (s ? new Date(s).toLocaleString() : '-');

  // ========================================================================
  // Render
  // ========================================================================

  return (
    <div className="p-6" aria-busy={loading || undefined}>
      <PageHeader
        title="Tenants"
        icon="fas fa-users"
        description="Multi-tenancy isolation: group apps into tenants and manage read-path API keys."
        spacing="none"
        className="mb-4"
        actions={
          <Button onClick={openCreate}>+ New Tenant</Button>
        }
      />

      {loadError && (
        <div className="mb-4 flex flex-wrap items-center gap-2" data-slot="tenants-load-error">
          <div className="min-w-[12rem] flex-1">
            <ErrorBanner>{loadError}</ErrorBanner>
          </div>
          <Button variant="outline" onClick={() => void loadTenants()}>重试</Button>
        </div>
      )}

      {loading ? (
        <div role="status" className="text-ink-muted text-sm">Loading tenants…</div>
      ) : loadError ? null : tenants.length === 0 ? (
        <EmptyState title="No tenants" description="Create a tenant to start grouping apps for isolation." />
      ) : (
        <div className="bg-surface rounded-lg shadow overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-canvas text-ink-soft text-left">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">ID</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Instrumentation</th>
                <th className="px-4 py-3 font-medium">Created</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tenants.map(t => (
                <tr key={t.id} className="hover:bg-canvas">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{t.name}</div>
                    <div className="text-xs text-ink-muted">{t.description || '—'}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-ink-muted">{t.id}</td>
                  <td className="px-4 py-3">
                    <Badge tone={t.status === 'active' ? 'green' : 'neutral'} className="text-xs">
                      {t.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3">
                    <Badge
                      tone={t.capabilities?.dynamic_instrumentation === undefined
                        ? 'blue'
                        : t.capabilities.dynamic_instrumentation ? 'green' : 'neutral'}
                      className="text-xs"
                    >
                      {t.capabilities?.dynamic_instrumentation === undefined
                        ? 'inherited'
                        : t.capabilities.dynamic_instrumentation
                          ? 'enabled'
                          : 'disabled'}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-ink-muted">{formatDate(t.created_at)}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button onClick={() => openKeys(t)} className="text-primary-700 hover:underline dark:text-primary-200 mr-3">
                      Keys
                    </button>
                    <button onClick={() => openEdit(t)} className="text-ink-soft hover:underline mr-3">
                      Edit
                    </button>
                    <button onClick={() => deleteTenant(t)} className="text-danger-700 hover:underline dark:text-danger-300">
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── 创建 / 编辑模态框 ── */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <Card
            role="dialog"
            aria-modal="true"
            aria-label={editTenant ? 'Edit tenant' : 'New tenant'}
            tabIndex={-1}
            className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden"
          >
            <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary-700">
                  Tenant settings
                </div>
                <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-ink">
                  {editTenant ? 'Edit tenant' : 'New tenant'}
                </h2>
                <p className="mt-1 text-xs text-ink-muted">
                  {editTenant
                    ? `Editing ${editTenant.name}. Changes take effect when saved.`
                    : 'Create a tenant, then grant capabilities and API keys.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {editTenant && (
                  <Badge tone={formStatus === 'active' ? 'green' : 'neutral'}>{formStatus}</Badge>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Close dialog"
                  onClick={closeForm}
                >
                  <span aria-hidden="true" className="text-lg leading-none">×</span>
                </Button>
              </div>
            </header>

            {editTenant && (
              <div className="px-6 pt-2">
                <Tabs
                  items={[
                    { id: 'basic', label: 'Basic' },
                    { id: 'capabilities', label: 'Capabilities' },
                    { id: 'query', label: 'Query limits' },
                  ]}
                  value={editTab}
                  onChange={(id) => setEditTab(id as 'basic' | 'capabilities' | 'query')}
                  ariaLabel="Tenant settings sections"
                />
              </div>
            )}

            <div className="flex-1 overflow-y-auto px-6 py-5">
              {(!editTenant || editTab === 'basic') && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Name" htmlFor="tenant-name" hint="Shown in the tenant switcher.">
                    <Input
                      id="tenant-name"
                      value={formName}
                      onChange={e => setFormName(e.target.value)}
                      placeholder="e.g. acme"
                    />
                  </Field>
                  <Field label="Description" htmlFor="tenant-desc" hint="Optional context for other operators.">
                    <Input
                      id="tenant-desc"
                      value={formDesc}
                      onChange={e => setFormDesc(e.target.value)}
                      placeholder="Optional"
                    />
                  </Field>
                  {editTenant && (
                    <Field label="Status" htmlFor="tenant-status" hint="Disabled tenants cannot authenticate.">
                      <Select
                        id="tenant-status"
                        value={formStatus}
                        onChange={e => setFormStatus(e.target.value as 'active' | 'disabled')}
                        className="h-10 w-full"
                      >
                        <option value="active">active</option>
                        <option value="disabled">disabled</option>
                      </Select>
                    </Field>
                  )}
                </div>
              )}

              {editTenant && editTab === 'capabilities' && (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-ink-muted">
                    Controls whether agents owned by this tenant may be instrumented.
                    This is independent of who calls the MCP tools.
                  </p>
                  <div className="space-y-4 rounded-ui border border-line bg-canvas p-4">
                    <Switch
                      checked={formInstrumentationInherit}
                      onChange={setFormInstrumentationInherit}
                      label="Inherit deployment default"
                      description="Recommended. Leave this tenant without an explicit override."
                    />
                    <div className="border-t border-line pt-4">
                      <Switch
                        checked={formInstrumentation}
                        onChange={setFormInstrumentation}
                        disabled={formInstrumentationInherit}
                        label="Allow dynamic instrumentation"
                        description="Applies to this tenant's agents only."
                      />
                    </div>
                  </div>
                </div>
              )}

              {editTenant && editTab === 'query' && (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-ink-muted">
                    Read-only MCP query limits for callers authenticated as this tenant.
                    Overrides may be larger than the deployment defaults.
                  </p>
                  <div className="rounded-ui border border-line bg-canvas p-4">
                    <Switch
                      checked={formQueryInheritAll}
                      onChange={setFormQueryInheritAll}
                      label="Inherit all query limits"
                      description="Use the deployment defaults for all six values."
                    />
                  </div>
                  {!formQueryInheritAll && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {QUERY_LIMIT_FIELDS.map(field => (
                        <div
                          key={field.key}
                          className={cn(
                            'rounded-ui border border-line p-3 transition-colors',
                            formQueryDefaults[field.key] ? 'bg-canvas' : 'bg-surface',
                          )}
                        >
                          <Switch
                            checked={!formQueryDefaults[field.key]}
                            onChange={(override) => setFormQueryDefaults(prev => ({ ...prev, [field.key]: !override }))}
                            label={`Override ${field.label}`}
                          />
                          <div className="mt-3 flex items-center gap-2">
                            <span className="w-32 shrink-0 text-xs text-ink-muted">{field.label}</span>
                            <Input
                              mono
                              aria-label={`${field.label} override`}
                              value={formQueryValues[field.key]}
                              disabled={formQueryDefaults[field.key]}
                              onChange={e => setFormQueryValues(prev => ({ ...prev, [field.key]: e.target.value }))}
                              placeholder={`default ${field.hint}`}
                              className="h-9"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <footer className="flex items-center justify-between gap-3 border-t border-line px-6 py-3">
              <span className="text-xs text-ink-muted">
                {editTenant ? 'Changes apply immediately after saving.' : 'You can add API keys after creation.'}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={closeForm}
                >
                  Cancel
                </Button>
                <Button onClick={editTenant ? submitEdit : submitCreate}>
                  {editTenant ? 'Save changes' : 'Create tenant'}
                </Button>
              </div>
            </footer>
          </Card>
        </div>
      )}

      {/* ── Key 管理模态框 ── */}
      {keysTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`API keys — ${keysTenant.name}`}
            tabIndex={-1}
            className="max-h-[88vh] w-full max-w-[560px] overflow-y-auto rounded-lg bg-surface p-4 shadow-xl sm:p-6"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">
                API Keys — <span className="text-primary-700 dark:text-primary-200">{keysTenant.name}</span>
              </h2>
              <button onClick={closeKeys} aria-label="Close dialog" className="text-ink-muted hover:text-ink text-xl">
                <span aria-hidden="true">×</span>
              </button>
            </div>

            {/* 新建 key */}
            <div className="flex flex-wrap items-end gap-2 mb-4 pb-4 border-b border-line">
              <div className="flex-1">
                <label htmlFor="key-name" className="block text-xs text-ink-muted mb-1">Key name</label>
                <input
                  id="key-name"
                  value={keyName}
                  onChange={e => setKeyName(e.target.value)}
                  className="w-full rounded border border-line bg-surface px-3 py-1.5 text-sm"
                  placeholder="e.g. Grafana Tempo"
                />
              </div>
              <div>
                <label htmlFor="key-type" className="block text-xs text-ink-muted mb-1">Type</label>
                <select
                  id="key-type"
                  value={keyType}
                  onChange={e => setKeyType(e.target.value as 'tk' | 'ok')}
                  className="rounded border border-line bg-surface px-2 py-1.5 text-sm"
                >
                  <option value="tk">tk (tenant)</option>
                  <option value="ok">ok (operator)</option>
                </select>
              </div>
              <Button size="sm" onClick={createKey} className="text-sm h-auto">Create</Button>
            </div>

            {/* Scopes —— tk_ keys need explicit read scopes for query tools */}
            <div className="mb-4 -mt-1">
              <div className="text-xs text-ink-muted mb-1">
                Scopes (tk_ keys only; super / ok_ keys are unrestricted)
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {([
                  ['instrumentation:write', keyInstrumentationWrite, setKeyInstrumentationWrite],
                  ['metric:read', keyMetricRead, setKeyMetricRead],
                  ['trace:read', keyTraceRead, setKeyTraceRead],
                  ['log:read', keyLogRead, setKeyLogRead],
                ] as const).map(([label, checked, setter]) => (
                  <label key={label} className="flex items-center gap-1.5 text-xs text-ink-muted">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => setter(e.target.checked)}
                      className="rounded"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>

            {/* 一次性明文 key */}
            {newPlainKey && (
              <div className="mb-4 p-3 bg-warning-50 border border-warning-200 rounded text-sm dark:bg-warning-900/30 dark:border-warning-800">
                <div className="font-medium text-warning-700 mb-1 dark:text-warning-200">Copy this key now — it won't be shown again:</div>
                <code className="block font-mono text-xs break-all bg-surface p-2 rounded">{newPlainKey}</code>
              </div>
            )}

            {/* key 列表 */}
            {keysLoading ? (
              <div className="text-sm text-ink-muted">Loading keys…</div>
            ) : keys.length === 0 ? (
              <div className="text-sm text-ink-muted">No API keys yet.</div>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-ink-muted text-xs">
                  <tr>
                    <th className="py-2">Name</th>
                    <th className="py-2">Type</th>
                    <th className="py-2">Prefix</th>
                    <th className="py-2">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {keys.map(k => (
                    <tr key={k.id}>
                      <td className="py-2">{k.name}</td>
                      <td className="py-2">
                        <span className="font-mono text-xs bg-canvas px-1.5 py-0.5 rounded">{k.key_type}</span>
                      </td>
                      <td className="py-2 font-mono text-xs text-ink-muted">{k.key_prefix}…</td>
                      <td className="py-2">
                        <Badge tone={k.status === 'active' ? 'green' : 'red'} className="text-xs">
                          {k.status}
                        </Badge>
                      </td>
                      <td className="py-2 text-right">
                        {k.status === 'active' && (
                          <button onClick={() => revokeKey(k)} className="text-danger-700 hover:underline dark:text-danger-300 text-xs">
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
