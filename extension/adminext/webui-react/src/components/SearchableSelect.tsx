/**
 * SearchableSelect - 可复用的搜索下拉框组件
 *
 * 从旧版 Alpine.js SearchableSelect 完整移植到 React + TypeScript。
 *
 * 支持特性:
 *   - 输入搜索过滤选项
 *   - 分组显示 (optgroup 效果)
 *   - 键盘导航 (↑ ↓ Enter Escape)
 *   - 高亮匹配文字
 *   - 点击外部自动关闭
 *   - 懒加载数据源
 *   - 允许自定义输入 (Custom 选项)
 */

import { useState, useRef, useEffect, useCallback, useMemo, useId } from 'react';

// ── 类型定义 ──────────────────────────────────────────

export interface SelectOption {
  value: string;
  label: string;
  group?: string;
  icon?: string;
  /** 允许附加任意字段，搜索时可匹配 */
  [key: string]: unknown;
}

interface OptionGroup {
  group: string;
  options: SelectOption[];
}

export interface SearchableSelectProps {
  /** 选项列表 */
  options: SelectOption[];
  /** 当前选中值 */
  value: string;
  /** 值变更回调 */
  onChange: (value: string) => void;
  /** 占位文本 */
  placeholder?: string;
  /** 参与搜索的字段名（默认 ['label']） */
  searchKeys?: string[];
  /** 分组名列表（按此顺序展示，不在列表中的归入 "Other"） */
  groups?: string[];
  /** 是否允许自定义输入 */
  allowCustom?: boolean;
  /** 自定义选项的显示文字 */
  customLabel?: string;
  /** 无结果提示 */
  emptyText?: string;
  /** 懒加载函数（首次展开时调用一次） */
  onLazyLoad?: () => Promise<void>;
  /** 是否禁用 */
  disabled?: boolean;
  /** 额外的 className */
  className?: string;
  /** 固定深色侧栏内的反色形态；default 保持原有语义令牌配色 */
  variant?: 'default' | 'sidebar';
  /** 触发按钮 id，供外部 <label htmlFor> 关联 */
  id?: string;
  /** 触发按钮的可访问名称（自定义弹层不是原生表单控件） */
  ariaLabel?: string;
  /** 加载状态（外部控制） */
  loading?: boolean;
}

// ── 工具函数 ──────────────────────────────────────────

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把标签按查询切成普通/匹配片段，交给 React 渲染 <mark>，不再拼 HTML 字符串。 */
function splitHighlight(text: string, query: string): { text: string; match: boolean }[] {
  if (!query) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  const regex = new RegExp(`(${escapeRegex(query)})`, 'gi');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), match: false });
    parts.push({ text: m[0], match: true });
    last = m.index + m[0].length;
    if (m[0].length === 0) regex.lastIndex++;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts;
}

// ── 组件实现 ──────────────────────────────────────────

export default function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'Search...',
  searchKeys = ['label'],
  groups = [],
  allowCustom = false,
  customLabel = '-- Custom --',
  emptyText = 'No matching results',
  onLazyLoad,
  disabled = false,
  className = '',
  variant = 'default',
  id,
  ariaLabel,
  loading: externalLoading = false,
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [isCustomMode, setIsCustomMode] = useState(false);
  const [customValue, setCustomValue] = useState('');
  const [lazyLoaded, setLazyLoaded] = useState(false);
  const [internalLoading, setInternalLoading] = useState(false);

  const baseId = useId().replace(/:/g, '');
  const panelId = `${baseId}-listbox`;
  const optionId = (idx: number): string => `${baseId}-option-${idx}`;

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

  const isLoading = externalLoading || internalLoading;
  const sidebar = variant === 'sidebar';

  // ── 搜索过滤 ──────────────────────────────────────

  const filteredOptions = useMemo(() => {
    const query = search.toLowerCase().trim();
    if (!query) return options;
    return options.filter(opt =>
      searchKeys.some(key => {
        const val = opt[key];
        return val != null && String(val).toLowerCase().includes(query);
      })
    );
  }, [options, search, searchKeys]);

  // ── 分组 ──────────────────────────────────────────

  const groupedOptions = useMemo<OptionGroup[]>(() => {
    if (groups.length === 0) {
      return [{ group: '', options: filteredOptions }];
    }

    const groupMap = new Map<string, SelectOption[]>();
    for (const g of groups) {
      groupMap.set(g, []);
    }
    for (const opt of filteredOptions) {
      const g = opt.group || '';
      if (groupMap.has(g)) {
        groupMap.get(g)!.push(opt);
      } else {
        if (!groupMap.has('Other')) groupMap.set('Other', []);
        groupMap.get('Other')!.push(opt);
      }
    }

    const result: OptionGroup[] = [];
    for (const [group, opts] of groupMap) {
      if (opts.length > 0) {
        result.push({ group, options: opts });
      }
    }
    return result;
  }, [filteredOptions, groups]);

  // ── 扁平化选项列表（含 custom 虚拟选项，用于键盘导航） ──

  const flatOptions = useMemo(() => {
    const flat: (SelectOption & { _isCustom?: boolean })[] = [];
    for (const g of groupedOptions) {
      for (const opt of g.options) {
        flat.push(opt);
      }
    }
    if (allowCustom) {
      flat.push({ value: '__custom__', label: customLabel, _isCustom: true });
    }
    return flat;
  }, [groupedOptions, allowCustom, customLabel]);

  // ── 获取选中选项的显示文字 ──────────────────────────

  const selectedLabel = useMemo(() => {
    if (isCustomMode) return customValue || '';
    const opt = options.find(o => o.value === value);
    return opt ? (opt.icon ? `${opt.icon} ${opt.label}` : opt.label) : '';
  }, [options, value, isCustomMode, customValue]);

  // ── 打开/关闭 ──────────────────────────────────────

  const open = useCallback(async () => {
    if (disabled) return;

    // 懒加载
    if (onLazyLoad && !lazyLoaded) {
      setInternalLoading(true);
      try {
        await onLazyLoad();
        setLazyLoaded(true);
      } catch (e) {
        console.error('[SearchableSelect] lazy load error:', e);
      } finally {
        setInternalLoading(false);
      }
    }

    setIsOpen(true);
    setSearch('');
    setHighlightIdx(-1);

    // 聚焦搜索框
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }, [disabled, onLazyLoad, lazyLoaded]);

  const close = useCallback(() => {
    setIsOpen(false);
    setSearch('');
    setHighlightIdx(-1);
  }, []);

  const toggle = useCallback(async () => {
    if (isOpen) {
      close();
    } else {
      await open();
    }
  }, [isOpen, close, open]);

  // ── 选中 ──────────────────────────────────────────

  const selectOption = useCallback((option: SelectOption & { _isCustom?: boolean }) => {
    if (option._isCustom) {
      setIsCustomMode(true);
      setCustomValue('');
      onChange('__custom__');
      close();
      requestAnimationFrame(() => {
        customInputRef.current?.focus();
      });
      return;
    }

    setIsCustomMode(false);
    setCustomValue('');
    onChange(option.value);
    close();
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, [onChange, close]);

  // ── 自定义输入值变更 ──────────────────────────────

  const handleCustomValueChange = useCallback((val: string) => {
    setCustomValue(val);
    onChange(val);
  }, [onChange]);

  // ── 退出自定义模式 ──────────────────────────────────

  const exitCustomMode = useCallback(() => {
    setIsCustomMode(false);
    setCustomValue('');
  }, []);

  // ── 键盘导航 ──────────────────────────────────────

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!isOpen) {
          // APG：首次下箭头打开后应落在第一个选项，而不是只打开不选中。
          void open().then(() => setHighlightIdx(0));
          return;
        }
        setHighlightIdx(prev => Math.min(prev + 1, flatOptions.length - 1));
        break;

      case 'ArrowUp':
        event.preventDefault();
        if (!isOpen) {
          void open().then(() => setHighlightIdx(Math.max(flatOptions.length - 1, 0)));
          return;
        }
        setHighlightIdx(prev => Math.max(prev - 1, 0));
        break;

      case 'Home':
        if (!isOpen || flatOptions.length === 0) return;
        event.preventDefault();
        setHighlightIdx(0);
        break;

      case 'End':
        if (!isOpen || flatOptions.length === 0) return;
        event.preventDefault();
        setHighlightIdx(flatOptions.length - 1);
        break;

      case 'Enter':
        event.preventDefault();
        if (!isOpen) {
          // Enter 在触发按钮上必须能打开；此前 preventDefault 把原生激活也吞掉了。
          void open();
        } else if (highlightIdx >= 0 && highlightIdx < flatOptions.length) {
          const opt = flatOptions[highlightIdx];
          if (opt) selectOption(opt);
        }
        break;

      case 'Escape':
        event.preventDefault();
        close();
        // 触发按钮始终挂载，同步归还焦点，避免紧接着的 ↑/Enter 落在 body 上。
        triggerRef.current?.focus();
        break;
    }
  }, [flatOptions, isOpen, highlightIdx, open, close, selectOption]);

  // ── 自动滚动高亮项 ──────────────────────────────────

  useEffect(() => {
    if (highlightIdx >= 0 && dropdownRef.current) {
      const highlighted = dropdownRef.current.querySelector('[data-highlighted="true"]');
      if (highlighted) {
        highlighted.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [highlightIdx]);

  // ── 点击外部关闭 ──────────────────────────────────

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        close();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, close]);

  // ── 高亮匹配文字（片段化，避免对转义后的 HTML 实体做正则） ────

  const markClass = sidebar
    ? 'bg-primary-400/30 text-gray-100 rounded px-0.5'
    : 'bg-warning-200 text-warning-900 dark:bg-warning-900/40 dark:text-warning-200 rounded px-0.5';

  // ── 渲染 ──────────────────────────────────────────

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {/* 自定义输入模式 */}
      {isCustomMode ? (
        <div className="flex items-center gap-2">
          <input
            ref={customInputRef}
            type="text"
            value={customValue}
            onChange={e => handleCustomValueChange(e.target.value)}
            placeholder="Enter custom value..."
            className={sidebar
              ? 'flex-1 px-3 py-2 bg-gray-900 border border-gray-700 rounded-md text-gray-200 text-sm focus:border-primary-400 focus:outline-none focus:ring-1 focus:ring-primary-400/40'
              : 'flex-1 bg-surface px-4 py-2.5 text-ink border border-line rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500 text-sm'}
          />
          <button
            type="button"
            onClick={exitCustomMode}
            className={sidebar
              ? 'px-3 py-2 text-gray-400 hover:text-gray-200 border border-gray-700 rounded-md hover:bg-gray-700/60 transition'
              : 'px-3 py-2.5 text-ink-muted hover:text-ink border border-line rounded-lg hover:bg-canvas transition'}
            title="Back to selection"
            aria-label="Back to selection"
          >
            <i className="fas fa-times" />
          </button>
        </div>
      ) : (
        /* 选择器按钮 */
        <button
          type="button"
          ref={triggerRef}
          id={id}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? panelId : undefined}
          aria-label={ariaLabel}
          data-slot="select-trigger"
          onClick={toggle}
          disabled={disabled}
          onKeyDown={handleKeyDown}
          title={selectedLabel || undefined}
          className={sidebar
            ? `w-full flex items-center justify-between px-3 py-2 border rounded-ui transition text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 ${
              disabled
                ? 'bg-gray-800/60 text-gray-500 cursor-not-allowed border-gray-700'
                : isOpen
                  ? 'border-primary-400/70 ring-1 ring-primary-400/30 bg-gray-800 text-gray-200'
                  : 'border-gray-700 bg-gray-800 text-gray-200 hover:border-gray-600'
            }`
            : `w-full flex items-center justify-between px-4 py-2.5 border rounded-lg transition text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
              disabled
                ? 'bg-canvas text-ink-muted cursor-not-allowed border-line'
                : isOpen
                  ? 'border-primary-500 ring-2 ring-primary-500 bg-surface'
                  : 'border-line bg-surface hover:border-line'
            }`}
        >
          <span className={`truncate ${sidebar
            ? (selectedLabel ? 'text-gray-200' : 'text-gray-400')
            : (selectedLabel ? 'text-ink' : 'text-ink-muted')}`}>
            {selectedLabel || placeholder}
          </span>
          <div className="flex items-center gap-1">
            {isLoading && (
              <i className={`fas fa-spinner fa-spin text-xs ${sidebar ? 'text-gray-400' : 'text-ink-muted'}`} />
            )}
            <i className={`fas fa-chevron-down text-xs transition-transform ${isOpen ? 'rotate-180' : ''} ${sidebar ? 'text-gray-400' : 'text-ink-muted'}`} />
          </div>
        </button>
      )}

      {/* 下拉面板 */}
      {isOpen && (
        <div
          data-slot="select-panel"
          id={panelId}
          role="listbox"
          aria-label={ariaLabel || placeholder}
          aria-busy={isLoading || undefined}
          className={sidebar
            ? 'absolute z-50 mt-1 w-full max-w-[360px] bg-gray-800 border border-gray-700 rounded-ui shadow-xl overflow-hidden fade-in'
            : 'absolute z-50 mt-1 w-full max-w-[360px] bg-surface border border-line rounded-lg shadow-lg overflow-hidden fade-in'}
        >
          {/* 搜索框 */}
          <div className={sidebar ? 'p-2 border-b border-gray-700' : 'p-2 border-b border-line'}>
            <div className="relative">
              <i className={`fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-xs ${sidebar ? 'text-gray-500' : 'text-ink-muted'}`} />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={e => {
                  setSearch(e.target.value);
                  setHighlightIdx(-1);
                }}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                role="combobox"
                aria-label={`${ariaLabel || placeholder} search`}
                aria-expanded={isOpen}
                aria-haspopup="listbox"
                aria-autocomplete="list"
                aria-controls={panelId}
                aria-activedescendant={highlightIdx >= 0 ? optionId(highlightIdx) : undefined}
                className={sidebar
                  ? 'w-full pl-8 pr-3 py-2 text-sm bg-gray-900 border border-gray-700 rounded-md text-gray-200 placeholder:text-gray-500 focus:border-primary-400 focus:outline-none focus:ring-1 focus:ring-primary-400/40'
                  : 'w-full bg-surface pl-8 pr-3 py-2 text-ink text-sm border border-line rounded-md focus:ring-2 focus:ring-primary-500 focus:border-primary-500'}
              />
            </div>
          </div>

          {/* 选项列表 */}
          <div ref={dropdownRef} className="max-h-60 overflow-y-auto">
            {isLoading ? (
              <div className={`px-4 py-6 text-center text-sm ${sidebar ? 'text-gray-400' : 'text-ink-muted'}`}>
                <i className="fas fa-spinner fa-spin mr-2" />
                Loading...
              </div>
            ) : flatOptions.length === 0 ? (
              <div className={`px-4 py-6 text-center text-sm ${sidebar ? 'text-gray-400' : 'text-ink-muted'}`}>
                {emptyText}
              </div>
            ) : (
              <>
                {groupedOptions.map((group, gi) => (
                  <div key={gi}>
                    {/* 分组标题 */}
                    {group.group && (
                      <div className={`px-3 py-1.5 text-xs font-semibold uppercase tracking-wider sticky top-0 ${sidebar ? 'text-gray-400 bg-gray-900' : 'text-ink-muted bg-canvas'}`}>
                        {group.group}
                      </div>
                    )}
                    {/* 选项 */}
                    {group.options.map((opt) => {
                      const flatIdx = flatOptions.indexOf(opt);
                      const isSelected = !isCustomMode && opt.value === value;
                      const isHighlighted = flatIdx === highlightIdx;

                      return (
                        <button
                          key={opt.value}
                          type="button"
                          data-slot="select-option"
                          data-selected={isSelected ? 'true' : 'false'}
                          data-highlighted={isHighlighted ? 'true' : 'false'}
                          role="option"
                          id={optionId(flatIdx)}
                          tabIndex={-1}
                          aria-selected={isSelected}
                          onClick={() => selectOption(opt)}
                          className={`w-full flex items-center gap-2 px-4 py-2 text-sm text-left transition ${
                            isHighlighted
                              ? (sidebar ? 'bg-gray-700 text-gray-100' : 'bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-200')
                              : isSelected
                                ? (sidebar ? 'bg-gray-700/60 text-primary-300' : 'bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-200')
                                : (sidebar ? 'text-gray-300 hover:bg-gray-700/60' : 'text-ink-soft hover:bg-canvas')
                          }`}
                        >
                          {opt.icon && <span>{opt.icon}</span>}
                          <span className="flex-1">
                            {splitHighlight(opt.label, search.trim()).map((part, i) => part.match
                              ? <mark key={i} className={markClass}>{part.text}</mark>
                              : <span key={i}>{part.text}</span>)}
                          </span>
                          {isSelected && (
                            <i className={`fas fa-check text-xs ${sidebar ? 'text-primary-400' : 'text-primary-600 dark:text-primary-300'}`} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}

                {/* Custom 选项 */}
                {allowCustom && (
                  <button
                    type="button"
                    data-slot="select-option"
                    data-highlighted={highlightIdx === flatOptions.length - 1 ? 'true' : 'false'}
                    role="option"
                    id={optionId(flatOptions.length - 1)}
                    tabIndex={-1}
                    aria-selected={false}
                    onClick={() => selectOption({ value: '__custom__', label: customLabel, _isCustom: true })}
                  className={`w-full flex items-center gap-2 px-4 py-2 text-sm text-left border-t transition ${
                    sidebar ? 'border-gray-700' : 'border-line'
                  } ${
                    highlightIdx === flatOptions.length - 1
                      ? (sidebar ? 'bg-gray-700 text-gray-100' : 'bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-200')
                      : (sidebar ? 'text-gray-400 hover:bg-gray-700/60' : 'text-ink-muted hover:bg-canvas')
                  }`}
                  >
                    <i className="fas fa-keyboard text-xs" />
                    <span>{customLabel}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
