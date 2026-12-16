/** @type {import('tailwindcss').Config} */
export default {
  // 主题由 useTheme 显式写 html.dark 控制，不跟随系统 prefers-color-scheme，
  // 避免「浅色 canvas + dark: 变体浅色文字」这类不可控组合。
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // 与旧版 Alpine.js 前端保持一致的颜色体系
        primary: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#60a5fa',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
          800: '#1e40af',
          900: '#1e3a8a',
        },
        // 完整色阶：暗色主题需要 800/900 作底色、200/300 作前景。
        success: {
          50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac',
          400: '#4ade80', 500: '#22c55e', 600: '#16a34a', 700: '#15803d',
          800: '#166534', 900: '#14532d',
        },
        warning: {
          50: '#fffbeb', 100: '#fef3c7', 200: '#fde68a', 300: '#fcd34d',
          400: '#fbbf24', 500: '#f59e0b', 600: '#d97706', 700: '#b45309',
          800: '#92400e', 900: '#78350f',
        },
        danger: {
          50: '#fef2f2', 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5',
          400: '#f87171', 500: '#ef4444', 600: '#dc2626', 700: '#b91c1c',
          800: '#991b1b', 900: '#7f1d1d',
        },
        // 双序列对比的第二身份色：primary 仍是唯一主强调色，secondary 只用于
        // Trace Compare 的 B 侧，避免散落的 purple-* 硬编码绕过主题令牌。
        secondary: {
          50: '#faf5ff', 100: '#f3e8ff', 200: '#e9d5ff', 300: '#d8b4fe',
          400: '#c084fc', 500: '#a855f7', 600: '#9333ea', 700: '#7e22ce',
          800: '#6b21a8', 900: '#581c87',
        },
        // Semantic tokens for the redesigned config surfaces. The blue
        // `primary` scale is the accent there; `secondary` is scoped to the
        // two-series compare view.
        // 主题感知：引用 index.css 的 CSS 变量，<alpha-value> 支持 bg-canvas/60 等写法。
        canvas: 'rgb(var(--ui-canvas) / <alpha-value>)',
        surface: 'rgb(var(--ui-surface) / <alpha-value>)',
        ink: {
          DEFAULT: 'rgb(var(--ui-ink) / <alpha-value>)',
          soft: 'rgb(var(--ui-ink-soft) / <alpha-value>)',
          muted: 'rgb(var(--ui-ink-muted) / <alpha-value>)',
          faint: 'rgb(var(--ui-ink-faint) / <alpha-value>)',
        },
        line: {
          DEFAULT: 'rgb(var(--ui-line) / <alpha-value>)',
          strong: 'rgb(var(--ui-line-strong) / <alpha-value>)',
        },
      },
      borderRadius: {
        ui: '10px',
      },
      boxShadow: {
        ui: '0 1px 2px rgba(15,23,42,0.04), 0 8px 24px rgba(15,23,42,0.06)',
      },
      animation: {
        'shimmer': 'shimmer 1.5s ease-in-out infinite',
        'fade-in': 'fadeIn 0.3s ease-out',
        'fade-in-up': 'fadeInUp 0.4s ease-out',
      },
      keyframes: {
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        fadeInUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
}
