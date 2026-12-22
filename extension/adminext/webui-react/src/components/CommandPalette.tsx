/**
 * CommandPalette — Grafana 12.2 `ctrl+k` 的 Search or jump to 口径
 *
 * 真实 Grafana 证据（/tmp/b171-grafana-palette.log、
 * grafana-shots/b171-grafana-command-palette.png）：顶部居中浮层，
 * 输入框 `role="combobox"` / `aria-expanded` / `aria-controls="kbar-listbox"` /
 * `aria-activedescendant="kbar-listbox-item-N"`，列表 `role="listbox"`，
 * 结果 `role="option"`，分组标题 `Explore` / `Actions` / `Pages`；
 * 输入 `dash` 只留匹配项，ArrowDown 移动 activedescendant，Esc 关闭。
 * 这里保留同一套键盘/ARIA 契约与分组语义，把分组标题改成
 * `role="presentation"`（kbar 把标题也算 option，是它的实现瑕疵）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useSidebar } from '@/contexts/SidebarContext';
import { useThemeContext } from '@/hooks/useTheme';
import { useToast } from '@/contexts/ToastContext';
import { copyText } from '@/utils/clipboard';
import { MENU_GROUPS } from '@/layouts/navigation';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
export const OPEN_QUERY_HISTORY_EVENT = 'command-palette:open-query-history';

/** 从别的页面跳到 Metrics 时，目标页尚未挂载：用一次性意图补上事件时序。 */
let pendingQueryHistory = false;
export function consumeOpenQueryHistoryIntent(): boolean {
  const pending = pendingQueryHistory;
  pendingQueryHistory = false;
  return pending;
}

interface Command {
  id: string;
  label: string;
  group: string;
  icon: string;
  keywords: string;
  hint?: string;
  run: () => void;
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const { role } = useAuth();
  const { collapsed, toggleCollapsed, isMobile, closeMobile } = useSidebar();
  const { theme, setTheme } = useThemeContext();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActive(0);
    restoreRef.current?.focus();
    restoreRef.current = null;
  }, []);
  const openPalette = useCallback(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    setQuery('');
    setActive(0);
    setOpen(true);
  }, []);

  // Ctrl/⌘+K 全局开关；输入框内也允许用它关闭（与 Grafana 一致）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (open) close(); else openPalette();
      }
    };
    const onOpen = () => openPalette();
    window.addEventListener('keydown', onKey);
    window.addEventListener('command-palette:open', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('command-palette:open', onOpen);
    };
  }, [open, close, openPalette]);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  const commands = useMemo<Command[]>(() => {
    const pages: Command[] = MENU_GROUPS
      .flatMap(g => g.items.filter(i => !i.adminOnly || isAdmin)
        .map(i => ({ id: `page-${i.id}`, label: i.label, group: g.label === 'Management' ? 'Management' : 'Observability',
          icon: i.icon, keywords: `${i.keywords ?? ''} ${i.path} ${g.label} Pages`, hint: i.path,
          run: () => { navigate(i.path); if (isMobile) closeMobile(); } })));
    const actions: Command[] = [
      { id: 'action-theme', label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        group: 'Actions', icon: 'fas fa-moon', keywords: 'dark light theme toggle 主题',
        run: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
      // 窄屏侧栏是抽屉，没有 collapse/expand：不展示点了没反应的命令。
      ...(!isMobile ? [{ id: 'action-sidebar', label: collapsed ? 'Expand sidebar' : 'Collapse sidebar',
        group: 'Actions', icon: 'fas fa-bars', keywords: 'navigation menu 侧边栏',
        run: () => toggleCollapsed() }] : []),
      { id: 'action-history', label: 'Open Query history', group: 'Actions', icon: 'fas fa-history',
        keywords: 'metrics explore queries starred 查询历史',
        run: () => {
          if (location.pathname !== '/metrics') {
            pendingQueryHistory = true;
            navigate('/metrics?tab=query');
          } else {
            window.dispatchEvent(new CustomEvent(OPEN_QUERY_HISTORY_EVENT));
          }
        } },
      { id: 'action-copy-link', label: 'Copy page link', group: 'Actions', icon: 'fas fa-link',
        keywords: 'share url deep link 分享',
        run: () => { void copyText(window.location.href).then(ok => showToast(ok ? '已复制页面链接' : '复制页面链接失败', ok ? 'success' : 'error')); } },
      { id: 'action-reload', label: 'Reload page', group: 'Actions', icon: 'fas fa-sync-alt',
        keywords: 'refresh 刷新 重载', run: () => window.location.reload() },
    ];
    return [...actions, ...pages];
  }, [isAdmin, navigate, isMobile, closeMobile, theme, setTheme, collapsed, toggleCollapsed,
    location.pathname, showToast]);

  const groups = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (c: Command) => {
      const text = `${c.label} ${c.keywords} ${c.group} ${c.hint ?? ''}`.toLowerCase();
      return terms.every(t => text.includes(t));
    };
    const matched = commands.filter(hit);
    return ['Actions', 'Management', 'Observability']
      .map(label => ({ label, items: matched.filter(c => c.group === label) }))
      .filter(g => g.items.length > 0);
  }, [commands, query]);
  const flat = useMemo(() => groups.flatMap(g => g.items), [groups]);
  const activeId = flat[active]?.id;

  const run = useCallback((c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  }, [close]);
  const move = useCallback((delta: number) => {
    setActive(prev => flat.length === 0 ? 0 : (prev + delta + flat.length) % flat.length);
  }, [flat.length]);
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); run(flat[active]); }
    else if (e.key === 'Tab') { e.preventDefault(); inputRef.current?.focus(); }
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-3 pt-[8vh] sm:pt-[10vh]"
      data-slot="command-palette-backdrop" onClick={close}>
      <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Command palette"
        data-slot="command-palette" onClick={e => e.stopPropagation()}
        className="relative flex max-h-[68vh] w-full max-w-[min(92vw,1100px)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <i aria-hidden="true" className="fas fa-search text-sm text-ink-muted" />
          <input ref={inputRef} type="text" value={query} onChange={e => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={onKeyDown} role="combobox" aria-expanded="true" aria-controls="command-palette-listbox"
            aria-activedescendant={activeId ? `command-palette-option-${activeId}` : undefined}
            aria-label="Search or jump to..." placeholder="Search or jump to..." autoComplete="off" spellCheck={false}
            data-slot="command-palette-input"
            className={`min-h-[28px] min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-muted ${RING}`} />
          <kbd className="hidden rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] text-ink-muted sm:inline">esc</kbd>
        </div>
        <div id="command-palette-listbox" role="listbox" aria-label="Commands"
          data-slot="command-palette-listbox" data-count={flat.length}
          className="min-h-0 flex-1 overflow-y-auto py-2">
          {flat.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-ink-muted" role="status"
              data-slot="command-palette-empty">No commands found</p>
          ) : groups.map(g => (
            <section key={g.label} role="group" aria-label={g.label}>
              <h3 role="presentation" className="px-4 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-ink-muted"
                data-slot="command-palette-group" data-group={g.label}>{g.label}</h3>
              {g.items.map(c => {
                const isActive = c.id === activeId;
                return (
                  <div key={c.id} role="option" aria-selected={isActive}
                    id={`command-palette-option-${c.id}`} data-slot="command-palette-option" data-command-id={c.id}
                    onMouseEnter={() => setActive(flat.findIndex(x => x.id === c.id))}
                    onClick={() => run(c)}
                    className={`mx-2 flex cursor-pointer items-center gap-3 rounded-md border-l-2 px-3 py-2 text-sm ${isActive
                      ? 'border-primary-500 bg-primary-50 text-primary-800 dark:bg-primary-900/30 dark:text-primary-200'
                      : 'border-transparent text-ink-soft'}`}>
                    <i aria-hidden="true" className={`${c.icon} w-4 text-center text-xs ${isActive ? 'text-primary-600 dark:text-primary-300' : 'text-ink-muted'}`} />
                    <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    {c.hint && <span className="hidden truncate text-[11px] text-ink-muted sm:inline">{c.hint}</span>}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas px-4 py-2 text-[11px] text-ink-muted"
          data-slot="command-palette-footer">
          <span>↑↓ 选择</span><span>Enter 执行</span><span>Esc 关闭</span>
          <span className="ml-auto tabular-nums" role="status" data-slot="command-palette-count">{flat.length} commands</span>
        </div>
      </div>
    </div>
  );
}
