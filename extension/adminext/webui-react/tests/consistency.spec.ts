/**
 * 一致性护栏 —— 第十九至二十三批反复出现的问题模式的系统化回归网。
 *
 * 覆盖：
 * - URL 即状态的竞态（同周期多次 patch 互相覆盖）
 * - 筛选回显与表单控件不一致（异步回调捕获旧 state）
 * - 视觉溢出 / 弹层裁切（默认窄视口会掩盖）
 * - Ingress 非安全上下文的 request id 格式
 * - 跨信号下钻的绝对时间窗是否在目标页生效
 *
 * 与 verify.spec.ts 的用例互补：这里断言的是「跨页面、跨主题的通用不变量」，
 * 而不是某个组件的具体样式基线。
 */

import { expect, test, type Page } from '@playwright/test';

const API_KEY = process.env.VERIFY_API_KEY || 'local-verify-key';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function signIn(page: Page) {
  await page.addInitScript(key => {
    localStorage.setItem('otel_admin_remember_key', 'true');
    localStorage.setItem('otel_admin_api_key', key);
  }, API_KEY);
}

/** 同一次交互里会连续写 URL，必须都留下来，不能被后一次覆盖。 */
test('URL 状态：切时间范围与搜索写回后 range 和筛选键同时存在', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const searches: string[] = [];
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      searches.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/traces?service=svc-a&lookback=15m');
  const control = page.locator('[data-slot="time-range-control"]');
  await expect(control).toContainText('近 15 分钟');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);

  await control.click();
  await page.getByRole('button', { name: '近 24 小时' }).click();
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(1);
  const url = new URL(page.url());
  expect(url.searchParams.get('range')).toBe('24h');
  expect(url.searchParams.get('service')).toBe('svc-a');
  expect(url.searchParams.get('lookback')).toBe('15m'); // 下钻来源标记也不能被覆盖
  expect(url.searchParams.get('limit')).toBe('20');
});

/** chip 回显与表单控件必须一致；曾因异步接口回调晚于深链初始化而互相矛盾。 */
test('筛选回显：Traces 的 service/operation chip 与下拉框值一致', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.goto('/ui/traces?service=svc-a&operation=GET%2Fx');
  await expect(page.locator('[data-filter-key="service"]')).toContainText('svc-a');
  await expect(page.locator('[data-filter-key="operation"]')).toContainText('GET/x');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect(page.locator('[data-facet-key="operation"] [data-slot="trace-facet-selected"]')).toContainText('GET/x');
});

test('筛选回显：Logs 的 service chip 与下拉框值一致', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/logs**', route =>
    new URL(route.request().url()).pathname.includes('/logs/stats')
      ? route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.goto('/ui/logs?service=svc-a&query=boom');
  await expect(page.locator('[data-filter-key="service"]')).toContainText('svc-a');
  // Logs 的 Service 与 Traces 一样由 facet 承载，chip 与已选摘要必须一致
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
});

/** RED 图表点下钻的 ±5min 绝对窗口必须在 Traces 真正生效，不能退回默认 1h。 */
test('跨信号下钻：RED 携带的 start/end 决定 Traces 查询窗口', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      searches.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  const end = Date.now();
  const start = end - 10 * 60 * 1000;
  await page.goto(`/ui/traces?service=svc-a&start=${start}&end=${end}&referer=${encodeURIComponent('/metrics?tab=query')}`);
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const query = new URLSearchParams(searches.at(-1));
  expect(Number(query.get('start'))).toBe(start);
  expect(Number(query.get('end'))).toBe(end);
  expect(Number(query.get('end')) - Number(query.get('start'))).toBe(10 * 60 * 1000);
  await expect(page.locator('[data-slot="time-range-control"]')).not.toContainText('近 1 小时');
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', '/ui/metrics?tab=query');
});

/** 亮暗双主题 × 关键页面：无水平溢出、无页面异常、request id 格式稳定。 */
for (const theme of ['light', 'dark'] as const) {
  test(`${theme} 主题：关键页面无水平溢出且 request id 均为 UUID v4`, async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(t => {
      if (!localStorage.getItem('userTheme')) localStorage.setItem('userTheme', t);
    }, theme);
    const errors: string[] = [];
    const ids: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('request', r => {
      const id = r.headers()['x-request-id'];
      if (id) ids.push(id);
    });

    for (const path of ['/ui/dashboard', '/ui/traces', '/ui/logs', '/ui/metrics', '/ui/apps']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        actions: [...document.querySelectorAll('[data-slot="actions"]')].some(
          el => el.scrollWidth > el.clientWidth),
      }));
      expect(overflow.doc, `${path} 页面水平溢出`).toBe(false);
      expect(overflow.actions, `${path} 操作区溢出`).toBe(false);
    }
    expect(errors, '控制台/页面异常').toEqual([]);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every(id => UUID_V4.test(id)), `非 UUID v4 的 request id: ${ids.filter(id => !UUID_V4.test(id)).join(',')}`).toBe(true);
  });
}
