/**
 * ServiceInfoTab — 服务信息详情 Tab
 *
 * 展示服务的基本信息、元数据（tags）、生命周期时间戳。
 * 支持编辑 description 和 tags，提交后调用 API 更新。
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import type { ServiceDetail, ApiError } from '@/types/api';

// ── Props ──────────────────────────────────────────────

interface ServiceInfoTabProps {
  service: ServiceDetail;
  onServiceUpdated: (updated: ServiceDetail) => void;
}

// ── 工具函数 ──────────────────────────────────────────

function formatTimestamp(ts: string | undefined): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('zh-CN');
  } catch {
    return ts;
  }
}

function formatRelativeTime(ts: string | undefined): string {
  if (!ts) return '-';
  try {
    const diff = Date.now() - new Date(ts).getTime();
    if (diff < 0) return '-';
    if (diff < 30_000) return 'just now';
    const mins = Math.floor(diff / 60_000);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return formatTimestamp(ts);
  } catch {
    return ts || '-';
  }
}

// 内联编辑器的控件统一用语义焦点环，键盘用户看得见落点。
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';
const EDITOR_RING = 'focus:border-primary-500 focus:ring-2 focus:ring-primary-500/40 focus-visible:outline-none';

// ── 子组件 ──────────────────────────────────────────────

function SectionTitle({ icon, title }: { icon: string; title: string }) {
  return (
    <h4 className="text-[10px] font-bold text-ink-muted uppercase tracking-widest mb-2 flex items-center gap-1.5">
      <i aria-hidden="true" className={`${icon} text-[8px]`} /> {title}
    </h4>
  );
}

function InfoCard({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="bg-canvas p-2.5 rounded-lg border border-line">
      <p className="text-[9px] font-bold text-ink-muted uppercase">{label}</p>
      <p className={`text-ink-soft break-all mt-0.5 ${mono ? 'font-mono text-[10px]' : 'text-[11px] font-semibold'}`}>
        {value || '-'}
      </p>
    </div>
  );
}

// ── 主组件 ──────────────────────────────────────────────

export default function ServiceInfoTab({ service, onServiceUpdated }: ServiceInfoTabProps) {
  const { showToast } = useToast();
  const descEditRef = useRef<HTMLButtonElement>(null);
  const tagsEditRef = useRef<HTMLButtonElement>(null);
  const tagsAreaRef = useRef<HTMLTextAreaElement>(null);

  // 关闭内联编辑器后把焦点还给触发按钮：触发按钮在编辑期间被卸载，
  // rAF 可能早于 React 提交（慢设备/异步保存后 toast 再渲染时必现），
  // 因此记下待归还的目标，在「编辑器确实卸载、按钮已挂载」的 effect 里聚焦。
  const pendingFocus = useRef<'desc' | 'tags' | null>(null);
  const returnFocus = useCallback((target: 'desc' | 'tags') => {
    pendingFocus.current = target;
  }, []);

  // ── 编辑 Description ────────────────────────────────
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState('');
  const [savingDesc, setSavingDesc] = useState(false);

  const startEditDesc = useCallback(() => {
    setDescDraft(service.description || '');
    setEditingDesc(true);
  }, [service.description]);

  const cancelDesc = useCallback(() => {
    setEditingDesc(false);
    returnFocus('desc');
  }, [returnFocus]);

  const saveDesc = useCallback(async () => {
    setSavingDesc(true);
    try {
      const updated = await apiClient.updateService(service.app_id, service.service_name, {
        description: descDraft,
      });
      onServiceUpdated(updated);
      setEditingDesc(false);
      showToast('Description updated', 'success');
      returnFocus('desc');
    } catch (e) {
      showToast(`Failed to update: ${(e as ApiError).message}`, 'error');
    } finally {
      setSavingDesc(false);
    }
  }, [service.app_id, service.service_name, descDraft, onServiceUpdated, showToast, returnFocus]);

  // ── 编辑 Tags ────────────────────────────────────────
  const [editingTags, setEditingTags] = useState(false);
  const [tagsDraft, setTagsDraft] = useState('');
  const [savingTags, setSavingTags] = useState(false);
  const [tagsError, setTagsError] = useState('');

  const startEditTags = useCallback(() => {
    const tags = service.tags || {};
    setTagsDraft(
      Object.entries(tags)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    );
    setTagsError('');
    setEditingTags(true);
  }, [service.tags]);

  const cancelTags = useCallback(() => {
    setEditingTags(false);
    setTagsError('');
    returnFocus('tags');
  }, [returnFocus]);

  const saveTags = useCallback(async () => {
    setSavingTags(true);
    try {
      const tags: Record<string, string> = {};
      for (const line of tagsDraft.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) {
          // 就地播报并聚焦回编辑器，避免只在浮层 toast 里一闪而过。
          setTagsError(`标签格式错误："${trimmed}"（应为 key=value）`);
          setSavingTags(false);
          tagsAreaRef.current?.focus();
          return;
        }
        tags[trimmed.substring(0, eqIdx).trim()] = trimmed.substring(eqIdx + 1).trim();
      }
      const updated = await apiClient.updateService(service.app_id, service.service_name, { tags });
      onServiceUpdated(updated);
      setEditingTags(false);
      setTagsError('');
      showToast('Tags updated', 'success');
      returnFocus('tags');
    } catch (e) {
      showToast(`Failed to update: ${(e as ApiError).message}`, 'error');
    } finally {
      setSavingTags(false);
    }
  }, [service.app_id, service.service_name, tagsDraft, onServiceUpdated, showToast, returnFocus]);

  // 与 122 批共享筛选回显同一口径：等提交后再把焦点还给已挂载的触发按钮。
  useEffect(() => {
    if (editingDesc || pendingFocus.current !== 'desc') return;
    pendingFocus.current = null;
    descEditRef.current?.focus();
  }, [editingDesc]);
  useEffect(() => {
    if (editingTags || pendingFocus.current !== 'tags') return;
    pendingFocus.current = null;
    tagsEditRef.current?.focus();
  }, [editingTags]);

  // ── Render ──────────────────────────────────────────

  const tags = service.tags || {};

  return (
    <div className="space-y-5">
      {/* 基本信息 */}
      <section>
        <SectionTitle icon="fas fa-id-card" title="Basic Information" />
        <div className="grid grid-cols-2 gap-2">
          <InfoCard label="Service ID" value={service.id} mono />
          <InfoCard label="App ID" value={service.app_id} mono />
          <InfoCard label="Service Name" value={service.service_name} />
          <InfoCard label="App Name" value={service.app_name || '-'} />
          <InfoCard label="Instances" value={`${service.online_count} online / ${service.instance_count} total`} />
          {service.has_config !== undefined && (
            <InfoCard
              label="Config"
              value={service.has_config ? `Yes (${service.config_source || 'unknown'})` : 'No'}
            />
          )}
        </div>
      </section>

      {/* 描述 */}
      <section>
        <div className="flex items-center justify-between mb-2">
          <SectionTitle icon="fas fa-align-left" title="Description" />
          {!editingDesc && (
            <button
              ref={descEditRef}
              data-slot="service-info-desc-edit"
              onClick={startEditDesc}
              aria-label="编辑描述"
              className={`text-[10px] text-primary-700 hover:text-primary-800 dark:text-primary-200 dark:hover:text-primary-100 font-medium transition ${FOCUS_RING}`}
            >
              <i aria-hidden="true" className="fas fa-pencil-alt mr-1 text-[8px]" />Edit
            </button>
          )}
        </div>
        {editingDesc ? (
          <div className="space-y-2" id="service-info-desc-form" data-slot="service-info-desc-form"
            onKeyDown={e => {
              if (e.key === 'Escape' && !savingDesc) {
                e.preventDefault();
                e.stopPropagation();
                cancelDesc();
              }
            }}>
            <textarea
              value={descDraft}
              onChange={e => setDescDraft(e.target.value)}
              rows={3}
              aria-label="服务描述编辑器"
              data-slot="service-info-desc-editor"
              className={`w-full px-3 py-2 border border-line rounded-lg text-xs bg-canvas/50 transition resize-none ${EDITOR_RING}`}
              placeholder="Enter service description..."
              autoFocus
            />
            <div className="flex items-center gap-2" role="group" aria-label="描述编辑操作" data-slot="service-info-desc-actions">
              <button
                onClick={saveDesc}
                disabled={savingDesc}
                aria-busy={savingDesc}
                aria-label="保存描述"
                data-slot="service-info-desc-save"
                className={`px-3 py-1 rounded-lg text-[11px] font-semibold text-white bg-primary-700 hover:bg-primary-800 dark:bg-primary-600 dark:hover:bg-primary-700 transition disabled:opacity-50 ${FOCUS_RING}`}
              >
                {savingDesc ? <><i aria-hidden="true" className="fas fa-spinner fa-spin mr-1" />Saving...</> : 'Save'}
              </button>
              <button
                onClick={cancelDesc}
                disabled={savingDesc}
                aria-label="取消编辑描述"
                data-slot="service-info-desc-cancel"
                className={`px-3 py-1 bg-canvas text-ink-soft rounded-lg text-[11px] font-medium hover:bg-line-strong transition ${FOCUS_RING}`}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="bg-canvas border border-line rounded-lg p-3">
            <p className="text-[11px] text-ink-soft whitespace-pre-wrap">
              {service.description || <span className="text-ink-muted italic">No description</span>}
            </p>
          </div>
        )}
      </section>

      {/* 标签 */}
      <section>
        <div className="flex items-center justify-between mb-2">
          <SectionTitle icon="fas fa-tags" title="Tags" />
          {!editingTags && (
            <button
              ref={tagsEditRef}
              data-slot="service-info-tags-edit"
              onClick={startEditTags}
              aria-label="编辑标签"
              className={`text-[10px] text-primary-700 hover:text-primary-800 dark:text-primary-200 dark:hover:text-primary-100 font-medium transition ${FOCUS_RING}`}
            >
              <i aria-hidden="true" className="fas fa-pencil-alt mr-1 text-[8px]" />Edit
            </button>
          )}
        </div>
        {editingTags ? (
          <div className="space-y-2" id="service-info-tags-form" data-slot="service-info-tags-form"
            onKeyDown={e => {
              if (e.key === 'Escape' && !savingTags) {
                e.preventDefault();
                e.stopPropagation();
                cancelTags();
              }
            }}>
            <textarea
              ref={tagsAreaRef}
              value={tagsDraft}
              onChange={e => { setTagsDraft(e.target.value); if (tagsError) setTagsError(''); }}
              rows={Math.max(3, Object.keys(tags).length + 1)}
              aria-label="服务标签编辑器"
              aria-invalid={tagsError ? 'true' : undefined}
              aria-describedby={tagsError ? 'service-info-tags-help service-info-tags-error' : 'service-info-tags-help'}
              data-slot="service-info-tags-editor"
              className={`w-full px-3 py-2 border border-line rounded-lg text-xs font-mono bg-canvas/50 transition resize-none ${EDITOR_RING}`}
              placeholder="key=value (one per line)"
              autoFocus
            />
            <p id="service-info-tags-help" data-slot="service-info-tags-help" className="text-[9px] text-ink-muted">
              One tag per line, format: <code className="bg-canvas px-1 rounded">key=value</code>
            </p>
            {tagsError && (
              <p id="service-info-tags-error" role="alert" data-slot="service-info-tags-error"
                className="text-[10px] font-medium text-danger-700 dark:text-danger-300">{tagsError}</p>
            )}
            <div className="flex items-center gap-2" role="group" aria-label="标签编辑操作" data-slot="service-info-tags-actions">
              <button
                onClick={saveTags}
                disabled={savingTags}
                aria-busy={savingTags}
                aria-label="保存标签"
                data-slot="service-info-tags-save"
                className={`px-3 py-1 rounded-lg text-[11px] font-semibold text-white bg-primary-700 hover:bg-primary-800 dark:bg-primary-600 dark:hover:bg-primary-700 transition disabled:opacity-50 ${FOCUS_RING}`}
              >
                {savingTags ? <><i aria-hidden="true" className="fas fa-spinner fa-spin mr-1" />Saving...</> : 'Save'}
              </button>
              <button
                onClick={cancelTags}
                disabled={savingTags}
                aria-label="取消编辑标签"
                data-slot="service-info-tags-cancel"
                className={`px-3 py-1 bg-canvas text-ink-soft rounded-lg text-[11px] font-medium hover:bg-line-strong transition ${FOCUS_RING}`}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : Object.keys(tags).length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(tags).map(([key, val]) => (
              <div key={key} className="p-2 bg-canvas rounded-lg border border-line overflow-hidden">
                <div className="text-[9px] text-ink-muted font-mono truncate">{key}</div>
                <div className="text-[11px] font-medium text-ink-soft mt-0.5 truncate">{val}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-[11px] text-ink-muted bg-canvas border border-line rounded-lg p-3 text-center" data-slot="service-info-empty-tags">
            <i aria-hidden="true" className="fas fa-inbox text-ink-muted text-sm block mb-1" />
            No tags
          </div>
        )}
      </section>

      {/* 生命周期 */}
      <section>
        <SectionTitle icon="fas fa-clock" title="Lifecycle" />
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-canvas p-2.5 rounded-lg border border-line">
            <p className="text-[9px] font-bold text-ink-muted uppercase mb-0.5">Created At</p>
            <p className="text-[11px] text-ink-soft">{formatTimestamp(service.created_at)}</p>
          </div>
          <div className="bg-canvas p-2.5 rounded-lg border border-line">
            <p className="text-[9px] font-bold text-ink-muted uppercase mb-0.5">Updated At</p>
            <p className="text-[11px] text-ink-soft">{formatTimestamp(service.updated_at)}</p>
          </div>
          <div className="bg-canvas p-2.5 rounded-lg border border-line col-span-2">
            <p className="text-[9px] font-bold text-ink-muted uppercase mb-0.5">Last Seen</p>
            <p className="text-[11px] text-ink-soft">
              {formatTimestamp(service.last_seen_at)}
              {service.last_seen_at && (
                <span className="text-[10px] text-success-700 dark:text-success-200 ml-2 font-medium">
                  {formatRelativeTime(service.last_seen_at)}
                </span>
              )}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
