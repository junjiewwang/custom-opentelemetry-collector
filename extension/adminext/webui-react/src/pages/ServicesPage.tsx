/**
 * ServicesPage — 服务管理页面（左右两栏布局）
 *
 * 布局参考 InstancesPage 模式：
 *   - 顶部单行：标题 + App 下拉筛选 + 统计 + 刷新
 *   - 左侧：服务列表面板（搜索 + 实例状态筛选 + 可滚动列表）
 *   - 右侧：紧凑头部 + Tab 面板
 *     - Info：基本信息 / 描述 / 标签 / 生命周期
 *     - Instances：关联实例列表
 */

import { useState, useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '@/api/client';
import { useToast } from '@/contexts/ToastContext';
import { useConfirm } from '@/components/ConfirmDialog';
import PageHeader from '@/components/PageHeader';
import RefererBackLink from '@/components/RefererBackLink';
import { toInstrumentation, currentReferer } from '@/lib/drilldown';
import SearchableSelect, { type SelectOption } from '@/components/SearchableSelect';
import { readAppFilterPreference, writeAppFilterPreference } from '@/hooks/useAppFilter';
import ServiceInfoTab from '@/components/ServiceInfoTab';
import ServiceInstancesTab from '@/components/ServiceInstancesTab';
import ServiceConfigTab from '@/components/ServiceConfigTab';
import type { ServiceDetail, App } from '@/types/api';
import { Skeleton } from '@/components/ui/skeleton';

// ── 常量 & 类型 ──────────────────────────────────────

type DetailTab = 'info' | 'instances' | 'config';
type InstanceFilter = 'all' | 'has_instances' | 'no_instances';

const FILTER_ITEMS: { label: string; filter: InstanceFilter; icon: string; activeColor: string }[] = [
  { label: 'All',          filter: 'all',            icon: 'fas fa-layer-group', activeColor: 'text-primary-700 bg-primary-50 ring-primary-200 dark:text-primary-200 dark:bg-primary-900/40 dark:ring-primary-800' },
  { label: 'Has Inst.',    filter: 'has_instances',   icon: 'fas fa-check-circle', activeColor: 'text-success-700 bg-success-50 ring-success-200 dark:text-success-200 dark:bg-success-900/40 dark:ring-success-800' },
  { label: 'No Inst.',     filter: 'no_instances',    icon: 'fas fa-ghost',       activeColor: 'text-warning-700 bg-warning-50 ring-warning-200 dark:text-warning-200 dark:bg-warning-900/30 dark:ring-warning-800' },
];

const DETAIL_TABS: { id: DetailTab; label: string; icon: string }[] = [
  { id: 'info', label: 'Info', icon: 'fas fa-info-circle' },
  { id: 'instances', label: 'Instances', icon: 'fas fa-server' },
  { id: 'config', label: 'Config', icon: 'fas fa-cog' },
];

// ── 主组件 ──────────────────────────────────────────────

export default function ServicesPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const confirm = useConfirm();

  // ── 数据状态 ──────────────────────────────────────
  const [services, setServices] = useState<ServiceDetail[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [instanceFilter, setInstanceFilter] = useState<InstanceFilter>('all');

  // App 下拉筛选
  const [apps, setApps] = useState<App[]>([]);
  const [selectedAppId, setSelectedAppId] = useState<string>('');
  const [appsLoading, setAppsLoading] = useState(false);

  // 选中服务 & Tab
  const [selectedService, setSelectedService] = useState<ServiceDetail | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('info');

  // APG tabs：roving tabIndex + 方向键/Home/End 自动激活，与共享 Tabs 同一键盘口径。
  const tabRefs = useRef<Partial<Record<DetailTab, HTMLButtonElement | null>>>({});
  const handleTabKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const index = DETAIL_TABS.findIndex(t => t.id === activeTab);
    let next: number;
    switch (e.key) {
      case 'ArrowRight': next = (index + 1) % DETAIL_TABS.length; break;
      case 'ArrowLeft': next = (index - 1 + DETAIL_TABS.length) % DETAIL_TABS.length; break;
      case 'Home': next = 0; break;
      case 'End': next = DETAIL_TABS.length - 1; break;
      default: return;
    }
    e.preventDefault();
    const item = DETAIL_TABS[next];
    if (!item) return;
    setActiveTab(item.id);
    requestAnimationFrame(() => tabRefs.current[item.id]?.focus());
  }, [activeTab]);

  // ── 加载全局 Services ──────────────────────────────

  const loadServices = useCallback(async (appId?: string) => {
    setLoading(true);
    try {
      let data: ServiceDetail[];
      if (appId) {
        data = await apiClient.getAppServices(appId);
        // getAppServices 不返回 app_name，用 apps 补充
        const app = apps.find(a => a.id === appId);
        if (app) {
          data = data.map(s => ({ ...s, app_name: s.app_name || app.name }));
        }
      } else {
        data = await apiClient.getServices();
      }
      setServices(data);

      // 自动选中：保持已选或选第一个
      setSelectedService(prev => {
        if (prev) {
          const updated = data.find(s => s.app_id === prev.app_id && s.service_name === prev.service_name);
          if (updated) return updated;
        }
        return data.length > 0 ? data[0]! : null;
      });
    } catch (e) {
      showToast('服务列表加载失败，请重试', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast, apps]);

  // ── 加载 Apps ──────────────────────────────────────

  const loadApps = useCallback(async () => {
    setAppsLoading(true);
    try {
      const appsList = await apiClient.getApps();
      setApps(appsList);
    } catch (e) {
      showToast('应用列表加载失败，请重试', 'error');
    } finally {
      setAppsLoading(false);
    }
  }, [showToast]);

  // 初始加载 Apps
  useEffect(() => {
    loadApps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apps 加载完成后，自动选择第一个 App 并加载其 services
  useEffect(() => {
    if (apps.length > 0 && !selectedAppId) {
      // 默认选第一个 Applications；若已有全站共享的筛选偏好则复用它。
      const saved = readAppFilterPreference();
      const initialAppId = apps.some(a => a.id === saved) ? saved : apps[0]!.id;
      setSelectedAppId(initialAppId);
      loadServices(initialAppId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps]);

  // ── App 切换 ──────────────────────────────────────

  const handleAppChange = useCallback((appId: string) => {
    setSelectedAppId(appId);
    writeAppFilterPreference(appId);
    loadServices(appId);
  }, [loadServices]);

  // ── SearchableSelect 选项 ──────────────────────────

  const appOptions: SelectOption[] = useMemo(() =>
    apps.map(app => ({
      value: app.id,
      label: app.name || app.id,
      description: `${app.service_count ?? 0} services`,
    })),
  [apps]);

  // ── 统计 & 过滤 ──────────────────────────────────────

  const stats = useMemo(() => {
    const result: Record<InstanceFilter, number> = { all: services.length, has_instances: 0, no_instances: 0 };
    for (const svc of services) {
      if (svc.instance_count > 0) result.has_instances++;
      else result.no_instances++;
    }
    return result;
  }, [services]);

  const filteredServices = useMemo(() => {
    let list = services;
    if (instanceFilter === 'has_instances') list = list.filter(s => s.instance_count > 0);
    else if (instanceFilter === 'no_instances') list = list.filter(s => s.instance_count === 0);

    const q = search.toLowerCase().trim();
    if (q) {
      list = list.filter(s =>
        s.service_name.toLowerCase().includes(q) ||
        (s.app_name || '').toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q) ||
        (s.app_id || '').toLowerCase().includes(q),
      );
    }
    return list;
  }, [services, instanceFilter, search]);

  // ── 删除服务 ──────────────────────────────────────

  const handleDeleteService = useCallback(async (svc: ServiceDetail) => {
    if (svc.instance_count > 0) {
      showToast('Cannot delete service with active instances. Remove all instances first.', 'error');
      return;
    }

    const ok = await confirm({
      title: 'Delete Service',
      message: `Delete service "${svc.service_name}" from app "${svc.app_name || svc.app_id}"?\n\nThis only removes the service record. Configuration will be preserved.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await apiClient.deleteService(svc.app_id, svc.service_name);
      showToast('Service deleted', 'success');
      // 刷新列表
      loadServices(selectedAppId);
    } catch (e) {
      showToast('删除服务失败，请重试', 'error');
    }
  }, [confirm, showToast, loadServices, selectedAppId]);

  // ── Service 更新回调 ──────────────────────────────

  const handleServiceUpdated = useCallback((updated: ServiceDetail) => {
    setServices(prev => prev.map(s =>
      s.app_id === updated.app_id && s.service_name === updated.service_name
        ? { ...updated, app_name: s.app_name }
        : s
    ));
    setSelectedService(prev =>
      prev && prev.app_id === updated.app_id && prev.service_name === updated.service_name
        ? { ...updated, app_name: prev.app_name }
        : prev
    );
  }, []);

  // ── 空状态判断 ──────────────────────────────────────

  type EmptyReason = 'loading' | 'no_apps' | 'no_services' | 'search_empty' | 'has_data';

  const emptyReason: EmptyReason = useMemo(() => {
    if (loading || appsLoading) return 'loading';
    if (apps.length === 0) return 'no_apps';
    if (services.length === 0) return 'no_services';
    if (filteredServices.length === 0 && (search || instanceFilter !== 'all')) return 'search_empty';
    return 'has_data';
  }, [loading, appsLoading, apps.length, services.length, filteredServices.length, search, instanceFilter]);

  // ── 渲染 ──────────────────────────────────────────

  return (
    <div className="flex flex-col h-full" aria-busy={loading || appsLoading || undefined}>
      {/* ═══ 顶部栏：PageHeader 统一操作区（单行） ═══ */}
      <PageHeader
        compact
        title="Services"
        icon="fas fa-sitemap"
        leading={<RefererBackLink />}
        className="flex-shrink-0 pb-2"
        actions={
          <>
            <div className="w-px h-5 bg-line flex-shrink-0" />
            <div className="flex items-center gap-2 flex-shrink-0">
              <SearchableSelect
                options={appOptions}
                value={selectedAppId}
                onChange={handleAppChange}
                placeholder="All Apps"
                searchKeys={['label', 'description']}
                loading={appsLoading}
                className="w-48"
              />
            </div>
            <span className="text-[11px] text-ink-muted tabular-nums whitespace-nowrap">
              <span className="font-bold text-ink-soft">{filteredServices.length}</span> services
            </span>
            <button
              onClick={() => {
                loadApps();
                loadServices(selectedAppId);
              }}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-canvas transition"
              title="Refresh"
            >
              <i className={`fas fa-sync-alt text-xs ${loading ? 'fa-spin' : ''}`} />
            </button>
          </>
        }
      />

      {/* ═══ 主体：左右两栏 ═══ */}
      <div className="flex-1 flex flex-col gap-2.5 lg:flex-row min-h-0">
        {/* ── 左侧：服务列表；窄屏堆叠并限高，让详情仍可读 ── */}
        <div className="w-full max-h-[45vh] flex-shrink-0 flex flex-col bg-surface border border-line/80 rounded-xl overflow-hidden lg:w-64 lg:max-h-none">
          {/* 搜索框 */}
          <div className="flex-shrink-0 p-2.5 border-b border-line">
            <div className="relative">
              <i className="fas fa-search absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted text-[10px]" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search name, app, desc..."
                aria-label="Search services"
                className="w-full pl-7 pr-3 py-1.5 border border-line rounded-lg focus:ring-2 focus:ring-primary-500/40 focus:border-primary-400 text-xs bg-canvas/50 placeholder:text-ink-muted transition"
              />
            </div>
          </div>

          {/* 实例状态筛选 */}
          <div className={`flex-shrink-0 px-2.5 py-1.5 border-b border-line flex items-center gap-1 transition-opacity duration-300 ${
            services.length === 0 ? 'opacity-30 pointer-events-none' : 'opacity-100'
          }`}>
            {FILTER_ITEMS.map(item => {
              const isActive = instanceFilter === item.filter;
              const count = stats[item.filter];
              return (
                <button
                  key={item.filter}
                  type="button"
                  onClick={() => setInstanceFilter(item.filter)}
                  aria-label={`${item.label}: ${count}`}
                  aria-pressed={isActive}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition select-none whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                    isActive ? `${item.activeColor} ring-1` : 'text-ink-muted hover:text-ink hover:bg-canvas'
                  }`}
                  title={`${item.label}: ${count}`}
                >
                  <i aria-hidden="true" className={`${item.icon} text-[8px]`} />
                  <span className="font-bold tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>

          {/* 服务列表（可滚动） */}
          <div className="flex-1 overflow-y-auto">
            {emptyReason === 'loading' ? (
              <div className="p-2 space-y-1">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-2 px-2.5 py-1.5 border-b border-line" style={{ animationDelay: `${i * 80}ms` }}>
                    <Skeleton className="w-6 h-6 rounded-md flex-shrink-0" />
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <Skeleton className="h-3 rounded w-3/4" />
                      <Skeleton className="h-2 rounded w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : emptyReason === 'no_apps' ? (
              <div className="py-12 px-6 text-center content-fade-in">
                <div className="w-14 h-14 rounded-2xl bg-primary-50 dark:bg-primary-900/30 flex items-center justify-center mx-auto mb-3">
                  <i className="fas fa-cube text-primary-400 dark:text-primary-300 text-xl" />
                </div>
                <p className="text-xs font-semibold text-ink-muted mb-1">No Apps Registered</p>
                <p className="text-[10px] text-ink-muted leading-relaxed">Deploy your services first.<br/>Services will appear automatically.</p>
              </div>
            ) : emptyReason === 'no_services' ? (
              <div className="py-12 px-6 text-center content-fade-in">
                <div className="w-14 h-14 rounded-2xl bg-amber-50 dark:bg-warning-900/30 flex items-center justify-center mx-auto mb-3">
                  <i className="fas fa-sitemap text-warning-500 dark:text-warning-300 text-xl" />
                </div>
                <p className="text-xs font-semibold text-ink-muted mb-1">No Services Found</p>
                <p className="text-[10px] text-ink-muted leading-relaxed">Services will appear here<br/>once instances start reporting.</p>
              </div>
            ) : emptyReason === 'search_empty' ? (
              <div className="py-12 px-6 text-center content-fade-in">
                <div className="w-14 h-14 rounded-2xl bg-purple-50 dark:bg-primary-900/30 flex items-center justify-center mx-auto mb-3">
                  <i className="fas fa-search text-primary-400 dark:text-primary-300 text-xl" />
                </div>
                <p className="text-xs font-semibold text-ink-muted mb-1">No Matching Services</p>
                <p className="text-[10px] text-ink-muted leading-relaxed">Try adjusting your search or filter.</p>
                <div className="mt-2 flex items-center justify-center gap-2">
                  {search && (
                    <button
                      onClick={() => setSearch('')}
                      className="text-[10px] text-primary-700 hover:text-primary-800 dark:text-primary-200 dark:hover:text-primary-100 font-medium transition"
                    >
                      <i className="fas fa-times mr-1 text-[8px]" />Clear Search
                    </button>
                  )}
                  {instanceFilter !== 'all' && (
                    <button
                      onClick={() => setInstanceFilter('all')}
                      className="text-[10px] text-primary-700 hover:text-primary-800 dark:text-primary-200 dark:hover:text-primary-100 font-medium transition"
                    >
                      <i className="fas fa-filter mr-1 text-[8px]" />Reset Filter
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="content-fade-in">
                {filteredServices.map(svc => {
                  const isSelected = selectedService?.app_id === svc.app_id && selectedService?.service_name === svc.service_name;
                  const hasInstances = svc.instance_count > 0;
                  return (
                    <button
                      key={`${svc.app_id}:${svc.service_name}`}
                      onClick={() => { setSelectedService(svc); setActiveTab('info'); }}
                      className={`w-full text-left px-2.5 py-1.5 transition-all border-b border-line ${
                        isSelected
                          ? 'bg-primary-50/80 border-l-[3px] border-l-primary-500 dark:bg-primary-900/30 dark:border-l-primary-300'
                          : 'hover:bg-canvas/80 border-l-[3px] border-l-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {/* 图标 */}
                        <div className={`w-6 h-6 rounded-md flex items-center justify-center text-[9px] flex-shrink-0 ${
                          hasInstances ? 'bg-success-50 text-success-700 dark:bg-success-900/40 dark:text-success-200' : 'bg-canvas text-ink-muted'
                        }`}>
                          <i className="fas fa-sitemap" />
                        </div>
                        {/* 信息 */}
                        <div className="overflow-hidden flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className={`text-[11px] font-semibold truncate ${isSelected ? 'text-primary-700 dark:text-primary-200' : 'text-ink-soft'}`}>
                              {svc.service_name === '_unknown_' ? 'Unknown Service' : svc.service_name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 mt-0.5">
                            <span className="text-[9px] text-ink-soft truncate">{svc.app_name || svc.app_id}</span>
                            <span className="text-[8px] text-ink-soft">·</span>
                            <span className={`text-[9px] ${hasInstances ? 'text-success-700 dark:text-success-200' : 'text-ink-muted'}`}>
                              {svc.online_count}/{svc.instance_count} inst
                            </span>
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* ── 右侧：详情面板 ── */}
        <div className="flex-1 flex flex-col bg-surface border border-line/80 rounded-xl overflow-hidden min-w-0">
          {selectedService ? (
            <>
              {/* 紧凑头部 */}
              <div className="flex-shrink-0 border-b border-line">
                {/* 第一行：服务摘要 + 操作按钮 */}
                <div className="px-4 pt-3 pb-0 flex items-center justify-between">
                  <div className="flex items-center gap-2.5 overflow-hidden min-w-0">
                    {/* 状态点 */}
                    <div className="relative flex-shrink-0">
                      <div className={`w-2 h-2 rounded-full ${
                        selectedService.instance_count > 0 ? 'bg-success-500' : 'bg-line-strong'
                      }`} />
                    </div>
                    {/* 服务名 */}
                    <h3 className="text-sm font-bold text-ink truncate">
                      {selectedService.service_name === '_unknown_' ? 'Unknown Service' : selectedService.service_name}
                    </h3>
                    {/* 实例数标签 */}
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold flex-shrink-0 ${
                      selectedService.instance_count > 0
                        ? 'bg-success-50 text-success-700 dark:bg-success-900/40 dark:text-success-200'
                        : 'bg-canvas text-ink-muted'
                    }`}>
                      {selectedService.online_count}/{selectedService.instance_count} instances
                    </span>
                    {/* App name */}
                    <span className="text-[10px] text-ink-soft flex-shrink-0 truncate">
                      {selectedService.app_name || selectedService.app_id}
                    </span>
                  </div>

                  {/* 操作按钮 */}
                  <div className="flex items-center gap-1.5 flex-shrink-0 ml-3">
                    <button
                      onClick={() => navigate(toInstrumentation(
                        selectedService.app_id,
                        selectedService.service_name,
                        currentReferer(),
                      ))}
                      className="px-2.5 h-7 inline-flex items-center justify-center rounded-lg text-[10px] font-semibold text-primary-700 bg-primary-50 hover:bg-primary-100 transition"
                      title="Open instrumentation workbench"
                    >
                      <i className="fas fa-wave-square mr-1 text-[9px]" />
                      Instrumentation
                    </button>
                    <button
                      onClick={() => handleDeleteService(selectedService)}
                      disabled={selectedService.instance_count > 0}
                      className="w-7 h-7 flex items-center justify-center rounded-lg text-ink-muted hover:text-danger-600 hover:bg-danger-50 dark:hover:text-danger-300 dark:hover:bg-danger-900/30 transition disabled:opacity-20 disabled:cursor-not-allowed"
                      title={selectedService.instance_count > 0
                        ? 'Cannot delete: has active instances'
                        : 'Delete service record'
                      }
                    >
                      <i className="fas fa-trash-alt text-[10px]" />
                    </button>
                  </div>
                </div>

                {/* 第二行：Tab 切换 */}
                <div className="px-4 flex items-center gap-0 mt-1"
                  role="tablist" aria-label="服务详情页签" onKeyDown={handleTabKeyDown}>
                  {DETAIL_TABS.map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`service-tab-${tab.id}`}
                      ref={el => { tabRefs.current[tab.id] = el; }}
                      aria-selected={activeTab === tab.id}
                      aria-controls="service-detail-panel"
                      aria-label={tab.id === 'instances'
                        ? `${tab.label} (${selectedService.instance_count})`
                        : tab.label}
                      tabIndex={activeTab === tab.id ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-3 py-2 text-[11px] font-semibold transition-all border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                        activeTab === tab.id
                          ? 'border-primary-600 text-primary-700 dark:border-primary-300 dark:text-primary-200'
                          : 'border-transparent text-ink-muted hover:text-ink'
                      }`}
                    >
                      <i aria-hidden="true" className={`${tab.icon} mr-1 text-[9px]`} />
                      {tab.label}
                      {tab.id === 'instances' && (
                        <span className="ml-1 text-[9px] tabular-nums">{selectedService.instance_count}</span>
                      )}
                      {tab.id === 'config' && selectedService.has_config && (
                        <span aria-hidden="true" className="ml-1 w-1.5 h-1.5 rounded-full bg-success-500 dark:bg-success-400 inline-block" title="Has configuration" />
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Tab 内容 */}
              {activeTab === 'config' ? (
                /* Config Tab 需要全高 flex 布局（内含 textarea 撑满） */
                <div className="flex-1 flex flex-col overflow-hidden relative"
                  role="tabpanel" id="service-detail-panel" aria-labelledby="service-tab-config">
                  <ServiceConfigTab
                    appId={selectedService.app_id}
                    serviceName={selectedService.service_name}
                  />
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto p-4"
                  role="tabpanel" id="service-detail-panel" aria-labelledby={`service-tab-${activeTab}`}>
                  {activeTab === 'info' ? (
                    <ServiceInfoTab
                      service={selectedService}
                      onServiceUpdated={handleServiceUpdated}
                    />
                  ) : (
                    <ServiceInstancesTab
                      appId={selectedService.app_id}
                      serviceName={selectedService.service_name}
                    />
                  )}
                </div>
              )}
            </>
          ) : (
            /* 未选中服务的占位 */
            <div className="flex-1 flex items-center justify-center content-fade-in">
              {emptyReason === 'no_apps' ? (
                <div className="text-center max-w-xs">
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-50 to-indigo-50 flex items-center justify-center mx-auto mb-4 shadow-sm">
                    <i className="fas fa-rocket text-primary-400 dark:text-primary-300 text-2xl" />
                  </div>
                  <p className="text-sm font-semibold text-ink-soft mb-1">Welcome to Services</p>
                  <p className="text-[11px] text-ink-muted leading-relaxed">No applications registered yet. Deploy your services to get started.</p>
                  <div className="mt-4 flex items-center justify-center gap-4 text-[10px] text-ink-muted">
                    <div className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-md bg-canvas flex items-center justify-center"><i className="fas fa-cube text-[8px]" /></span>
                      <span>Deploy</span>
                    </div>
                    <i className="fas fa-chevron-right text-[6px]" />
                    <div className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-md bg-canvas flex items-center justify-center"><i className="fas fa-heartbeat text-[8px]" /></span>
                      <span>Register</span>
                    </div>
                    <i className="fas fa-chevron-right text-[6px]" />
                    <div className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-md bg-canvas flex items-center justify-center"><i className="fas fa-cog text-[8px]" /></span>
                      <span>Manage</span>
                    </div>
                  </div>
                </div>
              ) : emptyReason === 'no_services' ? (
                <div className="text-center max-w-xs">
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-50 to-orange-50 flex items-center justify-center mx-auto mb-4 shadow-sm">
                    <i className="fas fa-sitemap text-amber-400 text-2xl" />
                  </div>
                  <p className="text-sm font-semibold text-ink-soft mb-1">No Services Found</p>
                  <p className="text-[11px] text-ink-muted leading-relaxed">Services will appear automatically once instances start reporting.</p>
                </div>
              ) : emptyReason === 'search_empty' ? (
                <div className="text-center max-w-xs">
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-purple-50 to-fuchsia-50 flex items-center justify-center mx-auto mb-4 shadow-sm">
                    <i className="fas fa-search text-purple-400 text-2xl" />
                  </div>
                  <p className="text-sm font-semibold text-ink-soft mb-1">No Matching Services</p>
                  <p className="text-[11px] text-ink-muted leading-relaxed">Try adjusting your search or filter criteria.</p>
                </div>
              ) : (
                <div className="text-center">
                  <div className="w-12 h-12 rounded-2xl bg-canvas flex items-center justify-center mx-auto mb-3">
                    <i className="fas fa-mouse-pointer text-ink-muted text-lg" />
                  </div>
                  <p className="text-sm text-ink-muted font-medium">Select a Service</p>
                  <p className="text-[10px] text-ink-muted mt-1">View details, manage metadata, check instances</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
