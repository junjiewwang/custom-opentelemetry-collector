/**
 * MetricNameCombobox — 可搜索的 Metric 名称选择器
 *
 * 功能：
 * - 模糊搜索：输入即实时过滤下拉列表
 * - 键盘导航：↑↓ 移动高亮，Enter 选择，Esc 关闭
 * - 匹配高亮：下拉项中匹配部分用主题强调色标注
 * - 点击外部关闭
 *
 * 替代原生 <datalist>，解决补全体验差的问题。
 */

import { useState, useRef, useEffect, useMemo, useCallback, useId } from 'react';

interface MetricNameComboboxProps {
  value: string;
  onChange: (value: string) => void;
  /** 输入即查场景：Enter / 选中候选项时带上已确定的名称触发查询 */
  onSelect?: (value?: string) => void;
  /** 需要显式提交的场景：选中候选项或 Enter 才把名称交给上层 */
  onCommit?: (value: string) => void;
  names: string[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  readOnly?: boolean;
  /** 父组件用 aria-disabled 表达查询中：输入只读且可播报忙碌态 */
  'aria-disabled'?: boolean;
}

/** HTML-escapes text and wraps matching substring in a highlight span */
function highlightMatch(text: string, query: string): string {
  if (!query) return escapeHtml(text);
  const escaped = escapeHtml(text);
  const escapedQuery = escapeHtml(query);
  // Case-insensitive match, preserve original casing in display
  const regex = new RegExp(`(${escapedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return escaped.replace(regex, '<mark class="bg-primary-100 text-primary-700 dark:bg-primary-900/60 dark:text-primary-100 rounded-sm px-0.5">$1</mark>');
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default function MetricNameCombobox({
  value,
  onChange,
  onSelect,
  onCommit,
  names,
  placeholder = 'Search metrics...',
  className = '',
  disabled = false,
  readOnly = false,
  'aria-disabled': ariaDisabled,
}: MetricNameComboboxProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listboxId = useId();
  const emptyId = `${listboxId}-empty`;
  // 点候选项时下拉同步消失，浏览器会把同一次鼠标的 click 派发到下层 input；
  // 短暂抑制展开，避免刚选完又弹出一个下拉盖住编辑器。
  const suppressOpenRef = useRef(false);

  // Filtered + highlighted suggestions (limit to 50 for performance)
  const filtered = useMemo(() => {
    if (!value) return names.slice(0, 50);
    const q = value.toLowerCase();
    return names.filter(n => n.toLowerCase().includes(q)).slice(0, 50);
  }, [value, names]);

  // 面板始终与 aria-controls 对应：有候选指 listbox，无候选指常驻的空结果 status。
  const showNoResults = isOpen && !!value && filtered.length === 0;
  const popupId = isOpen && filtered.length ? listboxId : (showNoResults ? emptyId : undefined);
  const activeId = filtered.length ? `${listboxId}-opt-${highlightIndex}` : undefined;

  // Reset highlight when filter changes
  useEffect(() => {
    setHighlightIndex(0);
  }, [value]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (listRef.current) {
      const item = listRef.current.children[highlightIndex] as HTMLElement | undefined;
      item?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex]);

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen]);

  // Keyboard handlers
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setIsOpen(true);
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightIndex(i => Math.min(i + 1, filtered.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightIndex(i => Math.max(i - 1, 0));
        break;
      case 'Enter':
        e.preventDefault();
        if (isOpen && filtered.length > 0) {
          const selected = filtered[highlightIndex];
          if (selected) {
            onChange(selected);
            onCommit?.(selected);
            setIsOpen(false);
          }
        }
        onSelect?.(isOpen && filtered.length > 0 ? filtered[highlightIndex] : undefined);
        break;
      case 'Escape':
        // 只收下拉，不让 Escape 同时关掉外层抽屉/弹层。
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        break;
    }
  }, [isOpen, filtered, highlightIndex, onChange, onCommit, onSelect]);

  const handleSelect = (name: string) => {
    suppressOpenRef.current = true;
    onChange(name);
    onCommit?.(name);
    onSelect?.(name);
    setIsOpen(false);
    window.setTimeout(() => { suppressOpenRef.current = false; }, 0);
  };

  return (
    <div ref={containerRef} className={`relative ${className}`} data-slot="metric-name-combobox">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (!isOpen && !suppressOpenRef.current) setIsOpen(true);
        }}
        onClick={() => { if (!suppressOpenRef.current) setIsOpen(true); }}
        onKeyDown={handleKeyDown}
        role="combobox"
        aria-label="指标名称"
        aria-expanded={isOpen}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={popupId}
        aria-activedescendant={isOpen && filtered.length ? activeId : undefined}
        aria-disabled={ariaDisabled || undefined}
        aria-busy={ariaDisabled || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        className="w-full px-4 py-2 border border-line bg-canvas rounded-lg text-sm font-mono text-ink placeholder:text-ink-muted focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
      />

      {/* Dropdown */}
      {isOpen && filtered.length > 0 && (
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="指标名称候选"
          data-slot="metric-name-listbox"
          className="absolute top-full left-0 right-0 mt-1 bg-surface border border-line rounded-lg shadow-lg z-50 max-h-60 overflow-y-auto"
        >
          {filtered.map((name, i) => (
            <li
              key={name}
              id={`${listboxId}-opt-${i}`}
              role="option"
              aria-selected={i === highlightIndex}
              tabIndex={-1}
              data-slot="metric-name-option"
              onClick={() => handleSelect(name)}
              onMouseEnter={() => setHighlightIndex(i)}
              className={`px-4 py-2 text-sm font-mono cursor-pointer truncate ${
                i === highlightIndex
                  ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-200'
                  : 'text-ink-soft hover:bg-canvas dark:hover:bg-surface'
              }`}
              // eslint-disable-next-line react/no-danger
              dangerouslySetInnerHTML={{ __html: highlightMatch(name, value) }}
            />
          ))}
        </ul>
      )}

      {/* No results */}
      {showNoResults && (
        <div id={emptyId} role="status" data-slot="metric-name-no-results"
          className="absolute top-full left-0 right-0 mt-1 bg-surface border border-line rounded-lg shadow-lg z-50 p-4 text-center text-sm text-ink-muted">
          No matching metrics
        </div>
      )}
    </div>
  );
}
