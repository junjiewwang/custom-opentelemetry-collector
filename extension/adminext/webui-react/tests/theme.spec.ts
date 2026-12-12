import { expect, test, type Page } from '@playwright/test';

const API_KEY = process.env.VERIFY_API_KEY || 'local-verify-key';
const BASE_URL = process.env.VERIFY_BASE_URL || 'http://127.0.0.1:18088';

/** Node 侧对比度计算，用于侧栏反色控件的可读性断言。 */
function contrast(fg: string, bg: string) {
  const lum = (rgb: string) => {
    const [r, g, b] = (rgb.match(/\d+/g) || []).slice(0, 3).map(Number).map(v => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const l1 = lum(fg), l2 = lum(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const PAGES = ['/ui/dashboard', '/ui/traces', '/ui/logs', '/ui/apps', '/ui/tenants', '/ui/metrics', '/ui/storage', '/ui/ops-config'];

async function signInWithTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript(({ key, theme }) => {
    localStorage.setItem('otel_admin_remember_key', 'true');
    localStorage.setItem('otel_admin_api_key', key);
    // 只在首次加载设定初值，避免刷新时覆盖用户通过切换按钮写入的主题。
    if (!localStorage.getItem('userTheme')) localStorage.setItem('userTheme', theme);
  }, { key: API_KEY, theme });
}

/** WCAG 相对亮度与对比度，用于发现"浅字浅底/深字深底"这类回归。 */
async function contrastOfTitle(page: Page) {
  return page.evaluate(() => {
    const lum = (rgb: string) => {
      const parts = (rgb.match(/\d+/g) || []).slice(0, 3).map(Number);
      const [r, g, b] = parts.map(v => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const heading = [...document.querySelectorAll('h1,h2')].find(
      h => typeof h.className === 'string' && h.className.includes('text-ink'));
    const bgEl = document.querySelector('.min-h-full') || document.querySelector('.h-screen') || document.body;
    const fg = heading ? getComputedStyle(heading).color : '';
    const bg = getComputedStyle(bgEl).backgroundColor;
    const l1 = lum(fg), l2 = lum(bg);
    return {
      fg, bg,
      contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
      htmlClass: document.documentElement.className,
    };
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} 主题下主要页面标题对比度达标`, async ({ page }) => {
    await signInWithTheme(page, theme);
    const results: { path: string; contrast: number; fg: string; bg: string }[] = [];
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const info = await contrastOfTitle(page);
      expect(info.htmlClass, `${path} 的 html.dark`).toBe(theme === 'dark' ? 'dark' : '');
      results.push({ path, contrast: info.contrast, fg: info.fg, bg: info.bg });
      expect(info.contrast, `${path} 标题对比度 (${info.fg} on ${info.bg})`).toBeGreaterThanOrEqual(4.5);
    }
    expect(results).toHaveLength(PAGES.length);
  });
}

test('主题切换按钮生效且刷新后保持', async ({ page }) => {
  await signInWithTheme(page, 'light');
  await page.goto('/ui/dashboard');
  await expect(page.locator('html')).not.toHaveClass(/dark/);

  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  const stored = await page.evaluate(() => localStorage.getItem('userTheme'));
  expect(stored).toBe('dark');

  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  const darkInfo = await contrastOfTitle(page);
  expect(darkInfo.fg).toBe('rgb(241, 245, 249)');
  expect(darkInfo.contrast).toBeGreaterThanOrEqual(4.5);
});

/** 把暗色巡检中发现的 /vite.svg 404 固化为同源资源护栏，避免模板残留再次引入死请求。 */
test('暗色模式主要页面无同源 4xx 与页面异常', async ({ page }) => {
  await signInWithTheme(page, 'dark');
  const origin = new URL(BASE_URL).origin;
  const badResponses: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('response', r => {
    if (r.status() >= 400 && new URL(r.url()).origin === origin) {
      badResponses.push(`${r.status()} ${r.request().method()} ${r.url()}`);
    }
  });
  page.on('console', m => {
    const url = m.location().url || BASE_URL;
    if (m.type() === 'error' && new URL(url, BASE_URL).origin === origin) {
      consoleErrors.push(`${url}: ${m.text()}`);
    }
  });
  page.on('pageerror', e => pageErrors.push(e.message));

  for (const path of ['/ui/dashboard', '/ui/logs', '/ui/storage', '/ui/ops-config']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveClass(/dark/);
  }
  expect(badResponses, '同源 4xx/5xx 响应').toEqual([]);
  expect(consoleErrors, '同源 console error').toEqual([]);
  expect(pageErrors, '未捕获页面异常').toEqual([]);
});

/** 侧栏是固定深色 inverse surface，不能出现随 html.dark 翻转的浅色边框/文字。 */
for (const theme of ['light', 'dark'] as const) {
  test(`${theme} 主题下侧栏视角控件与全局令牌符合反色语义`, async ({ page }) => {
    await signInWithTheme(page, theme);
    await page.goto('/ui/dashboard');
    await page.waitForLoadState('networkidle');
    const info = await page.evaluate(() => {
      const cs = (e: Element | null | undefined) => e ? getComputedStyle(e) : null;
      const sel = document.querySelector('aside [data-slot="select-trigger"]');
      const label = document.querySelector('aside label[for="tenant-switcher"]');
      const wrap = label?.parentElement;
      const shimmer = document.createElement('div');
      shimmer.className = 'skeleton-shimmer';
      document.body.appendChild(shimmer);
      const shimmerBg = getComputedStyle(shimmer).backgroundImage;
      shimmer.remove();
      const s = cs(sel);
      return {
        htmlClass: document.documentElement.className,
        sidebarBg: cs(document.querySelector('aside'))?.backgroundColor,
        select: s && {
          bg: s.backgroundColor, color: s.color, border: s.borderColor,
          radius: s.borderRadius, ariaLabel: sel?.getAttribute('aria-label'),
          ariaExpanded: sel?.getAttribute('aria-expanded'),
        },
        labelColor: cs(label)?.color,
        wrapperBorder: cs(wrap)?.borderBottomColor,
        thumb: getComputedStyle(document.documentElement, '::-webkit-scrollbar-thumb').backgroundColor,
        shimmerBg,
        labelled: !!label && !!document.getElementById('tenant-switcher'),
      };
    });

    expect(info.htmlClass).toBe(theme === 'dark' ? 'dark' : '');
    expect(info.sidebarBg).toBe('rgb(17, 24, 39)');
    expect(info.labelled).toBe(true);
    await expect(page.getByLabel('视角（View As）')).toHaveCount(1);
    expect(info.select).toEqual({
      bg: 'rgb(31, 41, 55)', color: 'rgb(229, 231, 235)',
      border: 'rgb(55, 65, 81)', radius: '10px',
      ariaLabel: '视角（View As）', ariaExpanded: 'false',
    });
    expect(info.labelColor).toBe('rgb(156, 163, 175)');
    expect(info.wrapperBorder).toBe('rgba(55, 65, 81, 0.6)');
    expect(contrast(info.labelColor!, info.sidebarBg!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(info.select!.color, info.select!.bg)).toBeGreaterThanOrEqual(4.5);
    expect(info.thumb).toBe(theme === 'dark' ? 'rgb(71, 85, 105)' : 'rgb(203, 213, 225)');
    expect(info.shimmerBg).toContain(theme === 'dark' ? 'rgb(51, 65, 85)' : 'rgb(226, 232, 240)');
    expect(info.shimmerBg).toContain(theme === 'dark' ? 'rgb(71, 85, 105)' : 'rgb(203, 213, 225)');
  });
}
