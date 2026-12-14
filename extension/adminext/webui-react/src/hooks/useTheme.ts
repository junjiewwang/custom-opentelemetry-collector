/**
 * useTheme — 显式主题状态
 *
 * localStorage 持久化初值 + 平台/外部事件同步 +
 * 监听清理，并把主题写入根节点供样式层消费。差异是本仓库没有平台 menus-sdk，
 * 因此用自定义事件 `theme-change` 与 storage 事件代替 SDK 回调。
 *
 * 主题由用户显选择，不跟随系统偏好；语义令牌在 index.css 的 :root / html.dark
 * 两套 CSS 变量中定义，写入 html.dark 即整体切换。
 */

import { createContext, createElement, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'userTheme';
export const THEME_CHANGE_EVENT = 'theme-change';

function readStoredTheme(): Theme | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'dark' || value === 'light' ? value : null;
  } catch { return null; } // 隐私模式/存储被禁用时退化为浅色
}

/** 把主题同步到根节点；darkMode 在 tailwind.config.js 中配置为 class。 */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
}

/** 供图表等外部消费方按主题取色。 */
export function getChartsTheme(theme: Theme): 'light' | 'dark' {
  return theme === 'dark' ? 'dark' : 'light';
}

export interface UseThemeReturn {
  theme: Theme;
  setTheme: (next: Theme) => void;
}

export function useTheme(): UseThemeReturn {
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme() ?? 'light');

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    if (typeof window !== 'undefined') {
      try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* 退化为内存态 */ }
    }
  }, []);

  useEffect(() => {
    applyTheme(theme);

    // 外部（平台主题切换、其它标签页）改变主题时同步状态。
    const onThemeChange = (event: Event) => {
      const next = (event as CustomEvent<{ theme?: Theme }>).detail?.theme;
      if (next === 'dark' || next === 'light') setThemeState(next);
      else setThemeState(readStoredTheme() ?? 'light');
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setThemeState(readStoredTheme() ?? 'light');
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    window.addEventListener('storage', onStorage);

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [theme]);

  return { theme, setTheme };
}

const ThemeContext = createContext<UseThemeReturn | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const value = useTheme();
  return createElement(ThemeContext.Provider, { value }, children);
}

export function useThemeContext(): UseThemeReturn {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useThemeContext must be used within ThemeProvider');
  return value;
}

export default useTheme;
