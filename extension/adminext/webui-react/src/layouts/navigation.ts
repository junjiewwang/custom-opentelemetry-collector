/** 主导航的单一事实源：侧边栏与 ctrl+k 命令面板共用，避免两处菜单漂移。 */
export interface MenuItem {
  id: string;
  label: string;
  icon: string;
  path: string;
  /** admin-only 菜单项对 tenant 角色隐藏 */
  adminOnly?: boolean;
  /** 命令面板的检索关键词（不含 label/path 本身） */
  keywords?: string;
}

export const MENU_GROUPS: { label: string; items: MenuItem[] }[] = [
  {
    label: 'Management',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: 'fas fa-chart-pie', path: '/dashboard', adminOnly: true, keywords: 'home overview' },
      { id: 'apps', label: 'Applications', icon: 'fas fa-cube', path: '/apps', adminOnly: true, keywords: 'app token' },
      { id: 'tenants', label: 'Tenants', icon: 'fas fa-users', path: '/tenants', adminOnly: true, keywords: 'account impersonation' },
      { id: 'services', label: 'Services', icon: 'fas fa-sitemap', path: '/services', adminOnly: true, keywords: 'config' },
      { id: 'instances', label: 'Instances', icon: 'fas fa-server', path: '/instances', adminOnly: true, keywords: 'pid process' },
    ],
  },
  {
    label: 'Observability',
    items: [
      { id: 'traces', label: 'Traces', icon: 'fas fa-route', path: '/traces', keywords: 'span tempo traceql' },
      { id: 'metrics', label: 'Metrics', icon: 'fas fa-chart-line', path: '/metrics', keywords: 'promql query browser dashboard' },
      { id: 'logs', label: 'Logs', icon: 'fas fa-file-alt', path: '/logs', keywords: 'loki logql' },
      { id: 'instrumentation', label: 'Instrumentation', icon: 'fas fa-wave-square', path: '/instrumentation', adminOnly: true, keywords: 'agent arthas rules' },
      { id: 'storage', label: 'Storage', icon: 'fas fa-database', path: '/storage', adminOnly: true, keywords: 'es retention disk' },
      { id: 'ops-config', label: 'Ops Config', icon: 'fas fa-sliders-h', path: '/ops-config', adminOnly: true, keywords: 'settings configs' },
    ],
  },
];
