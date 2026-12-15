/**
 * Applications 页面 - 应用 CRUD + Token 管理
 *
 * 从旧版 Alpine.js apps.html 迁移。
 * 包含：应用表格、创建应用模态框、Token 管理模态框。
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import AppDetailDrawer from '@/components/AppDetailDrawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageStateBoundary } from '@/components/ui/page-state-boundary';
import { TableActionPanel } from '@/components/ui/table-toolbar';
import { ErrorBanner } from '@/components/ui/error-banner';
import { useDialogKeyboard } from '@/hooks/useDialogKeyboard';
import { readableError } from '@/utils/readable-error';
import type { App } from '@/types/api';
import { copyText } from '@/utils/clipboard';

/** Token 最大长度（与后端 MaxTokenLength 保持一致） */
const MAX_TOKEN_LENGTH = 64;

export default function AppsPage() {
  const { showToast } = useToast();

  const [apps, setApps] = useState<App[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // 创建应用模态框
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newAppName, setNewAppName] = useState('');
  const [newAppDesc, setNewAppDesc] = useState('');

  // Token 管理模态框
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [tokenApp, setTokenApp] = useState<App | null>(null);
  const [customToken, setCustomToken] = useState('');

  // App 详情抽屉
  const [drawerApp, setDrawerApp] = useState<App | null>(null);

  const loadApps = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    setLoadError('');
    try {
      const data = await apiClient.getApps();
      // API 可能返回 {apps: [...]} 或直接返回数组
      setApps(Array.isArray(data) ? data : (data as unknown as { apps: App[] }).apps || []);
    } catch {
      // 列表加载失败不把后端技术串推给用户，也不落到「没有应用」的误导空态。
      setLoadError('应用列表加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [loading]);

  useEffect(() => {
    loadApps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeCreate = useCallback(() => setShowCreateModal(false), []);
  const closeToken = useCallback(() => { setShowTokenModal(false); setTokenApp(null); setCustomToken(''); }, []);
  const createDialogRef = useRef<HTMLDivElement>(null);
  const tokenDialogRef = useRef<HTMLDivElement>(null);
  useDialogKeyboard(showCreateModal, closeCreate, createDialogRef);
  useDialogKeyboard(showTokenModal && !!tokenApp, closeToken, tokenDialogRef);

  // ========================================================================
  // App CRUD
  // ========================================================================

  const createApp = async () => {
    if (!newAppName.trim()) {
      showToast('应用名称不能为空', 'error');
      return;
    }
    try {
      await apiClient.createApp({ name: newAppName.trim(), description: newAppDesc.trim() || undefined });
      showToast('Application created successfully', 'success');
      closeCreate();
      setNewAppName('');
      setNewAppDesc('');
      await loadApps();
    } catch (e: unknown) {
      showToast(readableError(e, '应用创建失败，请重试'), 'error');
    }
  };

  const deleteApp = async (app: App) => {
    if (!window.confirm(`Delete "${app.name}"? This action cannot be undone.`)) return;
    try {
      await apiClient.deleteApp(app.id);
      showToast('Application deleted successfully', 'success');
      await loadApps();
    } catch (e: unknown) {
      showToast(readableError(e, '应用删除失败，请重试'), 'error');
    }
  };

  // ========================================================================
  // Token Management
  // ========================================================================

  const openTokenModal = (app: App) => {
    setTokenApp(app);
    setCustomToken('');
    setShowTokenModal(true);
  };

  const setCustomTokenForApp = async () => {
    if (!tokenApp || !customToken.trim()) return;
    try {
      await apiClient.setToken(tokenApp.id, customToken.trim());
      showToast('Token updated successfully', 'success');
      closeToken();
      await loadApps();
    } catch (e: unknown) {
      showToast(readableError(e, '自定义 Token 设置失败，请重试'), 'error');
    }
  };

  const regenerateToken = async () => {
    if (!tokenApp) return;
    if (!window.confirm(`Generate a new random token for "${tokenApp.name}"? This will invalidate the current token.`)) return;
    try {
      await apiClient.regenerateToken(tokenApp.id);
      showToast('Token regenerated successfully', 'success');
      closeToken();
      await loadApps();
    } catch (e: unknown) {
      showToast(readableError(e, 'Token 重新生成失败，请重试'), 'error');
    }
  };

  // ========================================================================
  // Helpers
  // ========================================================================

  const copyToClipboard = (text: string) => {
    void copyText(text).then((ok) => {
      showToast(ok ? '已复制到剪贴板' : '复制失败，请重试', ok ? 'success' : 'error');
    });
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return dateStr;
    return date.toLocaleString('zh-CN');
  };

  return (
    <div aria-busy={loading || undefined}>
      {/* Header */}
      <PageHeader
        title="Applications"
        icon="fas fa-cube"
        leading={<RefererBackLink />}
        actions={
          <Button onClick={() => setShowCreateModal(true)}>
            <i className="fas fa-plus" /> Create App
          </Button>
        }
      />

      {/* 列表失败是可操作的错误态，不是「没有应用」的误导空态。 */}
      {loadError && (
        <div className="mb-3 flex flex-wrap items-center gap-2" data-slot="apps-load-error">
          <div className="min-w-[12rem] flex-1"><ErrorBanner>{loadError}</ErrorBanner></div>
          <Button variant="outline" onClick={() => void loadApps()}>重试</Button>
        </div>
      )}

      {/* Apps Table */}
      <div className="bg-surface rounded-xl shadow-sm border border-line overflow-hidden">
        <TableActionPanel
          actions={<span className="text-xs text-ink-muted"><span className="font-bold text-ink">{apps.length}</span> applications</span>}
        />
        {!loadError && <PageStateBoundary
          loading={loading && apps.length === 0}
          empty={apps.length === 0}
          emptyState={
            <EmptyState
              icon="fas fa-cube"
              title="No Applications Found"
              description="Create your first application to start managing services."
              size="lg"
              action={
                <Button onClick={() => setShowCreateModal(true)}>
                  <i className="fas fa-plus" /> Create App
                </Button>
              }
            />
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full">
            <thead className="bg-canvas border-b border-line">
            <tr>
              <th className="px-6 py-4 text-left text-sm font-semibold text-ink-soft">Name</th>
              <th className="px-6 py-4 text-left text-sm font-semibold text-ink-soft">Token</th>
              <th className="px-6 py-4 text-left text-sm font-semibold text-ink-soft">Status</th>
              <th className="px-6 py-4 text-left text-sm font-semibold text-ink-soft">Created</th>
              <th className="px-6 py-4 text-right text-sm font-semibold text-ink-soft">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {apps.map((app) => (
              <tr key={app.id} className="hover:bg-canvas transition">
                <td className="px-6 py-4">
                  <div className="max-w-[14rem] truncate font-medium text-ink" title={app.name}>{app.name}</div>
                  <div className="max-w-[14rem] truncate text-xs text-ink-muted font-mono" title={app.id}>{app.id}</div>
                </td>
                <td className="px-6 py-4">
                  <div className="flex items-center gap-2">
                    <code className="text-sm bg-canvas px-2 py-1 rounded">
                      {app.token ? app.token.substring(0, 16) + '...' : '-'}
                    </code>
                    {app.token && (
                      <button
                        onClick={() => copyToClipboard(app.token)}
                        className="text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                        title="Copy token"
                        aria-label="Copy token"
                      >
                        <i className="fas fa-copy" />
                      </button>
                    )}
                  </div>
                </td>
                <td className="px-6 py-4">
                  <Badge tone="green" className="px-2 py-1 text-sm">active</Badge>
                </td>
                <td className="px-6 py-4 text-sm text-ink-muted">{formatDate(app.created_at)}</td>
                <td className="px-6 py-4 text-right">
                  <div className="flex items-center justify-end gap-2">
                    <button
                      onClick={() => setDrawerApp(app)}
                      className="p-2 text-ink-muted hover:text-primary-600 dark:hover:text-primary-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                      title="Configure"
                      aria-label="Configure"
                    >
                      <i className="fas fa-cog" />
                    </button>
                    <button
                      onClick={() => openTokenModal(app)}
                      className="p-2 text-ink-muted hover:text-warning-600 dark:hover:text-warning-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                      title="Manage Token"
                      aria-label="Manage Token"
                    >
                      <i className="fas fa-key" />
                    </button>
                    <button
                      onClick={() => deleteApp(app)}
                      className="p-2 text-ink-muted hover:text-danger-600 dark:hover:text-danger-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                      title="Delete"
                      aria-label="Delete"
                    >
                      <i className="fas fa-trash" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
            </table>
          </div>
        </PageStateBoundary>}
      </div>

      {/* ================================================================== */}
      {/* Create App Modal */}
      {/* ================================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={closeCreate} />
          <div
            ref={createDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Create application"
            tabIndex={-1}
            className="relative max-h-[88vh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface p-4 shadow-2xl sm:p-6"
          >
            <h3 className="text-lg font-bold text-ink mb-4">Create Application</h3>
            <div className="space-y-4">
              <div>
                <label htmlFor="app-name" className="block text-sm font-medium text-ink-soft mb-1">App Name *</label>
                <input
                  id="app-name"
                  type="text"
                  value={newAppName}
                  onChange={(e) => setNewAppName(e.target.value)}
                  placeholder="my-service"
                  className="w-full bg-surface px-4 py-2 text-ink border border-line rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                  onKeyDown={(e) => e.key === 'Enter' && createApp()}
                />
              </div>
              <div>
                <label htmlFor="app-desc" className="block text-sm font-medium text-ink-soft mb-1">Description</label>
                <input
                  id="app-desc"
                  type="text"
                  value={newAppDesc}
                  onChange={(e) => setNewAppDesc(e.target.value)}
                  placeholder="Optional description"
                  className="w-full bg-surface px-4 py-2 text-ink border border-line rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                />
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button
                onClick={closeCreate}
                className="flex-1 px-4 py-2 bg-canvas text-ink-soft rounded-lg hover:bg-line-strong transition"
              >
                Cancel
              </button>
              <Button onClick={createApp} className="flex-1">Create</Button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* Set Token Modal */}
      {/* ================================================================== */}
      {showTokenModal && tokenApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={closeToken} />
          <div
            ref={tokenDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Manage token — ${tokenApp.name}`}
            tabIndex={-1}
            className="relative max-h-[88vh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface p-4 shadow-2xl sm:p-6"
          >
            <h3 className="text-lg font-bold text-ink mb-1">Manage Token</h3>
            <p className="text-sm text-ink-muted mb-4">{tokenApp.name}</p>

            <div className="space-y-4">
              {/* 当前 Token 展示 */}
              <div>
                <label className="block text-sm font-medium text-ink-soft mb-1">Current Token</label>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-xs bg-canvas px-3 py-2 rounded-lg font-mono break-all">
                    {tokenApp.token || '-'}
                  </code>
                  {tokenApp.token && (
                    <button
                      onClick={() => copyToClipboard(tokenApp.token)}
                      className="p-2 text-ink-muted hover:text-ink transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                      title="Copy"
                      aria-label="Copy"
                    >
                      <i className="fas fa-copy" />
                    </button>
                  )}
                </div>
              </div>

              {/* 自定义 Token */}
              <div>
                <label htmlFor="custom-token" className="block text-sm font-medium text-ink-soft mb-1">Set Custom Token</label>
                <input
                  id="custom-token"
                  type="text"
                  value={customToken}
                  onChange={(e) => setCustomToken(e.target.value)}
                  placeholder="Enter custom token..."
                  maxLength={MAX_TOKEN_LENGTH}
                  className="w-full bg-surface px-4 py-2 text-ink border border-line rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500 font-mono text-sm"
                />
                <p className="text-xs text-ink-muted mt-1">
                  {customToken.length}/{MAX_TOKEN_LENGTH} characters
                </p>
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={closeToken}
                className="flex-1 px-4 py-2 bg-canvas text-ink-soft rounded-lg hover:bg-line-strong transition"
              >
                Cancel
              </button>
              <button
                onClick={regenerateToken}
                className="px-4 py-2 bg-warning-100 text-warning-700 hover:bg-warning-200 dark:bg-warning-900/40 dark:text-warning-200 dark:hover:bg-warning-900/60 rounded-lg transition text-sm"
              >
                <i className="fas fa-random mr-1" /> Random
              </button>
              <button
                onClick={setCustomTokenForApp}
                disabled={!customToken.trim()}
                className="flex-1 px-4 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition disabled:opacity-50"
              >
                Set Token
              </button>
            </div>
          </div>
        </div>
      )}

      <AppDetailDrawer
        app={drawerApp}
        open={!!drawerApp}
        onClose={() => setDrawerApp(null)}
        onDelete={(id) => deleteApp(apps.find(a => a.id === id)!)}
      />
    </div>
  );
}
