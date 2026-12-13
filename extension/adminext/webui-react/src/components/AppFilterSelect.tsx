/**
 * AppFilterSelect — 页头操作区统一的应用单选框
 *
 * 候选是 Applications（getApps），没有「全部应用」空选项：单选、默认选第一个。
 * 值与共享偏好由 useAppFilter 提供，各页面只负责放在 PageTimeControls.leading。
 */

import type { App } from '@/types/api';

export interface AppFilterSelectProps {
  apps: App[];
  value: string;
  onChange: (id: string) => void;
  loading?: boolean;
  className?: string;
}

export function AppFilterSelect({ apps, value, onChange, loading, className = '' }: AppFilterSelectProps) {
  return (
    <select
      data-slot="app-filter-select"
      aria-label="应用 App"
      value={value}
      disabled={loading && apps.length === 0}
      onChange={e => onChange(e.target.value)}
      className={`w-44 flex-shrink-0 rounded-lg border border-line bg-canvas px-2 py-2 text-xs text-ink-soft focus:ring-2 focus:ring-primary-500 ${className}`}
    >
      {apps.length === 0 && <option value="">{loading ? '加载应用…' : '暂无应用'}</option>}
      {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
    </select>
  );
}

export default AppFilterSelect;
