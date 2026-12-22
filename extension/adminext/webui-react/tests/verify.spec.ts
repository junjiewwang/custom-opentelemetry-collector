import { expect, test, type Page } from '@playwright/test';
import { BASELINE, collectBaseline, collectVisualBaseline, VISUAL_BASELINES } from './baseline';

/** 本地验证栈的占位 key，与 scripts/verify/config.yaml 一致；可由环境变量覆盖。 */
const API_KEY = process.env.VERIFY_API_KEY || 'local-verify-key';

async function signIn(page: Page) {
  await page.addInitScript((key) => {
    localStorage.setItem('otel_admin_remember_key', 'true');
    localStorage.setItem('otel_admin_api_key', key);
  }, API_KEY);
}

for (const { path, title } of [
  { path: '/ui/storage', title: '存储管理' },
  { path: '/ui/ops-config', title: 'Ops Config' },
]) {
  test(`视觉基线：${path} 与改动前计算样式一致`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    await expect(page.locator('h1').filter({ hasText: title })).toBeVisible();
    const actual = await collectBaseline(page, title);
    for (const key of Object.keys(BASELINE) as (keyof typeof BASELINE)[]) {
      expect(actual[key], `${path} 的 ${key}`).toBe(BASELINE[key]);
    }
  });
}

test('ErrorBanner 在 daily 接口失败时可见且样式符合语义令牌', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await page.goto('/ui/storage');

  const banner = page.locator('[role="alert"]').filter({ hasText: '按天用量加载失败' });
  await expect(banner).toBeVisible();
  const style = await banner.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, border: s.borderColor, radius: s.borderRadius, color: s.color, pad: s.padding };
  });
  expect(style.bg).toBe('rgb(254, 242, 242)');   // bg-danger-50
  expect(style.border).toBe('rgb(254, 226, 226)'); // border-danger-100
  expect(style.radius).toBe('10px');               // rounded-ui
  expect(style.color).toBe('rgb(185, 28, 28)');    // text-danger-700（浅色达 AA）
  expect(style.pad).toBe('12px 16px');

  await banner.getByRole('button', { name: '关闭' }).click();
  await expect(banner).toHaveCount(0);
});

test('Ops Config 保存一个键不会清掉其它键的未保存输入', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/ops/configs', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        revision: 7,
        configs: { 'ops.alpha': 'a-saved', 'ops.beta': 'b-saved' },
        schema: [
          { key: 'ops.alpha', description: 'alpha', value_type: 'string' },
          { key: 'ops.beta', description: 'beta', value_type: 'string' },
        ],
      }),
    }));
  await page.route('**/api/v2/ops/configs/ops.alpha', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));

  await page.goto('/ui/ops-config');
  const alpha = page.getByRole('textbox', { name: 'Value for ops.alpha' });
  const beta = page.getByRole('textbox', { name: 'Value for ops.beta' });
  await expect(beta).toHaveValue('b-saved');

  await alpha.fill('a-draft');
  await beta.fill('b-draft');
  await page.getByRole('button', { name: 'Save' }).first().click();

  await expect(beta).toHaveValue('b-draft', { timeout: 10_000 });
});

test('Storage 刷新会重新请求按天用量', async ({ page }) => {
  await signIn(page);
  let dailyCalls = 0;
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', async route => {
    dailyCalls += 1;
    await route.continue();
  });
  await page.goto('/ui/storage');
  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible();
  const before = dailyCalls;
  expect(before).toBeGreaterThan(0);

  await page.getByRole('button', { name: '刷新' }).click();
  await expect.poll(() => dailyCalls, { timeout: 10_000 }).toBeGreaterThan(before);
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 非 PageShell 页面只有部分基线项稳定存在，逐项断言 VISUAL_BASELINES 中登记的项。 */
for (const [path, baseline] of Object.entries(VISUAL_BASELINES)) {
  test(`视觉基线：${path} 与改动前计算样式一致`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const actual = await collectVisualBaseline(page);
    expect(actual.htmlClass, `${path} 应为浅色基线`).toBe('');
    for (const [key, expected] of Object.entries(baseline)) {
      expect(actual[key], `${path} 的 ${key}`).toBe(expected);
    }
  });
}

test('已认证会话遇到 401 会登出并回到登录表单', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/dashboard/overview**', route =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Unauthorized"}' }));
  await page.goto('/ui/dashboard');

  // App.tsx 是条件渲染而非路由跳转，地址不变，只是 MainLayout 被 LoginPage 替换。
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  await expect(page.locator('input[placeholder="Enter your API Key"]')).toBeVisible();
  expect(page.url()).toContain('/ui/dashboard');
  await expect(page.locator('aside')).toHaveCount(0);
  const storage = await page.evaluate(() => ({
    api: localStorage.getItem('otel_admin_api_key'),
    remember: localStorage.getItem('otel_admin_remember_key'),
  }));
  expect(storage.api).toBeNull();
  expect(storage.remember).toBe('true');
});

test('Traces 深链 service/lookback 生效且不被清空', async ({ page }) => {
  await signIn(page);
  const searchResponse = page.waitForResponse(r => /\/api\/v2\/observability\/traces\?/.test(r.url()));
  await page.goto('/ui/traces?service=my-svc&lookback=15m');
  const response = await searchResponse;
  const query = new URL(response.url()).searchParams;

  expect(query.get('service')).toBe('my-svc');
  expect(query.get('limit')).toBe('20');
  expect(query.has('lookback')).toBe(false); // 页面把 lookback 转成 start/end
  const start = Number(query.get('start'));
  const end = Number(query.get('end'));
  expect(Number.isFinite(start) && Number.isFinite(end)).toBe(true);
  expect(end - start).toBe(15 * 60 * 1000);
  expect(page.url()).toContain('/ui/traces?service=my-svc&lookback=15m');
});

test('错误契约：body.error 映射为提示文案，code/request_id 不直接展示', async ({ page }) => {
  await signIn(page);
  let requestId = '';
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => {
    requestId = route.request().headers()['x-request-id'] || '';
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      headers: { 'X-Request-Id': 'req-contract-123' },
      body: JSON.stringify({ error: 'E_BOOM', code: 'InternalError', request_id: 'req-contract-123' }),
    });
  });
  await page.goto('/ui/storage');

  const banner = page.locator('[role="alert"]').filter({ hasText: '按天用量加载失败' });
  await expect(banner).toContainText('按天用量加载失败：E_BOOM');
  expect(requestId).toMatch(UUID_RE); // 前端生成的 X-Request-Id 请求头
  const text = await banner.innerText();
  expect(text).not.toContain('InternalError');
  expect(text).not.toContain('req-contract-123');
});

/** 页面级操作控件统一落在 PageHeader 的 actions 插槽。 */
const ACTION_PAGES = [
  '/ui/apps', '/ui/ops-config', '/ui/storage', '/ui/tenants', '/ui/traces',
  '/ui/instances', '/ui/services', '/ui/instrumentation', '/ui/metrics',
  '/ui/dashboard',
];

test('主要页面的 PageHeader 操作区存在且无横向溢出', async ({ page }) => {
  await signIn(page);
  for (const path of ACTION_PAGES) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const slot = page.locator('[data-slot="actions"]');
    await expect(slot, `${path} 的操作区插槽`).toHaveCount(1);
    const size = await slot.evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }));
    expect(size.scroll, `${path} 操作区横向溢出`).toBeLessThanOrEqual(size.client);
  }
});

test('工作台三页的刷新控件与 Metrics 时间范围收进操作区', async ({ page }) => {
  await signIn(page);
  for (const path of ['/ui/instances', '/ui/services', '/ui/instrumentation']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-slot="actions"] button[title="Refresh"]'), `${path} 刷新控件`).toHaveCount(1);
    // 旧的空 flex-1 占位应已由 PageHeader 的 actions 容器承担。
    const row = page.locator('[data-slot="actions"]').locator('..');
    await expect(row.locator('div.flex-1:empty'), `${path} 旧占位`).toHaveCount(0);
  }
  await page.goto('/ui/instrumentation');
  await expect(page.getByRole('button', { name: 'New Rule' })).toHaveCSS('white-space', 'nowrap');

  await page.goto('/ui/metrics');
  await page.waitForLoadState('networkidle');
  const slot = page.locator('[data-slot="actions"]');
  await expect(slot.locator('[data-slot="page-time-controls"]')).toHaveCount(1);
  await expect(slot.locator('select[aria-label="自动刷新间隔"]')).toHaveCount(1);
});

/** Dashboard 概览区与页头统一控件同源：切范围重取三条链路并写回 URL。 */
test('统一右上角时间控件：Dashboard 切范围重取概览且写回 range', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const svcQueries: string[] = [];
  const traceQueries: string[] = [];
  const statQueries: string[] = [];
  await page.route('**/api/v2/observability/traces/services**', route => {
    svcQueries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
  });
  await page.route('**/api/v2/observability/traces?**', route => {
    traceQueries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
  });
  await page.route('**/api/v2/observability/logs/stats**', route => {
    statQueries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
  });

  await page.goto('/ui/dashboard');
  const group = page.locator('[data-slot="page-time-controls"]');
  await expect(group).toBeVisible();
  const control = group.locator('[data-slot="time-range-control"]');
  await expect(control).toContainText('近 24 小时');
  await expect.poll(() => traceQueries.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const windowOf = (q: string) => {
    const p = new URLSearchParams(q);
    return Number(p.get('end')) - Number(p.get('start'));
  };
  expect(windowOf(traceQueries.at(-1)!)).toBe(24 * 3600 * 1000);
  expect(windowOf(statQueries.at(-1)!)).toBe(24 * 3600 * 1000);
  expect(windowOf(svcQueries.at(-1)!)).toBe(24 * 3600 * 1000);

  const before = traceQueries.length;
  await control.click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect(page).toHaveURL(/range=15m/);
  await expect.poll(() => traceQueries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(windowOf(traceQueries.at(-1)!)).toBe(15 * 60 * 1000);
  expect(windowOf(statQueries.at(-1)!)).toBe(15 * 60 * 1000);
  expect(windowOf(svcQueries.at(-1)!)).toBe(15 * 60 * 1000);
  await expect(page.locator('[data-slot="overview-pills"]')).toContainText('近 15 分钟 信号');

  await page.reload();
  await expect(control).toContainText('近 15 分钟');
  await expect(page.locator('[data-slot="observability-overview"]')).toBeVisible();
});

test('X-Request-Id 由前端生成并被服务端原样回显', async ({ page }) => {
  await signIn(page);
  let requestId = '';
  page.on('request', r => {
    if (r.url().includes('/api/v2/dashboard/overview')) requestId = r.headers()['x-request-id'] || '';
  });
  const responsePromise = page.waitForResponse(r => r.url().includes('/api/v2/dashboard/overview'));
  await page.goto('/ui/dashboard');
  const response = await responsePromise;

  expect(requestId).toMatch(UUID_RE);
  expect(response.headers()['x-request-id']).toBe(requestId);
});

/** 视角下拉改为自定义深色弹层后，配色、键盘与扮演行为都应保持可控。 */
test('视角下拉使用自定义深色弹层并保持扮演行为', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/tenants**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ tenants: [
      { id: 'admin', name: 'admin' },
      { id: 't-alpha', name: 'Alpha 业务' },
      { id: 't-beta', name: 'Beta 业务' },
    ], total: 3 }),
  }));
  const authTenants: string[] = [];
  page.on('request', r => {
    if (r.url().includes('/api/v2/auth/me')) authTenants.push(r.headers()['x-tenant-id'] || '');
  });
  await page.goto('/ui/dashboard');
  await page.waitForLoadState('networkidle');

  await expect(page.locator('aside select')).toHaveCount(0);
  const trigger = page.locator('[data-slot="select-trigger"]');
  await expect(trigger).toHaveAttribute('aria-label', '视角（View As）');
  await trigger.click();

  const panel = page.locator('[data-slot="select-panel"]');
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, border: s.borderColor, radius: s.borderRadius };
  })).toEqual({ bg: 'rgb(31, 41, 55)', border: 'rgb(55, 65, 81)', radius: '10px' });
  const selected = panel.locator('[data-slot="select-option"][data-selected="true"]');
  await expect(selected).toHaveCount(1);
  expect(await selected.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(55, 65, 81, 0.6)');
  expect(await selected.locator('i.fa-check').evaluate(el => getComputedStyle(el).color)).toBe('rgb(96, 165, 250)');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(panel.locator('[data-slot="select-option"][data-highlighted="true"]')).toContainText('Alpha 业务');
  await page.keyboard.press('Enter');
  await expect(trigger).toContainText('Alpha 业务');
  await expect.poll(() => authTenants.includes('t-alpha'), { timeout: 10_000 }).toBe(true);
  await expect(page.locator('aside').getByText(/扮演中/)).toBeVisible();

  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await trigger.click();
  await page.getByRole('heading', { name: 'Dashboard Overview' }).click();
  await expect(panel).toHaveCount(0);
});

/** P2/P3 推广后，目标页的徽标/按钮/对话框应统一走共享组件与主题令牌。 */
for (const theme of ['light', 'dark'] as const) {
  test(`${theme} 主题下 Tenants 的 Badge/Button/Card 符合语义令牌`, async ({ page }) => {
    await page.addInitScript(({ key, theme }) => {
      localStorage.setItem('otel_admin_remember_key', 'true');
      localStorage.setItem('otel_admin_api_key', key);
      if (!localStorage.getItem('userTheme')) localStorage.setItem('userTheme', theme);
    }, { key: API_KEY, theme });
    await page.route('**/api/v2/tenants**', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ tenants: [
        { id: 't-alpha', name: 'Alpha', status: 'active', created_at: '2026-01-01T00:00:00Z', capabilities: { dynamic_instrumentation: true } },
        { id: 't-beta', name: 'Beta', status: 'suspended', created_at: '2026-01-01T00:00:00Z' },
      ], total: 2 }),
    }));
    await page.goto('/ui/tenants');
    await page.waitForLoadState('networkidle');

    const btn = page.getByRole('button', { name: '+ New Tenant' });
    expect(await btn.evaluate(el => {
      const s = getComputedStyle(el);
      return { radius: s.borderRadius, height: s.height, bg: s.backgroundColor };
    })).toEqual({ radius: '10px', height: '40px', bg: 'rgb(37, 99, 235)' });

    const badge = page.locator('span.rounded-full').filter({ hasText: /^active$/ }).first();
    expect(await badge.evaluate(el => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color };
    })).toEqual(theme === 'dark'
      ? { bg: 'rgba(20, 83, 45, 0.4)', color: 'rgb(134, 239, 172)' }
      : { bg: 'rgb(240, 253, 244)', color: 'rgb(21, 128, 61)' });

    await btn.click();
    expect(await page.locator('[role="dialog"]').evaluate(el => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, border: s.borderColor, radius: s.borderRadius };
    })).toEqual(theme === 'dark'
      ? { bg: 'rgb(30, 41, 59)', border: 'rgb(51, 65, 85)', radius: '10px' }
      : { bg: 'rgb(255, 255, 255)', border: 'rgb(226, 232, 240)', radius: '10px' });
  });
}

test('骨架屏令牌 CSS 仍存在且 skeleton-circle 死规则已移除', async ({ page }) => {
  await signIn(page);
  await page.goto('/ui/dashboard');
  await page.waitForLoadState('networkidle');
  const href = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')]
    .map(l => (l as HTMLLinkElement).href)
    .find(h => h.includes('/ui/assets/')));
  expect(href).toBeTruthy();
  const css = await (await page.request.get(href!)).text();
  expect(css).toContain('.skeleton-shimmer');
  expect(css).toContain('rgb(var(--ui-line))');
  expect(css).not.toContain('.skeleton-circle');
});

/** 状态色改为语义 tone 映射后，轨道与统计色点必须仍保持原有颜色。 */
test('Ops Config 状态色由语义 tone 映射', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/ops/configs', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      revision: 7,
      configs: { 'ops.alpha': 'a-saved' },
      schema: [
        { key: 'ops.alpha', description: 'alpha', value_type: 'string' },
        { key: 'ops.beta', description: 'beta', value_type: 'string' },
      ],
    }),
  }));
  await page.goto('/ui/ops-config');
  await page.waitForLoadState('networkidle');

  const rails = page.locator('span[aria-hidden="true"].absolute.left-0.top-0');
  await expect(rails).toHaveCount(2);
  expect(await rails.nth(0).evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(37, 99, 235)');
  expect(await rails.nth(1).evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(203, 213, 225)');

  const dots = page.locator('div.grid.gap-3 span.h-2.w-2.rounded-full');
  await expect(dots).toHaveCount(4);
  expect(await dots.evaluateAll(els => els.map(e => getComputedStyle(e).backgroundColor))).toEqual([
    'rgb(34, 197, 94)', 'rgb(37, 99, 235)', 'rgb(245, 158, 11)', 'rgb(203, 213, 225)',
  ]);

  await page.getByRole('textbox', { name: 'Value for ops.beta' }).fill('b-draft');
  expect(await rails.nth(1).evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(245, 158, 11)');
});

/** allSettled 的失败必须显式交给 catch，503 则仍作为「扩展未启用」处理。 */
test('Storage 可选接口失败可见且 503 仍进入不可用态', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/admin/health**', route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-health"}' }));
  await page.goto('/ui/storage');

  const banner = page.locator('[role="alert"]').filter({ hasText: 'boom-health' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: '关闭' }).click();
  await expect(banner).toHaveCount(0);

  await page.unroute('**/api/v2/observability/admin/health**');
  await page.route('**/api/v2/observability/admin/status**', route =>
    route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }));
  await page.reload();
  await expect(page.getByText('存储管理不可用')).toBeVisible();
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

/** 手写分段控件替换为共享 Tabs 后，样式、图标、受控切换与深链都要保持。 */
test('Metrics 的 segmented Tabs 保持样式与受控行为', async ({ page }) => {
  await signIn(page);
  await page.goto('/ui/metrics');
  await page.waitForLoadState('networkidle');

  const list = page.locator('[role="tablist"][aria-label="Metrics views"]');
  await expect(list).toBeVisible();
  expect(await list.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, radius: s.borderRadius, margin: s.marginBottom };
  })).toEqual({ bg: 'rgb(248, 250, 252)', radius: '8px', margin: '12px' });
  // 矮视口收紧纵向 chrome；常规高度仍是 16px 的默认口径。
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics');
  await expect(list).toBeVisible();
  expect(await list.evaluate(el => getComputedStyle(el).marginBottom)).toBe('16px');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/ui/metrics');
  await expect(list).toBeVisible();

  const tabs = list.getByRole('tab');
  await expect(tabs).toHaveCount(3);
  expect(await tabs.nth(0).evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, radius: s.borderRadius, icon: el.querySelector('i')?.className };
  })).toEqual({ bg: 'rgb(255, 255, 255)', color: 'rgb(29, 78, 216)', radius: '6px', icon: 'fas fa-th-large mr-2' });
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');

  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false');

  await page.goto('/ui/metrics?tab=browser');
  await expect(page.locator('[role="tablist"][aria-label="Metrics views"] [aria-selected="true"]')).toContainText('Metrics Browser');
});

/** underline 是 Tabs 的默认形态，Tenants 模态框应保持改动前计算样式。 */
test('Tenants 的 underline Tabs 保持样式与受控行为', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/tenants**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ tenants: [
      { id: 't-alpha', name: 'Alpha', status: 'active', created_at: '2026-01-01T00:00:00Z' },
    ], total: 1 }),
  }));
  await page.goto('/ui/tenants');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Edit' }).click();

  const list = page.locator('[role="tablist"][aria-label="Tenant settings sections"]');
  await expect(list).toBeVisible();
  expect(await list.evaluate(el => getComputedStyle(el).borderBottomColor)).toBe('rgb(226, 232, 240)');
  const tabs = list.getByRole('tab');
  await expect(tabs).toHaveCount(3);
  expect(await tabs.nth(0).evaluate(el => {
    const s = getComputedStyle(el);
    return { color: s.color, border: s.borderBottomColor };
  })).toEqual({ color: 'rgb(29, 78, 216)', border: 'rgb(37, 99, 235)' });

  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false');
});

/** 表格操作区只承载结果集统计，导出能力按需求撤回，不出现在页头或操作区。 */
test('Apps 表格操作区不含导出能力', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      apps: [{ id: 'app-1', name: 'Alpha', token: 'tok-abcdefghijklmnop', created_at: '2026-01-01T00:00:00Z' }],
      total: 1,
    }),
  }));
  await page.goto('/ui/apps');
  await page.waitForLoadState('networkidle');

  const panel = page.locator('[data-slot="table-action-panel"]');
  await expect(panel).toHaveCount(1);
  await expect(panel.locator('[data-slot="table-actions"]')).toContainText('1 applications');
  await expect(page.locator('[data-slot="actions"]').getByText('导出 CSV')).toHaveCount(0);
  await expect(page.getByText('导出 CSV')).toHaveCount(0);
  await expect(panel.locator('[data-slot="table-filters"]')).toHaveCount(0);
});

/** 边界只有 loading/empty 两态，空态带动作，error 仍由数据层 toast/横幅处理。 */
test('PageStateBoundary 两态边界与空态动作', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/apps**', async route => {
    await new Promise(resolve => setTimeout(resolve, 800));
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"apps":[],"total":0}' });
  });
  await page.goto('/ui/apps');
  await expect(page.locator('[data-slot="page-state-loading"]')).toBeVisible();

  const empty = page.locator('[data-slot="page-state-empty"]');
  await expect(empty).toBeVisible({ timeout: 10_000 });
  await expect(empty).toContainText('No Applications Found');
  await expect(empty.getByRole('button', { name: /Create App/ })).toBeVisible();
  await expect(page.locator('[data-slot="page-state-error"]')).toHaveCount(0);
});

test('SearchableSelect 的 default 变体仍保持浅色面板', async ({ page }) => {
  await signIn(page);
  await page.goto('/ui/instances');
  await page.waitForLoadState('networkidle');
  const trigger = page.locator('main [data-slot="select-trigger"]').first();
  await trigger.click();
  await expect(page.locator('main [data-slot="select-panel"]').first()).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

// ============================================================================
// 第十九批：跨信号下钻契约与页面级异步边界
// ============================================================================

const DRILLDOWN_TRACE_ID = '33ba5994b83a3a7ef81dc642345e24';

/** Logs / Metrics → Traces 的 traceID 深链不再落到根路径，而是直接打开详情抽屉。 */
test('跨信号下钻：traceID 深链打开 Trace 详情并保留 referer', async ({ page }) => {
  await signIn(page);
  await page.route(`**/api/v2/observability/traces/${DRILLDOWN_TRACE_ID}`, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        traceId: DRILLDOWN_TRACE_ID,
        spans: [],
        durationNano: '1000000',
        spanCount: 0,
        serviceCount: 1,
        rootServiceName: 'java-order-service',
        rootSpanName: 'GET /order',
      }),
    }));
  await page.goto(`/ui/traces?traceID=${DRILLDOWN_TRACE_ID}&referer=${encodeURIComponent('/logs?query=foo')}`);

  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', '/ui/logs?query=foo');
  await expect(page).toHaveURL(new RegExp(`traceID=${DRILLDOWN_TRACE_ID}`));
  // 深链未加载完成前不应误报「存储不可用」
  await expect(page.getByText('Trace Storage Not Available')).toHaveCount(0);
});

/** 日志详情的 Trace ID 必须走 router Link（basename=/ui），而不是整页跳转到根路径。 */
test('跨信号下钻：日志 Trace ID 链接经 router 跳转并携带 referer', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/logs**', route => {
    if (route.request().url().includes('/logs/stats')) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ totalCount: 1, severityCounts: { ERROR: 1 } }),
      });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        logs: [{
          id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
          traceId: DRILLDOWN_TRACE_ID, severityNumber: 17, severityText: 'ERROR',
          body: 'boom log', serviceName: 'java-order-service', attributes: [],
        }],
        total: 1,
      }),
    });
  });
  await page.route(`**/api/v2/observability/traces/${DRILLDOWN_TRACE_ID}`, route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ traceId: DRILLDOWN_TRACE_ID, spans: [], durationNano: '1000000', spanCount: 0, serviceCount: 0 }),
    }));

  await page.goto('/ui/logs?service=java-order-service&query=boom');
  await expect(page.getByText('boom log')).toBeVisible({ timeout: 10_000 });
  await page.getByText('boom log').click();
  const link = page.getByRole('link', { name: DRILLDOWN_TRACE_ID });
  await expect(link).toBeVisible();
  expect(await link.getAttribute('href')).toContain('/ui/traces?traceID=');

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/ui/traces\\?traceID=${DRILLDOWN_TRACE_ID}`));
  await expect(page).toHaveURL(/referer=/);
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });
});

/** 概览指标卡的落点与上下文由 drilldown 契约统一构造，目标页可返回来源。 */
test('Dashboard 概览卡下钻带 referer 且目标页可返回', async ({ page }) => {
  await signIn(page);
  await page.goto('/ui/dashboard');
  await page.waitForLoadState('networkidle');
  const cards = page.locator('[data-slot="dashboard-stat-card"]');
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toHaveAttribute('data-metric', 'total_apps');

  await cards.first().click();
  await expect(page).toHaveURL(/\/ui\/apps\?/);
  // 统计卡是全局控制面数据，下钻不再带未被消费的 metric 假上下文
  await expect(page).not.toHaveURL(/metric=/);
  await expect(page).toHaveURL(/referer=/);
  await expect(page.locator('[data-slot="referer-back"]')).toBeVisible();
  await page.locator('[data-slot="referer-back"]').click();
  await expect(page).toHaveURL(/\/ui\/dashboard/);
});

/** useAsync 的错误归一化结果由 ErrorBanner 展示，且可重试。 */
test('Dashboard 概览失败显示 ErrorBanner 并可重试', async ({ page }) => {
  await signIn(page);
  let calls = 0;
  await page.route('**/api/v2/dashboard/overview**', route => {
    calls += 1;
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-dashboard"}' });
  });
  await page.goto('/ui/dashboard');
  const banner = page.locator('[data-slot="dashboard-error"] [role="alert"]');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('boom-dashboard');
  await expect(page.locator('[data-slot="page-state-error"]')).toHaveCount(0);

  const before = calls;
  await banner.getByRole('button', { name: '重试' }).click();
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThan(before);
});

// ============================================================================
// 第二十批：可单删筛选 Tag 与 Metrics 可用性/tab 契约
// ============================================================================

/** Tag 不是装饰：单删必须同步 URL 并真实发起一次新的查询请求。 */
test('筛选 Tag：Traces 单删条件会更新 URL 并重新查询', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/traces**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v2/observability/traces') {
      searches.push(url.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    if (url.pathname.endsWith('/services') || url.pathname.includes('/operations')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    }
    return route.continue();
  });

  await page.goto('/ui/traces?service=svc-a&operation=GET%2Fx&tags=%7B%22k%22%3A%22v%22%7D&minDuration=100ms&lookback=1h');
  const tags = page.locator('[data-slot="filter-tag"]');
  await expect(tags).toHaveCount(4);
  // 生效条件汇总在顶部查询栏，左栏每个维度自己显示已选值，不再重复一遍
  await expect(page.locator('[data-slot="trace-query-bar"] [data-slot="filter-tags"]')).toBeVisible();
  await expect(page.locator('[data-slot="trace-filter-sidebar"] [data-slot="filter-tags"]')).toHaveCount(0);
  await expect(page.locator('[data-filter-key="service"]')).toContainText('svc-a');
  await expect(page.locator('[data-filter-key="operation"]')).toContainText('GET/x');
  await expect(page.locator('[data-filter-key="tags"]')).toContainText('"k":"v"');
  await expect(page.locator('[data-filter-key="minDuration"]')).toContainText('100ms');
  // 回显与表单必须一致：深链的 service/operation 也要出现在下拉可选项里
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect(page.locator('[data-facet-key="operation"] [data-slot="trace-facet-selected"]')).toContainText('GET/x');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);

  const before = searches.length;
  await page.locator('[data-filter-key="tags"] [data-slot="filter-tag-remove"]').click();
  await expect(tags).toHaveCount(3);
  await expect(page.locator('[data-filter-key="tags"]')).toHaveCount(0);
  await expect(page).not.toHaveURL(/tags=/);
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page).toHaveURL(/lookback=1h/);
  // 真实重新查询：最后一次请求既不带被删的 tags，也确实多发生了一次
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  await expect.poll(() => searches.at(-1), { timeout: 10_000 }).not.toContain('tags=');

  await page.locator('[data-slot="filter-tags-clear"]').click();
  await expect(tags).toHaveCount(0);
  await expect(page).not.toHaveURL(/minDuration=/);
  const afterClear = searches.length;
  await page.waitForTimeout(600);
  expect(searches.length, '清空后无 service 不应再发起查询').toBe(afterClear);
});

/** Logs 侧同样验证单删 → 重新搜索 → URL 收敛的完整链路。 */
test('筛选 Tag：Logs 单删条件会重新搜索并写回 URL', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/logs**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    searches.push(url.search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto('/ui/logs?service=svc-a&query=boom&severity=ERROR&traceId=abc123');
  const tags = page.locator('[data-slot="filter-tag"]');
  await expect(tags).toHaveCount(4);
  // Service 由左栏 facet 承载，回显与 chip 必须一致
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);

  const before = searches.length;
  await page.locator('[data-filter-key="severity"] [data-slot="filter-tag-remove"]').click();
  await expect(tags).toHaveCount(3);
  await expect(page).not.toHaveURL(/severity=/);
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  await expect.poll(() => searches.at(-1), { timeout: 10_000 }).not.toContain('severity=');
  await expect(page).toHaveURL(/query=boom/);
});

/** 可用性检测失败要给出真实原因与可重试入口，而不是静默「不可用」。 */
test('Metrics 可用性失败显示原因并可重试恢复', async ({ page }) => {
  await signIn(page);
  let labelsCalls = 0;
  let fail = true;
  await page.route('**/api/v2/observability/metrics/labels**', route => {
    labelsCalls += 1;
    return fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-labels"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto('/ui/metrics');
  const panel = page.locator('[data-slot="metric-unavailable"]');
  await expect(panel).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot="metric-availability-error"]')).toContainText('boom-labels');

  const before = labelsCalls;
  await page.locator('[data-slot="metric-availability-retry"]').click();
  await expect.poll(() => labelsCalls, { timeout: 10_000 }).toBeGreaterThan(before);

  fail = false;
  await page.locator('[data-slot="metric-availability-retry"]').click();
  await expect(page.locator('[role="tablist"][aria-label="Metrics views"]')).toBeVisible({ timeout: 10_000 });
  await expect(panel).toHaveCount(0);
});

/** tab 切换写回 URL，刷新后仍保持（URL 即状态）。 */
test('Metrics tab 切换写回 URL 且刷新保持', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.goto('/ui/metrics');
  const tabs = page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]');
  await expect(tabs).toHaveCount(3);
  await tabs.nth(2).click();
  await expect(page).toHaveURL(/tab=browser/);
  await page.reload();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
});

/** 时间范围归一：单一事实源 + URL 即状态，自定义范围刷新不退化。 */
test('时间范围归一：Traces 切换写回 range 且自定义范围刷新保持', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      searches.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    if (u.pathname.endsWith('/services') || u.pathname.includes('/operations')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    }
    return route.continue();
  });
  await page.goto('/ui/traces?service=svc-a&lookback=15m');
  const control = page.locator('[data-slot="time-range-control"]');
  await expect(control).toContainText('近 15 分钟');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const first = new URLSearchParams(searches.at(-1));
  expect(Number(first.get('end')) - Number(first.get('start'))).toBe(15 * 60 * 1000);

  // 切预设：写回 range、自动重查、请求窗口随预设变化
  const before = searches.length;
  await control.click();
  await page.getByRole('button', { name: '近 24 小时' }).click();
  await expect(page).toHaveURL(/range=24h/);
  await expect(page).toHaveURL(/lookback=15m/); // 下钻来源标记不被清掉
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const next = new URLSearchParams(searches.at(-1));
  expect(Number(next.get('end')) - Number(next.get('start'))).toBe(24 * 3600 * 1000);
  await page.reload();
  await expect(control).toContainText('近 24 小时');

  // 自定义范围：refresh 后仍显示绝对范围，不退化为默认 1h
  await control.click();
  await page.getByLabel('起始时间').fill('2026-12-01T10:00');
  await page.getByLabel('结束时间').fill('2026-12-01T11:00');
  await page.getByRole('button', { name: '确定' }).click();
  await expect(page).toHaveURL(/range=custom_\d+_\d+/);
  await expect(control).toContainText('2026-12-01 10:00 → 11:00');
  // 绝对范围标签不能长到在页头按钮里换行（与旁边刷新按钮高度不齐）
  const controlBox = await control.boundingBox();
  expect(controlBox).not.toBeNull();
  expect(controlBox!.height).toBeLessThanOrEqual(40);
  // 断言 URL 编码的绝对范围与实际请求一致，避免把 Node/浏览器时区差异当成产品行为
  const encoded = new URL(page.url()).searchParams.get('range')!;
  const [, customStart, customEnd] = encoded.split('_');
  const custom = new URLSearchParams(searches.at(-1));
  expect(custom.get('start')).toBe(customStart);
  expect(custom.get('end')).toBe(customEnd);
  expect(Number(customEnd) - Number(customStart)).toBe(3600 * 1000);
  await page.reload();
  await expect(control).toContainText('2026-12-01 10:00 → 11:00');
  await expect(page).toHaveURL(/range=custom_/);
});

/** Logs 时间范围归一：与 Traces 同一控件/事实源，自定义范围刷新不退化。 */
test('时间范围归一：Logs 切换写回 range 且自定义范围刷新保持', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    searches.push(u.search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto('/ui/logs?service=svc-a&query=boom');
  const control = page.locator('[data-slot="time-range-control"]');
  await expect(control).toContainText('近 1 小时');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const first = new URLSearchParams(searches.at(-1));
  expect(Number(first.get('end')) - Number(first.get('start'))).toBe(3600 * 1000);

  const before = searches.length;
  await control.click();
  await page.getByRole('button', { name: '近 24 小时' }).click();
  await expect(page).toHaveURL(/range=24h/);
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(Number(new URLSearchParams(searches.at(-1)).get('end')) - Number(new URLSearchParams(searches.at(-1)).get('start')))
    .toBe(24 * 3600 * 1000);
  await page.reload();
  await expect(control).toContainText('近 24 小时');

  await control.click();
  await page.getByLabel('起始时间').fill('2026-12-01T10:00');
  await page.getByLabel('结束时间').fill('2026-12-01T11:00');
  await page.getByRole('button', { name: '确定' }).click();
  await expect(page).toHaveURL(/range=custom_\d+_\d+/);
  const encoded = new URL(page.url()).searchParams.get('range')!;
  const [, customStart, customEnd] = encoded.split('_');
  const custom = new URLSearchParams(searches.at(-1));
  expect(custom.get('start')).toBe(customStart);
  expect(custom.get('end')).toBe(customEnd);
  await page.reload();
  await expect(control).toContainText('2026-12-01 10:00 → 11:00');
});

/** 搜索写回 URL 只改筛选键，不能把下钻带来的 referer 清掉。 */
test('Logs 搜索后仍保留 referer 返回上下文', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/logs**', route =>
    new URL(route.request().url()).pathname.includes('/logs/stats')
      ? route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto(`/ui/logs?service=svc-a&query=boom&referer=${encodeURIComponent('/dashboard')}`);
  await page.locator('[data-slot="filter-tag"]').first().waitFor();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/referer=/);
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', '/ui/dashboard');
  await expect(page).toHaveURL(/range=1h/);
});

/** 页面头部 operation 槽：三页右上角同一组件、同一顺序，且切范围写回 URL。 */
test('统一右上角时间控件：三页同形态且 Metrics 切范围写回 range', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  for (const path of ['/ui/traces', '/ui/logs', '/ui/metrics']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const group = page.locator('[data-slot="page-time-controls"]');
    await expect(group, `${path} 统一时间控件`).toBeVisible();
    await expect(group.locator('[data-slot="time-range-control"]'), `${path} 时间选择器`).toHaveCount(1);
    await expect(group.locator('select[aria-label="自动刷新间隔"]'), `${path} 自动刷新`).toHaveCount(1);
    await expect(group.getByRole('button', { name: 'Refresh' }), `${path} 刷新`).toHaveCount(1);
    // 顺序固定：时间选择器 → 自动刷新 → 刷新按钮
    const order = await group.evaluate(el => [...el.children].map(c => {
      if (c.querySelector('[data-slot="time-range-control"]')) return 'time';
      if (c.getAttribute('data-slot') === 'page-time-nav') return 'nav';
      if (c.querySelector('select[aria-label="自动刷新间隔"]')) return 'auto';
      if (c.getAttribute('title') === 'Refresh' || c.querySelector('[title="Refresh"]')) return 'refresh';
      return 'other';
    }));
    // 允许 leading 辅助项（App 选择 + Logs 的结果计数）在前，末尾顺序必须固定：
    // 时间选择器 → 平移/缩放组 → 自动刷新 → 刷新按钮
    expect(order.length, `${path} 控件数量`).toBeLessThanOrEqual(6);
    expect(order.slice(-4), `${path} 控件顺序`).toEqual(['time', 'nav', 'auto', 'refresh']);
    await expect(group.locator('[data-slot="page-time-nav"]'), `${path} 平移缩放组`).toBeVisible();
    await expect(group.locator('[data-slot="time-range-control"]')).toBeVisible();
    const box = await group.boundingBox();
    expect(box!.x).toBeGreaterThan(200); // 位于右上操作区，不在表单网格里
    expect(await group.evaluate(el => !!el.closest('[data-slot="actions"]')), `${path} 时间控件在页头操作区`)
      .toBe(true);
  }

  await page.goto('/ui/metrics');
  const control = page.locator('[data-slot="time-range-control"]');
  await control.click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect(page).toHaveURL(/range=15m/);
  await page.reload();
  await expect(control).toContainText('近 15 分钟');

  await control.click();
  const popover = page.locator('[data-slot="time-range-control"] ~ div.absolute');
  await expect(popover).toBeVisible();
  const box = await popover.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  await page.getByLabel('起始时间').fill('2026-12-01T10:00');
  await page.getByLabel('结束时间').fill('2026-12-01T11:00');
  await page.getByRole('button', { name: '确定' }).click();
  await expect(page).toHaveURL(/range=custom_\d+_\d+/);
  await page.reload();
  await expect(control).toContainText('2026-12-01 10:00 → 11:00');
  await expect(page.locator('[role="tablist"][aria-label="Metrics views"]')).toBeVisible();
});

/** 链路检索结果集工具栏：采样上限提示、列设置与 URL 持久化。 */
test('Traces 结果集工具栏：采样提示与列设置写回 URL', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [{
          traceId: 'abcdef1234567890abcdef1234567890', durationNano: '1000000', spanCount: 3,
          serviceCount: 1, rootServiceName: 'svc-a', rootSpanName: '/v1/traces',
          spans: [{ traceId: 'abcdef1234567890abcdef1234567890', spanId: 's1', name: '/v1/traces',
            kind: 'SPAN_KIND_SERVER', startTimeUnixNano: String(Date.now() * 1_000_000),
            endTimeUnixNano: String(Date.now() * 1_000_000 + 1_000_000), serviceName: 'svc-a' }],
        }], total: 1 }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/traces?service=svc-a&lookback=1h');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot="trace-sample-hint"]')).toContainText('最多返回 20 条');
  const meta = page.locator('[data-slot="trace-row-meta"]').first();
  await expect(meta).toContainText('3 Spans');

  await page.getByRole('button', { name: '列设置' }).click();
  const panel = page.locator('[data-slot="column-setting-panel"]');
  await expect(panel).toBeVisible();
  // 弹层完整落在视口内（结果工具栏靠页面下方，向上展开才不会裁切）
  const panelBox = await panel.boundingBox();
  const viewport = page.viewportSize()!;
  expect(panelBox).not.toBeNull();
  expect(panelBox!.y).toBeGreaterThanOrEqual(0);
  expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(viewport.height);
  await expect(panel.locator('[data-column-key="traceId"] input')).toBeDisabled();
  await panel.locator('[data-column-key="spanCount"] input').uncheck();
  await expect(meta).not.toContainText('3 Spans');
  await expect(page).toHaveURL(/columns=/);
  await page.reload();
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot="trace-row-meta"]').first()).not.toContainText('3 Spans');

  await page.locator('select').last().selectOption('longest');
  await expect(page).toHaveURL(/sort=longest/);
  await page.reload();
  await expect(page.locator('select').last()).toHaveValue('longest');
});

/** 配置管理：域 Tabs 由 schema 生成，深链可分享且非法值回落。 */
test('Ops Config 域 Tabs：按 schema 门控、只渲染激活域并写回 URL', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/ops/configs', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      revision: 7,
      configs: { 'ops.alpha': 'a', 'tunnel.endpoint': 't' },
      schema: [
        { key: 'ops.alpha', description: 'alpha', value_type: 'string' },
        { key: 'ops.beta', description: 'beta', value_type: 'string' },
        { key: 'tunnel.endpoint', description: 'endpoint', value_type: 'string' },
      ],
    }),
  }));
  await page.route('**/api/v2/ops/configs/ops.alpha', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));

  await page.goto('/ui/ops-config');
  await page.waitForLoadState('networkidle');
  const tabs = page.locator('[role="tablist"][aria-label="Ops config domains"] [role="tab"]');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(0)).toContainText('ops');
  await expect(tabs.nth(1)).toContainText('tunnel');
  await expect(page.getByRole('textbox', { name: 'Value for ops.alpha' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Value for tunnel.endpoint' })).toHaveCount(0);

  await tabs.nth(1).click();
  await expect(page).toHaveURL(/tab=tunnel/);
  await expect(page.getByRole('textbox', { name: 'Value for tunnel.endpoint' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Value for ops.alpha' })).toHaveCount(0);
  await page.reload();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

  await page.goto('/ui/ops-config?tab=not-a-domain');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
});

/** TraceQL 语句查询：发送 q、写回 URL、刷新还原、语法错误可见。 */
test('Traces TraceQL 语句查询：q 参数与错误反馈', async ({ page }) => {
  await signIn(page);
  const queries: string[] = [];
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      queries.push(u.searchParams.get('q') ?? '');
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  const statement = '{ resource.service.name = "customcol" && status = error }';
  await page.goto('/ui/traces');
  const input = page.getByRole('combobox', { name: 'TraceQL 语句' });
  await expect(page.locator('[data-slot="trace-query-bar"]')).toBeVisible();
  await input.fill(statement);
  await page.locator('[data-slot="traceql-run"]').click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(queries.at(-1)).toBe(statement);
  await expect(page).toHaveURL(/q=/);
  // 语句模式没有 service 时也要有空态，而不是空白页或「存储不可用」
  await expect(page.getByText('No Traces Found')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Trace Storage Not Available')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'TraceQL 语句' })).toHaveValue(statement);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(1);

  // 语法错误由后端 400 + 统一错误信封反馈到页面
  await page.unroute('**/api/v2/observability/traces**');
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 400, contentType: 'application/json',
        body: '{"code":"InvalidParameter","error":"invalid TraceQL query: parse error"}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.locator('[data-slot="traceql-run"]').click();
  await expect(page.getByText(/invalid TraceQL query/)).toBeVisible({ timeout: 10_000 });
});

const TRACE_FIXTURE = {
  traceId: 'abcdef1234567890abcdef1234567890', durationNano: '1000000', spanCount: 2,
  serviceCount: 1, rootServiceName: 'svc-a', rootSpanName: '/v1/traces',
  spans: [
    { traceId: 'abcdef1234567890abcdef1234567890', spanId: 's1', name: '/v1/traces',
      kind: 'SPAN_KIND_SERVER', startTimeUnixNano: String(Date.now() * 1_000_000),
      endTimeUnixNano: String(Date.now() * 1_000_000 + 600_000), serviceName: 'svc-a' },
    { traceId: 'abcdef1234567890abcdef1234567890', spanId: 's2', parentSpanId: 's1',
      name: 'receiver/agent_gateway/TraceDataReceived', kind: 'SPAN_KIND_INTERNAL',
      startTimeUnixNano: String(Date.now() * 1_000_000 + 200_000),
      endTimeUnixNano: String(Date.now() * 1_000_000 + 1_000_000), serviceName: 'svc-a' },
  ],
};

function mockTraces(page: Page, requests: string[], serviceNames: string[] = []) {
  return page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      requests.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [TRACE_FIXTURE], total: 1 }) });
    }
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: serviceNames.map(name => ({ name })) }) });
    }
    if (/^\/api\/v2\/observability\/traces\/[^/]+$/.test(u.pathname)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TRACE_FIXTURE) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
}

/** 筛选栏：扁平维度、键入搜索、点击即写条件并重查，不出现重复维度入口。 */
test('Traces 左侧筛选栏：维度去重、搜索与点击即查', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  await mockTraces(page, requests);
  await page.route('**/api/v2/observability/traces/tags/**/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["GET","POST"]}' }));

  await page.goto('/ui/traces?service=svc-a&lookback=1h');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });

  const sidebar = page.locator('[data-slot="trace-filter-sidebar"]');
  const box = await sidebar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeLessThan(400); // 固定在左侧，不是顶部大表单
  expect(box!.width).toBeLessThanOrEqual(320);
  // 只有「筛选条件 / 高级条件」两组；不再为 Service/Operation 另设快捷筛选与属性维度入口
  const groups = page.locator('[data-slot="filter-group"]');
  await expect(groups).toHaveCount(2);
  await expect(sidebar.getByText('快捷筛选')).toHaveCount(0);
  await expect(sidebar.getByText('属性维度')).toHaveCount(0);
  await expect(page.locator('[data-slot="trace-quick-filter"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="trace-attribute-filters"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="trace-facet"]')).toHaveCount(4);

  // 高级条件默认折叠，展开后才出现输入
  await expect(groups.nth(1).locator('[data-slot="filter-group-body"]')).toBeHidden();
  await groups.nth(1).getByRole('button').first().click();
  await expect(groups.nth(1).locator('[data-slot="filter-group-body"]')).toBeVisible();

  // 每个维度自带键入即过滤的搜索框
  const methodFacet = page.locator('[data-facet-key="http.method"]');
  await expect(methodFacet.locator('[data-slot="trace-facet-option"]')).toHaveCount(2);
  await methodFacet.locator('[data-slot="trace-facet-search"]').fill('PO');
  await expect(methodFacet.locator('[data-slot="trace-facet-option"]')).toHaveCount(1);
  await expect(methodFacet.locator('[data-slot="trace-facet-option"]').first()).toContainText('POST');

  // 点击候选值即写入语句并触发一次真实重查
  const before = requests.length;
  await methodFacet.locator('[data-slot="trace-facet-option"]').first().click();
  await expect(page.getByRole('combobox', { name: 'TraceQL 语句' })).toHaveValue('{ http.method = "POST" }');
  await expect(methodFacet.locator('[data-slot="trace-facet-selected"]')).toContainText('POST');
  await expect(page).toHaveURL(/q=/);
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(requests.at(-1)).get('q')).toBe('{ http.method = "POST" }');
});

/** 语句智能提示：候选值来自真实 tag-values 端点，且字段 → tag key 映射正确。 */
test('Traces 语句提示：字段映射取到真实候选值并可键入搜索', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  const tagRequests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/observability/traces/tags/**/values**', route => {
    const u = new URL(route.request().url());
    tagRequests.push(u.pathname);
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: u.pathname.includes('/http.method/') ? '{"data":["GET","POST","DELETE"]}' : '{"data":["customcol"]}' });
  });

  await page.goto('/ui/traces');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  const input = page.getByRole('combobox', { name: 'TraceQL 语句' });

  // resource.service.name 是 TraceQL 字段名，真实 tag key 是 service.name
  await input.fill('{ resource.service.name = ');
  const suggestions = page.locator('[data-slot="traceql-suggestions"]');
  await expect(suggestions).toBeVisible();
  await expect(page.locator('[data-slot="traceql-suggestion"][data-suggest-kind="value"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="traceql-suggestion"]').first()).toContainText('customcol');
  await expect(page.locator('[data-slot="traceql-suggestion-meta"]')).toContainText('当前时间范围的真实数据');
  expect(tagRequests).toContain('/api/v2/observability/traces/tags/service.name/values');

  // 下拉的搜索框键入即过滤候选值
  await input.fill('{ http.method = ');
  await expect(page.locator('[data-slot="traceql-suggestion"][data-suggest-kind="value"]')).toHaveCount(3);
  const search = page.locator('[data-slot="traceql-suggestion-search"]');
  await search.fill('PO');
  await expect(page.locator('[data-slot="traceql-suggestion"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="traceql-suggestion"]').first()).toContainText('POST');
  expect(tagRequests).toContain('/api/v2/observability/traces/tags/http.method/values');

  // 回车接受候选项后闭合语句，且不再展示下拉
  await search.press('Enter');
  await expect(input).toHaveValue('{ http.method = "POST" }');
  await expect(suggestions).toHaveCount(0);

  // 内在字段没有 tag，走内置枚举而不是空下拉
  await input.fill('{ status = ');
  await expect(page.locator('[data-slot="traceql-suggestion"][data-suggest-kind="value"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="traceql-suggestion-meta"]')).toContainText('内置枚举');
});

/** 详情抽屉：鸟瞰图、布局偏好切换与刷新读回。 */
test('Traces 详情抽屉：鸟瞰图与布局偏好持久化', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  await mockTraces(page, requests);
  const tid = TRACE_FIXTURE.traceId;
  await page.goto(`/ui/traces?traceID=${tid}`);
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });

  const minimap = page.locator('[data-slot="trace-minimap"]');
  await expect(minimap).toBeVisible();
  await expect(page.locator('[data-slot="trace-minimap-bar"]')).toHaveCount(2);
  await page.locator('[data-slot="trace-layout-switch"] [data-layout="bottom"]').click();
  await expect(page.locator('[data-slot="trace-bottom-pane"]')).toBeVisible();
  await expect(minimap).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-slot="trace-bottom-pane"]')).toBeVisible();
  await page.locator('[data-slot="trace-layout-switch"] [data-layout="side"]').click();
  await expect(page.locator('[data-slot="trace-bottom-pane"]')).toHaveCount(0);
});

/** 三段式布局：顶部 App + 常驻 TraceQL 长条 → 左筛选栏 + 右 Span/Trace 列表，且首屏有默认查询。 */
test('Traces 三段式布局：App 选择、语句长条、默认查询与 Span 列表', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-1","name":"collector-self","token":"t","created_at":"2026-01-01T00:00:00Z"},{"id":"app-2","name":"test102"}],"total":2}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-1":1024}}]}' }));

  await page.goto('/ui/traces');
  // 页头操作区：App 选择与时间控件同处顶端；查询栏是一长条常驻语句输入
  const bar = page.locator('[data-slot="trace-query-bar"]');
  await expect(bar).toBeVisible();
  const appSelect = page.locator('[data-slot="actions"] [data-slot="app-filter-select"]');
  await expect(appSelect).toBeVisible();
  await expect(appSelect.locator('option')).toHaveCount(2); // 单选 Applications，无「全部应用」
  const headerBox = (await appSelect.boundingBox())!;
  const barBox = (await bar.boundingBox())!;
  expect(headerBox.y).toBeLessThan(barBox.y);
  await expect(page.locator('[data-slot="page-time-controls"] [data-slot="app-filter-select"]')).toHaveCount(1);
  const statementInput = page.getByRole('combobox', { name: 'TraceQL 语句' });
  await expect(statementInput).toBeVisible();
  expect((await statementInput.boundingBox())!.width).toBeGreaterThan(600);
  await expect(page.locator('[data-slot="traceql-toggle"]')).toHaveCount(0);

  // 首屏自动带默认条件查一次，不等用户点查询
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(new URLSearchParams(requests.at(-1)).get('service')).toBeTruthy();
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible();

  // 左筛选栏 + 右侧结果区；结果区可切到 Span 平铺列表
  expect((await page.locator('[data-slot="trace-filter-sidebar"]').boundingBox())!.x).toBeLessThan(400);
  await page.locator('[data-slot="trace-result-view"] [data-view="spans"]').click();
  await expect(page.locator('[data-slot="span-result-row"]').first()).toBeVisible();
  await expect(page).toHaveURL(/view=spans/);
  await page.locator('[data-slot="span-result-row"]').first().click();
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });

  // 真正切到另一个 App：写入 URL、清理旧 service 并用新 App 的默认条件重查
  await page.getByRole('button', { name: 'Close trace detail' }).click();
  const before = requests.length;
  await appSelect.selectOption('app-2');
  await expect(page).toHaveURL(/app_id=app-2/);
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(requests.at(-1)).get('app_id')).toBe('app-2');
});

/** Span 列表只列命中生效条件的 span；详情与 JSON 仍是完整 trace。 */
test('Traces Span 列表按生效条件过滤，详情保留完整 trace', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const traceId = TRACE_FIXTURE.traceId;
  let matched = true;
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        traces: [TRACE_FIXTURE], total: 1,
        ...(matched ? { matchedSpanIds: { [traceId]: ['s1'] } } : {}),
      }) });
    }
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"data":[{"name":"svc-a"}]}' });
    }
    if (/^\/api\/v2\/observability\/traces\/[^/]+$/.test(u.pathname)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TRACE_FIXTURE) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/traces?service=svc-a&view=spans');
  const rows = page.locator('[data-slot="span-result-row"]');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('/v1/traces');
  await expect(rows.first()).not.toContainText('receiver/agent_gateway');
  await expect(page.getByText('命中 1 spans · 来自 1 traces · 点击行打开完整 Trace')).toBeVisible();

  // 点命中行打开的仍是完整 trace（fixture 2 个 span 都在 minimap 里）
  await rows.first().click();
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot="trace-minimap-bar"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Close trace detail' }).click();

  // 旧后端/无命中集合的响应仍沿用完整平铺口径，且不会残留上一次的过滤结果
  matched = false;
  await page.locator('[data-slot="time-range-control"]').click();
  await page.getByRole('button', { name: '近 24 小时' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByText('2 spans · 点击行打开所属 Trace')).toBeVisible();
});

/** 应用候选收敛前不发全局查询，首查与后续重查口径一致。 */
test('Traces 首查即带 app_id，应用加载不产生全局/应用口径翻转', async ({ page }) => {
  await signIn(page);
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-1","name":"collector-self"},{"id":"app-2","name":"test102"}],"total":2}',
  }));
  await page.goto('/ui/traces?service=svc-a');
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(page).toHaveURL(/app_id=app-1/);
  expect(requests.every(q => new URLSearchParams(q).get('app_id') === 'app-1')).toBe(true);

  const before = requests.length;
  await page.locator('[data-slot="traceql-run"]').click();
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(requests.at(-1)).get('app_id')).toBe('app-1');
});

/** 语句智能提示/校验、左栏滚动、facet 已选、App 来源与位置。 */
test('Traces 语句提示与左栏筛选形态', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-1","name":"collector-self"},{"id":"app-2","name":"test102"}],"total":2}',
  }));
  await page.route('**/api/v2/observability/traces/tags/**/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["customcol","svc-b"]}' }));

  await page.goto('/ui/traces');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  // 不展示示例行；App 选项来自 Applications，且与其他页面一样在页头操作区
  await expect(page.getByText('示例', { exact: true })).toHaveCount(0);
  const appSelect = page.locator('[data-slot="actions"] [data-slot="app-filter-select"]');
  await expect(appSelect).toBeVisible();
  await expect(appSelect.locator('option')).toHaveCount(2);
  await expect(page.locator('[data-slot="trace-query-bar"] [data-slot="app-filter-select"]')).toHaveCount(0);

  // 智能提示下拉：聚焦后给出字段候选
  const input = page.getByRole('combobox', { name: 'TraceQL 语句' });
  await input.fill('{ ');
  const suggestions = page.locator('[data-slot="traceql-suggestions"]');
  await expect(suggestions).toBeVisible();
  await expect(page.locator('[data-slot="traceql-suggestion"][data-suggest-kind="field"]').first()).toBeVisible();
  await page.locator('[data-slot="traceql-suggestion"]').first().click();
  expect(await input.inputValue()).toContain('resource.service.name');
  // 语法校验：非法语句立即给出错误，合法语句给出有效
  await input.fill('{ unknown.field = }');
  await expect(page.locator('[data-slot="traceql-validation"][data-valid="false"]')).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await input.fill('{ status = error }');
  await expect(page.locator('[data-slot="traceql-validation"][data-valid="true"]')).toBeVisible();

  // 左栏可垂直滚动、无 Find Traces、facet 明确显示已选值
  const sidebar = page.locator('[data-slot="trace-filter-sidebar"]');
  const scroll = await sidebar.evaluate(el => ({
    overflowY: getComputedStyle(el).overflowY,
    maxHeight: getComputedStyle(el).maxHeight,
    scrollable: el.scrollHeight > el.clientHeight,
  }));
  expect(scroll.overflowY).toBe('auto');
  expect(scroll.maxHeight).not.toBe('none');
  await expect(page.getByRole('button', { name: /Find Traces/ })).toHaveCount(0);
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"][data-selected="true"]')).toHaveCount(1);
});

/** 全站共享应用筛选：单选默认第一个、选择写 localStorage、跨页面复用同一条件。 */
test('应用筛选共享：默认第一个、localStorage 持久化与跨页面复用', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  const logRequests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ apps: [
      { id: 'app-1', name: 'alpha' }, { id: 'app-2', name: 'beta' }, { id: 'app-3', name: 'gamma' },
    ], total: 3 }),
  }));
  // disk-usage/daily 的 byApp 是真实有观测索引的应用集合
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/logs') {
      logRequests.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
  });

  await page.goto('/ui/traces');
  // 清掉可能存在的偏好再重载，验证「默认选第一个」而不是沿用旧值
  await page.evaluate(() => localStorage.removeItem('otel_admin_selected_app_id'));
  await page.goto('/ui/traces');
  const select = page.locator('[data-slot="app-filter-select"]');
  await expect(select.locator('option')).toHaveCount(3);
  await expect(select.locator('option[value=""]')).toHaveCount(0); // 单选 Applications，无「全部应用」
  await expect(select).toHaveValue('app-2'); // 默认第一个有观测数据的应用
  await expect(page).toHaveURL(/app_id=app-2/);
  expect(await page.evaluate(() => localStorage.getItem('otel_admin_selected_app_id'))).toBe('app-2');

  // 选择后写 localStorage + URL，并真实重查
  const before = requests.length;
  await select.selectOption('app-3');
  await expect(page).toHaveURL(/app_id=app-3/);
  expect(await page.evaluate(() => localStorage.getItem('otel_admin_selected_app_id'))).toBe('app-3');
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(requests.at(-1)).get('app_id')).toBe('app-3');

  // 跨页复用：Logs 页同值，且日志查询与统计真的带上 app_id
  await page.goto('/ui/logs?service=svc-a');
  await expect(page.locator('[data-slot="app-filter-select"]')).toHaveValue('app-3');
  await expect.poll(() => logRequests.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(new URLSearchParams(logRequests.at(-1)).get('app_id')).toBe('app-3');

  // Dashboard 也复用同一份筛选
  await page.goto('/ui/dashboard');
  await expect(page.locator('[data-slot="app-filter-select"]')).toHaveValue('app-3');

  // 深链 URL 优先于 localStorage，并把该值固化成新的共享偏好
  await page.goto('/ui/traces?app_id=app-1');
  await expect(page.locator('[data-slot="app-filter-select"]')).toHaveValue('app-1');
  expect(await page.evaluate(() => localStorage.getItem('otel_admin_selected_app_id'))).toBe('app-1');
});

/** 筛选栏候选值链路按 Applications 过滤；切换 App 后候选值真的随 app_id 变化。 */
test('Traces 筛选栏查询闭环：候选值按 App 过滤并随选择刷新', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const candidates: { path: string; app_id: string | null }[] = [];
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ apps: [{ id: 'app-2', name: 'beta' }, { id: 'app-3', name: 'gamma' }], total: 2 }),
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    const app = u.searchParams.get('app_id');
    if (u.pathname === '/api/v2/observability/traces') {
      queries.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [TRACE_FIXTURE], total: 1 }) });
    }
    candidates.push({ path: u.pathname, app_id: app });
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: [{ name: 'svc-' + (app ?? 'global') }] }) });
    }
    if (u.pathname.includes('/operations')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: [{ name: 'op-' + (app ?? 'global') }] }) });
    }
    if (u.pathname.includes('/tags/')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ data: ['val-' + (app ?? 'global')] }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/traces');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  // 首屏所有候选值请求都带共享 app_id，且左栏呈现该 App 的候选
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]')).toContainText(['svc-app-2']);
  await expect(page.locator('[data-facet-key="operation"] [data-slot="trace-facet-option"]')).toContainText(['op-app-2']);
  await expect(page.locator('[data-facet-key="http.method"] [data-slot="trace-facet-option"]')).toContainText(['val-app-2']);
  await expect.poll(() => candidates.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
  expect(candidates.filter(c => !c.app_id), '候选值请求必须全部带 app_id').toEqual([]);

  // 切换 App：候选值请求重新发起、带新 app_id，左栏候选随之变化
  const before = candidates.length;
  await page.locator('[data-slot="app-filter-select"]').selectOption('app-3');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]')).toContainText(['svc-app-3']);
  await expect(page.locator('[data-facet-key="http.method"] [data-slot="trace-facet-option"]')).toContainText(['val-app-3']);
  await expect.poll(() => candidates.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const after = candidates.slice(before);
  expect(after.length).toBeGreaterThan(0);
  expect(after.every(c => c.app_id === 'app-3')).toBe(true);
  expect(new URLSearchParams(queries.at(-1)).get('app_id')).toBe('app-3');
});

/** 未完成语句不发请求；语句提示下拉展开时生效条件 tag 仍可点击删除。 */
test('Traces 筛选栏查询闭环：未完成语句与下拉遮挡', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.goto('/ui/traces?service=svc-a');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });

  const input = page.getByRole('combobox', { name: 'TraceQL 语句' });
  await input.fill('{ http.method = ');
  await expect(page.locator('[data-slot="traceql-suggestions"]')).toBeVisible();

  // 未完成语句：Run、切换 facet 等自动重查都不产生主查询请求
  const before = requests.length;
  await page.locator('[data-slot="traceql-run"]').click();
  await page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]').first().click();
  await page.waitForTimeout(600);
  expect(requests.length, '语句未写完不应发出查询').toBe(before);
  await expect(page.getByText('TraceQL 语句尚未写完，请补全后再查询')).toBeVisible();

  // 下拉仍展开时，生效条件 tag 的删除按钮不能被提示层拦截
  await input.press('Escape');
  await page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]').first().click();
  await input.fill('{ ');
  await expect(page.locator('[data-slot="traceql-suggestion-search"]')).toBeVisible();
  await page.locator('[data-filter-key="service"] [data-slot="filter-tag-remove"]').click();
  await expect(page.locator('[data-filter-key="service"]')).toHaveCount(0);
});

/** 切换 Applications：本页筛选条件作废、空态按真实原因区分。 */
test('应用切换清理筛选条件且空态不误报存储不可用', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const queries: { app: string | null; service: string | null }[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ apps: [{ id: 'app-2', name: 'beta' }, { id: 'app-3', name: 'gamma' }], total: 2 }),
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    const app = u.searchParams.get('app_id');
    if (u.pathname === '/api/v2/observability/traces') {
      queries.push({ app, service: u.searchParams.get('service') });
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: app === 'app-2' ? JSON.stringify({ traces: [TRACE_FIXTURE], total: 1 }) : '{"traces":[],"total":0}' });
    }
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: app === 'app-2' ? '{"data":[{"name":"svc-a"}]}' : '{"data":[]}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/traces');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect(page.locator('[data-filter-key="service"]')).toBeVisible();

  // 切到无数据的 App：旧的 service 条件与 URL 一起清掉
  await page.locator('[data-slot="app-filter-select"]').selectOption('app-3');
  await expect(page).toHaveURL(/app_id=app-3/);
  await expect(page).not.toHaveURL(/service=/);
  await expect(page.locator('[data-filter-key="service"]')).toHaveCount(0);
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('全部');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]')).toHaveCount(0);
  expect(queries.at(-1)).toEqual({ app: 'app-2', service: 'svc-a' }); // 不再用旧 service 发新 App 查询
  // 空态要说「当前应用暂无数据」，不能误报「请配置 observability_storage」
  await expect(page.getByText('当前应用暂无 Trace 数据')).toBeVisible();
  await expect(page.getByText('Trace Storage Not Available')).toHaveCount(0);

  // 切回有数据的 App：候选回来后自动重新带默认条件查一次
  const before = queries.length;
  await page.locator('[data-slot="app-filter-select"]').selectOption('app-2');
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(queries.at(-1)).toEqual({ app: 'app-2', service: 'svc-a' });
});

/** 候选接口真的失败时，才显示「存储不可用」提示。 */
test('候选服务接口失败才显示 Trace Storage Not Available', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"},{"id":"app-3","name":"gamma"}],"total":2}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }));
  await page.goto('/ui/traces?app_id=app-3');
  await expect(page.getByText('Trace Storage Not Available')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('当前应用暂无 Trace 数据')).toHaveCount(0);
});

/** Logs 三段式布局：首屏默认查询、左栏维度与结果区可视化。 */
test('Logs 三段式布局：默认查询、筛选栏与结果可视化', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const searches: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' }));
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"totalCount":120,"severityCounts":{"error":3,"info":100,"warn":17}}' });
    }
    searches.push(u.search);
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: [{
        id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
        severityNumber: 9, severityText: 'INFO', body: 'hello log',
        serviceName: 'svc-a', attributes: [],
      }], total: 1 }) });
  });

  await page.goto('/ui/logs');
  // 首屏自动带默认条件查一次，不再等用户点「搜索」
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(new URLSearchParams(searches[0]!).get('app_id')).toBe('app-2');
  await expect(page.locator('[data-slot="log-query-bar"]')).toBeVisible();
  await expect(page.locator('[data-slot="log-query-input"]')).toBeVisible();
  await expect(page.locator('[data-slot="log-filter-sidebar"]')).toBeVisible();
  await expect(page.locator('[data-slot="filter-group"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="log-result-toolbar"]')).toBeVisible();
  await expect(page.locator('[data-slot="log-result-row"]')).toHaveCount(1);
  // Severity 分布并入左栏 facet 的候选项，不再另设右侧分布卡
  await expect(page.locator('[data-slot="log-severity-count"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="log-severity-count"][data-severity="ERROR"]')).toContainText('3');
  await expect(page.locator('[data-slot="log-severity-distribution"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="log-density"]')).toBeVisible();

  // 左栏 Service facet 点击即写即查，Severity 多选写回 URL
  const before = searches.length;
  await page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]').first().click();
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(searches.at(-1)).get('service')).toBe('svc-a');

  await page.locator('[data-slot="log-severity-option"]', { hasText: 'ERROR' }).click();
  await expect(page).toHaveURL(/severity=ERROR/);
  await expect(page.locator('[data-slot="log-severity-selected"]')).toContainText('ERROR');
  await page.locator('[data-slot="log-severity-search"]').fill('WA');
  await expect(page.locator('[data-slot="log-severity-option"]')).toHaveCount(1);
});

/** Logs 切换 Applications：清理失效条件、重查新 App、空态不误报存储不可用。 */
test('Logs 应用切换清理筛选且空态区分原因', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"},{"id":"app-3","name":"gamma"}],"total":2}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: new URL(route.request().url()).searchParams.get('app_id') === 'app-2'
        ? '{"data":[{"name":"svc-a"}]}' : '{"data":[]}' }));
  const statRequests: string[] = [];
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      statRequests.push(u.search);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    searches.push(u.search);
    const hasData = u.searchParams.get('app_id') === 'app-2';
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: hasData ? '{"logs":[],"total":0}' : '{"logs":[],"total":0}' });
  });

  await page.goto('/ui/logs?service=svc-a&query=boom');
  await expect(page.locator('[data-filter-key="service"]')).toBeVisible();
  const before = searches.length;
  await page.locator('[data-slot="app-filter-select"]').selectOption('app-3');
  await expect(page).toHaveURL(/app_id=app-3/);
  await expect(page).not.toHaveURL(/service=/);
  await expect(page).not.toHaveURL(/query=/);
  await expect(page.locator('[data-filter-key="service"]')).toHaveCount(0);
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('全部');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(searches.at(-1)).get('app_id')).toBe('app-3');
  expect(new URLSearchParams(searches.at(-1)).get('service')).toBeNull();
  // 统计接口也必须按 App 过滤，否则会显示别的 App 的 Severity 分布
  expect(new URLSearchParams(statRequests.at(-1)!).get('app_id')).toBe('app-3');
  // 空态文案依赖候选服务列表落位，先等 facet 候选清空再断言
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]')).toHaveCount(0);
  await expect(page.getByText('当前应用暂无日志数据')).toBeVisible();
  await expect(page.getByText('日志存储不可用')).toHaveCount(0);
});

/** Span 结果表格：多列、列设置持久化（URL + localStorage）与行点击详情。 */
test('Span 结果表格：列设置持久化与行点击详情', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.goto('/ui/traces');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  await page.locator('[data-slot="trace-result-view"] [data-view="spans"]').click();

  // 表格形态：12 列表头、行内单元格按列渲染
  const table = page.locator('[data-slot="span-result-table"]');
  await expect(table).toBeVisible();
  await expect(page.locator('[data-slot="span-result-head"] [data-column-key]')).toHaveCount(12);
  await expect(page.locator('[data-slot="span-result-row"]')).toHaveCount(2);
  await expect(page.locator('[data-slot="span-result-row"]').first().locator('[data-column-key]')).toHaveCount(12);

  // 列设置：必选列不可取消，取消 service 后同时写 URL 与 localStorage
  const setting = page.locator('[data-slot="panel-actions"] [data-slot="column-setting"]');
  await expect(setting).toHaveCount(1);
  await setting.getByRole('button', { name: '列设置' }).click();
  const panel = page.locator('[data-slot="column-setting-panel"]');
  await expect(panel.locator('[data-column-key="name"] input')).toBeDisabled();
  await panel.locator('[data-column-key="service"] input').uncheck();
  await expect(page.locator('[data-slot="span-result-head"] [data-column-key]')).toHaveCount(11);
  await expect(page.locator('[data-slot="span-result-head"] [data-column-key="service"]')).toHaveCount(0);
  await expect(page).toHaveURL(/spanColumns=/);
  expect(new URL(page.url()).searchParams.get('spanColumns')).not.toContain('service');
  expect(await page.evaluate(() => localStorage.getItem('otel_admin_span_columns'))).not.toContain('service');

  // 刷新后列集合不丢失
  await page.reload();
  await expect(page.locator('[data-slot="span-result-head"] [data-column-key]')).toHaveCount(11);
  await expect(page.locator('[data-slot="span-result-row"]')).toHaveCount(2);
  // 表格行仍可打开所属 Trace 详情
  await page.locator('[data-slot="span-result-row"]').first().click();
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });
});

/** Metrics Query：指标名只有 FROM 一个入口，结果区整宽、视图切换不留旧左栏。 */
test('Metrics Query 单一指标入口与整宽结果区', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const ranges: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a","metric-b"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    ranges.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/metrics?tab=query');
  // 首屏自动选第一个候选指标并查一次，不再面对空表单
  await expect.poll(() => ranges.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(new URLSearchParams(ranges[0]!).get('app_id')).toBe('app-2');
  expect(new URLSearchParams(ranges[0]!).get('metric')).toBe('metric-a');
  await expect(page.locator('[data-slot="metric-query-bar"]')).toBeVisible();
  await expect(page.locator('[data-slot="metric-filter-sidebar"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-query-result"] [data-slot="trace-facet"]')).toHaveCount(0);
  await expect(page.locator('input[aria-label="指标名称"]')).toHaveValue('metric-a');
  const width = await page.evaluate(() => {
    const r = document.querySelector('[data-slot="metric-query-result"]')?.getBoundingClientRect();
    const bar = document.querySelector('[data-slot="metric-query-bar"]')?.getBoundingClientRect();
    return { result: r?.width ?? 0, bar: bar?.width ?? 0, sw: document.documentElement.scrollWidth };
  });
  expect(width.result).toBeGreaterThanOrEqual(width.bar - 2);
  expect(width.sw).toBe(1440);
  // 空结果只由图表空态表达，不叠加红色错误条
  await expect(page.getByText('Query returned no data')).toHaveCount(0);

  // FROM 直接换指标即写即查，不再需要第二套候选列表
  const before = ranges.length;
  await page.locator('input[aria-label="指标名称"]').fill('metric-b');
  await page.locator('input[aria-label="指标名称"]').press('Enter');
  await expect.poll(() => ranges.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(ranges.at(-1)!).get('metric')).toBe('metric-b');

  // 切到 Browser 后同样不应残留旧左栏
  await page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').nth(2).click();
  await expect(page).toHaveURL(/tab=browser/);
  await expect(page.locator('[data-slot="metric-filter-sidebar"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-query-result"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metrics-browser"]')).toBeVisible();
});

/** Metrics 切换 Applications：清理失效条件并按新 App 重查。 */
test('Metrics 应用切换清理筛选并重查', async ({ page }) => {
  await signIn(page);
  const ranges: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"},{"id":"app-3","name":"gamma"}],"total":2}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    ranges.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/metrics?service=svc-a');
  await expect.poll(() => ranges.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const before = ranges.length;
  await page.locator('[data-slot="app-filter-select"]').selectOption('app-3');
  await expect(page).toHaveURL(/app_id=app-3/);
  await expect(page).not.toHaveURL(/service=/);
  await expect.poll(() => ranges.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(ranges.at(-1)!).get('app_id')).toBe('app-3');
});

/** Logs Severity 筛选：查询值小写化、URL 契约保持大写、计数按结果口径。 */
test('Logs Severity 筛选应用过滤且大小写映射正确', async ({ page }) => {
  await signIn(page);
  const searches: string[] = [];
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"totalCount":1412,"severityCounts":{"error":5,"info":1350,"warn":57}}' });
    }
    searches.push(u.search);
    const sev = u.searchParams.get('severity');
    const total = sev === 'warn' ? 57 : sev === 'error' ? 5 : sev === 'warn,error' ? 62 : 1412;
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: total > 0 ? [{
        id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
        severityNumber: 13, severityText: sev?.split(',')[0] ?? 'info',
        body: 'severity log', serviceName: 'svc-a', attributes: [],
      }] : [], total }) });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' }));

  await page.goto('/ui/logs');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  // 选中 WARN：发给后端必须是小写，URL 与 chip 保持大写
  const before = searches.length;
  await page.locator('[data-slot="log-severity-option"]', { hasText: 'WARN' }).click();
  await expect(page).toHaveURL(/severity=WARN/);
  await expect(page.locator('[data-slot="log-severity-selected"]')).toContainText('WARN');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(searches.at(-1)).get('severity')).toBe('warn');
  // 页头总数按当前筛选结果口径，不再显示全窗口 1412
  await expect(page.locator('[data-slot="page-time-controls"]')).toContainText('共 57 条日志');
  await expect(page.locator('[data-slot="log-result-toolbar"]')).toContainText('Found 57 logs');
  // 左侧维度分布仍保留其它候选计数，方便直接切换
  await expect(page.locator('[data-slot="log-severity-count"][data-severity="ERROR"]')).toContainText('5');

  // 多选 ERROR：两个值都小写化
  await page.locator('[data-slot="log-severity-option"]', { hasText: 'ERROR' }).click();
  await expect(page).toHaveURL(/severity=WARN%2CERROR|severity=WARN,ERROR/);
  await expect.poll(() => new URLSearchParams(searches.at(-1)).get('severity'), { timeout: 10_000 }).toBe('warn,error');
});

/** Grafana 风格可配置面板网格：增删/编辑/变量/布局持久化与请求参数。 */
test('Metrics Dashboard 面板网格：编辑、变量与视图持久化', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a","metric-b"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/metrics');
  // 默认视图就是面板网格，3 个默认面板并行按 App 查询
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="metric-panel-grid"]')).toHaveAttribute('data-columns', '2');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
  expect(queries.every(q => new URLSearchParams(q).get('app_id') === 'app-2')).toBe(true);
  expect(queries.some(q => new URLSearchParams(q).get('metric') === 'go_goroutines')).toBe(true);

  // 添加面板 → 默认不预选指标，给出明确引导而不是空曲线
  await page.locator('[data-slot="metric-add-panel"]').click();
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(4);
  expect((await page.evaluate(() => localStorage.getItem('otel_admin_metric_panels')))!).toContain('Panel 4');
  await expect(page.locator('[data-slot="metric-panel-needs-metric"]')).toBeVisible();

  // 编辑器里逐字输入只改草稿，不发任何查询；选中/应用后才查一次
  const editor = page.locator('[data-slot="metric-panel-editor"]');
  await expect(editor).toBeVisible();
  const beforeDraft = queries.length;
  await editor.getByPlaceholder('搜索指标...').pressSequentially('metric-a', { delay: 20 });
  await expect(page.locator('[data-slot="metric-panel-metric-pending"]')).toBeVisible();
  await page.waitForTimeout(400);
  expect(queries.length, '逐字输入不应查询').toBe(beforeDraft);
  await page.locator('[data-slot="metric-panel-metric-apply"]').click();
  await expect.poll(() => queries.some(q => new URLSearchParams(q).get('metric') === 'metric-a'), { timeout: 10_000 }).toBe(true);

  // 可视化配置（标题/阈值）不触发任何新的 query_range 请求
  const beforeEdit = queries.length;
  await page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-edit"]').click();
  const firstEditor = page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-editor"]');
  await firstEditor.locator('input').first().fill('My Panel');
  await firstEditor.locator('input[type="number"]').fill('110');
  await page.waitForTimeout(700);
  expect(queries.length, '改标题/阈值不应重新查询').toBe(beforeEdit);
  await expect(page.locator('[data-slot="metric-panel"]').first()).toContainText('My Panel');

  // Service 变量 → 写 URL 且面板请求带上 service
  const before = queries.length;
  await page.locator('[data-slot="metric-service-variable"]').selectOption('svc-a');
  await expect(page).toHaveURL(/service=svc-a/);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(queries.slice(before).every(q => new URLSearchParams(q).get('service') === 'svc-a')).toBe(true);

  // 1 列布局 + 删除面板 + 自动保存状态如实可见
  await page.locator('[data-slot="metric-layout"] [data-columns="1"]').click();
  await expect(page.locator('[data-slot="metric-panel-grid"]')).toHaveAttribute('data-columns', '1');
  await page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-remove"]').click();
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="metric-save-view"]')).toContainText('已自动保存');

  // 刷新后视图与布局从 localStorage 读回
  await page.reload();
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="metric-panel-grid"]')).toHaveAttribute('data-columns', '1');
});

/** Dashboard 口径标注、下钻上下文落地、统计卡全局语义与旧区块折叠。 */
test('Dashboard 口径统一：真实总量、metric 上下文与信息层次', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const serviceCalls: string[] = [];
  await page.route('**/api/v2/observability/traces/services**', route => {
    serviceCalls.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
  });
  await page.route('**/api/v2/observability/traces?**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ traces: [TRACE_FIXTURE], total: 137 }) }));
  await page.route('**/api/v2/observability/logs/stats**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"totalCount":420,"severityCounts":{"info":400,"warn":20}}' }));

  await page.goto('/ui/dashboard');
  await expect(page.locator('[data-slot="overview-pill"]').first()).toBeVisible({ timeout: 10_000 });
  // 胶囊用后端真实 total，而不是采样条数
  await expect(page.locator('[data-slot="overview-pill"][data-metric="traces"]')).toContainText('137');
  await expect(page.locator('[data-slot="overview-pill"][data-metric="logs"]')).toContainText('420');
  await expect(page.locator('[data-slot="overview-scope-hint"]')).toContainText('后端返回的当前时间窗总量');
  await expect(page.locator('[data-slot="dashboard-stats-scope"]')).toContainText('不随顶部应用筛选变化');
  // 旧区块默认折叠
  await expect(page.locator('[data-slot="dashboard-legacy-toggle"]')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Quick Actions')).toHaveCount(0);
  await page.locator('[data-slot="dashboard-legacy-toggle"]').click();
  await expect(page.locator('[data-slot="dashboard-legacy-toggle"]')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Quick Actions')).toBeVisible();

  // App 落位前不发无 app_id 的候选请求
  expect(serviceCalls.length).toBeGreaterThan(0);
  expect(serviceCalls.every(q => new URLSearchParams(q).get('app_id'))).toBe(true);

  // 胶囊下钻的 metric 上下文在目标页被消费并可单独清除
  await page.locator('[data-slot="overview-pill"][data-metric="logs"]').click();
  await expect(page).toHaveURL(/metric=log_count/);
  const ctx = page.locator('[data-slot="drilldown-context"]');
  await expect(ctx).toContainText('Logs');
  await page.locator('[data-slot="drilldown-context-clear"]').click();
  await expect(ctx).toHaveCount(0);
  await expect(page).not.toHaveURL(/metric=/);
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page).toHaveURL(/referer=/);
});

/** Grafana 式面板视图：Time series / Stat / Table 与图例配置，且切换不重查。 */
test('Metrics 面板视图：Stat/Table/Time series 与图例模式', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).search);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'metric-a', labels: { __name__: 'metric-a' },
        values: [{ timeUnixMilli: String(now - 60000), value: 12 }, { timeUnixMilli: String(now), value: 18 }] }] }) });
  });

  await page.goto('/ui/metrics');
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  // 默认视图里带一个 Grafana 式 Stat 面板
  const statPanel = page.locator('[data-slot="metric-panel"][data-view="stat"]');
  await expect(statPanel).toHaveCount(1);
  await expect(statPanel.locator('[data-slot="metric-stat-view"]')).toBeVisible();
  await expect(statPanel).toContainText('last');

  // 切到 Table：出现 min/max/avg/last 统计表，且不发新请求
  const before = queries.length;
  await page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-edit"]').click();
  const editor = page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-editor"]');
  await editor.locator('[data-slot="metric-panel-view-select"]').selectOption('table');
  const firstPanel = page.locator('[data-slot="metric-panel"]').first();
  await expect(firstPanel).toHaveAttribute('data-view', 'table');
  await expect(firstPanel.locator('[data-slot="metric-table-view"]')).toContainText('last');
  await expect(firstPanel.locator('[data-slot="metric-table-view"]')).toContainText('avg');
  expect(queries.length, '切换面板视图不应重新查询').toBe(before);

  // 图例位置/统计也是纯可视化配置
  await editor.locator('[data-slot="metric-panel-legend-placement"]').selectOption('right');
  expect(await editor.locator('[data-slot="metric-panel-legend-placement"]').inputValue()).toBe('right');
  await editor.locator('[data-slot="metric-panel-view-select"]').selectOption('timeseries');
  await expect(firstPanel).toHaveAttribute('data-view', 'timeseries');
  await expect(firstPanel.locator('canvas')).toHaveCount(1);
  expect(queries.length, '图例配置不应重新查询').toBe(before);
});

/** Grafana Metrics Drilldown 风格：指标预览网格、搜索/布局与 Select 进面板。 */
test('Metrics Browser 指标预览网格：搜索、预览曲线与 Select', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  const names = Array.from({ length: 20 }, (_, i) => i === 0 ? 'go_goroutines' : `metric_${i}`);
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: names }) }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });

  await page.goto('/ui/metrics?tab=browser');
  const browser = page.locator('[data-slot="metrics-browser"]');
  await expect(browser).toBeVisible();
  await expect(page.locator('[data-slot="metrics-browser-count"]')).toHaveText('20');
  // 默认只查可见的 12 个指标，且请求带 app_id
  await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(12);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(12);
  expect(queries.slice(0, 12).every(q => new URLSearchParams(q).get('app_id') === 'app-2')).toBe(true);
  await expect(page.locator('[data-slot="metrics-browser-card"]').first().locator('canvas')).toHaveCount(1);

  // 搜索与布局写回 URL
  await page.locator('[data-slot="metrics-browser-search"]').fill('go_');
  await expect(page).toHaveURL(/browserQ=go_/);
  await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(1);
  await page.locator('[data-slot="metrics-browser-layout"] [data-layout="rows"]').click();
  await expect(page).toHaveURL(/browserLayout=rows/);
  await expect(page.locator('[data-slot="metrics-browser-grid"]')).toHaveAttribute('data-layout', 'rows');

  // Select 进入该指标的维度下钻，而不是往 Dashboard 塞一张全序列面板
  await page.locator('[data-slot="metrics-browser-select"]').first().click();
  await expect(page.locator('[data-slot="metric-breakdown"]')).toBeVisible();
  await expect(page).toHaveURL(/breakdown=go_goroutines/);
  await expect(page.locator('[data-slot="metric-dashboard"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-breakdown-top"] canvas')).toHaveCount(1);
  await expect(page.locator('[data-slot="metric-breakdown-grid"]')).toHaveCount(1);
});

/** Grafana Explore 式编辑器：Builder/Code、Options 行与可视化类型切换。 */
test('Metrics Explore 编辑器：Code 解析、Options 与可视化类型', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 3 }, { timeUnixMilli: String(now), value: 7 }] }] }) });
  });

  await page.goto('/ui/metrics?tab=query');
  await expect(page.locator('[data-slot="metric-query-mode"]')).toBeVisible();
  await expect(page.locator('[data-slot="metric-query-mode"] [data-mode="builder"]')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(0);

  // 切到 Code：显示 Builder 的等价表达式，解析后回填 Builder 并执行查询
  await page.locator('[data-slot="metric-query-mode"] [data-mode="code"]').click();
  const expr = page.locator('[data-slot="metric-query-expr"]');
  await expect(expr).toHaveValue('metric-a');
  const before = queries.length;
  await expr.fill('avg(metric-a{job="vm-self"})');
  await page.locator('[data-slot="metric-query-code-run"]').click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const last = new URLSearchParams(queries.at(-1)!);
  expect(last.get('metric')).toBe('metric-a');
  expect(last.get('labels')).toBe('job:vm-self');
  await expect(page.locator('[data-slot="metric-query-code-error"]')).toHaveCount(0);

  // 无效表达式给明确错误且不发请求
  const beforeBad = queries.length;
  await expr.fill('sum by (job) (metric-a)');
  await page.locator('[data-slot="metric-query-code-run"]').click();
  await expect(page.locator('[data-slot="metric-query-code-error"]')).toContainText('只支持');
  expect(queries.length).toBe(beforeBad);

  // 切回 Builder 显示回填结果
  await page.locator('[data-slot="metric-query-mode"] [data-mode="builder"]').click();
  await expect(page.locator('[data-slot="metric-query-labels"]')).toHaveValue('job:vm-self');

  // Options 行：Legend / Step / Format 写回 URL
  await page.locator('[data-slot="metric-query-legend"]').selectOption('hidden');
  await page.locator('[data-slot="metric-query-step"]').selectOption('1m');
  await page.locator('[data-slot="metric-query-format"]').selectOption('table');
  await expect(page).toHaveURL(/legend=hidden/);
  await expect(page).toHaveURL(/format=table/);
  await expect(page.locator('[data-slot="metric-query-table"]')).toContainText('last');

  // 结果区可视化类型快捷切换
  await page.locator('[data-slot="metric-query-format"]').selectOption('timeseries');
  await expect(page.locator('[data-slot="metric-viz-switch"] button')).toHaveCount(6);
  await page.locator('[data-slot="metric-viz-switch"] [data-viz="bar"]').click();
  await expect(page).toHaveURL(/viz=bar/);
  await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz="bar"]')).toHaveAttribute('aria-pressed', 'true');
});

/** Grafana 式 ad hoc filter 变量：整页所有查询带 labels / labelNot，删除后消失。 */
test('Metrics 变量栏：ad hoc filters 作用于整页', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => {
    const u = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: u.pathname.includes('/job/') ? '{"data":["vm-self"]}' : '{"data":["svc-a"]}' });
  });
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  await page.goto('/ui/metrics');
  const bar = page.locator('[data-slot="metric-variable-bar"]');
  await expect(bar).toBeVisible();
  // 等首屏 3 个默认面板请求全部到齐，否则残留的无条件请求会落进后续切片
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);

  // 添加 key = value：URL 与所有面板请求都带上 labels
  const beforeEq = queries.length;
  await page.locator('[data-slot="metric-adhoc-toggle"]').click();
  await page.locator('[data-slot="metric-adhoc-key"]').selectOption('job');
  await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
  await page.locator('[data-slot="metric-adhoc-add"]').click();
  await expect(page).toHaveURL(/filters=job(%3D|=)vm-self/);
  await expect(page.locator('[data-slot="metric-adhoc-chip"]')).toHaveCount(1);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeEq);
  expect(queries.slice(beforeEq).every(q => new URLSearchParams(q).get('labels') === 'job:vm-self')).toBe(true);

  // 指标预览网格也受同一变量影响
  const beforeBrowser = queries.length;
  await page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').last().click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeBrowser);
  expect(queries.slice(beforeBrowser).every(q => new URLSearchParams(q).get('labels') === 'job:vm-self')).toBe(true);

  // 改成 != 走 labelNot
  await page.locator('[data-slot="metric-variable-bar"] [data-slot="metric-adhoc-remove"]').click();
  const beforeNe = queries.length;
  await page.locator('[data-slot="metric-adhoc-toggle"]').click();
  await page.locator('[data-slot="metric-adhoc-key"]').selectOption('job');
  await page.locator('[data-slot="metric-adhoc-op"]').selectOption('!=');
  await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
  await page.locator('[data-slot="metric-adhoc-add"]').click();
  await expect(page).toHaveURL(/filters=job(%21|!)(%3D|=)vm-self/);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeNe);
  expect(queries.slice(beforeNe).every(q => new URLSearchParams(q).get('labelNot') === 'job:vm-self')).toBe(true);

  // 删除后请求不再带条件
  const beforeClear = queries.length;
  await page.locator('[data-slot="metric-variable-bar"] [data-slot="metric-adhoc-remove"]').click();
  await expect(page).not.toHaveURL(/filters=/);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeClear);
  expect(queries.slice(beforeClear).every(q => !new URLSearchParams(q).get('labelNot') && !new URLSearchParams(q).get('labels'))).toBe(true);
});

test('Metrics 条件一致性：时间与变量变化重查、空态闭环与显式查询语义', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines","metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["vm-self"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const now = Date.now();
    const data = u.searchParams.get('labelNot') ? [] : [{
      metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
      values: [{ timeUnixMilli: String(now - 60_000), value: 3 }, { timeUnixMilli: String(now), value: 7 }],
    }];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });

  await page.goto('/ui/metrics?tab=query');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(1);
  const firstStart = new URLSearchParams(queries[0]!).get('start');

  // 改时间范围：结果跟着条件重查，请求窗口也确实变化
  await page.locator('[data-slot="time-range-control"]').click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(2);
  expect(new URLSearchParams(queries[1]!).get('start')).not.toBe(firstStart);

  // 编辑 Builder 表单仍按 Run Query 的显式语义，不边填边发请求
  await page.locator('[data-slot="metric-query-labels"]').fill('job:vm-self');
  await page.locator('select[aria-label="聚合函数"]').selectOption('max');
  await page.waitForTimeout(400);
  expect(queries.length).toBe(2);
  await page.getByRole('button', { name: 'Run Query' }).click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(3);
  expect(new URLSearchParams(queries[2]!).get('labels')).toContain('job:vm-self');
  await page.locator('[data-slot="metric-query-labels"]').fill('');

  // 加 ad hoc filter：Query 视图也重查且带条件，不留在旧结果上
  const beforeFilter = queries.length;
  await page.locator('[data-slot="metric-adhoc-toggle"]').click();
  await page.locator('[data-slot="metric-adhoc-key"]').selectOption('job');
  await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
  await page.locator('[data-slot="metric-adhoc-add"]').click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(beforeFilter + 1);
  expect(new URLSearchParams(queries.at(-1)!).get('labels')).toBe('job:vm-self');

  // 切走再切回：按回到视图时的条件重取一次
  const tabs = page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]');
  await tabs.nth(0).click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeFilter + 1);
  const beforeBack = queries.length;
  await tabs.nth(1).click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(beforeBack + 1);
  expect(new URLSearchParams(queries.at(-1)!).get('labels')).toBe('job:vm-self');

  // 负向条件造成空态：说明原因并给就近出路，清除后恢复数据
  await page.locator('[data-slot="metric-variable-bar"] [data-slot="metric-adhoc-remove"]').click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeBack + 1);
  const beforeNe = queries.length;
  await page.locator('[data-slot="metric-adhoc-toggle"]').click();
  await page.locator('[data-slot="metric-adhoc-key"]').selectOption('job');
  await page.locator('[data-slot="metric-adhoc-op"]').selectOption('!=');
  await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
  await page.locator('[data-slot="metric-adhoc-add"]').click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBe(beforeNe + 1);
  expect(new URLSearchParams(queries.at(-1)!).get('labelNot')).toBe('job:vm-self');
  const hint = page.locator('[data-slot="metric-empty-hint"]');
  await expect(hint).toContainText('试试放宽顶部 Filters');
  await expect(page.locator('[data-slot="panel-card"] p').first()).toHaveText('当前 Filters 下没有匹配的序列');
  await hint.getByRole('button', { name: '清除 Filters' }).click();
  await expect(page).not.toHaveURL(/filters=/);
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
});

test('Metrics 面板编辑交互：草稿、候选项点选与 Reset 二次确认', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["metric-a","metric-b"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: u.searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 1 }, { timeUnixMilli: String(now), value: 2 }] }] }) });
  });

  await page.goto('/ui/metrics');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);

  // 新面板自动展开编辑器，逐字输入只改草稿
  await page.locator('[data-slot="metric-add-panel"]').click();
  const editor = page.locator('[data-slot="metric-panel-editor"]');
  await expect(editor).toBeVisible();
  const before = queries.length;
  await editor.getByPlaceholder('搜索指标...').pressSequentially('metric', { delay: 20 });
  await expect(page.locator('[data-slot="metric-panel-metric-pending"]')).toBeVisible();
  await page.waitForTimeout(400);
  expect(queries.length, '逐字输入不产生请求风暴').toBe(before);

  // 点击候选项即应用：只按新条件重取，草稿提示消失
  await editor.locator('li').filter({ hasText: 'metric-a' }).click();
  await expect.poll(() => queries.some(q => new URLSearchParams(q).get('metric') === 'metric-a'), { timeout: 10_000 }).toBe(true);
  await expect(page.locator('[data-slot="metric-panel-metric-pending"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-panel"]').last()).toContainText('metric-a');
  expect(queries.slice(before).some(q => ['metric', 'metri', 'metr', 'met', 'me', 'm'].includes(new URLSearchParams(q).get('metric') ?? ''))).toBe(false);

  // Reset 需要二次确认，误点一次不会丢面板
  const reset = page.locator('[data-slot="metric-reset-panels"]');
  await reset.click();
  await expect(reset).toContainText('确认重置？');
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(4);
  await reset.click();
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);

  // Builder 里点击候选项也立即按该指标查询（不需要再点 Run Query）
  await page.goto('/ui/metrics?tab=query');
  const from = page.locator('input[aria-label="指标名称"]');
  await from.fill('metric-b');
  const beforeSelect = queries.length;
  await page.locator('li').filter({ hasText: 'metric-b' }).click();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeSelect);
  expect(new URLSearchParams(queries.at(-1)!).get('metric')).toBe('metric-b');
});

test('Metrics Browser 预览加载语义：排序稳定、增量补取与 Select 状态一致', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  const names = Array.from({ length: 20 }, (_, i) => i === 0 ? 'go_goroutines' : `metric_${i}`);
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: names }) }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: u.searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });

  await page.goto('/ui/metrics?tab=browser');
  await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(12);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(12);
  await page.waitForTimeout(400);

  // 「有数据优先」用快照排一次，不与预览结果形成反馈循环
  const beforeSort = queries.length;
  await page.locator('[data-slot="metrics-browser-sort"]').selectOption('data');
  await page.waitForTimeout(1000);
  expect(queries.length - beforeSort).toBeLessThanOrEqual(12);
  const stable = queries.length;
  await page.waitForTimeout(900);
  expect(queries.length, '排序后不应持续重取').toBe(stable);

  // 加载更多只补取新进入可见集的 8 个指标
  const beforeMore = queries.length;
  await page.locator('[data-slot="metrics-browser-more"]').click();
  await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(20);
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(beforeMore);
  expect(queries.length - beforeMore).toBe(8);
  expect(new Set(queries.slice(beforeMore).map(q => new URLSearchParams(q).get('metric'))).size).toBe(8);

  // 空态说明搜索词并提供清除出路
  const search = page.locator('[data-slot="metrics-browser-search"]');
  await search.fill('zzzz');
  await expect(page.locator('[data-slot="metrics-browser-empty"]')).toContainText('zzzz');
  await page.locator('[data-slot="metrics-browser-clear"]').click();
  await expect(search).toHaveValue('');
  await expect(page).not.toHaveURL(/browserQ=/);

  // Select 后搜索词与布局留在 URL，回来还能继续挑
  await search.fill('go_');
  await page.locator('[data-slot="metrics-browser-layout"] [data-layout="rows"]').click();
  await page.locator('[data-slot="metrics-browser-select"]').first().click();
  await expect(page.locator('[data-slot="metric-breakdown"]')).toBeVisible();
  await expect(page).toHaveURL(/breakdown=go_goroutines/);
  await expect(page).toHaveURL(/browserQ=go_/);
  await expect(page).toHaveURL(/browserLayout=rows/);
  await page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').last().click();
  await expect(search).toHaveValue('go_');
  await expect(page.locator('[data-slot="metrics-browser-grid"]')).toHaveAttribute('data-layout', 'rows');
});

test('Metrics 数据口径：时间窗对齐步长且统计列与响应一致', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines","metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: '1797229530000', value: 12 }, { timeUnixMilli: '1797229545000', value: 18 }] }] }) });
  });

  await page.goto('/ui/metrics?range=15m');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
  // 同一批面板请求共享一个对齐到 step 的时间窗
  const batch = queries.slice(0, 3).map(q => new URLSearchParams(q));
  expect(new Set(batch.map(p => p.get('end'))).size).toBe(1);
  expect(batch.every(p => Number(p.get('end')) % 15_000 === 0)).toBe(true);
  expect(batch.every(p => Number(p.get('end')) - Number(p.get('start')) === 15 * 60_000)).toBe(true);
  // 图例统计补上 last，与 Table/Stat 口径一致（12/18 两点 → min12 max18 avg15 last18）
  const legend = page.locator('[data-slot="chart-legend-stats"]').first();
  await expect(legend).toContainText('min:12');
  await expect(legend).toContainText('max:18');
  await expect(legend).toContainText('avg:15');
  await expect(legend).toContainText('last:18');

  await page.goto('/ui/metrics?tab=query&range=15m');
  await page.locator('label:has-text("Format:") select').selectOption('table');
  const row = page.locator('[data-slot="metric-query-table"] tbody tr').first();
  await expect(row).toContainText('12');
  await expect(row).toContainText('15');
  await expect(row).toContainText('18');
});

test('Metrics 交互体验：后退前进还原、焦点不被遮挡与反馈语义', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    await new Promise(r => setTimeout(r, 250));
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  const snap = () => page.evaluate(() => ({
    url: location.search,
    tab: document.querySelector('[role="tablist"][aria-label="Metrics views"] [aria-selected="true"]')?.textContent?.trim(),
    time: document.querySelector('[data-slot="time-range-control"]')?.textContent?.trim(),
    histLen: history.length,
  }));
  await page.goto('/ui/metrics');
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();
  const a = await snap();
  // 切视图入历史栈，改时间范围只替换当前项
  await page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').nth(1).click();
  await expect(page).toHaveURL(/tab=query/);
  await page.locator('[data-slot="time-range-control"]').click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect(page).toHaveURL(/range=15m/);
  const b = await snap();
  expect(b.histLen).toBe(a.histLen + 1);
  // 取数中的反馈语义
  await expect(page.locator('[data-slot="panel-card"][aria-busy="true"]')).toBeVisible();
  await expect(page.locator('[role="status"]').first()).toBeVisible();
  // 后退/前进把视图与时间窗同步回界面
  await page.goBack(); await page.waitForTimeout(600);
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();
  expect((await snap()).time).toBe('近 1 小时');
  await page.goForward(); await page.waitForTimeout(600);
  expect((await snap()).tab).toBe('Metric Query');
  expect((await snap()).time).toBe('近 15 分钟');

  // GROUP BY 下拉：Tab 离开收起（不遮挡后续控件），但点候选项仍能加标签
  const group = page.locator('input[aria-label="按标签分组"]');
  await group.focus();
  await expect(page.locator('[data-slot="metric-query-dropdown"] [role="option"]').first()).toBeVisible();
  const label = (await page.locator('[data-slot="metric-query-dropdown"] [role="option"]').first().innerText()).trim();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-slot="metric-query-dropdown"] [role="option"]')).toHaveCount(0);
  await group.focus();
  await page.locator('[data-slot="metric-query-dropdown"] [role="option"]').first().click();
  await expect(page.locator('span.rounded-full.border').filter({ hasText: label })).toBeVisible();
  // 页内点击目标不小于 24px
  const tiny = await page.evaluate(() => [...document.querySelectorAll('button,select,input')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 24; })
    .map(e => (e.getAttribute('data-slot') || e.textContent?.trim()).slice(0, 30)));
  expect(tiny).toEqual([]);
});

test('Logs 生效条件与结果行：草稿不冒充条件、键盘展开与反馈语义', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const searches: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' }));
  await page.route('**/api/v2/observability/logs**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"totalCount":1,"severityCounts":{"info":1}}' });
    }
    searches.push(u.search);
    await new Promise(r => setTimeout(r, 300));
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: [{
        id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
        severityNumber: 9, severityText: 'INFO', body: 'hello log',
        serviceName: 'svc-a', attributes: [],
      }], total: 1 }) });
  });

  await page.goto('/ui/logs');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  // 首屏没有生效条件，也不该有「生效条件」回显
  await expect(page.locator('[data-slot="filter-tags"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="log-query-pending"]')).toHaveCount(0);

  // 输入草稿不进 chip、不发请求，并明确提示如何生效
  const before = searches.length;
  const input = page.locator('[data-slot="log-query-input"]');
  await input.fill('error');
  await expect(page.locator('[data-slot="log-query-pending"]')).toBeVisible();
  await expect(page.locator('[data-slot="filter-tags"]')).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(searches.length).toBe(before);
  await input.press('Enter');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(searches.at(-1)!).get('query')).toBe('error');
  await expect(page.locator('[data-slot="filter-tags"]')).toContainText('全文搜索:');
  await expect(page.locator('[data-filter-key="query"]')).toContainText('error');
  await expect(page.locator('[data-slot="log-query-pending"]')).toHaveCount(0);

  // 取数中结果区有 aria-busy 与可读状态文案
  await input.fill('info'); await input.press('Enter');
  await expect(page.locator('[data-slot="panel-card"][aria-busy="true"]')).toBeVisible();
  await expect(page.locator('[role="status"]').filter({ hasText: '正在搜索' })).toBeVisible();
  await expect(page.locator('[data-slot="panel-card"][aria-busy="true"]')).toHaveCount(0);

  // 结果行是按钮，键盘 Enter 可展开
  const row = page.locator('[data-slot="log-result-row"] > button').first();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.focus(); await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  // 页内点击目标不小于 24px
  const tiny = await page.evaluate(() => [...document.querySelectorAll('button,input,select')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 24; })
    .map(e => e.getAttribute('data-slot') || e.textContent?.trim()));
  expect(tiny).toEqual([]);
});

test('Traces 条件一致性：高级条件草稿、清空与时间范围都同步', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const searches: string[] = [];
  let fail = false;
  await page.route('**/api/v2/observability/traces**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      searches.push(u.search);
      if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
      await new Promise(r => setTimeout(r, 250));
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' });
    }
    if (u.pathname.endsWith('/services') || u.pathname.includes('/operations')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' });
    }
    return route.continue();
  });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.goto('/ui/traces?service=svc-a');
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(page.locator('[data-filter-key="service"]')).toContainText('svc-a');

  // 高级条件草稿不冒充生效条件
  await page.locator('[data-slot="filter-group"] > button').filter({ hasText: '高级条件' }).click();
  const before = searches.length;
  await page.locator('input[placeholder=\'{"http.status_code":"500"}\']').fill('{"k":"v"}');
  await expect(page.locator('[data-slot="trace-query-pending"]')).toBeVisible();
  await expect(page.locator('[data-filter-key="tags"]')).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(searches.length).toBe(before);
  await page.locator('[data-slot="traceql-run"]').click();
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(searches.at(-1)!).get('tags')).toBe('{"k":"v"}');
  await expect(page.locator('[data-filter-key="tags"]')).toContainText('"k":"v"');
  await expect(page.locator('[data-slot="trace-query-pending"]')).toHaveCount(0);

  // 取消 Service 时请求与 URL 同步（仍有 tags 条件）
  const beforeSvc = searches.length;
  await page.locator('[data-facet-key="service"] [data-slot="trace-facet-option"]').first().click();
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(beforeSvc);
  expect(new URLSearchParams(searches.at(-1)!).get('service')).toBe(null);
  expect(new URLSearchParams(searches.at(-1)!).get('tags')).toBe('{"k":"v"}');
  await expect(page).not.toHaveURL(/service=/);

  // 时间范围变化也按当前条件重查
  const beforeRange = searches.length;
  await page.locator('[data-slot="time-range-control"]').click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect.poll(() => searches.length, { timeout: 10_000 }).toBeGreaterThan(beforeRange);
  await expect(page).toHaveURL(/range=15m/);

  // 删掉最后条件：URL 与回显都不留残留
  await page.locator('[data-filter-key="tags"] [data-slot="filter-tag-remove"]').click();
  await expect(page).not.toHaveURL(/tags=/);
  await expect(page.locator('[data-slot="filter-tag"]')).toHaveCount(0);

  // 查询中与失败的反馈语义
  await page.locator('[data-slot="traceql-input"]').fill('{ resource.service.name = "svc-a" }');
  await page.locator('[data-slot="traceql-run"]').click();
  await expect(page.locator('[data-slot="trace-query-bar"][aria-busy="true"]')).toBeVisible();
  await expect(page.locator('[data-slot="trace-query-bar"][aria-busy="true"]')).toHaveCount(0);
  fail = true;
  await page.locator('[data-slot="traceql-run"]').click();
  await expect(page.locator('[role="alert"]').first()).toBeVisible();
});

test('严苛细节：采样文案、小字对比度与图标控件可访问名', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/\d+/g) ?? ['0','0','0']).slice(0, 3).map(Number)
      .map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [{
          traceId: 'abcdef1234567890abcdef1234567890', durationNano: '1000000', spanCount: 3,
          serviceCount: 1, rootServiceName: 'svc-a', rootSpanName: '/v1/traces',
          spans: [{ traceId: 'abcdef1234567890abcdef1234567890', spanId: 's1', name: '/v1/traces',
            kind: 'SPAN_KIND_SERVER', startTimeUnixNano: String(Date.now() * 1_000_000),
            endTimeUnixNano: String(Date.now() * 1_000_000 + 1_000_000), serviceName: 'svc-a' }],
        }], total: 1 }) });
    }
    if (u.pathname.endsWith('/services') || u.pathname.includes('/operations')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' });
    }
    return route.continue();
  });
  await page.goto('/ui/traces?service=svc-a');
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
  // 后端 total 就是取回条数，不能把「显示 N 条」说成「找到 N 条」
  await expect(page.locator('[data-slot="trace-result-toolbar"]')).toContainText('Showing 1 trace');
  await expect(page.locator('[data-slot="trace-sample-hint"]')).toContainText('最多返回 20 条');
  // 信息性 10px 小字不能只用最浅的 faint 令牌
  const contrast = await page.evaluate(() => {
    const e = document.querySelector('[data-slot="trace-facet-selected"]')!;
    const s = getComputedStyle(e);
    let bg = 'rgb(255,255,255)', q = e.parentElement;
    while (q) { const c = getComputedStyle(q).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)') { bg = c; break; } q = q.parentElement; }
    return { color: s.color, bg, size: s.fontSize };
  });
  expect(contrast.size).toBe('10px');
  expect(ratio(contrast.color, contrast.bg)).toBeGreaterThanOrEqual(4.5);
  // 图标控件不能只靠 hover 的 title
  const hoverOnly = await page.evaluate(() => [...document.querySelectorAll('button[title],a[title]')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .filter(e => !(e.textContent || '').trim() && !e.getAttribute('aria-label'))
    .map(e => e.getAttribute('title')));
  expect(hoverOnly).toEqual([]);
  // 深色偏好刷新保持，且深色下对比度同样达标
  await page.getByRole('button', { name: /Toggle theme|Switch to dark|Switch to light/ }).first().click();
  await expect(page.locator('html.dark')).toBeVisible();
  await page.reload(); await page.waitForTimeout(600);
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  const darkContrast = await page.evaluate(() => {
    const e = document.querySelector('[data-slot="trace-facet-selected"]')!;
    const s = getComputedStyle(e);
    let bg = 'rgb(15,23,42)', q = e.parentElement;
    while (q) { const c = getComputedStyle(q).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)') { bg = c; break; } q = q.parentElement; }
    return { color: s.color, bg };
  });
  expect(ratio(darkContrast.color, darkContrast.bg)).toBeGreaterThanOrEqual(4.5);
});

test('故障边界：失败态不误报无数据、可重试，非法参数安全回退', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  let fail = true;
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_goroutines', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=query');
  await expect(page.locator('[data-slot="metric-query-error"]')).toContainText('查询失败');
  await expect(page.locator('[data-slot="metric-query-error"]')).toContainText('vm down');
  await expect(page.locator('[data-slot="panel-card"]')).not.toContainText('No data');
  fail = false;
  await page.locator('[data-slot="metric-query-retry"]').click();
  await expect(page.locator('[data-slot="metric-query-error"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');

  // 非法 limit 不能把 NaN 写回 URL
  await page.goto('/ui/traces?service=svc-a&limit=abc');
  await expect(page).toHaveURL(/limit=20/);
  await expect(page).not.toHaveURL(/NaN/);
  // 非法 severity 不能变成生效条件
  await page.goto('/ui/logs?severity=NOT_A_SEV');
  await expect(page.locator('[data-filter-key="severity"]')).toHaveCount(0);
  await expect(page).not.toHaveURL(/severity=/);
});

test('存储与焦点边界：读写失败不崩，查询中焦点不丢', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.addInitScript(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if ((key.includes('otel_admin') || key === 'userTheme') && !/remember_key|api_key/.test(key))
        throw new DOMException('QuotaExceeded', 'QuotaExceededError');
      return orig.call(this, key, value);
    };
  });
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  let calls = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    calls += 1;
    await new Promise(r => setTimeout(r, 400));
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.goto('/ui/metrics?tab=query');
  // 写入失败不抛未捕获异常，主题与面板仍是内存态可用
  await page.getByRole('button', { name: /Toggle theme|Switch to dark|Switch to light/ }).first().click();
  await expect(page.locator('html.dark')).toBeVisible();
  expect(pageErrors).toEqual([]);
  // 查询期间按钮用 aria-disabled 保住焦点，重复点击不发第二次请求
  const run = page.getByRole('button', { name: 'Run Query' });
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  const beforeRun = calls;
  await run.focus();
  await run.click();
  await expect(run).toHaveAttribute('aria-disabled', 'true');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toContain('Run Query');
  await run.click({ force: true });
  await expect(run).not.toHaveAttribute('aria-disabled', 'true');
  expect(calls).toBe(beforeRun + 1);
  expect(pageErrors).toEqual([]);
});

test('跨标签偏好同步与候选接口失败文案', async ({ page, context }) => {
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  const p2 = await context.newPage();
  await p2.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await p2.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.goto('/ui/metrics');
  await p2.goto('/ui/metrics');
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  await expect(p2.locator('[data-slot="metric-panel"]')).toHaveCount(3);
  // 一个标签加面板，另一个标签通过 storage 事件同步，且不会被旧配置覆盖
  await page.locator('[data-slot="metric-add-panel"]').click();
  await expect(p2.locator('[data-slot="metric-panel"]')).toHaveCount(4);
  await p2.locator('[data-slot="metric-layout"] [data-columns="1"]').click();
  await expect(page.locator('[data-slot="metric-panel-grid"]')).toHaveAttribute('data-columns', '1');
  await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(4);
  await p2.close();

  // 候选接口失败不能说成「暂无候选值」
  await page.route('**/api/v2/observability/traces/tags/**', route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' }));
  await page.goto('/ui/traces?service=svc-a');
  const methodFacet = page.locator('[data-facet-key="httpMethod"], [data-slot="trace-facet"]').filter({ hasText: 'HTTP 方法' }).first();
  await expect(methodFacet).toContainText('候选值接口不可用');
  await expect(methodFacet).not.toContainText('暂无候选值');
});

test('详情视图键盘边界：结果行、抽屉焦点与分栏 resize', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mockTraces(page, [], ['svc-a']);
  await page.goto('/ui/traces?service=svc-a');
  const row = page.locator('[data-slot="trace-list-row"]').first();
  await expect(row).toHaveAttribute('role', 'button');
  expect(await row.evaluate(e => e.tabIndex)).toBe(0);
  // 键盘打开抽屉，焦点进入 dialog 且 Tab 不跑到抽屉外
  await row.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  // Esc 关闭后焦点回到触发行
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-slot'))).toBe('trace-list-row');
  // 底部分栏的拖拽柄也能用键盘调高
  await row.click();
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await page.locator('[data-slot="trace-layout-switch"] [data-layout="bottom"]').click();
  const resize = page.locator('[data-slot="trace-bottom-resize"]');
  await expect(resize).toHaveAttribute('role', 'separator');
  await expect(resize).toHaveAttribute('aria-valuenow', '360');
  await resize.focus();
  await page.keyboard.press('ArrowUp');
  await expect(resize).toHaveAttribute('aria-valuenow', '380');
  await page.keyboard.press('ArrowDown');
  await expect(resize).toHaveAttribute('aria-valuenow', '360');
});

test('失败降级：应用列表与面板都给准确原因和就地重试', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let appsFail = true;
  await page.route('**/api/v2/apps**', route => appsFail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  let panelsFail = true;
  let panelCalls = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    panelCalls += 1;
    if (panelsFail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_goroutines', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics');
  // 候选接口失败不能说成「暂无应用」
  await expect(page.locator('[role="alert"]').filter({ hasText: '应用列表加载失败' })).toBeVisible();
  await expect(page.locator('[data-slot="app-filter-select"]')).toHaveCount(0);
  appsFail = false;
  await page.locator('[data-slot="app-filter-retry"]').click();
  await expect(page.locator('[data-slot="app-filter-select"]')).toHaveText('beta');
  // 面板失败不能同时说 No data
  await expect(page.locator('[data-slot="metric-panel-error"]')).toHaveCount(3);
  await expect(page.locator('[data-slot="metric-panel"]').first()).not.toContainText('No data');
  await expect(page.locator('[data-slot="metric-panel-retry"]')).toHaveCount(3);
  panelsFail = false;
  const before = panelCalls;
  await page.locator('[data-slot="metric-panel-retry"]').first().click();
  await expect(page.locator('[data-slot="metric-panel-error"]')).toHaveCount(2);
  expect(panelCalls - before).toBe(1);
});

test('遗漏处一致性：App 抽屉、窄屏页头与预览卡失败态', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-1","name":"alpha","created_at":"2026-12-01"}],"total":1}',
  }));
  await page.route('**/api/v2/apps/**/retention**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  // AppDetailDrawer 与共享 DetailDrawer 一样有 dialog 语义与焦点约束
  await page.goto('/ui/apps');
  const configure = page.locator('button[title="Configure"]').first();
  await configure.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
    { timeout: 5_000 }).toBe(true);
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.getAttribute('title'))).toBe('Configure');

  // 640 下四页页头操作区都不能被裁
  await page.setViewportSize({ width: 640, height: 900 });
  for (const path of ['/ui/metrics?tab=query', '/ui/logs', '/ui/traces', '/ui/dashboard']) {
    await page.goto(path);
    await page.locator('[data-slot="page-time-controls"]').waitFor({ timeout: 10_000 });
    const clipped = await page.evaluate(() => {
      const e = document.querySelector('[data-slot="page-time-controls"]');
      if (!e) return -1;
      const r = e.getBoundingClientRect();
      return Math.max(0, -r.x) + Math.max(0, r.right - innerWidth);
    });
    expect(clipped, path).toBe(0);
  }

  // 预览卡失败态：原因 + 重试，不再把错误塞成 No data
  await page.setViewportSize({ width: 1600, height: 1000 });
  let previewFail = true;
  let calls = 0;
  // FROM 名单现在按 app_id 隔离；给这个夹具应用一份候选，预览卡才有失态可断言。
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    calls += 1;
    if (previewFail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_goroutines', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=browser');
  await expect(page.locator('[data-slot="metrics-browser-error"]').first()).toContainText('查询失败');
  await expect(page.locator('[data-slot="metrics-browser-retry"]').first()).toBeVisible();
  previewFail = false;
  const before = calls;
  await page.locator('[data-slot="metrics-browser-retry"]').first().click();
  await expect(page.locator('[data-slot="metrics-browser-card"] canvas').first()).toBeVisible();
  expect(calls - before).toBe(1);
});

test('移除 RED 后的降级与跨页入口', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics');
  const tabs = page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]');
  await expect(tabs).toHaveCount(3);
  expect(await tabs.allTextContents()).toEqual(['Dashboard', 'Metric Query', 'Metrics Browser']);
  // 历史链接不能留下已删除视图的 URL 键
  await page.goto('/ui/metrics?tab=red');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(page).not.toHaveURL(/tab=/);
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();

  // Trace 详情的 View Metrics 仍指向有效的面板网格，并可返回
  await mockTraces(page, []);
  await page.goto(`/ui/traces?traceID=${TRACE_FIXTURE.traceId}`);
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
  await page.locator('button[title="View Metrics for this Service"]').click();
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page).not.toHaveURL(/tab=red/);
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', /\/ui\/traces/);
});

test('自动刷新覆盖预览视图、面板小字对比度与折叠入口', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let calls = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    calls += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.goto('/ui/metrics?tab=browser');
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThanOrEqual(12);
  // 5s 自动刷新在 Browser 视图必须真的重取预览
  const beforeAuto = calls;
  await page.locator('select[aria-label="自动刷新间隔"]').selectOption('5s');
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThanOrEqual(beforeAuto + 12);
  await page.locator('select[aria-label="自动刷新间隔"]').selectOption('off');
  const beforeManual = calls;
  await page.locator('[aria-label="Refresh"]').click();
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThanOrEqual(beforeManual + 12);

  // 面板徽标 / Stat 的 last 属于要读的信息，浅色下对比度不低于 4.5
  await page.goto('/ui/metrics');
  await expect(page.locator('[data-slot="metric-panel-view-label"]').first()).toBeVisible({ timeout: 10_000 });
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/\d+/g) ?? ['0','0','0']).slice(0, 3).map(Number)
      .map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = await page.evaluate(() => {
    const e = document.querySelector('[data-slot="metric-panel-view-label"]')!;
    let bg = 'rgb(255,255,255)', q = e.parentElement;
    while (q) { const c = getComputedStyle(q).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)') { bg = c; break; } q = q.parentElement; }
    return { color: getComputedStyle(e).color, bg };
  });
  const ratio = (Math.max(lum(contrast.color), lum(contrast.bg)) + 0.05)
    / (Math.min(lum(contrast.color), lum(contrast.bg)) + 0.05);
  expect(ratio).toBeGreaterThanOrEqual(4.5);

  // 折叠的「系统信息与快捷入口」展开后仍可跳到面板网格
  await page.goto('/ui/dashboard');
  await page.locator('[data-slot="dashboard-legacy-section"] button').first().click();
  await expect(page.locator('button').filter({ hasText: 'Metrics — 面板网格' })).toBeVisible();
  await page.locator('button').filter({ hasText: 'Metrics — 面板网格' }).click();
  await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible();
});

test('偏好跨标签、侧栏小字与深色图表配色', async ({ page, context }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mockTraces(page, [], ['customcol']);
  const p2 = await context.newPage();
  await signIn(p2);
  await mockTraces(p2, [], ['customcol']);
  await page.goto('/ui/traces?service=customcol&view=spans');
  await p2.goto('/ui/traces?service=customcol&view=spans');
  const heads = (p: Page) => p.locator('[data-slot="span-result-head"] th');
  await expect(heads(page)).toHaveCount(12);
  await expect(heads(p2)).toHaveCount(12);
  await page.locator('[data-slot="column-setting"],button:has-text("Columns")').first().click();
  await page.locator('[data-column-key] input').last().click();
  await expect(heads(page)).toHaveCount(11);
  await expect(heads(p2)).toHaveCount(11);
  await expect(p2).not.toHaveURL(/spanColumns/);
  await p2.close();

  const lum = (c: string) => {
    const [r, g, b] = (c.match(/\d+/g) ?? ['0','0','0']).slice(0, 3).map(Number)
      .map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const sidebarRatio = () => page.evaluate(() => {
    const e = [...document.querySelectorAll('span')].find(x => x.textContent?.trim() === 'Management')!;
    let bg = 'rgb(17,24,39)', q = e.parentElement;
    while (q) { const c = getComputedStyle(q).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)') { bg = c; break; } q = q.parentElement; }
    return { color: getComputedStyle(e).color, bg };
  });
  await page.goto('/ui/metrics');
  await expect(page.locator('span').filter({ hasText: 'Management' }).first()).toBeVisible({ timeout: 10_000 });
  const light = await sidebarRatio();
  expect((Math.max(lum(light.color), lum(light.bg)) + 0.05)
    / (Math.min(lum(light.color), lum(light.bg)) + 0.05)).toBeGreaterThanOrEqual(4.5);
  // 深色主题下图表 canvas 内应出现亮色文字/网格像素
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.goto('/ui/metrics');
  await expect(page.locator('[data-slot="metric-panel"] canvas').first()).toBeVisible({ timeout: 10_000 });
  const bright = await page.evaluate(() => {
    const c = document.querySelector('[data-slot="metric-panel"] canvas')!;
    const im = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < im.length; i += 4 * 37) {
      if (im[i + 3] < 10) continue;
      if ((im[i] * 0.2126 + im[i + 1] * 0.7152 + im[i + 2] * 0.0722) / 255 > 0.85) n++;
    }
    return n;
  });
  expect(bright).toBeGreaterThan(20);
});

test('图表 tooltip 转义后端序列名且主题可当场切换', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.addInitScript(() => { (window as unknown as { __xss: string[] }).__xss = []; });
  const payload = '<img src=x onerror="window.__xss.push(\'XSS-FIRED\')">';
  // 固定指标名单与 URL 指标，避免真实 names 端点排序变化把页面落到 _bucket 热力图。
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines","other"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [
        { metric: 'go_goroutines', labels: { __name__: 'go_goroutines', job: 'vm-self', evil: payload },
          values: [{ timeUnixMilli: String(now - 120000), value: 1 }, { timeUnixMilli: String(now - 60000), value: 2 }, { timeUnixMilli: String(now), value: 3 }] },
        { metric: 'other', labels: { __name__: 'other' },
          values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 6 }] },
      ] }) });
  });
  await page.goto('/ui/metrics?tab=query&q=go_goroutines');
  const canvas = page.locator('[data-slot="panel-card"] canvas').first();
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  const box = await canvas.boundingBox();
  if (box) {
    for (const f of [0.4, 0.5, 0.6]) {
      await page.mouse.move(box.x + box.width * f, box.y + box.height * 0.5);
      await page.waitForTimeout(300);
    }
  }
  expect(await page.evaluate(() => (window as unknown as { __xss: string[] }).__xss)).toEqual([]);
  expect(await page.locator('img[src="x"]').count()).toBe(0);
  await expect(page.locator('[data-slot="chart-legend-stats"] .truncate').first()).toContainText('<img');

  // 主题切换当场重建图表 option（不刷新页面）
  const brightPixels = () => page.evaluate(() => {
    const c = document.querySelector('[data-slot="panel-card"] canvas')!;
    const im = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < im.length; i += 4 * 37) {
      if (im[i + 3] < 10) continue;
      if ((im[i] * 0.2126 + im[i + 1] * 0.7152 + im[i + 2] * 0.0722) / 255 > 0.85) n++;
    }
    return n;
  });
  const before = await brightPixels();
  await page.getByRole('button', { name: /Toggle theme|Switch to dark|Switch to light/ }).first().click();
  await expect(page.locator('html.dark')).toBeVisible();
  await expect.poll(() => brightPixels(), { timeout: 5_000 }).toBeGreaterThan(before + 10);
});

test('下钻 referer 兼容带 basename 的来源路径且拒绝站外地址', async ({ page }) => {
  await signIn(page);
  const back = page.locator('[data-slot="referer-back"]');
  await page.goto('/ui/metrics?referer=' + encodeURIComponent('/ui/dashboard'));
  await expect(back).toHaveAttribute('href', '/ui/dashboard');
  await back.click();
  await expect(page).toHaveURL(/\/ui\/dashboard/);

  await page.goto('/ui/traces?service=svc-a&referer=' + encodeURIComponent('/ui/metrics?tab=query'));
  await expect(back).toHaveAttribute('href', '/ui/metrics?tab=query');
  await page.goto('/ui/metrics?referer=' + encodeURIComponent('/dashboard'));
  await expect(back).toHaveAttribute('href', '/ui/dashboard');
  await page.goto('/ui/metrics?referer=' + encodeURIComponent('//evil.example'));
  await expect(back).toHaveCount(0);
});

test('Metrics Query 的当前指标写回 URL 且刷新还原', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines","metric-a"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: new URL(route.request().url()).searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=query&q=metric-a');
  await expect(page.locator('input[aria-label="指标名称"]')).toHaveValue('metric-a');
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
  await page.reload();
  await expect(page.locator('input[aria-label="指标名称"]')).toHaveValue('metric-a');
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');

  const input = page.locator('input[aria-label="指标名称"]');
  await input.fill('go_goroutines');
  await input.press('Enter');
  await expect(page).toHaveURL(/q=go_goroutines/);
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
  await page.reload();
  await expect(page.locator('input[aria-label="指标名称"]')).toHaveValue('go_goroutines');
});

test('Code 表达式的标签与聚合随 URL 还原', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}',
  }));
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_cpu_count"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).searchParams);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  const expr = 'max(go_cpu_count{job="vm-self"})';
  await page.goto('/ui/metrics?tab=query&queryMode=code&q=' + encodeURIComponent(expr));
  await expect(page.locator('[data-slot="metric-query-expr"]')).toHaveValue(expr);
  await expect.poll(() => queries.some(q => q.get('aggregation') === 'max' && q.get('labels') === 'job:vm-self'),
    { timeout: 10_000 }).toBe(true);
  await page.locator('[data-slot="metric-query-code-run"]').click();
  await expect(page).toHaveURL(/q=max%28go_cpu_count/);
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
  const before = queries.filter(q => q.get('aggregation') === 'max').length;
  await page.reload();
  await expect(page.locator('[data-slot="metric-query-expr"]')).toHaveValue(expr);
  await expect.poll(() => queries.filter(q => q.get('aggregation') === 'max' && q.get('labels') === 'job:vm-self').length,
    { timeout: 10_000 }).toBeGreaterThan(before);
  expect(new URLSearchParams(new URL(page.url()).search).get('q')).toBe(expr);
});

test('查询失败保留后端 request_id 供排查且不直接展示', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/observability/metrics/names**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  let fail = true;
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json',
      body: '{"code":"InternalError","error":"vm down","request_id":"req-abc-123"}' });
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_goroutines', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=query');
  await expect(page.locator('[data-slot="metric-query-error"]')).toHaveAttribute('data-request-id', 'req-abc-123');
  await expect(page.locator('[data-slot="metric-query-bar"] [role="alert"]')).toHaveAttribute('data-request-id', 'req-abc-123');
  await expect(page.locator('[data-slot="metric-query-error"]')).not.toContainText('req-abc-123');
  fail = false;
  await page.locator('[data-slot="metric-query-retry"]').click();
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

test('查询失败提示在深色主题下跟随语义令牌且排查线索不丢', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 500, contentType: 'application/json',
      body: '{"code":"InternalError","error":"vm down","request_id":"req-dark-123"}' }));
  await page.goto('/ui/metrics?tab=query');
  const banner = page.locator('[data-slot="metric-query-bar"] [role="alert"]');
  await expect(banner).toHaveAttribute('data-request-id', 'req-dark-123');
  await expect(banner).not.toContainText('req-dark-123');
  const style = await banner.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, border: s.borderColor, color: s.color, radius: s.borderRadius };
  });
  expect(style.bg).toBe('rgba(127, 29, 29, 0.3)');   // dark:bg-danger-900/30
  expect(style.border).toBe('rgb(153, 27, 27)');     // dark:border-danger-800
  expect(style.color).toBe('rgb(252, 165, 165)');    // dark:text-danger-300
  expect(style.radius).toBe('10px');
});

test('时间范围控件按 Esc 收起，且收起后仍可重新打开', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics?tab=query');
  const control = page.locator('[data-slot="time-range-control"]');
  const label = await control.getAttribute('title');
  await control.click();
  await expect(page.locator('[aria-label="起始时间"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[aria-label="起始时间"]')).toHaveCount(0);
  expect(await control.getAttribute('title')).toBe(label);
  await control.click();
  await expect(page.locator('[aria-label="起始时间"]')).toBeVisible();
});

test('时间选择器的展开语义、焦点归还与窄视口几何', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics?tab=query');
  const control = page.locator('[data-slot="time-range-control"]');
  await expect(control).toHaveAttribute('aria-expanded', 'false');
  await expect(control).toHaveAttribute('aria-haspopup', 'dialog');
  await control.click();
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  const popover = page.locator('#time-range-popover');
  await expect(popover).toHaveAttribute('role', 'dialog');
  await page.locator('[aria-label="起始时间"]').focus();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(control).toBeFocused();
  await expect(control).toHaveAttribute('aria-expanded', 'false');
  await control.click();
  await page.getByRole('button', { name: '近 15 分钟' }).click();
  await expect(control).toBeFocused();
  await expect(control).toHaveAttribute('title', '近 15 分钟');
  await control.click();
  await page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').first().click();
  await expect(page.locator('[role="tablist"][aria-label="Metrics views"] [role="tab"]').first()).toBeFocused();

  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/ui/metrics?tab=query');
  await page.locator('[data-slot="time-range-control"]').click();
  const box = await page.locator('#time-range-popover').evaluate(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width, doc: document.documentElement.scrollWidth };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(390);
  expect(box.width).toBeLessThanOrEqual(358);
  expect(box.doc).toBe(390);
});

test('深色主题下 Browser 失败态与重置确认态不再使用浅色红', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' }));
  await page.goto('/ui/metrics?tab=browser');
  const failure = page.locator('[data-slot="metrics-browser-error"] span').first();
  await expect(failure).toBeVisible();
  expect(await failure.evaluate(el => getComputedStyle(el).color)).toBe('rgb(252, 165, 165)');
  await page.goto('/ui/metrics');
  const reset = page.locator('[data-slot="metric-reset-panels"]');
  await reset.click();
  const style = await reset.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, border: s.borderColor };
  });
  expect(style).toEqual({ bg: 'rgba(127, 29, 29, 0.4)', color: 'rgb(252, 165, 165)', border: 'rgb(153, 27, 27)' });
});

test('非法自定义范围给出提示、禁用提交且不写回 URL', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics?tab=query');
  const control = page.locator('[data-slot="time-range-control"]');
  const rangeBefore = new URL(page.url()).searchParams.get('range');
  await control.click();
  const end = page.getByLabel('结束时间');
  await page.getByLabel('起始时间').fill('2026-12-01T10:00');
  await end.fill('2026-12-01T09:00');
  const hint = page.locator('[data-slot="time-range-error"]');
  await expect(hint).toHaveText('结束时间必须晚于起始时间');
  await expect(page.getByRole('button', { name: '确定' })).toBeDisabled();
  await expect(end).toHaveAttribute('aria-invalid', 'true');
  await expect(end).toHaveAttribute('aria-describedby', 'time-range-error');
  expect(new URL(page.url()).searchParams.get('range')).toBe(rangeBefore);
  await end.fill('2026-12-01T11:00');
  await expect(hint).toHaveCount(0);
  await page.getByRole('button', { name: '确定' }).click();
  await expect(page).toHaveURL(/range=custom_\d+_\d+/);
  await expect(page.locator('#time-range-popover')).toHaveCount(0);
  await expect(control).toBeFocused();
});

test('时间选择器内部控件在窄屏与桌面都不溢出下拉', async ({ page }) => {
  await signIn(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/metrics?tab=query');
    await page.locator('[data-slot="time-range-control"]').click();
    const geometry = await page.locator('#time-range-popover').evaluate(pop => {
      const r = pop.getBoundingClientRect();
      const inputs = [...pop.querySelectorAll('input')].map(el => {
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right };
      });
      return { left: r.left, right: r.right, sw: pop.scrollWidth, cw: pop.clientWidth, inputs };
    });
    expect(geometry.sw, `${width}px 下拉内部横向溢出`).toBeLessThanOrEqual(geometry.cw);
    for (const input of geometry.inputs) {
      expect(input.left).toBeGreaterThanOrEqual(geometry.left);
      expect(input.right).toBeLessThanOrEqual(geometry.right);
    }
  }
});

test('Format=Table 加载中不展示旧数值，空结果给出 No data', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let phase: 'first' | 'second' | 'empty' = 'first';
  const series = (n: number, base: number) => {
    const now = Date.now();
    return { data: Array.from({ length: n }, (_, i) => ({ metric: `metric_${i}`, labels: {},
      values: [{ timeUnixMilli: String(now - 60_000), value: base + i }, { timeUnixMilli: String(now), value: base + 10 + i }] })) };
  };
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (phase === 'second') await new Promise(resolve => setTimeout(resolve, 2200));
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(phase === 'empty' ? series(0, 0) : series(phase === 'second' ? 2 : 3, phase === 'second' ? 500 : 10)) });
  });
  await page.goto('/ui/metrics?tab=query&format=table');
  const table = page.locator('[data-slot="metric-query-table"]');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  phase = 'second';
  await page.locator('input[aria-label="指标名称"]').fill('go_cpu_count');
  await page.locator('input[aria-label="指标名称"]').press('Enter');
  await expect(table).toContainText('Loading...');
  await expect(table).toHaveAttribute('role', 'status');
  await expect(table.locator('tbody tr')).toHaveCount(0);
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table.locator('tbody tr').first()).toContainText('500');
  phase = 'empty';
  await page.reload();
  await expect(table).toContainText('No data');
  await expect(table.locator('tbody tr')).toHaveCount(0);
});

test('Format=Table 与图表呈现的卡片高度一致', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const now = Date.now();
  // 默认 FROM 来自按 App 隔离的真实名单；真实 apps 顺序不稳定时会落到
  // _bucket 指标而走热力图（无 canvas），所以本用例固定 App 与名单夹具。
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"}],"total":1}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_goroutines', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) }));
  const cardHeight = async () => (await page.locator('[data-slot="panel-card"]').last().boundingBox())!.height;
  await page.goto('/ui/metrics?tab=query&format=table');
  await expect(page.locator('[data-slot="metric-query-table"] tbody tr')).toHaveCount(1);
  const tableHeight = await cardHeight();
  await page.goto('/ui/metrics?tab=query');
  await expect(page.locator('[data-slot="panel-card"] canvas')).toHaveCount(1);
  // 图表多一条图例统计 footer，允许这一条小字的高度差
  expect(Math.abs((await cardHeight()) - tableHeight)).toBeLessThanOrEqual(24);
});

test('Builder 的标签/聚合/Step 随 URL 还原，非法 step 按 auto 处理', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).searchParams);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=query');
  await page.locator('[aria-label="聚合函数"]').selectOption('max');
  await page.locator('[aria-label="标签过滤"]').fill('job:vm-self');
  await page.locator('[data-slot="metric-query-step"]').selectOption('1m');
  await page.locator('input[aria-label="指标名称"]').fill('go_cpu_count');
  await page.locator('input[aria-label="指标名称"]').press('Enter');
  const url = new URL(page.url()).searchParams;
  expect(url.get('q')).toBe('max(go_cpu_count{job="vm-self"})');
  expect(url.get('step')).toBe('1m');
  expect(queries.at(-1)?.get('labels')).toBe('job:vm-self');
  expect(queries.at(-1)?.get('aggregation')).toBe('max');
  expect(queries.at(-1)?.get('step')).toBe('1m');

  const before = queries.length;
  await page.reload();
  await expect(page.locator('[aria-label="聚合函数"]')).toHaveValue('max');
  await expect(page.locator('[aria-label="标签过滤"]')).toHaveValue('job:vm-self');
  await expect(page.locator('[data-slot="metric-query-step"]')).toHaveValue('1m');
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const restored = queries.at(-1);
  expect(restored?.get('labels')).toBe('job:vm-self');
  expect(restored?.get('aggregation')).toBe('max');
  expect(restored?.get('step')).toBe('1m');

  await page.goto('/ui/metrics?tab=query&q=go_cpu_count&step=bogus');
  await expect(page.locator('[data-slot="metric-query-step"]')).toHaveValue('');
  await expect(page.locator('[aria-label="聚合函数"]')).toHaveValue('avg');
});

test('Builder 高级条件 svc/by/fill 随 URL 还原，非法值按默认处理', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v2/observability/metrics/labels**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job","instance"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    queries.push(new URL(route.request().url()).searchParams);
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  await page.locator('[aria-label="服务过滤"]').fill('customcol');
  await page.locator('[aria-label="按标签分组"]').fill('job');
  await page.locator('[aria-label="按标签分组"]').press('Enter');
  await page.locator('[aria-label="填充策略"]').selectOption('previous');
  await page.locator('input[aria-label="指标名称"]').press('Enter');
  const url = new URL(page.url()).searchParams;
  expect(url.get('svc')).toBe('customcol');
  expect(url.get('by')).toBe('job');
  expect(url.get('fill')).toBe('previous');
  const api = queries.at(-1);
  expect(api?.get('service')).toBe('customcol');
  expect(api?.get('groupBy')).toBe('job');
  expect(api?.get('fill')).toBe('previous');

  const before = queries.length;
  await page.reload();
  await expect(page.locator('[aria-label="服务过滤"]')).toHaveValue('customcol');
  await expect(page.locator('[aria-label="填充策略"]')).toHaveValue('previous');
  await expect(page.locator('span.inline-flex').filter({ hasText: 'job' }).first()).toBeVisible();
  await expect.poll(() => queries.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const restored = queries.at(-1);
  expect(restored?.get('service')).toBe('customcol');
  expect(restored?.get('groupBy')).toBe('job');
  expect(restored?.get('fill')).toBe('previous');

  await page.goto('/ui/metrics?tab=query&q=go_cpu_count&svc=x&by=<img>&fill=bogus');
  await expect(page.locator('[aria-label="服务过滤"]')).toHaveValue('x');
  await expect(page.locator('[aria-label="填充策略"]')).toHaveValue('null');
  expect(await page.locator('[aria-label="按标签分组"]').inputValue()).toBe('');
});

test('Format=Table 隐藏不适用的 Legend/Viz 控件，切回图表后保留选择', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const now = Date.now();
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) }));
  const format = page.locator('[data-slot="metric-query-format"]');
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count&format=table');
  await expect(page.locator('[data-slot="metric-query-table"] tbody tr')).toHaveCount(1);
  await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-viz-switch"]')).toContainText('1 series');
  await expect(page.locator('[data-slot="metric-query-step"]')).toBeVisible();

  await format.selectOption('timeseries');
  await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveValue('verbose');
  await expect(page.locator('[data-slot="metric-viz-switch"] button')).toHaveCount(6);
  await page.locator('[data-slot="metric-query-legend"]').selectOption('hidden');
  await page.locator('[data-slot="metric-viz-switch"] [data-viz="bar"]').click();
  await expect(page).toHaveURL(/legend=hidden/);
  await expect(page).toHaveURL(/viz=bar/);

  await format.selectOption('table');
  await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz]')).toHaveCount(0);
  await expect(page).toHaveURL(/legend=hidden/);
  await expect(page).toHaveURL(/viz=bar/);
  await format.selectOption('timeseries');
  await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveValue('hidden');
  await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz="bar"]')).toHaveAttribute('aria-pressed', 'true');
});

test('390px 视口 Query 编辑器不越界且控件仍可用', async ({ page }) => {
  await signIn(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
    await expect(page.locator('input[aria-label="指标名称"]')).toBeVisible();
    const geometry = await page.evaluate(() => {
      const editor = document.querySelector('[data-slot="metric-query-mode"]')?.parentElement;
      const vw = document.documentElement.clientWidth;
      const beyond = [...document.querySelectorAll('body *')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= 0 && r.right > vw + 1;
      }).length;
      return { sw: editor?.scrollWidth ?? 0, cw: editor?.clientWidth ?? 0, doc: document.documentElement.scrollWidth, vw, beyond };
    });
    expect(geometry.sw, `${width}px 编辑器内部横向溢出`).toBeLessThanOrEqual(geometry.cw);
    expect(geometry.beyond, `${width}px 越出视口的元素`).toBe(0);
    expect(geometry.doc).toBe(width);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  // 窄屏表单各控件独占一行，FILL/GROUP BY 在首屏之下：先滚到可见区再断言可用
  await page.locator('[aria-label="填充策略"]').scrollIntoViewIfNeeded();
  await expect(page.locator('[aria-label="填充策略"]')).toBeInViewport();
  await page.locator('[aria-label="按标签分组"]').scrollIntoViewIfNeeded();
  await expect(page.locator('[aria-label="按标签分组"]')).toBeInViewport();
  await page.locator('[aria-label="服务过滤"]').fill('customcol');
  await page.locator('input[aria-label="指标名称"]').press('Enter');
  await expect(page).toHaveURL(/svc=customcol/);
});

test('Query 页小字对比度与深色激活态达标', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const mode of ['light', 'dark']) {
    if (mode === 'dark') await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
    await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
    await expect(page.locator('[data-slot="metric-query-options"]')).toBeVisible();
    const ratios = await page.evaluate(() => {
      const lum = (c: string) => {
        const [r, g, b] = (c.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number);
        const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bgOf = (e: Element) => {
        let n: Element | null = e;
        while (n) {
          const c = getComputedStyle(n).backgroundColor;
          if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c;
          n = n.parentElement;
        }
        return 'rgb(255,255,255)';
      };
      const texts = ['WHERE service', 'GROUP BY labels', 'FILL', 'Options', 'Examples:', '自有 API 按 metric + labels 查询'];
      const all = [...document.querySelectorAll('body *')].filter(e => {
        const s = getComputedStyle(e);
        return parseFloat(s.fontSize) <= 12 && e.children.length === 0 && e.textContent?.trim();
      });
      return texts.map(t => {
        const e = all.find(x => x.textContent?.trim().startsWith(t));
        if (!e) return { t, ratio: 0, color: '' };
        const L1 = lum(bgOf(e)), L2 = lum(getComputedStyle(e).color);
        return { t, ratio: (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05), color: getComputedStyle(e).color };
      });
    });
    for (const r of ratios) expect(r.ratio, `${mode} 的「${r.t}」对比度`).toBeGreaterThanOrEqual(4.5);
    const active = page.locator('[data-slot="metric-query-mode"] [aria-pressed="true"]');
    const color = await active.evaluate(e => getComputedStyle(e).color);
    expect(color).toBe(mode === 'dark' ? 'rgb(191, 219, 254)' : 'rgb(29, 78, 216)');
  }
});

test('390px 长序列名不撑宽结果卡片', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 900 });
  const now = Date.now();
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count',
        labels: { __name__: 'go_cpu_count', instance: '127.0.0.1:8428', job: 'vm-self' },
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) }));
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  await expect(page.locator('[data-slot="chart-legend-stats"]')).toBeVisible();
  const geometry = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const card = document.querySelector('[data-slot="panel-card"]');
    return { cardWidth: card?.getBoundingClientRect().width ?? 0, vw,
      beyond: [...document.querySelectorAll('body *')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= 0 && r.right > vw + 1;
      }).length };
  });
  expect(geometry.beyond).toBe(0);
  expect(geometry.cardWidth).toBeLessThanOrEqual(geometry.vw - 16);
  await expect(page.locator('[data-slot="chart-legend-stats"] > div')).toHaveCount(1);
});

test('非法 q 深链不发后端查询也不展示技术错误，合法深链仍查询', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let calls = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    calls++;
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: {},
        values: [{ timeUnixMilli: String(now - 60_000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
  const description = page.locator('[data-slot="panel-card"] p').first();

  await page.goto('/ui/metrics?tab=query&q=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
  await expect(page.locator('[data-slot="metric-query-options"]')).toBeVisible();
  await expect(description).toContainText('当前链接中的查询无法解析');
  expect(await page.locator('input[aria-label="指标名称"]').inputValue()).toBe('');
  expect(calls).toBe(0);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);

  await page.goto('/ui/metrics?tab=query&queryMode=code&q=' + encodeURIComponent('sum by (job) (metric-a)'));
  await expect(page.locator('[data-slot="metric-query-expr"]')).toHaveValue('sum by (job) (metric-a)');
  await expect(description).toContainText('当前链接中的查询无法解析');
  expect(calls).toBe(0);
  await page.locator('[data-slot="metric-query-code-run"]').click();
  await expect(page.locator('[data-slot="metric-query-code-error"]')).toContainText('只支持');
  expect(calls).toBe(0);

  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
});

test('畸形后端数据不白屏且错误信息不暴露 JS 异常', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let body = '';
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body }));
  const shapes = [
    '{"data":null}', '{"data":"oops"}', '[]', '{}',
    '{"data":[{"metric":"m"}]}',
    '{"data":[{"metric":"m","values":null,"labels":null}]}',
    '{"data":[{"metric":"m","values":{},"labels":{}}]}',
    '{"data":[{"metric":"m","values":[{}],"labels":{"__name__":"m"}}]}',
    '{"data":[{"metric":"m","values":[{"timeUnixMilli":"abc","value":"NaN"}],"labels":{"__name__":"m"}}]}',
    '{"data":[{"metric":"m","values":[{"timeUnixMilli":"1","value":null}],"labels":{"__name__":"m"}}]}',
  ];
  for (const shape of shapes) {
    body = shape;
    await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
    await expect(page.locator('[data-slot="metric-query-options"]')).toBeVisible();
    await page.waitForTimeout(300);
    expect((await page.locator('body').innerText()).length).toBeGreaterThan(600);
    expect(await page.locator('[role="alert"]').count(), shape).toBe(0);
  }
  expect(errors, 'pageerror').toHaveLength(0);
  body = '{not json';
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  await expect(page.locator('[data-slot="metric-query-error"]')).toContainText('查询结果无法解析，请重试');
  expect(await page.locator('[data-slot="metric-query-error"]').getAttribute('data-request-id')).toBeNull();
  body = JSON.stringify({ data: [{ metric: 'go_cpu_count', labels: { __name__: 'go_cpu_count' },
    values: [{ timeUnixMilli: String(Date.now()), value: 7 }] }] });
  await page.locator('[data-slot="metric-query-retry"]').click();
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
});

test('网络失败使用中文可操作文案且能重试恢复', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  let fail = true;
  await page.route('**/api/v2/observability/metrics/query_range**', route =>
    fail ? route.abort('failed') : route.continue());
  await page.goto('/ui/metrics?tab=query&q=go_cpu_count');
  const error = page.locator('[data-slot="metric-query-error"]');
  await expect(error).toContainText('查询结果无法解析，请重试');
  expect(await error.textContent()).not.toMatch(/Request timeout|Failed to fetch|ERR_FAILED/);
  await expect(page.locator('[aria-busy]')).toHaveCount(0);
  fail = false;
  await page.locator('[data-slot="metric-query-retry"]').click();
  await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series');
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

test('语义色徽标与链接在深浅色下都可读', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/observability/logs**', route => {
    if (new URL(route.request().url()).pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"totalCount":4,"severityCounts":{"WARN":1,"INFO":1,"ERROR":1,"TRACE":1}}' });
    }
    const now = Date.now() * 1_000_000;
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: ['WARN', 'INFO', 'ERROR', 'TRACE'].map((s, i) => ({
        id: `log-${i}`, timeUnixNano: String(now - i * 1000), traceId: `trace-${i}`,
        severityNumber: 9 + i, severityText: s, body: `sample ${s}`, serviceName: 'customcol', attributes: [],
      })), total: 4 }) });
  });
  const contrast = () => page.evaluate(() => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: string, c: string) => (Math.max(lum(a), lum(c)) + 0.05) / (Math.min(lum(a), lum(c)) + 0.05);
    const badges = [...document.querySelectorAll('span')]
      .filter(e => /text-\[10px\]/.test(e.className || '') && /font-bold/.test(e.className || ''))
      .map(e => ratio(getComputedStyle(e).backgroundColor, getComputedStyle(e).color));
    return { badges };
  });
  for (const mode of ['light', 'dark']) {
    if (mode === 'dark') await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
    await page.goto('/ui/logs');
    await expect(page.locator('[data-slot="log-severity-facet"]')).toBeVisible();
    await expect.poll(async () => (await contrast()).badges.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
    const { badges } = await contrast();
    expect(badges.length).toBeGreaterThanOrEqual(4);
    for (const r of badges) expect(r, `${mode} 严重度徽标`).toBeGreaterThanOrEqual(4.5);
    const service = page.locator('span[class*="text-primary-700"]').filter({ hasText: /^customcol$/ }).first();
    const color = await service.evaluate(e => getComputedStyle(e).color);
    expect(color).toBe(mode === 'dark' ? 'rgb(147, 197, 253)' : 'rgb(29, 78, 216)');
  }
  // 这里的 traces 徽标断言改用受控夹具，不依赖真实后端当时是否有 customcol 数据
  const nowNano = Date.now() * 1_000_000;
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"customcol"}]}' });
    }
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [{ traceId: '33ba5994b83a3a7ef81dc642345e24', spans: [
          { spanId: 's1', name: 'GET /health', startTimeUnixNano: String(nowNano), endTimeUnixNano: String(nowNano + 1e8), serviceName: 'customcol' },
          { spanId: 's2', parentSpanId: 's1', name: 'child', startTimeUnixNano: String(nowNano + 2e7), endTimeUnixNano: String(nowNano + 8e7), serviceName: 'customcol' },
        ] }], total: 1 }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.goto('/ui/traces?service=customcol');
  const tag = page.locator('span[title*="spans"]').first();
  // 该分支读真实后端数据，等结果行出现再量徽标，避免数据晚到造成一次性超时
  await expect.poll(() => tag.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(tag).toBeVisible();
  const tagRatio = await tag.evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const a = lum(getComputedStyle(e).backgroundColor), b = lum(getComputedStyle(e).color);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(tagRatio).toBeGreaterThanOrEqual(4.5);
  await page.goto('/ui/storage');
  await expect(page.locator('span').filter({ hasText: /^健康$/ }).first()).toBeVisible();
  const badgeColor = await page.locator('span').filter({ hasText: /^健康$/ }).first()
    .evaluate(e => getComputedStyle(e).color);
  expect(['rgb(21, 128, 61)', 'rgb(134, 239, 172)']).toContain(badgeColor);
});

test('共享外壳与深色激活态的小字对比度达标', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.setViewportSize({ width: 1600, height: 1000 });
  const contrastOf = (selector: string) => page.locator(selector).first().evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    let bg = 'rgb(255,255,255)';
    let n: Element | null = e;
    while (n) {
      const c = getComputedStyle(n).backgroundColor;
      if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; }
      n = n.parentElement;
    }
    const L1 = lum(bg), L2 = lum(getComputedStyle(e).color);
    return { ratio: (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05), color: getComputedStyle(e).color };
  });

  const sidebar = () => page.locator('aside p').filter({ hasText: 'Control Plane Dashboard' });
  await page.goto('/ui/metrics');
  await expect(sidebar()).toBeVisible();
  expect((await contrastOf('aside p')).ratio).toBeGreaterThanOrEqual(4.5);
  const activeTab = await contrastOf('[role="tablist"][aria-label="Metrics views"] [aria-selected="true"]');
  expect(activeTab.color).toBe('rgb(191, 219, 254)');
  expect(activeTab.ratio).toBeGreaterThanOrEqual(4.5);
  const columns = await contrastOf('[data-slot="metric-layout"] [aria-pressed="true"]');
  expect(columns.color).toBe('rgb(191, 219, 254)');
  expect(columns.ratio).toBeGreaterThanOrEqual(4.5);

  // 深色 Query 结果区的小按钮/链接仍达 AA（左栏候选列表移除后改测这个常驻出路）
  await page.goto('/ui/metrics?tab=query&q=duration_bucket&app_id=xUXCbjcSnSy5LZUJ');
  const more = await contrastOf('[data-slot="metric-query-to-table"]');
  expect(more.color).toBe('rgb(191, 219, 254)');
  expect(more.ratio).toBeGreaterThanOrEqual(4.5);
  await page.goto('/ui/traces?service=customcol');
  expect((await contrastOf('[data-slot="traceql-validation"]')).ratio).toBeGreaterThanOrEqual(4.5);
  await page.goto('/ui/logs');
  expect((await contrastOf('[data-slot="log-severity-selected"]')).ratio).toBeGreaterThanOrEqual(4.5);
  await page.goto('/ui/ops-config');
  expect((await contrastOf('div.text-\\[11px\\].text-ink-muted')).ratio).toBeGreaterThanOrEqual(4.5);
});

/** Logs 慢请求回来时不能把旧条件/旧结果写回 URL，用户看到的必须是最后一次提交。 */
test('Logs 慢查询竞态由最后一次提交胜出', async ({ page }) => {
  await signIn(page);
  const calls: string[] = [];
  await page.route('**/api/v2/observability/logs**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    const q = u.searchParams.get('query') || '';
    calls.push(q);
    if (q === 'slow') await new Promise(r => setTimeout(r, 1400));
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: [{
        id: 'log-' + q, timeUnixNano: String(Date.now() * 1_000_000),
        severityNumber: 9, severityText: 'INFO', body: 'body for ' + q,
        serviceName: 'svc-a',
      }], total: 1 }) });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto('/ui/logs?query=slow');
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const input = page.locator('[data-slot="log-query-input"]');
  await input.fill('fast');
  await input.press('Enter');
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBeGreaterThan(1);
  await page.waitForTimeout(1800); // 等 slow 的响应回来
  await expect(page.locator('[data-slot="log-result-row"]')).toContainText('body for fast');
  await expect(page.locator('[data-slot="log-result-row"]')).toHaveCount(1);
  await expect(page.locator('[data-filter-key="query"]')).toContainText('fast');
  await expect(page).toHaveURL(/query=fast/);
  await expect(page.locator('[data-slot="log-query-pending"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="panel-card"][aria-busy="true"]')).toHaveCount(0);
});

/** Logs 首屏不再是空白；展开的超长值在窄屏换行而非被卡壳裁掉。 */
test('Logs 首屏加载态、Trace ID 标签与展开详情窄屏不溢出', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const LONG = 'A'.repeat(180);
  const body = JSON.stringify({ logs: [{
    id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
    severityNumber: 9, severityText: 'INFO', body: 'hello log',
    serviceName: 'service-name-that-is-extremely-long-' + LONG,
    traceId: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    attributes: [{ key: 'http.route', value: { stringValue: '/api/v2/observability/' + LONG } }],
    resource: [{ key: 'service.name', value: { stringValue: 'svc-' + LONG } }],
  }], total: 1 });
  let hold = true;
  await page.route('**/api/v2/observability/logs**', async route => {
    if (new URL(route.request().url()).pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":1}' });
    }
    if (hold) await new Promise(r => setTimeout(r, 900));
    return route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  await page.goto('/ui/logs');
  const loading = page.locator('[data-slot="log-search-loading"]');
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute('role', 'status');
  await expect(loading).toContainText('正在搜索…');
  await expect(page.locator('[data-slot="log-result-row"]')).toHaveCount(1);
  await expect(loading).toHaveCount(0);
  await expect(page.getByLabel('Trace ID')).toBeVisible();

  await page.locator('[data-slot="log-result-row"] > button').first().click();
  const geom = await page.evaluate(() => {
    const iw = innerWidth;
    const wide = [...document.querySelectorAll('dd, pre, span.inline-flex, [data-slot="panel-card"]')]
      .filter(e => e.getBoundingClientRect().right > iw + 2)
      .map(e => e.tagName + ':' + (e.getAttribute('data-slot') || e.className.toString().slice(0, 50)));
    return { iw, sw: document.documentElement.scrollWidth, wide,
      dd: [...document.querySelectorAll('dd')].some(e => (e.textContent || '').includes('service-name-that-is-extremely-long')),
      chip: [...document.querySelectorAll('span.inline-flex')].some(e => (e.textContent || '').includes('http.route')) };
  });
  expect(geom.sw, '窄屏不应横向滚动').toBeLessThanOrEqual(geom.iw);
  expect(geom.wide, '展开详情不应把内容顶出视口').toEqual([]);
  expect(geom.dd).toBe(true);
  expect(geom.chip).toBe(true);
});

/** Logs 深色下的小字、清空链接与错误横幅沿用语义令牌。 */
test('Logs 深色小字/错误态对比度收敛', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.route('**/api/v2/observability/logs**', route => {
    if (new URL(route.request().url()).pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await page.goto('/ui/logs?query=boom&service=svc-a');
  const banner = page.locator('[data-slot="log-query-error"] [role="alert"]');
  await expect(banner).toBeVisible();
  expect(await banner.evaluate(e => getComputedStyle(e).borderColor)).toBe('rgb(153, 27, 27)');
  expect(await banner.evaluate(e => getComputedStyle(e).color)).toBe('rgb(252, 165, 165)');

  // 深色下 11px 待生效提示与 12px 清空链接都达到 WCAG AA
  const contrastOf = (sel: string) => page.locator(sel).evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0']).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    let bg = 'rgb(255,255,255)';
    let n: Element | null = e;
    while (n) {
      const c = getComputedStyle(n).backgroundColor;
      if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; }
      n = n.parentElement;
    }
    const L1 = lum(bg), L2 = lum(getComputedStyle(e).color);
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  });
  // 生效条件为空（查询失败）时清空链接不渲染，改查成功的深色场景
  await page.unroute('**/api/v2/observability/logs**');
  await page.route('**/api/v2/observability/logs**', route => {
    if (new URL(route.request().url()).pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' });
  });
  await page.goto('/ui/logs?query=alpha&service=svc-a');
  await expect(page.locator('[data-slot="filter-tags-clear"]')).toBeVisible();
  expect(await contrastOf('[data-slot="filter-tags-clear"]')).toBeGreaterThanOrEqual(4.5);
  await page.locator('[data-slot="log-query-input"]').fill('alpha-draft');
  await expect(page.locator('[data-slot="log-query-pending"]')).toBeVisible();
  expect(await contrastOf('[data-slot="log-query-pending"]')).toBeGreaterThanOrEqual(4.5);
});

/** Logs 客户端解析/网络异常不给英文技术细节，重试可恢复。 */
test('Logs 失败文案统一中文可操作且重试恢复', async ({ page }) => {
  await signIn(page);
  const body = JSON.stringify({ logs: [{
    id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
    severityNumber: 9, severityText: 'INFO', body: 'hello log', serviceName: 'svc-a',
  }], total: 1 });
  let mode = 'badjson';
  await page.route('**/api/v2/observability/logs**', route => {
    if (new URL(route.request().url()).pathname.includes('/logs/stats')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
    }
    if (mode === 'badjson') return route.fulfill({ status: 200, contentType: 'application/json', body: '{not json' });
    if (mode === 'abort') return route.abort('failed');
    if (mode === '500empty') return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));

  for (const scenario of ['badjson', 'abort', '500empty']) {
    mode = scenario;
    await page.goto('/ui/logs');
    const alert = page.locator('[data-slot="log-query-error"] [role="alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('日志查询失败，请重试');
    expect(await alert.textContent()).not.toMatch(/JSON|Failed to fetch|Request failed|ERR_FAILED/);
    await expect(page.locator('[data-slot="log-search-loading"]')).toHaveCount(0);
  }
  mode = 'ok';
  await page.locator('[data-slot="log-query-run"]').click();
  await expect(page.locator('[data-slot="log-result-row"]')).toContainText('hello log');
  await expect(page.locator('[data-slot="log-query-error"]')).toHaveCount(0);
});

/** Traces 长名称夹具：根服务名/操作名/服务徽标都是不可断的长串。 */
const LONG_TRACE_VALUE = 'A'.repeat(160);
function longTrace(tag: string) {
  const now = Date.now() * 1_000_000;
  return { traceId: 'abcdef0123456789abcdef0123456789', spans: [
    { spanId: 'span-1', parentSpanId: '', name: 'GET /api/v2/observability/' + tag + '/' + LONG_TRACE_VALUE,
      kind: 'SPAN_KIND_SERVER', startTimeUnixNano: String(now), endTimeUnixNano: String(now + 1.2e9),
      serviceName: 'service-name-that-is-extremely-long-' + tag + '-' + LONG_TRACE_VALUE,
      status: { code: 'STATUS_CODE_ERROR' } },
    { spanId: 'span-2', parentSpanId: 'span-1', name: 'child ' + tag, kind: 'SPAN_KIND_INTERNAL',
      startTimeUnixNano: String(now + 2e8), endTimeUnixNano: String(now + 8e8),
      serviceName: 'svc-' + LONG_TRACE_VALUE + tag },
  ] };
}

/** 慢请求回来时不能把旧条件/旧结果写回 URL 和结果列表。 */
test('Traces 慢查询竞态由最后一次提交胜出', async ({ page }) => {
  await signIn(page);
  const calls: string[] = [];
  await page.route('**/api/v2/observability/traces**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    }
    if (u.pathname !== '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    }
    const svc = u.searchParams.get('service') || '';
    calls.push(svc);
    if (svc === 'svc-slow') await new Promise(r => setTimeout(r, 1600));
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ traces: [longTrace(svc)], total: 1 }) });
  });
  await page.goto('/ui/traces?service=svc-slow');
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await page.locator('[data-slot="trace-facet-option"]').filter({ hasText: 'svc-a' }).first().click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBeGreaterThan(1);
  await page.waitForTimeout(2000); // 等 svc-slow 的响应回来
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page.locator('[data-facet-key="service"] [data-slot="trace-facet-selected"]')).toContainText('svc-a');
  await expect(page.locator('[data-slot="trace-list-row"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="trace-list-row"]')).toContainText('svc-a-' + LONG_TRACE_VALUE.slice(0, 20));
  await expect(page.locator('[data-slot="trace-query-bar"][aria-busy="true"]')).toHaveCount(0);
});

/** 窄屏/宽屏都不被长名称撑破，Error 徽标在浅色达 AA。 */
test('Traces 长名称逐视口不溢出且错误徽标可读', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    }
    if (u.pathname !== '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ traces: [longTrace('one'), longTrace('two')], total: 2 }) });
  });
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/traces?service=svc-a');
    await expect(page.locator('[data-slot="trace-list-row"]')).toHaveCount(2);
    const geom = await page.evaluate(() => {
      const iw = innerWidth;
      return { iw, sw: document.documentElement.scrollWidth,
        wide: [...document.querySelectorAll('*')]
          .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right > iw + 2; })
          .map(e => e.tagName + ':' + (e.getAttribute('data-slot') || e.className.toString().slice(0, 40))),
        row: (() => { const e = document.querySelector('[data-slot="trace-list-row"]'); return e ? { sw: e.scrollWidth, cw: e.clientWidth } : null; })() };
    });
    expect(geom.sw, `${width}px 不应横向滚动`).toBeLessThanOrEqual(geom.iw);
    expect(geom.wide, `${width}px 不应把内容顶出视口`).toEqual([]);
    expect(geom.row!.sw, `${width}px 结果行不应内部溢出`).toBeLessThanOrEqual(geom.row!.cw + 2);
  }
  const badge = page.locator('[data-slot="trace-list-row"] span').filter({ hasText: /^Error$/ }).first();
  await expect(badge).toBeVisible();
  const contrast = await badge.evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0']).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const L1 = lum(getComputedStyle(e).backgroundColor), L2 = lum(getComputedStyle(e).color);
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

/** 首屏加载态与三类失败统一中文可操作文案，深色错误横幅用语义令牌。 */
test('Traces 加载态、中文失败文案与深色错误横幅', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  let mode = 'slow';
  await page.route('**/api/v2/observability/traces**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    }
    if (u.pathname !== '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    }
    if (mode === 'slow') {
      await new Promise(r => setTimeout(r, 900));
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [longTrace('ok')], total: 1 }) });
    }
    if (mode === 'badjson') return route.fulfill({ status: 200, contentType: 'application/json', body: '{not json' });
    if (mode === 'abort') return route.abort('failed');
    if (mode === '500empty') return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ traces: [longTrace('ok')], total: 1 }) });
  });
  await page.goto('/ui/traces?service=svc-a');
  const loading = page.locator('[data-slot="trace-search-loading"]');
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute('role', 'status');
  await expect(loading).toContainText('正在搜索…');
  await expect(page.locator('[data-slot="trace-list-row"]')).toHaveCount(1);
  await expect(loading).toHaveCount(0);
  await expect(page.locator('[data-slot="trace-query-bar"][aria-busy="true"]')).toHaveCount(0);

  for (const scenario of ['badjson', 'abort', '500empty']) {
    mode = scenario;
    await page.goto('/ui/traces?service=svc-a');
    const banner = page.locator('[data-slot="trace-query-error"] [role="alert"]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('链路查询失败，请重试');
    expect(await banner.textContent()).not.toMatch(/JSON|Failed to fetch|Request failed|ERR_FAILED/);
    expect(await banner.evaluate(e => getComputedStyle(e).borderColor)).toBe('rgb(153, 27, 27)');
    expect(await banner.evaluate(e => getComputedStyle(e).color)).toBe('rgb(252, 165, 165)');
  }
  mode = 'ok';
  await page.locator('[data-slot="traceql-run"]').click();
  await expect(page.locator('[data-slot="trace-list-row"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="trace-query-error"]')).toHaveCount(0);
});

/** Trace 详情夹具：长服务名/操作名、错误 span 与属性，覆盖深浅色与窄屏。 */
const DETAIL_TRACE_ID = 'abcdef1234567890abcdef1234567890';
const DETAIL_LONG = 'A'.repeat(140);
function detailTraceFixture() {
  const now = Date.now() * 1_000_000;
  const spans = Array.from({ length: 8 }, (_, i) => ({
    traceId: DETAIL_TRACE_ID, spanId: 'span-' + i, parentSpanId: i === 0 ? '' : 'span-' + (i - 1),
    name: (i % 2 ? 'GET /api/v2/observability/' : 'svc-operation-') + i + '-' + DETAIL_LONG,
    kind: i === 0 ? 'SPAN_KIND_SERVER' : 'SPAN_KIND_INTERNAL',
    startTimeUnixNano: String(now + i * 1e8), endTimeUnixNano: String(now + (i + 1) * 1e8 + 5e7),
    serviceName: 'service-name-that-is-extremely-long-' + i + '-' + DETAIL_LONG,
    status: { code: i === 3 ? 'STATUS_CODE_ERROR' : 'STATUS_CODE_UNSET' },
    attributes: [{ key: 'http.route', value: { stringValue: '/api/v2/observability/' + DETAIL_LONG } }],
  }));
  return { traceId: DETAIL_TRACE_ID, durationNano: '900000000', spanCount: 8, serviceCount: 3,
    rootServiceName: spans[0]!.serviceName, rootSpanName: spans[0]!.name, spans };
}
async function mockDetailTrace(page: Page) {
  const fixture = detailTraceFixture();
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [fixture], total: 1 }) });
    }
    if (u.pathname === '/api/v2/observability/traces/' + DETAIL_TRACE_ID) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
    }
    if (u.pathname === '/api/v2/observability/traces/services') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  return fixture;
}
const openDetailTrace = (page: Page) => page.goto(`/ui/traces?traceID=${DETAIL_TRACE_ID}`);

/** 详情视图的小字、时长标签与错误徽标在深浅色都达到 AA，行分割线用语义令牌。 */
test('Trace 详情小字/时长标签/错误徽标对比度收敛', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mockDetailTrace(page);
  await openDetailTrace(page);
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });

  const contrastOf = (sel: string) => page.locator(sel).first().evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) || ['0']).map(Number);
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    let bg = 'rgb(255,255,255)';
    let n: Element | null = e;
    while (n) {
      const c = getComputedStyle(n).backgroundColor;
      if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; }
      n = n.parentElement;
    }
    const L1 = lum(bg), L2 = lum(getComputedStyle(e).color);
    return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  });
  expect(await contrastOf('[data-slot="trace-minimap"] span')).toBeGreaterThanOrEqual(4.5);
  expect(await contrastOf('[role="dialog"] .rounded.bg-canvas.px-1')).toBeGreaterThanOrEqual(4.5);
  const badge = page.locator('span').filter({ hasText: /error spans$/ }).first();
  await expect(badge).toBeVisible();
  expect(await badge.evaluate(e => getComputedStyle(e).color)).toBe('rgb(252, 165, 165)');
  expect(await page.locator('[role="dialog"] [class*="text-ink-faint"]').count()).toBe(0);
  expect(await page.locator('div[role="button"][aria-expanded]').first().evaluate(e => getComputedStyle(e).borderBottomColor))
    .toBe('rgb(51, 65, 85)');

  await page.evaluate(() => localStorage.setItem('userTheme', 'light'));
  await openDetailTrace(page);
  await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
  expect(await contrastOf('[data-slot="trace-minimap"] span')).toBeGreaterThanOrEqual(4.5);
  expect(await contrastOf('[role="dialog"] .rounded.bg-canvas.px-1')).toBeGreaterThanOrEqual(4.5);
});

/** 390px 下关闭按钮可达、虚拟列表有可用高度，span 行可键盘展开。 */
test('Trace 详情窄屏布局与 span 行键盘展开', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDetailTrace(page);
  await openDetailTrace(page);
  const close = page.getByRole('button', { name: 'Close trace detail' });
  await expect(close).toBeVisible({ timeout: 15_000 });
  // 抽屉有入场动画，等布局稳定再量几何，避免把动画中间态当成溢出
  await expect.poll(async () => {
    const box = await close.boundingBox();
    return box ? box.x + box.width : Number.POSITIVE_INFINITY;
  }, { timeout: 10_000 }).toBeLessThanOrEqual(390);
  const h3 = page.locator('[role="dialog"] h3');
  expect(await h3.locator('[title]').count()).toBeGreaterThanOrEqual(2);
  expect((await h3.locator('[title]').first().getAttribute('title'))).toContain('service-name-that-is-extremely-long');

  const geom = await page.evaluate(() => {
    const iw = innerWidth;
    const scroller = document.querySelector('div.overflow-y-auto.overflow-x-hidden');
    // 可横向滚动的视图 tab 不算被裁掉
    const wide = [...document.querySelectorAll('*')].filter(e => {
      const r = e.getBoundingClientRect();
      if (!(r.width > 0 && r.left >= 0 && r.right > iw + 2)) return false;
      let n: Element | null = e;
      while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
      return true;
    }).map(e => e.tagName + ':' + e.className.toString().slice(0, 40));
    return { iw, sw: document.documentElement.scrollWidth, wide,
      scroller: scroller ? Math.round(scroller.getBoundingClientRect().height) : 0,
      rows: document.querySelectorAll('div[role="button"][aria-expanded]').length };
  });
  expect(geom.sw).toBeLessThanOrEqual(geom.iw);
  expect(geom.wide).toEqual([]);
  expect(geom.scroller).toBeGreaterThanOrEqual(200);
  expect(geom.rows).toBeGreaterThanOrEqual(4);

  const row = page.locator('div[role="button"][aria-expanded]').first();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
});

/** 窄屏底部分栏给足列表高度、隐藏鸟瞰图，桌面仍沿用 360 契约。 */
test('Trace 详情底部分栏窄屏自适应且桌面高度不变', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('otel_admin_trace_detail_layout', 'bottom'));
  await mockDetailTrace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openDetailTrace(page);
  const pane = page.locator('[data-slot="trace-bottom-pane"]');
  await expect(pane).toBeVisible({ timeout: 15_000 });
  const narrow = await pane.evaluate(e => ({ h: Math.round(e.getBoundingClientRect().height),
    value: document.querySelector('[data-slot="trace-bottom-resize"]')?.getAttribute('aria-valuenow') }));
  expect(narrow.h).toBeGreaterThanOrEqual(600);
  expect(narrow.value).toBe(String(narrow.h));
  await expect(page.locator('[data-slot="trace-minimap"]')).toBeHidden();
  const scroller = await page.locator('div.overflow-y-auto.overflow-x-hidden').evaluate(e => e.getBoundingClientRect().height);
  expect(scroller).toBeGreaterThanOrEqual(200);

  await page.setViewportSize({ width: 1600, height: 1000 });
  await openDetailTrace(page);
  await expect(pane).toBeVisible();
  const wide = await pane.evaluate(e => Math.round(e.getBoundingClientRect().height));
  expect(wide).toBe(360);
  await expect(page.locator('[data-slot="trace-minimap"]')).toHaveCount(1);
});

/** Services 页夹具：不可断长服务名 + 标签，覆盖深浅色与窄屏。 */
const SERVICES_LONG = 'A'.repeat(120);
const SERVICES_APPS = { apps: [{ id: 'app-1', name: 'alpha' }, { id: 'app-2', name: 'beta' }], total: 2 };
const SERVICES_FIXTURE = [1, 2, 3].map(i => ({
  id: 's' + i, app_id: 'app-1', app_name: 'alpha',
  service_name: 'service-name-that-is-extremely-long-' + i + '-' + SERVICES_LONG,
  description: 'description ' + SERVICES_LONG,
  tags: { env: 'prod', team: 'observability-' + SERVICES_LONG },
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-14T00:00:00Z',
  instance_count: i % 2 ? 2 : 0, online_count: i % 2 ? 1 : 0, has_config: i % 2 === 0,
}));
async function mockServices(page: Page) {
  await page.route('**/api/v2/apps**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ app_id: 'app-1', services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SERVICES_APPS) });
  });
  await page.route('**/api/v2/services**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
}

/** Services 页 9–11px 小字在深浅色都达到 AA，选中名用语义色。 */
test('Services 页深浅色小字对比度与语义色收敛', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await mockServices(page);
  await page.goto('/ui/services');
  await expect(page.getByRole('textbox', { name: 'Search services' })).toBeVisible({ timeout: 15_000 });

  const fails = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,label,p,h3,h4,div')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => {
        const fg = parse(getComputedStyle(e).color);
        if (!fg) return null;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a);
        return { t: e.textContent?.trim().slice(0, 30), r: (x + 0.05) / (y + 0.05) };
      }).filter(x => x && x.r < 4.5);
  });
  expect(await fails()).toEqual([]);
  expect(await page.locator('div.flex-1.flex.flex-col.gap-2\\.5 [class*="text-ink-faint"]').count()).toBe(0);
  const selected = page.locator('span').filter({ hasText: 'service-name-that-is-extremely-long' }).first();
  expect(await selected.evaluate(e => getComputedStyle(e).color)).toBe('rgb(191, 219, 254)');

  await page.evaluate(() => localStorage.setItem('userTheme', 'light'));
  await page.goto('/ui/services');
  await expect(page.getByRole('textbox', { name: 'Search services' })).toBeVisible({ timeout: 15_000 });
  expect(await fails()).toEqual([]);
});

/** 窄屏两栏堆叠、无横向裁切，搜索框可访问名与筛选生效。 */
test('Services 页窄屏两栏堆叠与搜索可访问名', async ({ page }) => {
  await signIn(page);
  await mockServices(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/services');
    await expect(page.getByRole('textbox', { name: 'Search services' })).toBeVisible({ timeout: 15_000 });
    const geom = await page.evaluate(() => {
      const host = [...document.querySelectorAll('div')].find(e => (e.className || '').toString().includes('flex-1 flex flex-col gap-2.5'));
      const iw = innerWidth;
      return { iw, sw: document.documentElement.scrollWidth,
        cols: host ? [...host.children].map(e => Math.round(e.getBoundingClientRect().width)) : [],
        wide: [...document.querySelectorAll('*')].filter(e => {
          const r = e.getBoundingClientRect();
          if (!(r.width > 0 && r.left >= 0 && r.right > iw + 2)) return false;
          let n: Element | null = e;
          while (n) { if (getComputedStyle(n).overflowX === 'auto' || getComputedStyle(n).overflowX === 'hidden') return false; n = n.parentElement; }
          return true;
        }).length };
    });
    expect(geom.sw, `${width}px 不应横向滚动`).toBeLessThanOrEqual(geom.iw);
    expect(geom.wide, `${width}px 不应裁掉内容`).toBe(0);
    expect(geom.cols.length).toBe(2);
    expect(Math.min(...geom.cols), `${width}px 详情栏不应被挤成窄条`).toBeGreaterThanOrEqual(width < 1024 ? 300 : 250);
  }
  const search = page.getByRole('textbox', { name: 'Search services' });
  await search.fill('extremely-long-2');
  await page.waitForTimeout(250);
  await expect(page.locator('button').filter({ hasText: /service-name-that-is-extremely-long/ })).toHaveCount(1);
});

/** 失败 toast 给中文可操作文案，加载中有 aria-busy，重试恢复。 */
test('Services 页失败文案、加载态与就地重试', async ({ page }) => {
  await signIn(page);
  await mockServices(page);
  let fail = true;
  await page.route('**/api/v2/apps/app-1/services**', async route => {
    if (fail) await new Promise(r => setTimeout(r, 700));
    return fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
      : route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ app_id: 'app-1', services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) });
  });
  await page.goto('/ui/services');
  await expect(page.locator('[aria-busy="true"]')).toBeVisible();
  await expect(page.getByText('服务列表加载失败，请重试')).toBeVisible({ timeout: 15_000 });
  expect(await page.locator('body').innerText()).not.toMatch(/Failed to load services|boom/);
  fail = false;
  await page.locator('button[title="Refresh"]').click();
  await expect(page.locator('button').filter({ hasText: /service-name-that-is-extremely-long/ }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
});

/** Instances 页夹具：长 agent id / 主机名 / 标签，覆盖深浅色与窄屏。 */
const INSTANCES_LONG = 'A'.repeat(120);
const INSTANCES_APPS = { apps: [{ id: 'app-1', name: 'alpha' }, { id: 'app-2', name: 'beta' }], total: 2 };
const INSTANCES_FIXTURE = [1, 2, 3].map(i => ({
  agent_id: 'agent-' + i + '-' + INSTANCES_LONG, app_id: 'app-1', app_name: 'alpha',
  service_name: 'service-' + INSTANCES_LONG, hostname: 'host-' + i + '-' + INSTANCES_LONG,
  ip: '10.0.0.' + i, version: '1.2.3', pid: 1000 + i, start_time: Date.now() - 3600000,
  labels: { env: 'prod', zone: 'zone-' + INSTANCES_LONG }, status: { state: 'online' },
  registered_at: Date.now() - 7200000, last_heartbeat: Date.now(),
}));
async function mockInstances(page: Page) {
  await page.route('**/api/v2/instances**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/instances') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ instances: INSTANCES_FIXTURE, total: INSTANCES_FIXTURE.length }) });
    }
    if (u.pathname === '/api/v2/instances/stats') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"total":3,"online":3,"offline":0,"by_app":{"app-1":3},"by_service":{}}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/v2/apps**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ app_id: 'app-1', services: [
          { id: 's1', app_id: 'app-1', service_name: 'service-' + INSTANCES_LONG,
            description: '', tags: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-14T00:00:00Z',
            instance_count: 3, online_count: 3 },
        ], total: 1 }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INSTANCES_APPS) });
  });
  await page.route('**/api/v2/tasks**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"tasks":[],"has_more":false}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
}

/** Instances 页 8–11px 小字在深浅色都达到 AA，状态徽标用语义色。 */
test('Instances 页深浅色小字与状态色收敛', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await mockInstances(page);
  await page.goto('/ui/instances');
  await expect(page.getByRole('textbox', { name: 'Search instances' })).toBeVisible({ timeout: 15_000 });
  const fails = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,label,p,h3,h4,code,div')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => {
        const fg = parse(getComputedStyle(e).color);
        if (!fg) return null;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a);
        return { t: e.textContent?.trim().slice(0, 30), r: (x + 0.05) / (y + 0.05) };
      }).filter(x => x && x.r < 4.5);
  });
  expect(await fails()).toEqual([]);
  expect(await page.locator('div.flex-1.flex.flex-col.gap-2\\.5 [class*="text-ink-faint"]').count()).toBe(0);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => localStorage.setItem('userTheme', t), theme);
    await page.goto('/ui/instances');
    await expect(page.getByRole('textbox', { name: 'Search instances' })).toBeVisible({ timeout: 15_000 });
    expect(await fails()).toEqual([]);
  }
});

/** 窄屏两栏堆叠、搜索可访问名与复制按钮键盘可达。 */
test('Instances 页窄屏堆叠与控件可访问名', async ({ page }) => {
  await signIn(page);
  await mockInstances(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/instances');
    await expect(page.getByRole('textbox', { name: 'Search instances' })).toBeVisible({ timeout: 15_000 });
    const geom = await page.evaluate(() => {
      const host = [...document.querySelectorAll('div')].find(e => (e.className || '').toString().includes('flex-1 flex flex-col gap-2.5'));
      const iw = innerWidth;
      return { iw, sw: document.documentElement.scrollWidth,
        cols: host ? [...host.children].map(e => Math.round(e.getBoundingClientRect().width)) : [],
        wide: [...document.querySelectorAll('*')].filter(e => {
          const r = e.getBoundingClientRect();
          if (!(r.width > 0 && r.left >= 0 && r.right > iw + 2)) return false;
          let n: Element | null = e;
          while (n) { const ox = getComputedStyle(n).overflowX; if (ox === 'auto' || ox === 'hidden') return false; n = n.parentElement; }
          return true;
        }).length };
    });
    expect(geom.sw).toBeLessThanOrEqual(geom.iw);
    expect(geom.wide).toBe(0);
    expect(geom.cols.length).toBe(2);
    expect(Math.min(...geom.cols)).toBeGreaterThanOrEqual(width < 1024 ? 300 : 250);
  }
  await expect(page.getByRole('button', { name: 'Copy agent ID' })).toHaveCount(1);
  const search = page.getByRole('textbox', { name: 'Search instances' });
  await search.fill('host-2');
  await page.waitForTimeout(250);
  await expect(page.locator('button').filter({ hasText: /host-2/ })).toHaveCount(1);
});

/** 失败文案/加载态/就地重试，以及既有 generation 防竞态不退化。 */
test('Instances 页中文失败文案、加载态与竞态收敛', async ({ page }) => {
  await signIn(page);
  await mockInstances(page);
  let fail = true;
  await page.route('**/api/v2/instances**', async route => {
    if (new URL(route.request().url()).pathname !== '/api/v2/instances') return route.continue();
    if (fail) await new Promise(r => setTimeout(r, 700));
    return fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
      : route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ instances: INSTANCES_FIXTURE, total: INSTANCES_FIXTURE.length }) });
  });
  await page.goto('/ui/instances');
  await expect(page.locator('[aria-busy="true"]')).toBeVisible();
  await expect(page.getByText('实例列表加载失败，请重试')).toBeVisible({ timeout: 15_000 });
  expect(await page.locator('body').innerText()).not.toMatch(/Failed to load instances|boom/);
  fail = false;
  await page.locator('button[title="Refresh"]').click();
  await expect(page.locator('button').filter({ hasText: /host-1/ }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
});

/** Tasks 页签的 9px 标签与状态色在深浅色/窄屏达 AA。 */
test('Instance Tasks 页签小字与状态色可读', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await mockInstances(page);
  await page.route('**/api/v2/tasks**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ tasks: [{ task_id: 'task-1-' + INSTANCES_LONG, agent_id: INSTANCES_FIXTURE[0]!.agent_id,
      task_type: 'diagnose', status: 'completed', created_at_millis: Date.now() - 60000 }], has_more: false }) }));
  for (const width of [390, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/instances');
    await page.locator('button').filter({ hasText: /Tasks/ }).last().click();
    await expect(page.getByText('1 tasks')).toBeVisible({ timeout: 15_000 });
    const d = await page.evaluate(() => {
      const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
      const lum = (c: number[]) => {
        const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
      };
      const bg = (e: Element) => {
        let n: Element | null = e;
        while (n) {
          const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
          if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
          n = n.parentElement;
        }
        return [255, 255, 255];
      };
      const iw = innerWidth;
      return { fails: [...document.querySelectorAll('span,button,label,p,h3,h4,code,div')]
        .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
        .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0; const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
        .filter(r => r < 4.5), sw: document.documentElement.scrollWidth, iw };
    });
    expect(d.fails).toEqual([]);
    expect(d.sw).toBeLessThanOrEqual(d.iw);
  }
});

/** Storage 页夹具，可覆盖按天用量/索引列表的畸形响应。 */
const STORAGE_STATUS = { provider: 'elasticsearch', version: '8.12.1', enabled: true, indices: [] as unknown[] };
const STORAGE_HEALTH = { healthy: true, latency_ms: 12 };
const STORAGE_DISK = { totalBytes: 1e12, usedBytes: 4.2e11, availableBytes: 5.8e11 };
const STORAGE_DAILY = { points: Array.from({ length: 7 }, (_, i) => ({ date: '2026.12.' + (10 + i),
  bySignal: { traces: 1000 + i, metrics: 500 + i, logs: 2000 + i },
  byApp: { 'app-1': 1000 + i, 'app-2': 2000 + i } })) };
async function mockStorage(page: Page, overrides: { daily?: unknown; status?: unknown; disk?: unknown } = {}) {
  await page.route('**/api/v2/observability/admin/disk-usage**', route =>
    new URL(route.request().url()).pathname.includes('/daily')
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(overrides.daily ?? STORAGE_DAILY) })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(overrides.disk ?? STORAGE_DISK) }));
  await page.route('**/api/v2/observability/admin/status**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(overrides.status ?? STORAGE_STATUS) }));
  await page.route('**/api/v2/observability/admin/health**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_HEALTH) }));
  await page.route('**/api/v2/apps**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"apps":[{"id":"app-1","name":"alpha"}],"total":1}' }));
}

/** 畸形按天用量/索引列表不再整页白屏，非法 JSON 给中文可操作文案。 */
test('Storage 畸形数据不白屏且错误文案为中文', async ({ page }) => {
  await signIn(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  let shape: unknown = STORAGE_DAILY;
  // mockStorage 先注册；Playwright 路由后注册优先，动态 daily 路由放在后面覆盖。
  await mockStorage(page);
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: typeof shape === 'string' ? shape : JSON.stringify(shape) }));
  for (const s of [{}, null, [], { points: null }, { points: 'oops' }, { points: {} },
    { points: [null] }, { points: [{}] }, { points: [{ date: null, bySignal: 'oops', byApp: [] }] }] as unknown[]) {
    shape = s;
    await page.goto('/ui/storage');
    await expect(page.getByRole('button', { name: '刷新' })).toBeVisible({ timeout: 15_000 });
    expect(await page.locator('body').innerText()).not.toContain('页面加载失败');
    expect(await page.locator('[role="alert"]').count(), JSON.stringify(s)).toBe(0);
  }
  shape = '{not json';
  await page.goto('/ui/storage');
  const banner = page.locator('[role="alert"]').filter({ hasText: '按天用量加载失败，请重试' });
  await expect(banner).toBeVisible({ timeout: 15_000 });
  expect(await banner.textContent()).not.toMatch(/JSON|Failed to load|ERR_/);
  await banner.getByRole('button', { name: '关闭' }).click();
  await expect(banner).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** 磁盘接口失败时占位符达 AA，深浅色小字与窄屏几何都不退化。 */
test('Storage 占位符对比度与深浅色窄屏几何', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await mockStorage(page);
  let failDisk = true;
  await page.route('**/api/v2/observability/admin/disk-usage**', route => {
    if (new URL(route.request().url()).pathname.includes('/daily')) return route.continue();
    return failDisk
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-disk"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_DISK) });
  });
  const contrast = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,p,div,td,th')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
      .filter(r => r < 4.5);
  });
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/ui/storage');
    await expect(page.getByRole('button', { name: '刷新' })).toBeVisible({ timeout: 15_000 });
    expect(await contrast()).toEqual([]);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(sw).toBeLessThanOrEqual(width);
  }
  await page.evaluate(() => localStorage.setItem('userTheme', 'light'));
  await page.goto('/ui/storage');
  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible({ timeout: 15_000 });
  expect(await contrast()).toEqual([]);
  failDisk = false;
  await page.getByRole('button', { name: '刷新' }).click();
  await expect(page.getByText('391.2 GB / 931.3 GB')).toBeVisible({ timeout: 15_000 });
});

/** 应用筛选/时间范围/刷新与深色错误横幅的既有交互不退化。 */
test('Storage 筛选交互与深色错误横幅语义令牌', async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('userTheme', 'dark'));
  await mockStorage(page);
  let dailyCalls = 0, dailyFail = true;
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => {
    dailyCalls += 1;
    return dailyFail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-daily"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_DAILY) });
  });
  await page.goto('/ui/storage');
  const banner = page.locator('[role="alert"]').filter({ hasText: 'boom-daily' });
  await expect(banner).toBeVisible({ timeout: 15_000 });
  expect(await banner.evaluate(e => getComputedStyle(e).borderColor)).toBe('rgb(153, 27, 27)');
  expect(await banner.evaluate(e => getComputedStyle(e).color)).toBe('rgb(252, 165, 165)');
  await banner.getByRole('button', { name: '关闭' }).click();

  const before = dailyCalls;
  await page.getByRole('button', { name: '14 天' }).click();
  await expect.poll(() => dailyCalls, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(await page.getByRole('button', { name: '14 天' }).getAttribute('aria-pressed')).toBe('true');
  await expect(page.getByRole('combobox', { name: 'Filter by app' })).toBeVisible();
  dailyFail = false;
  await page.getByRole('button', { name: '刷新' }).click();
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

const TENANTS_OK = {
  tenants: [{
    id: 'tenant-1', name: 'acme', description: 'Primary tenant',
    status: 'active', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-14T00:00:00Z',
  }],
  total: 1,
};

/** 先注册通用租户 mock，后注册更具体的 /keys 路由（Playwright 路由后注册优先）。 */
async function mockTenants(page: Page, failList = false) {
  await page.route('**/api/v2/tenants**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/keys')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"keys":[{"id":"k1","name":"key-1","key_type":"tk","key_prefix":"sk_live_","status":"active"}],"total":1}' });
    }
    if (path.endsWith('/apps')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"apps":[],"total":0}' });
    }
    if (path === '/api/v2/tenants') {
      return failList
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-tenants"}' })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TENANTS_OK) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

/** 列表加载失败是可操作的错误态与重试，不是误导性的「无租户」空态。 */
test('Tenants 列表失败显示友好错误与重试并可恢复', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await mockTenants(page);
  await page.route('**/api/v2/tenants', route => fail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-tenants"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TENANTS_OK) }));
  await page.goto('/ui/tenants');
  const banner = page.locator('[role="alert"]').filter({ hasText: '租户列表加载失败，请重试' });
  await expect(banner).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('No tenants');
  expect(await page.locator('body').innerText()).not.toContain('boom-tenants');
  expect(await page.locator('tbody tr').count()).toBe(0);
  fail = false;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  await expect(page.getByText('acme', { exact: true })).toBeVisible();
});

/** 深浅色/逐视口的小字对比度与几何不退化。 */
test('Tenants 深浅色对比度与逐视口几何', async ({ page }) => {
  await signIn(page);
  await mockTenants(page);
  const contrast = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,label,p,h3,code,div,td,th')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
      .filter(r => r < 4.5);
  });
  for (const dark of [false, true]) {
    await page.addInitScript(d => {
      if (d) localStorage.setItem('userTheme', 'dark');
      else localStorage.setItem('userTheme', 'light');
    }, dark);
    for (const width of [390, 768, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/ui/tenants');
      await expect(page.getByRole('button', { name: '+ New Tenant' })).toBeVisible();
      await expect(page.getByText('acme', { exact: true })).toBeVisible();
      expect(await contrast(), `dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 两个模态都有初始焦点、Tab 循环、Esc 关闭与焦点归还；窄屏不贴边。 */
test('Tenants 模态键盘边界与窄屏几何', async ({ page }) => {
  await signIn(page);
  await mockTenants(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/ui/tenants');
  const trigger = page.getByRole('button', { name: '+ New Tenant' });
  await trigger.click();
  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(e => e.contains(document.activeElement)), `Tab ${i}`).toBe(true);
  }
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
  const formWidth = await dialog.evaluate(e => Math.round(e.getBoundingClientRect().width));
  expect(formWidth).toBeLessThanOrEqual(390 - 32);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('visible');

  const keysTrigger = page.getByRole('button', { name: 'Keys' }).first();
  await keysTrigger.click();
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  expect(await dialog.getAttribute('aria-label')).toContain('API keys');
  await expect(page.getByRole('textbox', { name: 'Key name' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Type' })).toBeVisible();
  const keysWidth = await dialog.evaluate(e => Math.round(e.getBoundingClientRect().width));
  expect(keysWidth).toBeLessThanOrEqual(390 - 32);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(e => e.contains(document.activeElement)), `Keys Tab ${i}`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(keysTrigger).toBeFocused();
});

const APPS_OK = { apps: [{ id: 'app-1', name: 'acme', description: 'Primary app',
  token: 'tk_0123456789abcdef', created_at: '2026-12-01T00:00:00Z', status: 'active' }], total: 1 };
const APPS_LONG = { apps: [{ id: 'app-1', name: 'app-' + 'A'.repeat(120), description: 'desc',
  token: 'tk_' + 'B'.repeat(110), created_at: '2026-12-01T00:00:00Z', status: 'active' }], total: 1 };

/** 通用 apps mock 先注册，具体 /api/v2/apps 路由后注册（Playwright 后注册优先）。 */
async function mockApps(page: Page, body = APPS_OK) {
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname === '/api/v2/apps'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
}

/** 列表加载失败是可操作的错误态与就地重试，不是误导性的「没有应用」空态。 */
test('Applications 列表失败显示友好错误与重试并可恢复', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await mockApps(page);
  await page.route('**/api/v2/apps', route => fail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-apps"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(APPS_OK) }));
  await page.goto('/ui/apps');
  const banner = page.locator('[role="alert"]').filter({ hasText: '应用列表加载失败，请重试' });
  await expect(banner).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('No Applications Found');
  expect(await page.locator('body').innerText()).not.toContain('boom-apps');
  expect(await page.locator('[data-slot="page-state-empty"]').count()).toBe(0);
  fail = false;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('acme', { exact: true })).toBeVisible();
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

/** 深浅色/逐视口的小字对比度与超长值几何不退化。 */
test('Applications 深浅色对比度与逐视口几何', async ({ page }) => {
  await signIn(page);
  await mockApps(page, APPS_LONG);
  const contrast = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,label,p,h3,code,div,td,th')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
      .filter(r => r < 4.5);
  });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 768, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/ui/apps');
      await expect(page.getByRole('button', { name: /Create App/ }).first()).toBeVisible();
      await expect(page.locator('tbody tr')).toHaveCount(1);
      expect(await contrast(), `dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 两个模态的初始焦点/Tab/Esc/可访问名/窄屏几何，且不影响既有配置抽屉。 */
test('Applications 模态键盘边界与配置抽屉共存', async ({ page }) => {
  await signIn(page);
  await mockApps(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/ui/apps');
  const create = page.getByRole('button', { name: /Create App/ }).first();
  await create.click();
  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  expect(await dialog.getAttribute('aria-label')).toBe('Create application');
  await expect(page.getByRole('textbox', { name: 'App Name *' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Description' })).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(e => e.contains(document.activeElement)), `Tab ${i}`).toBe(true);
  }
  const w = await dialog.evaluate(e => Math.round(e.getBoundingClientRect().width));
  expect(w).toBeLessThanOrEqual(390 - 32);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(create).toBeFocused();

  const token = page.locator('button[aria-label="Manage Token"]').first();
  await token.click();
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  expect(await dialog.getAttribute('aria-label')).toContain('Manage token');
  await expect(page.getByRole('textbox', { name: 'Set Custom Token' })).toBeVisible();
  const tw = await dialog.evaluate(e => Math.round(e.getBoundingClientRect().width));
  expect(tw).toBeLessThanOrEqual(390 - 32);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(token).toBeFocused();

  const configure = page.locator('button[aria-label="Configure"]').first();
  await configure.click();
  const drawer = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate(e => e.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});

const DASHBOARD_OK = { total_apps: 3, online_instances: 2, total_instances: 4,
  total_services: 5, pending_tasks: 1, running_tasks: 2 };

/** 统计卡、口径标注、健康度胶囊与折叠旧区块在深浅色/逐视口都达 AA。 */
test('Dashboard 深浅色小字与状态色收敛', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/dashboard/overview**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DASHBOARD_OK) }));
  const contrast = () => page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element) => {
      let n: Element | null = e;
      while (n) {
        const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    return [...document.querySelectorAll('span,button,label,p,h3,h4,code,div,td,th')]
      .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
      .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
        const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
      .filter(r => r < 4.5);
  });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/dashboard');
      await expect(page.locator('[data-slot="dashboard-stat-card"]')).toHaveCount(4);
      await expect(page.locator('[data-slot="overview-pill"]').first()).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-slot="dashboard-legacy-toggle"]')).toHaveAttribute('aria-expanded', 'false');
      expect(await contrast(), `collapsed dark=${dark} width=${width}`).toEqual([]);
      await page.locator('[data-slot="dashboard-legacy-toggle"]').click();
      await expect(page.getByText('Quick Actions')).toBeVisible();
      expect(await contrast(), `expanded dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 概览失败保留错误信封/request_id/重试，但不再用全 0 统计卡冒充真实数据。 */
test('Dashboard 概览失败不显示误导零值且可重试恢复', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await page.route('**/api/v2/dashboard/overview**', route => fail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-dashboard"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DASHBOARD_OK) }));
  await page.goto('/ui/dashboard');
  const banner = page.locator('[data-slot="dashboard-error"] [role="alert"]');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('boom-dashboard');
  expect(await banner.textContent()).toMatch(/\([0-9a-f-]{8,}\)/); // request_id 契约不变
  await expect(page.locator('[data-slot="dashboard-stats-unavailable"]')).toBeVisible();
  await expect(page.locator('[data-slot="dashboard-stat-card"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="page-state-error"]')).toHaveCount(0);
  fail = false;
  await banner.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('[data-slot="dashboard-stat-card"]')).toHaveCount(4);
  await expect(page.locator('[data-slot="dashboard-stats-unavailable"]')).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(page.locator('[data-slot="dashboard-stats-scope"]')).toContainText('不随顶部应用筛选变化');
});

/** 统计卡是键盘可达的按钮：Tab 能看到焦点环，折叠开关语义与旧区块层次不变。 */
test('Dashboard 统计卡键盘焦点环与旧区块折叠语义', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/dashboard/overview**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DASHBOARD_OK) }));
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/ui/dashboard');
  await expect(page.locator('[data-slot="dashboard-stat-card"]')).toHaveCount(4);
  const toggle = page.locator('[data-slot="dashboard-legacy-toggle"]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Quick Actions')).toHaveCount(0);
  let focused = false;
  for (let i = 0; i < 40 && !focused; i++) {
    await page.keyboard.press('Tab');
    focused = await page.evaluate(() => document.activeElement?.getAttribute('data-slot') === 'dashboard-stat-card');
  }
  expect(focused, '统计卡可被 Tab 到达').toBe(true);
  // transition-shadow 会让焦点环的 box-shadow 有 150ms 中间态，轮询等它落定。
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow),
    { timeout: 5_000 }).toContain('rgb(59, 130, 246)');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Quick Actions')).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Quick Actions')).toHaveCount(0);
});

const INSTR_RULE = {
  rule_id: 'rule-1', name: 'rule-' + 'A'.repeat(110), description: 'desc',
  app_id: 'app-1', service_name: 'svc-1', scope_type: 'service',
  class_name: 'com.example.' + 'B'.repeat(110), method_name: 'handle',
  instrument_type: 'span', desired_state: 'active',
  created_at_millis: 1764550000000, updated_at_millis: Date.now() - 86400000,
  // 故意只给部分计数字段，检验页面不把 NaN 写进文案
  summary: { status: 'active', applied_targets: 1, total_targets: 1 }, recent_audits: [],
};
const INSTR_SNAPSHOT = { rule_id: 'rule-1', desired_state: 'active', generated_at_millis: Date.now(),
  summary: { total_targets: 1, reachable_targets: 1, offline_targets: 0, snapshot_available_targets: 1,
    runtime_found_targets: 1, effective_targets: 1, drifted_targets: 0, missing_targets: 0,
    stale_targets: 0, refresh_failed_targets: 0, instrumentation_unavailable_targets: 0,
    enhancement_unavailable_targets: 0 }, targets: [] };

/** 受控夹具：单选 App/Service、规则、目标、运行时快照。通用路由先注册，具体路由后注册。 */
async function mockInstrumentation(page: Page) {
  await page.addInitScript(() => localStorage.removeItem('otel_admin_selected_app_id'));
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"app_id":"app-1","services":[{"service_name":"svc-1","instance_count":2}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme","service_count":1}],"total":1}' }));
  await page.route('**/api/v2/instances**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/api/v2/instrumentation/rules**', route => {
    const u = new URL(route.request().url()).pathname;
    if (u.endsWith('/targets')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"targets":[],"total":0}' });
    if (u.includes('/runtime-snapshot')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INSTR_SNAPSHOT) });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ rules: [INSTR_RULE], total: 1 }) });
  });
}

/** 窄屏两栏堆叠、详情可读，控件可访问名与页签语义不退化。 */
test('Instrumentation 窄屏两栏堆叠与可访问名', async ({ page }) => {
  await signIn(page);
  await mockInstrumentation(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/ui/instrumentation');
    await expect(page.getByRole('textbox', { name: 'Search rules' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Targets' })).toBeVisible();
    const g = await page.evaluate(() => {
      const left = [...document.querySelectorAll('div')].find(e => e.className?.includes?.('max-h-[45vh]'));
      const right = left?.nextElementSibling;
      const l = left?.getBoundingClientRect(), r = right?.getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, left: l ? Math.round(l.width) : 0,
        right: r ? Math.round(r.width) : 0, stacked: !!l && !!r && r.top >= l.bottom - 2,
        heading: Math.round(document.querySelector('h3')?.getBoundingClientRect().width || 0) };
    });
    expect(g.sw).toBeLessThanOrEqual(width);
    expect(g.right, `width=${width}`).toBeGreaterThan(300);
    expect(g.heading, `width=${width}`).toBeGreaterThan(100);
    if (width < 1024) expect(g.stacked, `width=${width}`).toBe(true);
    else expect(g.stacked).toBe(false);
  }
});

const INSTR_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element) => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  return [...document.querySelectorAll('span,button,label,p,h1,h2,h3,h4,code,div,td,th,input,a')]
    .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
      const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/** 深浅色 × 四个详情页签的小字/状态色都达 AA。 */
test('Instrumentation 深浅色与详情页签对比度收敛', async ({ page }) => {
  await signIn(page);
  await mockInstrumentation(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.goto('/ui/instrumentation');
    await expect(page.getByRole('tab', { name: 'Targets' })).toBeVisible();
    for (const tab of ['Targets', 'Runtime', 'Config & Op', 'Audit']) {
      await page.getByRole('tab', { name: tab }).click();
      await page.waitForTimeout(120);
      expect(await page.evaluate(INSTR_CONTRAST), `dark=${dark} tab=${tab}`).toEqual([]);
    }
  }
});

/** 规则列表失败是中文可操作错误态，不再误报空态；畸形计数不写 NaN。 */
test('Instrumentation 规则失败中文错误与重试且不暴露 NaN', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await mockInstrumentation(page);
  await page.route('**/api/v2/instrumentation/rules**', route => {
    const u = new URL(route.request().url()).pathname;
    if (u.endsWith('/targets')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"targets":[],"total":0}' });
    if (u.includes('/runtime-snapshot')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INSTR_SNAPSHOT) });
    return fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-rules"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rules: [INSTR_RULE], total: 1 }) });
  });
  await page.goto('/ui/instrumentation');
  const banner = page.locator('[data-slot="instrumentation-rules-error"] [role="alert"]');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('规则列表加载失败，请重试');
  expect(await page.locator('body').innerText()).not.toContain('No Rules Found');
  expect(await page.locator('body').innerText()).not.toContain('boom-rules');
  fail = false;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('[data-slot="instrumentation-rule-card"]')).toHaveCount(1);
  await expect(banner).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toMatch(/NaN|undefined/);
  await expect(page.getByText('1/1 active applied')).toBeVisible();
});

const COMPARE_SPAN = (id: string, traceId: string, name: string, dur: number, service: string) => ({
  traceId, spanId: id, name, kind: 'SPAN_KIND_SERVER',
  startTimeUnixNano: '1764550000000000000', endTimeUnixNano: String(1764550000000000000 + dur),
  status: { code: 'STATUS_CODE_OK', message: '' }, serviceName: service, durationNano: String(dur),
  attributes: [], resource: [],
});
const COMPARE_TRACE = (id: string, dur: number, count: number) => ({
  traceId: id, durationNano: String(dur), spanCount: count, serviceCount: 2,
  rootServiceName: 'svc-a', rootSpanName: 'GET /api/users',
  spans: [COMPARE_SPAN('s1', id, 'GET /api/users', dur, 'svc-a'),
    COMPARE_SPAN('s2', id, 'child operation', Math.floor(dur / 2), 'svc-b')],
});
const COMPARE_TRACES: Record<string, ReturnType<typeof COMPARE_TRACE>> = {
  'trace-a': COMPARE_TRACE('trace-a', 1200000000, 2),
  'trace-b': COMPARE_TRACE('trace-b', 2400000000, 3),
};

/** 受控双 Trace 夹具；可按传入开关注入 500。 */
async function mockTraceCompare(page: Page) {
  await page.route('**/api/v2/observability/traces/**', route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
    const trace = COMPARE_TRACES[id];
    return trace ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(trace) })
      : route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"trace not found"}' });
  });
}

/** 窄屏输入不再被挤成 51px，标签与图标按钮都有可访问名。 */
test('Trace Compare 窄屏输入面板与可访问名', async ({ page }) => {
  await signIn(page);
  await mockTraceCompare(page);
  for (const width of [390, 768, 1600]) {
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/ui/traces/compare');
    await expect(page.getByRole('textbox', { name: 'Trace A' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Trace B' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Swap A and B' })).toBeVisible();
    const g = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      inputs: [...document.querySelectorAll('input')].map(e => Math.round(e.getBoundingClientRect().width)),
      untitled: [...document.querySelectorAll('button')]
        .filter(e => !e.textContent?.trim() && !e.getAttribute('aria-label')).length,
    }));
    expect(g.sw).toBeLessThanOrEqual(width);
    expect(Math.min(...g.inputs), `width=${width}`).toBeGreaterThan(200);
    expect(g.untitled).toBe(0);
  }
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto('/ui/traces/compare?traceA=trace-a&traceB=trace-b');
  await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
});

const COMPARE_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element) => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  return [...document.querySelectorAll('span,button,label,p,h1,h2,h3,h4,code,div,td,th,input,a')]
    .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
      const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/** 深浅色下 diff 头、瀑布、匹配表与统计区都达 AA。 */
test('Trace Compare 深浅色 diff 视图对比度收敛', async ({ page }) => {
  await signIn(page);
  await mockTraceCompare(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces/compare?traceA=trace-a&traceB=trace-b');
      await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
      expect(await page.evaluate(COMPARE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 对比失败给中文可操作错误与重试，Swap/URL 契约不变。 */
test('Trace Compare 失败中文错误与重试恢复', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await mockTraceCompare(page);
  await page.route('**/api/v2/observability/traces/**', route => {
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-compare"}' });
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(COMPARE_TRACES[id]) });
  });
  await page.goto('/ui/traces/compare?traceA=trace-a&traceB=trace-b');
  const banner = page.locator('[data-slot="trace-compare-error"] [role="alert"]');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('链路对比加载失败，请重试');
  expect(await page.locator('body').innerText()).not.toContain('boom-compare');
  expect(await page.locator('[data-slot="trace-compare-loading"]').count()).toBe(0);
  fail = false;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
  await expect(banner).toHaveCount(0);
  await page.getByRole('button', { name: 'Swap A and B' }).click();
  await expect(page).toHaveURL(/traceA=trace-b/);
  await expect(page).toHaveURL(/traceB=trace-a/);
  expect(await page.getByRole('textbox', { name: 'Trace A' }).inputValue()).toBe('trace-b');
});

const CONFIRM_RULE = { rule_id: 'rule-1', name: 'rule-1', app_id: 'app-1', service_name: 'svc-1',
  scope_type: 'service', class_name: 'com.example.X', method_name: 'handle', instrument_type: 'span',
  desired_state: 'active', created_at_millis: 1, updated_at_millis: 2,
  summary: { status: 'active', applied_targets: 1, total_targets: 1 } };

/** 打开共享确认弹窗（Instrumentation 的 Pause 动作），不发真实的 pause 请求。 */
async function openConfirmDialog(page: Page) {
  await page.addInitScript(() => localStorage.removeItem('otel_admin_selected_app_id'));
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"services":[{"service_name":"svc-1","instance_count":2}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme"}],"total":1}' }));
  await page.route('**/api/v2/instances**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/api/v2/instrumentation/rules**', route => {
    const u = new URL(route.request().url()).pathname;
    if (u.endsWith('/targets')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"targets":[]}' });
    if (u.includes('/runtime-snapshot')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"rule_id":"rule-1","desired_state":"active","generated_at_millis":3,"summary":{},"targets":[]}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ rules: [CONFIRM_RULE], total: 1 }) });
  });
  await page.goto('/ui/instrumentation');
  // 规则详情加载完成后，Pause 才是动作按钮而不是筛选胶囊
  await expect(page.getByRole('tab', { name: 'Targets' })).toBeVisible({ timeout: 10_000 });
  await page.locator('button').filter({ hasText: 'Pause' }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Pause Instrumentation Rule' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 共享确认弹窗的语义、安全初始焦点、Tab 循环与 Esc 取消。 */
test('ConfirmDialog 语义与键盘边界', async ({ page }) => {
  await signIn(page);
  let pauseCalls = 0;
  await page.route('**/api/v2/instrumentation/rules/rule-1/pause**', route => {
    pauseCalls += 1;
    return route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"cannot pause"}' });
  });
  const dialog = await openConfirmDialog(page);
  expect(await dialog.getAttribute('aria-modal')).toBe('true');
  expect(await dialog.getAttribute('aria-labelledby')).toBe('confirm-dialog-title');
  expect(await dialog.getAttribute('aria-describedby')).toBe('confirm-dialog-message');
  expect(await dialog.getAttribute('tabindex')).toBe('-1');
  // 初始焦点在安全的 Cancel，而不是危险的确认按钮
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(e => e.contains(document.activeElement)), `Tab ${i}`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('button').filter({ hasText: 'Pause' }).last()).toBeFocused();
  expect(pauseCalls).toBe(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('visible');
});

const CONFIRM_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element) => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  const dialog = document.querySelector('[role="dialog"]')!;
  return [...dialog.querySelectorAll('span,button,p,h3,div')]
    .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
      const [x, y] = [lum(bg(e)), lum(fg)].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/** 共享确认弹窗在深浅色/窄屏下的对比度、几何与暗色图标底色。 */
test('ConfirmDialog 深浅色与窄屏几何', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      const dialog = await openConfirmDialog(page);
      expect(await page.evaluate(CONFIRM_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const g = await dialog.evaluate(e => ({ w: Math.round(e.getBoundingClientRect().width),
        l: Math.round(e.getBoundingClientRect().left) }));
      expect(g.w).toBeLessThanOrEqual(width - 32);
      expect(g.l).toBeGreaterThanOrEqual(14);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (dark && width === 390) {
        expect(await dialog.locator('div.rounded-full').first().evaluate(e => getComputedStyle(e).backgroundColor))
          .not.toBe('rgb(239, 246, 255)');
      }
    }
  }
});

/** 另一调用方（Ops Config）的确认/取消 Promise 契约与请求不退化。 */
test('ConfirmDialog 确认与取消的既有契约不退化', async ({ page }) => {
  await signIn(page);
  let deletes = 0;
  const CONFIGS = { revision: 7, configs: { 'ops.alpha': 'a-saved' },
    schema: [{ key: 'ops.alpha', description: 'alpha', value_type: 'string' }] };
  await page.route('**/api/v2/ops/configs', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CONFIGS) }));
  await page.route('**/api/v2/ops/configs/ops.alpha', route => {
    if (route.request().method() === 'DELETE') deletes += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto('/ui/ops-config');
  const del = page.getByRole('button', { name: 'Delete' });
  await expect(del).toBeVisible();
  await del.click();
  const dialog = page.getByRole('dialog', { name: 'Delete ops config' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletes).toBe(0);
  await del.click();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => deletes, { timeout: 10_000 }).toBe(1);
  await expect(dialog).toHaveCount(0);
});

const TABS_CONFIG = { revision: 7, configs: {}, schema: [
  { key: 'alpha.one', description: 'a', value_type: 'string' },
  { key: 'alpha.two', description: 'b', value_type: 'string' },
  { key: 'beta.one', description: 'c', value_type: 'string' }] };

/** 为 Tabs 三个形态准备受控页面（compact 需要一条规则才有详情 tablist）。 */
async function mockTabsPages(page: Page) {
  await page.addInitScript(() => localStorage.removeItem('otel_admin_selected_app_id'));
  await page.route('**/api/v2/ops/configs', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TABS_CONFIG) }));
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"services":[{"service_name":"svc-1","instance_count":2}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme"}],"total":1}' }));
  await page.route('**/api/v2/instances**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/api/v2/instrumentation/rules**', route => {
    const u = new URL(route.request().url()).pathname;
    if (u.endsWith('/targets')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"targets":[]}' });
    if (u.includes('/runtime-snapshot')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"rule_id":"rule-1","desired_state":"active","generated_at_millis":3,"summary":{},"targets":[]}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ rules: [CONFIRM_RULE], total: 1 }) });
  });
}

const TAB_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element) => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  const list = document.querySelector('[role="tablist"]')!;
  return { border: getComputedStyle(list).borderBottomColor,
    ratios: [...list.querySelectorAll('[role="tab"]')].map(e => {
      const fg = parse(getComputedStyle(e).color);
      if (!fg) return 0;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
      return (x + 0.05) / (y + 0.05);
    }) };
};

/** 三个形态在深浅色下激活/非激活页签都达 AA，compact 边框走 line 令牌。 */
test('Tabs 深浅色激活态对比度与语义令牌', async ({ page }) => {
  await signIn(page);
  await mockTabsPages(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const [path, label] of [
      ['/ui/instrumentation', 'Rule detail sections'],
      ['/ui/ops-config', 'Ops config domains'],
      ['/ui/metrics', 'Metrics views'],
    ] as const) {
      await page.goto(path);
      const list = page.locator(`[role="tablist"][aria-label="${label}"]`);
      await expect(list).toBeVisible({ timeout: 10_000 });
      const d = await page.evaluate(TAB_CONTRAST);
      expect(d.ratios.every(r => r >= 4.5), `dark=${dark} ${label}`).toBe(true);
      if (label === 'Rule detail sections') {
        expect(d.border, `dark=${dark} compact border`).toBe(dark ? 'rgb(51, 65, 85)' : 'rgb(226, 232, 240)');
      }
    }
  }
});

/** 390px compact 四个页签不再被裁掉，可横向滚动并选中末项。 */
test('Tabs 窄屏 compact 页签可滚动到达', async ({ page }) => {
  await signIn(page);
  await mockTabsPages(page);
  await page.setViewportSize({ width: 390, height: 950 });
  await page.goto('/ui/instrumentation');
  const list = page.locator('[role="tablist"][aria-label="Rule detail sections"]');
  await expect(list).toBeVisible({ timeout: 10_000 });
  const before = await list.evaluate(e => ({ overflowX: getComputedStyle(e).overflowX,
    cw: e.clientWidth, sw: e.scrollWidth }));
  expect(before.overflowX).toBe('auto');
  expect(before.sw).toBeGreaterThan(before.cw);
  const last = list.getByRole('tab').last();
  await last.click();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  const after = await list.evaluate(e => { const t = [...e.querySelectorAll('[role="tab"]')].pop()!;
    const r = t.getBoundingClientRect(), c = e.getBoundingClientRect();
    return { visible: r.right <= c.right + 2 && r.left >= c.left - 2,
      scrollLeft: (e as HTMLElement).scrollLeft }; });
  expect(after.visible, JSON.stringify(after)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

/** APG 键盘子集：方向键/Home/End 自动激活，roving tabindex 随选中项移动。 */
test('Tabs 方向键与 roving tabindex', async ({ page }) => {
  await signIn(page);
  await mockTabsPages(page);
  const state = () => page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')];
    return { active: (document.activeElement?.textContent || '').trim(),
      selected: tabs.find(e => e.getAttribute('aria-selected') === 'true')?.textContent?.trim(),
      indices: tabs.map(e => e.getAttribute('tabindex')) };
  });
  for (const [path, label] of [
    ['/ui/instrumentation', 'Rule detail sections'],
    ['/ui/ops-config', 'Ops config domains'],
    ['/ui/metrics', 'Metrics views'],
  ] as const) {
    await page.goto(path);
    const list = page.locator(`[role="tablist"][aria-label="${label}"]`);
    await expect(list).toBeVisible({ timeout: 10_000 });
    const tabs = list.getByRole('tab');
    await expect(tabs.first()).toHaveAttribute('tabindex', '0');
    await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1');
    await tabs.first().focus();
    // 选中与焦点由 requestAnimationFrame 落地，用轮询等两者一致再断言。
    const waitFor = async (expected: string, index: number) => {
      await expect.poll(async () => (await state()).selected, { timeout: 8_000 }).toBe(expected);
      await expect.poll(async () => {
        const st = await state();
        return st.active.includes(expected.slice(0, 4)) && st.indices[index] === '0';
      }, { timeout: 8_000 }).toBe(true);
    };
    await page.keyboard.press('ArrowRight');
    await waitFor((await tabs.nth(1).textContent())?.trim() ?? '', 1);
    await page.keyboard.press('End');
    await waitFor((await tabs.last().textContent())?.trim() ?? '', (await tabs.count()) - 1);
    await page.keyboard.press('Home');
    await waitFor((await tabs.first().textContent())?.trim() ?? '', 0);
  }
});

/** 共享 SearchableSelect 的 listbox 语义、键盘高亮与 Esc 焦点归还。 */
test('SearchableSelect listbox 语义与 Esc 焦点归还', async ({ page }) => {
  await signIn(page);
  await page.goto('/ui/instances');
  await page.waitForLoadState('networkidle');
  const trigger = page.locator('main [data-slot="select-trigger"]').first();
  await trigger.click();
  const panel = page.locator('main [data-slot="select-panel"]').first();
  await expect(panel).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
  const controlsId = await trigger.getAttribute('aria-controls');
  expect(controlsId).toBeTruthy();
  expect(await panel.getAttribute('role')).toBe('listbox');
  expect(await panel.getAttribute('id')).toBe(controlsId);
  const opts = panel.locator('[data-slot="select-option"]');
  expect(await opts.count()).toBeGreaterThan(0);
  expect(await opts.first().getAttribute('role')).toBe('option');
  expect(await opts.first().getAttribute('tabindex')).toBe('-1');
  const search = panel.locator('input');
  await expect(search).toHaveAttribute('aria-controls', controlsId!);
  expect(await search.getAttribute('aria-label')).toContain('search');
  await page.keyboard.press('ArrowDown');
  await expect(panel.locator('[data-highlighted="true"]')).toHaveCount(1);
  const activeId = await search.getAttribute('aria-activedescendant');
  expect(activeId).toBe(await panel.locator('[data-highlighted="true"]').getAttribute('id'));
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

const SELECT_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element) => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  const panel = document.querySelector('[data-slot="select-panel"]')!;
  return [...panel.querySelectorAll('span,button,div,input,i,mark')]
    .filter(e => e.textContent?.trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/** 下拉面板深浅色/窄屏几何与语义令牌，sidebar 变体基线不变。 */
test('SearchableSelect 深浅色与窄屏几何', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instances');
      await page.locator('main [data-slot="select-trigger"]').first().click();
      const panel = page.locator('main [data-slot="select-panel"]').first();
      await expect(panel).toBeVisible();
      const g = await panel.evaluate(e => ({ l: Math.round(e.getBoundingClientRect().left),
        r: Math.round(e.getBoundingClientRect().right),
        border: getComputedStyle(e.querySelector('div.p-2')!).borderBottomColor,
        bg: getComputedStyle(e).backgroundColor,
        hard: (e.innerHTML.match(/(?:bg|text|border|ring)-(?:blue|gray)-\d+|\btext-ink-faint\b/g) || []).length }));
      expect(g.l, `dark=${dark} width=${width}`).toBeGreaterThanOrEqual(0);
      expect(g.r, `dark=${dark} width=${width}`).toBeLessThanOrEqual(width);
      expect(g.border).toBe(dark ? 'rgb(51, 65, 85)' : 'rgb(226, 232, 240)');
      expect(g.bg).toBe(dark ? 'rgb(30, 41, 59)' : 'rgb(255, 255, 255)');
      expect(g.hard, `hardcoded tokens dark=${dark}`).toBe(0);
      expect(await page.evaluate(SELECT_CONTRAST), `contrast dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 三个紧凑工作台页头在 390px 不再把筛选控件挤到负坐标。 */
test('紧凑页头 390px 操作区不溢出且下拉可达', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 950 });
  for (const path of ['/ui/instances', '/ui/services', '/ui/instrumentation']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const g = await page.evaluate(() => {
      const actions = document.querySelector('[data-slot="actions"]')!;
      const kids = [...actions.children].map(e => ({ l: Math.round(e.getBoundingClientRect().left),
        r: Math.round(e.getBoundingClientRect().right) }));
      return { w: actions.clientWidth, sw: actions.scrollWidth, kids,
        doc: document.documentElement.scrollWidth };
    });
    expect(g.w, path).toBeGreaterThan(300);
    expect(g.sw, `${path} 操作区横向溢出`).toBeLessThanOrEqual(g.w);
    expect(g.kids.every(k => k.l >= 0 && k.r <= 390), `${path} 负坐标控件`).toBe(true);
    expect(g.doc).toBeLessThanOrEqual(390);
  }
  await page.goto('/ui/instances');
  await page.locator('main [data-slot="select-trigger"]').first().click();
  const panel = page.locator('main [data-slot="select-panel"]').first();
  await expect(panel).toBeVisible();
  const r = await panel.evaluate(e => ({ l: Math.round(e.getBoundingClientRect().left),
    right: Math.round(e.getBoundingClientRect().right) }));
  expect(r.l).toBeGreaterThanOrEqual(0);
  expect(r.right).toBeLessThanOrEqual(390);
});

const TOAST_STATE = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const regions = [...document.querySelectorAll('[aria-live]')].map(e => ({ live: e.getAttribute('aria-live'),
    atomic: e.getAttribute('aria-atomic'), text: e.textContent?.trim() || '' }));
  const card = document.querySelector('[aria-live] div.rounded-lg');
  if (card) {
    const fg = parse(getComputedStyle(card).color), bg = parse(getComputedStyle(card).backgroundColor);
    const [x, y] = fg && bg ? [lum(fg), lum(bg)].sort((a, b) => b - a) : [0, 0];
    const r = card.getBoundingClientRect();
    return { regions, card: { text: card.textContent?.trim(), ratio: (x + 0.05) / (y + 0.05),
      l: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height),
      dismiss: card.querySelectorAll('button[aria-label="关闭提示"]').length } };
  }
  return { regions, card: null };
};

/** 用受控 fixture 触发 Toast，避免依赖真实实例数据。 */
async function createAppToast(page: Page) {
  await page.getByRole('button', { name: /Create App/ }).first().click();
  await page.locator('#app-name').fill('beta');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
}

/** 常驻 live region 的语义、深浅色对比度与错误通道分离。 */
test('Toast 常驻 live region 与深浅色对比度', async ({ page }) => {
  await signIn(page);
  await mockApps(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/apps');
      await page.locator('table').waitFor();
      const before = await page.evaluate(TOAST_STATE);
      expect(before.regions.map(r => r.live).sort(), `dark=${dark} width=${width}`).toEqual(['assertive', 'polite']);
      expect(before.regions.every(r => r.atomic === 'true')).toBe(true);
      expect(before.card).toBeNull();
      await createAppToast(page);
      await page.waitForTimeout(160);
      const after = await page.evaluate(TOAST_STATE);
      expect(after.card?.ratio, `success dark=${dark} width=${width}`).toBeGreaterThanOrEqual(4.5);
      expect(after.regions.find(r => r.live === 'polite')?.text).toContain('Application created successfully');
      expect(after.regions.find(r => r.live === 'assertive')?.text).toBe('');
      expect(after.card?.l).toBeGreaterThanOrEqual(0);
      expect(after.card?.right).toBeLessThanOrEqual(width);
    }
  }
});

/** 可关闭、聚焦/悬停暂停计时、Escape 关闭与键盘可达。 */
test('Toast 可关闭且悬停/聚焦暂停计时', async ({ page }) => {
  await signIn(page);
  await mockApps(page);
  await page.goto('/ui/apps');
  await page.locator('table').waitFor();
  await createAppToast(page);
  const dismiss = page.getByRole('button', { name: '关闭提示' });
  await expect(dismiss).toBeVisible();
  await dismiss.click();
  await expect(dismiss).toHaveCount(0);
  // 聚焦关闭按钮时暂停 3s 计时
  await createAppToast(page);
  await dismiss.focus();
  await page.waitForTimeout(3300);
  await expect(dismiss).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dismiss).toHaveCount(0);
  // 悬停时同样暂停，移开后恢复
  await createAppToast(page);
  await dismiss.hover();
  await page.waitForTimeout(3300);
  await expect(dismiss).toBeVisible();
  await page.locator('h1, h2').first().hover();
  await expect(dismiss).toHaveCount(0, { timeout: 8_000 });
});

/** 长后端错误文案在 390px 换行且不撑宽页面。 */
test('Toast 长文案窄屏换行不溢出', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 950 });
  const long = 'backend-error-' + 'X'.repeat(180);
  page.on('dialog', d => d.accept());
  await page.route('**/api/v2/apps**', route => {
    if (route.request().method() === 'DELETE') return route.fulfill({ status: 409, contentType: 'application/json',
      body: JSON.stringify({ error: long }) });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme","created_at":"2026-12-01T00:00:00Z"}],"total":1}' });
  });
  await page.goto('/ui/apps');
  await page.getByRole('button', { name: 'Delete' }).first().click();
  await page.waitForTimeout(250);
  const d = await page.evaluate(TOAST_STATE);
  expect(d.regions.find(r => r.live === 'assertive')?.text).toContain('backend-error-');
  expect(d.card?.dismiss).toBe(1);
  expect(d.card?.ratio, 'error toast 达 AA').toBeGreaterThanOrEqual(4.5);
  expect(d.card?.l).toBeGreaterThanOrEqual(0);
  expect(d.card?.right).toBeLessThanOrEqual(390);
  expect(d.card?.h).toBeGreaterThan(56);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

const LOGIN_STATE = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => {
    let n: Element | null = e;
    while (n) {
      const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c;
      n = n.parentElement;
    }
    return [255, 255, 255];
  };
  const bad = [...document.querySelectorAll('h1,p,label,span')]
    .filter(e => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 0;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
  const card = document.querySelector('form')?.parentElement;
  const r = card?.getBoundingClientRect();
  const input = document.querySelector('#api-key');
  const eye = document.querySelector('form button[type="button"]');
  const labels = [...document.querySelectorAll('label')].map(e => ({ txt: e.textContent?.trim(),
    for: e.getAttribute('for'), control: (e as HTMLLabelElement).control?.id || null }));
  return { iw: innerWidth, sw: document.documentElement.scrollWidth, bad,
    gradient: getComputedStyle(card?.parentElement!).backgroundImage,
    card: r ? { l: Math.round(r.left), right: Math.round(r.right), t: Math.round(r.top),
      b: Math.round(r.bottom), w: Math.round(r.width) } : null,
    input: input ? { id: input.id, type: input.getAttribute('type'), invalid: input.getAttribute('aria-invalid'),
      describedby: input.getAttribute('aria-describedby'), autoComplete: input.getAttribute('autocomplete') } : null,
    eye: eye ? { aria: eye.getAttribute('aria-label'), pressed: eye.getAttribute('aria-pressed'),
      ring: eye.className.includes('focus-visible:ring-2') } : null,
    labels,
    alerts: [...document.querySelectorAll('[role="alert"]')].map(e => ({ txt: e.textContent?.trim(),
      id: e.id, cls: e.className, color: getComputedStyle(e).color })),
    formBusy: document.querySelector('form')?.getAttribute('aria-busy') };
};

/** 登录页：可访问名、深浅色小字与令牌化渐变。 */
test('Login 页表单可访问名与深浅色对比度', async ({ page }) => {
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/dashboard');
      await expect(page.locator('input[placeholder="Enter your API Key"]')).toBeVisible();
      const d = await page.evaluate(LOGIN_STATE);
      expect(d.bad, `bad contrast dark=${dark} width=${width}`).toEqual([]);
      expect(d.labels[0], 'API Key 标签与输入关联').toMatchObject({ txt: 'API Key', for: 'api-key', control: 'api-key' });
      expect(d.labels[1], 'Remember 标签与复选框关联').toMatchObject({ for: 'rememberKey', control: 'rememberKey' });
      expect(d.input).toMatchObject({ type: 'password', invalid: null, describedby: null, autoComplete: 'off' });
      expect(d.eye, '显隐按钮可访问名与焦点环').toMatchObject({ aria: '显示 API Key', pressed: 'false', ring: true });
      expect(d.gradient, '深色渐变走语义令牌').toContain(dark ? 'rgb(15, 23, 42)' : 'rgb(17, 24, 39)');
      expect(d.card?.l).toBeGreaterThanOrEqual(16);
      expect(d.card?.right).toBeLessThanOrEqual(width - 16);
      expect(d.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 登录失败可播报、显隐切换与重试恢复。 */
test('Login 失败态可播报且显隐切换可恢复', async ({ page }) => {
  for (const dark of [false, true]) {
    await page.addInitScript(() => { localStorage.removeItem('otel_admin_api_key');
      localStorage.removeItem('otel_admin_remember_key'); });
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    let fail = true;
    await page.route('**/api/v2/auth/me', route => route.fulfill({ status: fail ? 401 : 200,
      contentType: 'application/json',
      body: fail ? '{"error":"unauthorized"}'
        : '{"key_type":"super","tenant_id":"","impersonating":false}' }));
    await page.goto('/ui/dashboard');
    await page.locator('#api-key').fill(API_KEY);
    await page.getByRole('button', { name: 'Login' }).click();
    const alert = page.locator('[role="alert"]');
    await expect(alert).toHaveText('Invalid API Key');
    const s = await page.evaluate(LOGIN_STATE);
    expect(s.input).toMatchObject({ invalid: 'true', describedby: 'login-error' });
    expect(s.alerts[0]?.id).toBe('login-error');
    expect(s.alerts[0]?.cls, '错误态用语义色并带深色变体').toContain('dark:text-danger-300');
    expect(s.bad, `错误态对比度 dark=${dark}`).toEqual([]);
    await page.getByRole('button', { name: '显示 API Key' }).click();
    expect((await page.evaluate(LOGIN_STATE)).input?.type).toBe('text');
    expect((await page.evaluate(LOGIN_STATE)).eye).toMatchObject({ aria: '隐藏 API Key', pressed: 'true' });
    await page.getByRole('button', { name: '隐藏 API Key' }).click();
    expect((await page.evaluate(LOGIN_STATE)).input?.type).toBe('password');
    fail = false;
    await page.getByRole('button', { name: 'Login' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard Overview' })).toBeVisible({ timeout: 10_000 });
    await expect(alert).toHaveCount(0);
  }
});

/** 窄屏与短视口下认证卡片不贴边、不被裁切。 */
test('Login 窄屏与短视口几何', async ({ page }) => {
  for (const [width, height] of [[320, 568], [390, 420], [1600, 500]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/ui/dashboard');
    await expect(page.locator('#api-key')).toBeVisible();
    const g = await page.evaluate(() => {
      const card = document.querySelector('form')!.parentElement!;
      const eye = document.querySelector('form button[type="button"]')!;
      const submit = document.querySelector('button[type="submit"]')!;
      const rect = (e: Element) => { const r = e.getBoundingClientRect();
        return { l: Math.round(r.left), right: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
      return { card: rect(card), eye: rect(eye), submit: rect(submit), sw: document.documentElement.scrollWidth,
        sh: document.documentElement.scrollHeight };
    });
    expect(g.card.l, `${width}x${height} 卡片留白`).toBeGreaterThanOrEqual(16);
    expect(g.card.right, `${width}x${height} 卡片右边界`).toBeLessThanOrEqual(width - 16);
    expect(g.card.t, `${width}x${height} 顶部不被裁切`).toBeGreaterThanOrEqual(0);
    expect(g.eye.right, `${width}x${height} 显隐按钮可达`).toBeLessThanOrEqual(g.card.right);
    expect(g.submit.l).toBeGreaterThanOrEqual(g.card.l);
    expect(g.submit.right).toBeLessThanOrEqual(g.card.right);
    expect(g.sw).toBeLessThanOrEqual(width);
    expect(g.sh).toBeGreaterThanOrEqual(g.card.b);
  }
});

const OPS_OK = { revision: 7, configs: { 'ops.alpha': 'a-saved' }, schema: [
  { key: 'ops.alpha', description: 'alpha', value_type: 'string' },
  { key: 'ops.beta', description: 'beta', value_type: 'number' },
] };

const OPS_FAIL = () => ({ status: 500, contentType: 'application/json', body: '{"error":"boom-ops"}' });

/** 加载失败是可操作的错误态，不展示误导零值与误导空态，且可就地恢复。 */
test('Ops Config 加载失败中文提示与重试恢复', async ({ page }) => {
  await signIn(page);
  let fail = true;
  await page.route('**/api/v2/ops/configs', route => fail
    ? route.fulfill(OPS_FAIL())
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OPS_OK) }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
  await page.goto('/ui/ops-config');
  const banner = page.locator('[data-slot="ops-config-load-error"] [role="alert"]');
  await expect(banner).toHaveText('配置加载失败，请重试');
  expect(await page.locator('div.grid.gap-3 > div').count(), '失败态不显示四个零值卡').toBe(0);
  expect(await page.getByText('No changes yet').count(), '失败态不显示误导空态').toBe(0);
  expect(await page.getByText('rev —').count()).toBe(1);
  const retry = page.getByRole('button', { name: '重试' });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await expect(page.getByRole('textbox', { name: 'Value for ops.alpha' })).toBeVisible();
  await expect(banner).toHaveCount(0);
  expect(await page.locator('div.grid.gap-3 > div').count()).toBe(4);
  expect(await page.getByText('rev 7').count()).toBe(1);
});

/** 保存/删除网络失败给中文可操作文案，且失败不丢失正在编辑的草稿。 */
test('Ops Config 写失败中文提示且草稿不丢失', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/ops/configs', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify(OPS_OK) }));
  await page.route('**/api/v2/ops/configs/ops.alpha', route => route.abort('failed'));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
  await page.goto('/ui/ops-config');
  const input = page.getByRole('textbox', { name: 'Value for ops.alpha' });
  await input.fill('draft-value');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.locator('[aria-live="assertive"]')).toContainText('配置保存失败，请重试');
  await expect(input).toHaveValue('draft-value');
  await page.getByRole('button', { name: 'Delete' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Delete ops config' });
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('[aria-live="assertive"]')).toContainText('配置删除失败，请重试');
  await expect(input).toHaveValue('draft-value');
});

/** 占位符按 value_type 给出贴合示例，加载骨架与深浅色窄屏几何收敛。 */
test('Ops Config 占位符、加载骨架与逐视口几何', async ({ page }) => {
  await signIn(page);
  let delay = true;
  const schema = [
    { key: 'ops.url', description: 'base url', value_type: 'base_url' },
    { key: 'ops.interval', description: 'interval', value_type: 'number' },
    { key: 'ops.other', description: 'other', value_type: 'unknown_type' },
  ];
  await page.route('**/api/v2/ops/configs', async route => {
    if (delay) await new Promise(r => setTimeout(r, 1200));
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ revision: 7, configs: { 'ops.url': 'https://a.example' }, schema }) });
  });
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
  await page.goto('/ui/ops-config');
  const skeleton = page.locator('[data-slot="ops-config-loading"]');
  await expect(skeleton).toHaveAttribute('aria-busy', 'true');
  expect(await skeleton.locator('.skeleton-shimmer').count()).toBeGreaterThanOrEqual(6);
  expect(await page.getByText('Loading configuration…').count()).toBe(0);
  delay = false;
  await expect(page.getByRole('textbox', { name: 'Value for ops.url' })).toBeVisible({ timeout: 10_000 });
  await expect(skeleton).toHaveCount(0);
  const ph = await page.locator('input[id^="ops-"]').evaluateAll(els => els.map(e => (e as HTMLInputElement).placeholder));
  expect(ph).toEqual(['https://collector.example.com', '15000', 'Enter a value']);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/ops-config');
      await expect(page.getByRole('textbox', { name: 'Value for ops.url' })).toBeVisible();
      const g = await page.evaluate(() => {
        const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
        const lum = (c: number[]) => { const f = (v: number) => { v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
        const bg = (e: Element): number[] => { let n: Element | null = e;
          while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
            if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
          return [255, 255, 255]; };
        const bad = [...document.querySelectorAll('main h1,main h2,main h3,main p,main span,main td,main th,main label')]
          .filter(e => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0
            && !e.closest('.overflow-x-auto'))
          .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
            const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
          .filter(r => r < 4.5);
        return { bad, sw: document.documentElement.scrollWidth,
          inputs: [...document.querySelectorAll('input[id^="ops-"]')].map(e => ({
            l: Math.round(e.getBoundingClientRect().left), r: Math.round(e.getBoundingClientRect().right) })) };
      });
      expect(g.bad, `dark=${dark} width=${width}`).toEqual([]);
      expect(g.sw).toBeLessThanOrEqual(width);
      expect(g.inputs.every(i => i.l >= 0 && i.r <= width), `dark=${dark} width=${width} 输入越界`).toBe(true);
    }
  }
});

const STORAGE_FIXTURE = {
  status: { provider: 'elasticsearch', healthy: true, version: '8.12.0', indices: [
    { name: 'otel-traces-' + 'segment-'.repeat(10), docsCount: 1234567, sizeBytes: 536870912, signal: 'trace' },
  ] },
  health: { healthy: true, latency_ms: 12 },
  disk: { totalBytes: 536870912000, usedBytes: 200000000000, availableBytes: 336870912000,
    bySignal: { trace: 100000000000, metric: 50000000000, log: 37000000000 } },
  apps: { apps: [{ id: 'app-1', name: 'acme' }], total: 1 },
  daily: { points: [{ date: '2026-12-15', byApp: { 'app-1': 1048576 }, bySignal: { trace: 1024 } }] },
};

/** 供存储页用例注册受控接口；status/health 可单独失败或延迟。 */
async function mockStorageStates(page: Page, opts: { failHealth?: boolean; failStatus?: boolean;
  slowStatus?: boolean; failDaily?: boolean } = {}) {
  await page.route('**/api/v2/observability/admin/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const fail = (error: string) => route.fulfill({ status: 500, contentType: 'application/json',
      body: JSON.stringify({ error }) });
    if (path.endsWith('/status')) {
      if (opts.failStatus) return fail('boom-status');
      if (opts.slowStatus) await new Promise(r => setTimeout(r, 1400));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.status) });
    }
    if (path.endsWith('/health')) return opts.failHealth ? fail('boom-health')
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.health) });
    if (path.endsWith('/disk-usage')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.disk) });
    if (path.includes('/disk-usage/daily')) return opts.failDaily ? fail('boom-daily')
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.daily) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.apps) }));
}

/** 可选接口失败保留排查线索但给中文语境，健康状态用「未知」而非误导的「异常」。 */
test('Storage 可选接口失败中文语境与健康状态未知', async ({ page }) => {
  await signIn(page);
  let failHealth = true;
  await mockStorageStates(page);
  await page.route('**/api/v2/observability/admin/health', route => failHealth
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-health"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STORAGE_FIXTURE.health) }));
  await page.goto('/ui/storage');
  const banner = page.locator('[data-slot="storage-load-error"] [role="alert"]');
  await expect(banner).toContainText('存储状态加载失败：boom-health');
  const health = page.locator('div.grid.grid-cols-1 > div').first();
  await expect(health).toContainText('未知');
  expect(await health.locator('span.h-2.w-2').getAttribute('class')).toContain('bg-line-strong');
  expect(await health.textContent()).not.toContain('异常');
  const retry = page.getByRole('button', { name: '重试' });
  await expect(retry).toBeVisible();
  failHealth = false;
  await retry.click();
  await expect(banner).toHaveCount(0);
  await expect(health).toContainText('健康');
});

/** 首屏骨架与按天用量失败横幅的既有语义不退化。 */
test('Storage 加载骨架与按天失败横幅', async ({ page }) => {
  await signIn(page);
  await mockStorageStates(page, { slowStatus: true, failDaily: true });
  await page.goto('/ui/storage');
  const skeleton = page.locator('[data-slot="storage-loading"]');
  await expect(skeleton).toHaveAttribute('aria-busy', 'true');
  expect(await skeleton.locator('.skeleton-shimmer').count()).toBeGreaterThanOrEqual(6);
  expect(await page.getByText('加载存储状态…').count()).toBe(0);
  await expect(page.getByRole('heading', { name: '存储管理' })).toBeVisible({ timeout: 10_000 });
  await expect(skeleton).toHaveCount(0);
  const daily = page.locator('[role="alert"]').filter({ hasText: '按天用量加载失败' });
  await expect(daily).toBeVisible();
  await daily.getByRole('button', { name: '关闭' }).click();
  await expect(daily).toHaveCount(0);
});

/** 深浅色 × 两视口的对比度、卡片与表格几何。 */
test('Storage 深浅色与逐视口几何', async ({ page }) => {
  await signIn(page);
  await mockStorageStates(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/storage');
      await expect(page.getByRole('heading', { name: '存储管理' })).toBeVisible();
      const g = await page.evaluate(() => {
        const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
        const lum = (c: number[]) => { const f = (v: number) => { v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
        const bg = (e: Element): number[] => { let n: Element | null = e;
          while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
            if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
          return [255, 255, 255]; };
        const bad = [...document.querySelectorAll('main h1,main h2,main h3,main p,main span,main td,main th,main label,main div,main button')]
          .filter(e => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0
            && !e.closest('.overflow-x-auto'))
          .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
            const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
          .filter(r => r < 4.5);
        const rect = (e: Element | null) => { if (!e) return null; const r = e.getBoundingClientRect();
          return { l: Math.round(r.left), r: Math.round(r.right), sw: e.scrollWidth, cw: e.clientWidth }; };
        return { bad, sw: document.documentElement.scrollWidth,
          cards: [...document.querySelectorAll('div.grid.grid-cols-1 > div')].map(rect),
          signal: [...document.querySelectorAll('.grid.grid-cols-3.gap-4 > div')].map(rect),
          table: rect(document.querySelector('table')?.parentElement || null),
          ranges: [...document.querySelectorAll('[aria-pressed]')].map(e => e.getAttribute('aria-pressed')) };
      });
      expect(g.bad, `dark=${dark} width=${width}`).toEqual([]);
      expect(g.sw).toBeLessThanOrEqual(width);
      expect(g.cards.every(c => c && c.l >= 0 && c.r <= width), `dark=${dark} width=${width} 卡片越界`).toBe(true);
      expect(g.signal.length).toBe(3);
      expect(g.signal.every(c => c && c.l >= 0 && c.r <= width)).toBe(true);
      expect(g.table && g.table.sw >= g.table.cw, '索引表内部可滚动').toBe(true);
      expect(g.ranges.filter(p => p === 'true').length).toBe(1);
    }
  }
});

/** Arthas 终端：用受控实例与 WebSocket 打开真实面板，避免依赖在线探针。 */
async function mockTerminalRoutes(page: Page) {
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"services":[{"service_name":"svc-1","instance_count":1}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme"}],"total":1}' }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ instances: [
      { agent_id: 'agent-1', service_name: 'svc-1', hostname: 'host-1', ip: '10.0.0.7',
        version: '1.2.3', status: { state: 'online' }, arthas_tunnel_agent_id: 'tunnel-1' },
    ] }) }));
  await page.route('**/api/v2/auth/ws-token', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"token":"verify-token"}' }));
  await page.routeWebSocket('**/api/v2/arthas/ws**', ws => {
    ws.send('\x1b[32m[+] relay ready\x1b[0m\r\n');
    setTimeout(() => ws.send('Arthas interactive session\r\n'), 100);
  });
}

async function openTerminal(page: Page) {
  const trigger = page.locator('[title="Connect to Arthas diagnostic console"]').first();
  await trigger.waitFor({ state: 'visible', timeout: 12_000 });
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Arthas 诊断终端' })).toBeVisible({ timeout: 12_000 });
  await page.waitForTimeout(900);
  return trigger;
}

const TERMINAL_STATE = () => {
  const panel = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement | null;
  if (!panel) return null;
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => { const f = (v: number) => { v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const bad = [...panel.querySelectorAll('span,button,div,label')]
    .filter(e => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0
      && !(e as HTMLElement).className.toString().includes('xterm-char-measure-element'))
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
  const rect = (e: Element | null) => { if (!e) return null; const r = e.getBoundingClientRect();
    return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
  const header = panel.firstElementChild;
  const status = panel.querySelector('.xterm-fg-8');
  const statusFg = status ? parse(getComputedStyle(status).color) : null;
  const statusBg = status ? bg(status) : null;
  return { iw: innerWidth, sw: document.documentElement.scrollWidth, bad,
    panel: rect(panel), panelSW: panel.scrollWidth, panelCW: panel.clientWidth,
    header: rect(header), headerSW: header?.scrollWidth ?? 0, headerCW: header?.clientWidth ?? 0,
    dims: panel.querySelector('[data-testid="terminal-dimensions"]')?.textContent?.trim() || null,
    buttons: [...panel.querySelectorAll('button')].map(e => ({ t: e.textContent?.trim(),
      aria: e.getAttribute('aria-label'), rect: rect(e) })),
    statusRatio: statusFg && statusBg ? (() => { const [x, y] = [lum(statusFg), lum(statusBg)].sort((a, b) => b - a);
      return (x + 0.05) / (y + 0.05); })() : null,
    search: panel.querySelector('input[type="text"]')?.getAttribute('aria-label') ?? null,
    active: { tag: document.activeElement?.tagName, txt: (document.activeElement?.textContent || '').trim().slice(0, 20),
      inPanel: !!document.activeElement?.closest('[role="dialog"]') } };
};

/** 390px 操作区不再被 overflow-hidden 裁掉，深浅色文本达 AA。 */
test('Terminal 面板窄屏操作区与 dialog 语义', async ({ page }) => {
  await signIn(page);
  await mockTerminalRoutes(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instances');
      await openTerminal(page);
      const s = await page.evaluate(TERMINAL_STATE);
      expect(s?.panelSW, `dark=${dark} ${width}px 面板溢出`).toBeLessThanOrEqual(s?.panelCW ?? 0);
      expect(s?.headerSW, `dark=${dark} ${width}px 头部溢出`).toBeLessThanOrEqual(s?.headerCW ?? 0);
      expect(s?.buttons.every(x => x.rect && x.rect.l >= 0 && x.rect.r <= width),
        `dark=${dark} ${width}px 按钮越界`).toBe(true);
      expect(s?.bad, `dark=${dark} ${width}px 低对比`).toEqual([]);
      expect(s?.statusRatio, `dark=${dark} ${width}px ANSI 状态行`).toBeGreaterThanOrEqual(4.5);
      expect(s?.dims).toMatch(/\d+ × \d+/);
      expect(s?.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** Tab 不逃到背后侧栏，Escape 关闭并归还焦点，搜索控件有可访问名。 */
test('Terminal 键盘边界与搜索可访问名', async ({ page }) => {
  await signIn(page);
  await mockTerminalRoutes(page);
  await page.goto('/ui/instances');
  const trigger = await openTerminal(page);
  let s = await page.evaluate(TERMINAL_STATE);
  expect(s?.active.tag).toBe('TEXTAREA');
  await page.keyboard.press('Tab');
  s = await page.evaluate(TERMINAL_STATE);
  expect(s?.active.tag).toBe('BUTTON');
  expect(s?.active.inPanel).toBe(true);
  await page.keyboard.press('Shift+Tab');
  s = await page.evaluate(TERMINAL_STATE);
  expect(s?.active.tag).toBe('TEXTAREA');
  await page.getByRole('button', { name: 'Search' }).click();
  s = await page.evaluate(TERMINAL_STATE);
  expect(s?.search).toBe('Search terminal output');
  expect(s?.buttons.some(x => x.aria === 'Previous match')).toBe(true);
  expect(s?.buttons.some(x => x.aria === 'Next match')).toBe(true);
  expect(s?.buttons.some(x => x.aria === 'Close search')).toBe(true);
  expect(s?.panel).not.toBeNull();
  await page.keyboard.press('Escape'); // 先只关搜索
  await page.waitForTimeout(150);
  s = await page.evaluate(TERMINAL_STATE);
  expect(s?.search).toBeNull();
  expect(s?.panel).not.toBeNull();
  await page.keyboard.press('Escape'); // 再关面板
  await expect(page.getByRole('dialog', { name: 'Arthas 诊断终端' })).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

/** 懒加载回退文字在深色背景上达 AA，加载完成后回退消失。 */
test('Terminal 懒加载回退对比度与消失', async ({ page }) => {
  await signIn(page);
  await mockTerminalRoutes(page);
  await page.route('**/assets/TerminalPanel-*.js', async route => {
    await new Promise(r => setTimeout(r, 900));
    await route.continue();
  });
  await page.goto('/ui/instances');
  const trigger = page.locator('[title="Connect to Arthas diagnostic console"]').first();
  await trigger.waitFor({ state: 'visible', timeout: 12_000 });
  await trigger.click();
  const fallback = page.getByText('Loading terminal...');
  await expect(fallback).toBeVisible({ timeout: 5000 });
  const color = await fallback.evaluate(e => getComputedStyle(e.parentElement!).color);
  expect(color).toBe('rgb(209, 213, 219)');
  await expect(page.getByRole('dialog', { name: 'Arthas 诊断终端' })).toBeVisible({ timeout: 12_000 });
  await expect(fallback).toHaveCount(0);
});

/** 共享 Modal（规则编辑器）：用受控规则打开，避免依赖真实探针数据。 */
async function mockRuleEditor(page: Page) {
  await page.addInitScript(() => localStorage.removeItem('otel_admin_selected_app_id'));
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"app_id":"app-1","services":[{"service_name":"svc-1","instance_count":2}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme","service_count":1}],"total":1}' }));
  await page.route('**/api/v2/instances**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/api/v2/instrumentation/rules**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/targets')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"targets":[],"total":0}' });
    if (path.includes('/runtime-snapshot')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify(INSTR_SNAPSHOT) });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ rules: [INSTR_RULE], total: 1 }) });
  });
}

async function openRuleModal(page: Page) {
  const trigger = page.getByRole('button', { name: 'New Rule' });
  await trigger.waitFor({ state: 'visible', timeout: 12_000 });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: /Create Instrumentation Rule|Edit Instrumentation Rule/ });
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  return { trigger, dialog };
}

/** 共享 DetailDrawer（任务详情）受控夹具。 */
async function mockTaskDrawer(page: Page) {
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.includes('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"app_id":"app-1","services":[{"id":"s1","app_id":"app-1","service_name":"svc-1","description":"","tags":null,"created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-14T00:00:00Z","instance_count":1,"online_count":1}],"total":1}' })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"apps":[{"id":"app-1","name":"acme"}],"total":1}' }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ instances: [{ agent_id: 'agent-1',
      service_name: 'svc-1', hostname: 'host-1', ip: '10.0.0.7', version: '1.2.3',
      status: { state: 'online' } }] }) }));
  await page.route('**/api/v2/tasks**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ tasks: [{ task_id: 'task-1234567890abcdef',
      agent_id: 'agent-1', task_type: 'diagnose', status: 'completed',
      created_at_millis: Date.now() - 60000, service_name: 'svc-1' }], has_more: false }) }));
}

/** 共享 Modal 的 dialog 语义、焦点陷阱与深浅色可读性。 */
test('共享 Modal 语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockRuleEditor(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instrumentation');
      const { trigger, dialog } = await openRuleModal(page);
      expect(await dialog.getAttribute('aria-modal')).toBe('true');
      const labelledby = await dialog.getAttribute('aria-labelledby');
      expect(labelledby, `dark=${dark} width=${width} 标题关联`).toBeTruthy();
      expect(await page.locator(`#${labelledby}`).textContent()).toContain('Create Instrumentation Rule');
      expect(await dialog.locator('[class*="text-ink-faint"]').count()).toBe(0);
      const bad = await dialog.evaluate(e => {
        const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
        const lum = (c: number[]) => { const f = (v: number) => { v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
        const bg = (n: Element): number[] => { let cur: Element | null = n;
          while (cur) { const raw = getComputedStyle(cur).backgroundColor, c = parse(raw);
            if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; cur = cur.parentElement; }
          return [255, 255, 255]; };
        return [...e.querySelectorAll<HTMLElement>('h3,p,span,div,button,label,input,i')]
          .filter(x => (x.textContent || '').trim() && x.children.length === 0 && x.getBoundingClientRect().width > 0)
          .map(x => { const fg = parse(getComputedStyle(x).color); if (!fg) return 10;
            const [a, b] = [lum(fg), lum(bg(x))].sort((m, n) => n - m); return (a + 0.05) / (b + 0.05); })
          .filter(r => r < 4.5);
      });
      expect(bad, `dark=${dark} width=${width} 低对比`).toEqual([]);
      const seq: boolean[] = [];
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        seq.push(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')));
      }
      expect(seq.every(Boolean), `dark=${dark} width=${width} 焦点逃出`).toBe(true);
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
    }
  }
});

/** 共享 DetailDrawer 的深色边框、小字与焦点契约。 */
test('共享 DetailDrawer 任务详情深色小字与语义边框', async ({ page }) => {
  await signIn(page);
  await mockTaskDrawer(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instances');
      await page.locator('button').filter({ hasText: /Tasks/ }).last().click();
      const row = page.locator('div.group').filter({ hasText: /diagnose|task-/ }).first();
      await row.waitFor({ state: 'visible', timeout: 12_000 });
      await row.click();
      const dialog = page.locator('[role="dialog"][aria-modal="true"]');
      await expect(dialog).toBeVisible();
      await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
      // 抽屉有 250ms 入场动画，等几何稳定再量右边界（与第 87 批口径一致）。
      await expect.poll(() => dialog.evaluate(e => Math.round(e.getBoundingClientRect().right)))
        .toBeLessThanOrEqual(width);
      const g = await dialog.evaluate(e => {
        const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
        const lum = (c: number[]) => { const f = (v: number) => { v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
        const bg = (n: Element): number[] => { let cur: Element | null = n;
          while (cur) { const raw = getComputedStyle(cur).backgroundColor, c = parse(raw);
            if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; cur = cur.parentElement; }
          return [255, 255, 255]; };
        const sub = e.querySelector('p.font-mono');
        const fg = sub ? parse(getComputedStyle(sub).color) : null;
        const r = e.getBoundingClientRect();
        return { faint: e.querySelectorAll('[class*="text-ink-faint"]').length,
          border: getComputedStyle(e.querySelector('.border-b')!).borderBottomColor,
          subRatio: fg ? (() => { const [a, b] = [lum(fg), lum(bg(sub!))].sort((m, n) => n - m);
            return (a + 0.05) / (b + 0.05); })() : 0,
          closeAria: e.querySelector('button[title="Close"]')?.getAttribute('aria-label'),
          rect: { l: Math.round(r.left), r: Math.round(r.right) } };
      });
      expect(g.faint, `dark=${dark} width=${width}`).toBe(0);
      expect(g.border).toBe(dark ? 'rgb(51, 65, 85)' : 'rgb(226, 232, 240)');
      expect(g.subRatio, `dark=${dark} width=${width} 副标题`).toBeGreaterThanOrEqual(4.5);
      expect(g.closeAria).toBe('Close');
      expect(g.rect.l).toBeGreaterThanOrEqual(0);
      expect(g.rect.r).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
    }
  }
});

/** 规则编辑器上下文面板在深浅色都使用可读语义色且不溢出。 */
test('规则编辑器上下文面板深浅色语义色', async ({ page }) => {
  await signIn(page);
  await mockRuleEditor(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instrumentation');
      const { dialog } = await openRuleModal(page);
      const panel = dialog.locator('[class*="bg-blue-50/70"]');
      const s = await panel.evaluate(e => ({ color: getComputedStyle(e).color,
        bg: getComputedStyle(e).backgroundColor,
        cls: e.className,
        sep: [...e.querySelectorAll('span')].map(x => ({ hidden: x.getAttribute('aria-hidden'), color: getComputedStyle(x).color })) }));
      expect(s.color).toBe(dark ? 'rgb(191, 219, 254)' : 'rgb(29, 78, 216)');
      expect(s.bg).toBe(dark ? 'rgba(30, 58, 138, 0.3)' : 'rgba(239, 246, 255, 0.7)');
      expect(s.cls).toContain('dark:bg-primary-900/30');
      expect(s.sep.some(x => x.hidden === 'true')).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** 全站状态族共用的对比度口径（相对最近的不透明祖先背景）。 */
const STATE_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  return [...document.querySelectorAll('h1,h2,h3,p,span,div,button,summary,pre')]
    .filter(e => (e.textContent || '').trim() && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/** 空态与加载边界：小字达 AA、图标装饰化、骨架可播报忙碌态。 */
test('共享空态与加载边界达 AA', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      let delay = true;
      await page.route('**/api/v2/apps**', async route => {
        if (delay) await new Promise(r => setTimeout(r, 1200));
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"apps":[],"total":0}' });
      });
      await page.goto('/ui/apps');
      const loading = page.locator('[data-slot="page-state-loading"]');
      await expect(loading).toHaveAttribute('aria-busy', 'true');
      expect(await loading.locator('.skeleton-shimmer').count()).toBeGreaterThanOrEqual(9);
      delay = false;
      await expect(page.getByText('No Applications Found')).toBeVisible({ timeout: 10_000 });
      await expect(loading).toHaveCount(0);
      const empty = page.locator('div.flex.flex-col.items-center.justify-center.text-center').first();
      expect(await empty.locator('[class*="text-ink-faint"]').count()).toBe(0);
      expect(await empty.locator('i').first().getAttribute('aria-hidden')).toBe('true');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(page.getByRole('button', { name: /Create App/ }).first()).toBeVisible();
      await page.unroute('**/api/v2/apps**');
    }
  }
});

/** 懒加载回退：忙碌语义、语义色与装饰点隐藏。 */
test('共享懒加载回退语义与深浅色', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.route('**/assets/TracesPage-*.js', async route => {
      await new Promise(r => setTimeout(r, 1400));
      await route.continue();
    });
    await page.goto('/ui/traces');
    const fallback = page.locator('div.min-h-\\[200px\\]');
    await expect(fallback).toHaveAttribute('aria-busy', 'true');
    expect(await fallback.getByText('Loading...').getAttribute('class')).toContain('text-ink-muted');
    const dots = await fallback.locator('span.animate-bounce').evaluateAll(els => els.map(e => ({
      hidden: e.getAttribute('aria-hidden'), cls: e.className })));
    expect(dots).toHaveLength(3);
    expect(dots.every(d => d.hidden === 'true' && d.cls.includes('bg-primary-'))).toBe(true);
    expect(await page.evaluate(STATE_CONTRAST), `dark=${dark}`).toEqual([]);
    await expect(fallback).toHaveCount(0, { timeout: 12_000 });
    await page.unroute('**/assets/TracesPage-*.js');
  }
});

/** ErrorBoundary 兜底页：可播报、语义色与小字达 AA。 */
test('共享 ErrorBoundary 播报与语义色', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 950 });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.endsWith('/services')
      ? route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"app_id":"app-1","services":[{"service_name":"svc-1","instance_count":2}],"total":1}' })
      : route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"apps":[{"id":"app-1","name":"acme","service_count":1}],"total":1}' }));
    await page.route('**/api/v2/instances**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await page.route('**/api/v2/instrumentation/rules**', route => route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ rules: [{ rule_id: 'rule-1',
        rule_name: 'bad-shape', enabled: true, match: {}, actions: {} }], total: 1 }) }));
    await page.goto('/ui/instrumentation');
    const card = page.locator('[role="alert"]').filter({ hasText: '页面加载失败' });
    await expect(card).toBeVisible({ timeout: 12_000 });
    expect(await card.locator('[class*="text-ink-faint"]').count()).toBe(0);
    expect(await card.locator('i[aria-hidden="true"]').count()).toBeGreaterThanOrEqual(2);
    const iconBg = await card.locator('div.rounded-full').first().getAttribute('class');
    expect(iconBg).toContain('bg-danger-50');
    expect(iconBg).toContain('dark:bg-danger-900/30');
    expect(await card.getByRole('button', { name: '重新加载' }).getAttribute('class')).toContain('bg-primary-600');
    expect(await page.evaluate(STATE_CONTRAST), `dark=${dark}`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.unroute('**/api/v2/apps**');
    await page.unroute('**/api/v2/instances**');
    await page.unroute('**/api/v2/instrumentation/rules**');
  }
});

/** 共享页头/结果控件夹具：Dashboard 与 Traces 两页复用。 */
async function mockHeaderControls(page: Page, opts: { failApps?: boolean; traces?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.includes('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json', body: '{"services":[],"total":0}' })
    : opts.failApps ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-apps"}' })
      : route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"apps":[{"id":"app-1","name":"acme"}],"total":1}' }));
  await page.route('**/api/v2/dashboard/overview**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ total_apps: 3, online_instances: 2,
      total_instances: 4, total_services: 5, pending_tasks: 1, running_tasks: 2 }) }));
  if (opts.traces) {
    await pTracesFixture(page);
  }
}

async function pTracesFixture(page: Page) {
  await page.route('**/api/v2/observability/admin/**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ traces: [TRACE_FIXTURE], total: 1 }) });
    if (u.pathname.endsWith('/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
}

/** 页头时间/刷新/应用筛选控件：小字达 AA、失败态语义色与窄屏几何。 */
test('共享页头控件小字与失败态达 AA', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await mockHeaderControls(page);
      await page.goto('/ui/dashboard');
      const controls = page.locator('[data-slot="page-time-controls"]');
      await expect(controls).toBeVisible();
      expect(await controls.locator('[class*="text-ink-faint"]').count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      expect(await controls.locator('[aria-label="自动刷新间隔"]').count()).toBe(1);
      expect(await controls.locator('[aria-label="Refresh"]').count()).toBe(1);
      const rect = await controls.evaluate(e => { const r = e.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), sw: e.scrollWidth, cw: e.clientWidth }; });
      expect(rect.l).toBeGreaterThanOrEqual(0);
      expect(rect.r).toBeLessThanOrEqual(width);
      expect(rect.sw).toBeLessThanOrEqual(rect.cw);
      await page.unroute('**/api/v2/apps**');
      await mockHeaderControls(page, { failApps: true });
      await page.goto('/ui/dashboard');
      const alert = page.locator('[role="alert"]').filter({ hasText: '应用列表加载失败' });
      await expect(alert).toBeVisible();
      expect(await alert.locator('span').first().evaluate(e => getComputedStyle(e).color))
        .toBe(dark ? 'rgb(252, 165, 165)' : 'rgb(185, 28, 28)');
      await expect(page.locator('[data-slot="app-filter-retry"]')).toBeVisible();
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} appfail`).toEqual([]);
      await page.unroute('**/api/v2/apps**');
    }
  }
});

/** 列设置弹层：ARIA 关联、Esc 焦点归还与既有勾选/点击外部契约。 */
test('共享列设置弹层语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockHeaderControls(page, { traces: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces');
      const trigger = page.locator('[data-slot="column-setting"] button').first();
      await expect(trigger).toBeVisible({ timeout: 12_000 });
      expect(await trigger.getAttribute('aria-expanded')).toBe('false');
      await trigger.click();
      const panel = page.locator('[data-slot="column-setting-panel"]');
      await expect(panel).toBeVisible();
      expect(await trigger.getAttribute('aria-expanded')).toBe('true');
      expect(await trigger.getAttribute('aria-controls')).toBe(await panel.getAttribute('id'));
      expect(await panel.getAttribute('role')).toBe('group');
      expect(await panel.locator('[class*="text-ink-faint"]').count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const r = await panel.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(r.l).toBeGreaterThanOrEqual(0);
      expect(r.r).toBeLessThanOrEqual(width);
      expect(await panel.locator('input[disabled]').count()).toBe(1);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

/** 时间选择器触发按钮的装饰图标与既有弹层键盘契约不退化。 */
test('共享时间选择器装饰图标与弹层回归', async ({ page }) => {
  await signIn(page);
  await mockHeaderControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/dashboard');
      const trigger = page.locator('[data-slot="time-range-control"]');
      await expect(trigger).toBeVisible();
      expect(await trigger.locator('i.fa-chevron-down').getAttribute('aria-hidden')).toBe('true');
      expect(await trigger.locator('i.fa-chevron-down').getAttribute('class')).toContain('text-ink-muted');
      expect(await trigger.getAttribute('aria-expanded')).toBe('false');
      await trigger.click();
      const popover = page.locator('#time-range-popover');
      await expect(popover).toBeVisible();
      expect(await trigger.getAttribute('aria-expanded')).toBe('true');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const r = await popover.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(r.l).toBeGreaterThanOrEqual(0);
      expect(r.r).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(popover).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

/** Services 详情页签夹具：复用长服务名，叠加实例/配置接口的可切换失败态。 */
const SERVICE_INSTANCES = { instances: [
  { agent_id: 'agent-1', service_name: SERVICES_FIXTURE[0]!.service_name, ip: '10.0.0.7',
    hostname: 'host-1', version: '1.2.3', status: { state: 'online' },
    start_time: Date.now() - 3600000, last_heartbeat: Date.now() - 10000 },
  { agent_id: 'agent-2', service_name: SERVICES_FIXTURE[0]!.service_name, ip: '10.0.0.8',
    hostname: 'host-2', version: '1.2.3', status: { state: 'offline' },
    start_time: Date.now() - 7200000, last_heartbeat: Date.now() - 600000 },
] };
async function mockServiceDetail(page: Page, state: { failInstances?: boolean; failConfig?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/config/services/')) {
      if (state.failConfig) return route.fulfill({ status: 500, contentType: 'application/json',
        body: '{"error":"boom-config"}' });
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ config: { version: '3', sampler: { type: 1 } }, reference: { sampler: { type: 1 } } }) });
    }
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ app_id: 'app-1', services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SERVICES_APPS) });
  });
  await page.route('**/api/v2/services**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/instances**', route => state.failInstances
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-instances"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SERVICE_INSTANCES) }));
}
async function openServiceDetail(page: Page, tab: 'info' | 'instances' | 'config') {
  await page.goto('/ui/services');
  await expect(page.getByRole('textbox', { name: 'Search services' })).toBeVisible({ timeout: 15_000 });
  await page.locator('button').filter({ hasText: /service-name-that-is-extremely-long/ }).first().click();
  if (tab !== 'info') await page.locator(`#service-tab-${tab}`).click();
}

/** 详情页签：tablist/tabpanel 关联、roving tabIndex 与方向键/Home/End 自动激活。 */
test('Services 详情页签语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockServiceDetail(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceDetail(page, 'info');
      const list = page.locator('[role="tablist"][aria-label="服务详情页签"]');
      await expect(list).toBeVisible();
      const tabs = page.getByRole('tab');
      await expect(tabs).toHaveCount(3);
      for (const id of ['info', 'instances', 'config']) {
        expect(await page.locator(`#service-tab-${id}`).getAttribute('aria-controls')).toBe('service-detail-panel');
      }
      expect(await page.locator('#service-tab-info').getAttribute('aria-selected')).toBe('true');
      expect(await page.locator('#service-tab-info').getAttribute('tabindex')).toBe('0');
      expect(await page.locator('#service-tab-instances').getAttribute('aria-label')).toBe('Instances (2)');
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('service-tab-info');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const r = await list.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(r.l).toBeGreaterThanOrEqual(0);
      expect(r.r).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.locator('#service-tab-info').focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#service-tab-instances')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#service-tab-instances')).toBeFocused();
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('service-tab-instances');
      await page.keyboard.press('End');
      await expect(page.locator('#service-tab-config')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#service-tab-config')).toBeFocused();
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('service-tab-config');
      await page.keyboard.press('Home');
      await expect(page.locator('#service-tab-info')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#service-tab-info')).toBeFocused();
    }
  }
});

/** Instances 页签：小字达 AA、语义色收敛、筛选组与失败态就地重试。 */
test('Services Instances 页签状态小字与失败重试', async ({ page }) => {
  await signIn(page);
  const state: { failInstances?: boolean } = {};
  await mockServiceDetail(page, state);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceDetail(page, 'instances');
      const group = page.locator('[role="group"][aria-label="实例状态筛选"]');
      await expect(group).toBeVisible();
      expect(await group.locator('button[aria-pressed="true"]').count()).toBe(1);
      const rows = page.locator('main div.bg-canvas.border');
      await expect(rows).toHaveCount(2);
      expect(await rows.first().locator('[class*="text-ink-faint"]').count()).toBe(0);
      expect(await rows.first().locator('[class*="text-gray-"]').count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const box = await rows.first().evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right), sw: e.scrollWidth, cw: e.clientWidth }; });
      expect(box.l).toBeGreaterThanOrEqual(0);
      expect(box.r).toBeLessThanOrEqual(width);
      expect(box.sw).toBeLessThanOrEqual(box.cw);
      await group.locator('button').nth(1).click();
      expect(await group.locator('button').nth(1).getAttribute('aria-pressed')).toBe('true');
      expect(await group.locator('button').nth(1).getAttribute('class')).toContain('text-success-700');
      await expect(rows).toHaveCount(1);
      // 按钮 color/background 有 150ms transition，等落定后再测对比度，避免取到过渡中间色。
      await page.waitForTimeout(350);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} online`).toEqual([]);
      // 刷新失败：中文语境 + 可播报 + 就地重试，且不伪装成「无实例」。
      state.failInstances = true;
      await page.locator('button[aria-label="刷新实例"]').click();
      const alert = page.locator('[data-slot="service-instances-load-error"] [role="alert"]');
      await expect(alert).toContainText('实例列表加载失败：boom-instances');
      await expect(page.locator('[data-slot="page-state-empty"]')).toHaveCount(0);
      expect(await page.locator('[role="alert"]').filter({ hasText: 'Failed to load instances' }).count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} fail`).toEqual([]);
      state.failInstances = false;
      await page.locator('[data-slot="service-instances-load-error"] button').click();
      await expect(alert).toHaveCount(0);
      await expect(group).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** Config 页签：底部小字、编辑器可访问名/语法错误关联与加载失败恢复。 */
test('Services Config 页签编辑器语义与加载失败态', async ({ page }) => {
  await signIn(page);
  const state: { failConfig?: boolean } = {};
  await mockServiceDetail(page, state);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceDetail(page, 'config');
      const editor = page.getByRole('textbox', { name: '服务配置 JSON 编辑器' });
      await expect(editor).toBeVisible();
      expect(await editor.getAttribute('aria-invalid')).toBeNull();
      expect(await page.locator('[role="tabpanel"] [class*="text-ink-faint"]').count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const box = await editor.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(box.l).toBeGreaterThanOrEqual(0);
      expect(box.r).toBeLessThanOrEqual(width);
      await editor.fill('{ bad json');
      await expect(editor).toHaveAttribute('aria-invalid', 'true');
      expect(await editor.getAttribute('aria-describedby')).toBe('service-config-json-error');
      expect(await page.locator('#service-config-json-error').textContent()).toBeTruthy();
      // 切换服务触发重新加载，注入失败后编辑器禁用并给出就地重试。
      state.failConfig = true;
      await page.locator('#service-tab-info').click();
      await page.locator('#service-tab-config').click();
      const alert = page.locator('[data-slot="service-config-load-error"] [role="alert"]');
      await expect(alert).toContainText('服务配置加载失败：boom-config');
      await expect(editor).toBeDisabled();
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} fail`).toEqual([]);
      state.failConfig = false;
      await page.locator('[data-slot="service-config-load-error"] button').click();
      await expect(alert).toHaveCount(0);
      await expect(editor).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

/** Instances 详情页夹具：短主机名便于量窄屏头部，叠加可切换的列表失败/真空态。 */
const DETAIL_INSTANCES = [1, 2, 3].map(i => ({
  agent_id: 'agent-' + i, app_id: 'app-1', app_name: 'alpha', service_name: 'svc-alpha',
  hostname: 'host-' + i, ip: '10.0.0.' + i, version: '1.2.3', pid: 1000 + i,
  start_time: Date.now() - 3600000 * i, registered_at: Date.now() - 7200000 * i,
  last_heartbeat: Date.now() - 10000 * i, labels: { env: 'prod' },
  status: { state: i % 2 ? 'online' : 'offline' },
  ...(i === 1 ? { arthas_tunnel_agent_id: 'tunnel-1', arthas_tunnel_source: 'local',
    ops_revision_applied: 'rev-7' } : {}),
}));
async function mockInstanceDetailState(page: Page, state: { fail?: boolean; empty?: boolean } = {}) {
  await page.route('**/api/v2/instances**', route => {
    const u = new URL(route.request().url());
    if (u.pathname !== '/api/v2/instances') return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{}' });
    if (state.fail) return route.fulfill({ status: 500, contentType: 'application/json',
      body: '{"error":"boom-instances"}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ instances: state.empty ? [] : DETAIL_INSTANCES,
        total: state.empty ? 0 : DETAIL_INSTANCES.length }) });
  });
  await page.route('**/api/v2/apps**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ app_id: 'app-1', services: [
        { id: 's1', app_id: 'app-1', service_name: 'svc-alpha', instance_count: 2, online_count: 1 },
      ], total: 1 }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INSTANCES_APPS) });
  });
  await page.route('**/api/v2/tasks**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"tasks":[],"has_more":false}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
}

/** 详情页签：tablist/tabpanel 关联、roving tabIndex 与方向键/Home/End 自动激活。 */
test('Instances 详情页签语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockInstanceDetailState(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instances');
      const list = page.locator('[role="tablist"][aria-label="实例详情页签"]');
      await expect(list).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('tab')).toHaveCount(2);
      for (const id of ['overview', 'tasks']) {
        expect(await page.locator(`#instance-tab-${id}`).getAttribute('aria-controls')).toBe('instance-detail-panel');
      }
      expect(await page.locator('#instance-tab-overview').getAttribute('aria-selected')).toBe('true');
      expect(await page.locator('#instance-tab-overview').getAttribute('tabindex')).toBe('0');
      expect(await page.locator('#instance-tab-tasks').getAttribute('tabindex')).toBe('-1');
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('instance-tab-overview');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const r = await list.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(r.l).toBeGreaterThanOrEqual(0);
      expect(r.r).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.locator('#instance-tab-overview').focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#instance-tab-tasks')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#instance-tab-tasks')).toBeFocused();
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('instance-tab-tasks');
      await page.keyboard.press('Home');
      await expect(page.locator('#instance-tab-overview')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#instance-tab-overview')).toBeFocused();
      await page.keyboard.press('End');
      await expect(page.locator('#instance-tab-tasks')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#instance-tab-tasks')).toBeFocused();
    }
  }
});

/** 状态筛选语义、窄屏头部几何与 Overview 的 AA 收敛。 */
test('Instances 状态筛选与窄屏详情头部几何', async ({ page }) => {
  await signIn(page);
  await mockInstanceDetailState(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instances');
      const group = page.locator('[role="group"][aria-label="实例状态筛选"]');
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group.locator('button')).toHaveCount(6);
      await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
      // 等实例接口落定后再断言计数，避免读到加载中的 0。
      await expect(group.locator('button').first()).toHaveAttribute('aria-label', 'All: 3');
      const heading = page.locator('main h3').first();
      await expect(heading).toHaveText('host-1');
      const box = await heading.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right), cw: e.clientWidth }; });
      expect(box.cw).toBeGreaterThanOrEqual(40);
      expect(box.l).toBeGreaterThanOrEqual(0);
      expect(box.r).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await page.locator('[role="tabpanel"] [class*="text-ink-faint"]').count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      const revision = page.locator('[role="tabpanel"] div').filter({ hasText: /^Ops revision:/ }).first();
      await expect(revision).toBeVisible();
      expect(await revision.evaluate(e => getComputedStyle(e).color))
        .toBe(dark ? 'rgb(203, 213, 225)' : 'rgb(51, 65, 85)');
      await group.locator('button').nth(3).click();
      expect(await group.locator('button').nth(3).getAttribute('aria-pressed')).toBe('true');
      expect(await group.locator('button').nth(3).getAttribute('class')).toContain('dark:text-primary-200');
      expect(await group.locator('button[aria-pressed="true"]').count()).toBe(1);
      // 筛选按钮有 150ms transition，等落定后再测对比度。
      await page.waitForTimeout(350);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} arthas`).toEqual([]);
    }
  }
});

/** 加载失败不伪装成空态，就地重试可恢复；真空态仍保留原引导。 */
test('Instances 加载失败语义与就地重试', async ({ page }) => {
  await signIn(page);
  const state: { fail?: boolean; empty?: boolean } = { fail: true };
  await mockInstanceDetailState(page, state);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      state.fail = true;
      state.empty = false;
      await page.goto('/ui/instances');
      const banner = page.locator('[data-slot="instances-load-error"] [role="alert"]');
      await expect(banner).toContainText('实例列表加载失败，请重试');
      await expect(page.locator('[data-slot="instances-detail-load-error"]')).toBeVisible();
      expect(await page.locator('main').textContent()).not.toContain('该服务下暂无实例');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} fail`).toEqual([]);
      state.fail = false;
      await page.locator('[data-slot="instances-load-error"] button').click();
      await expect(banner).toHaveCount(0);
      await expect(page.locator('[role="tablist"]')).toBeVisible();
      // 真空态与失败态必须不同：没有 banner，仍是原有中文空态。
      state.empty = true;
      await page.goto('/ui/instances');
      await expect(banner).toHaveCount(0);
      // 加载态右栏先显示默认占位，等空态渲染完再对比，避免把时序误判成语义回归。
      await expect(page.locator('main')).toContainText('该服务下暂无实例');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} empty`).toEqual([]);
    }
  }
});

/** Tasks 页签夹具：六种状态覆盖状态色，叠加可切换的列表失败态。 */
const TASKS_FIXTURE = ([['task-1', 2, 'arthas_attach'], ['task-2', 1, 'async-profiler'],
  ['task-3', 3, 'arthas_detach'], ['task-4', 5, 'arthas_attach'],
  ['task-5', 6, 'async-profiler'], ['task-6', 4, 'arthas_attach']] as [string, number, string][])
  .map(([id, status, type], i) => ({ task_id: id, agent_id: 'agent-1', service_name: 'svc-alpha',
    status, created_at_millis: Date.now() - 60000 * (i + 1),
    task: { task_id: id, task_type: type, task_type_name: type, parameters_json: '{}', timeout_millis: 60000 } }));
async function mockTasksFlow(page: Page, state: { fail?: boolean } = {}) {
  await page.route('**/api/v2/instances**', route => {
    const u = new URL(route.request().url());
    if (u.pathname !== '/api/v2/instances') return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ instances: DETAIL_INSTANCES, total: DETAIL_INSTANCES.length }) });
  });
  await page.route('**/api/v2/apps**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ app_id: 'app-1', services: [
        { id: 's1', app_id: 'app-1', service_name: 'svc-alpha', instance_count: 2, online_count: 1 },
      ], total: 1 }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INSTANCES_APPS) });
  });
  await page.route('**/api/v2/tasks**', route => {
    const u = new URL(route.request().url());
    if (u.pathname !== '/api/v2/tasks') return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ ...TASKS_FIXTURE[0], result: null }) });
    if (state.fail) return route.fulfill({ status: 500, contentType: 'application/json',
      body: '{"error":"boom-tasks"}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ tasks: TASKS_FIXTURE, total: TASKS_FIXTURE.length }) });
  });
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
}
async function openTasksTab(page: Page) {
  await page.goto('/ui/instances');
  await page.locator('#instance-tab-tasks').click();
  await expect(page.locator('[role="tabpanel"]')).toHaveAttribute('aria-labelledby', 'instance-tab-tasks');
}

/** 任务行键盘可达、取消按钮聚焦可见、状态色达 AA 且详情抽屉键盘契约不退化。 */
test('Tasks 列表键盘与状态语义色', async ({ page }) => {
  await signIn(page);
  await mockTasksFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openTasksTab(page);
      const rows = page.locator('[role="tabpanel"] [role="button"]');
      await expect(rows).toHaveCount(6);
      expect(await rows.first().getAttribute('tabindex')).toBe('0');
      expect(await rows.first().getAttribute('aria-label')).toContain('查看任务');
      const badge = page.locator('[role="tabpanel"] span').filter({ hasText: /^pending$/ }).first();
      expect(await badge.getAttribute('class')).toContain('dark:text-warning-200');
      const cancel = page.locator('button[title="Cancel Task"]').first();
      expect(await cancel.getAttribute('aria-label')).toContain('取消任务');
      expect(await cancel.getAttribute('class')).toContain('focus-visible:opacity-100');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await rows.first().focus();
      await page.keyboard.press('Tab');
      await expect.poll(() => cancel.evaluate(e => Number(getComputedStyle(e).opacity))).toBeGreaterThan(0.99);
      await rows.first().focus();
      await page.keyboard.press('Enter');
      const drawer = page.locator('[role="dialog"][aria-label="Task Detail"]');
      await expect(drawer).toBeVisible();
      // Drawer 打开后 requestAnimationFrame 才把焦点移入面板；等焦点落定再按 Escape，
      // 避免键盘事件早于面板的 Escape effect 注册。
      await expect.poll(() => drawer.evaluate(e => e.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
    }
  }
});

/** 创建任务弹层：dialog 语义、可访问名、Tab 焦点陷阱与 Escape 焦点归还。 */
test('Tasks 创建弹层语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockTasksFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openTasksTab(page);
      const trigger = page.getByRole('button', { name: /Create Task/ }).first();
      await trigger.click();
      const dialog = page.locator('[role="dialog"][aria-labelledby="create-task-title"]');
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      await expect(dialog).toHaveAttribute('tabindex', '-1');
      await expect.poll(() => dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
      expect(await page.getByRole('button', { name: '关闭创建任务弹窗' }).count()).toBe(1);
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] input,[role="dialog"] textarea,[role="dialog"] select')]
        .filter(e => !(e.getAttribute('aria-label') || (e.id && document.querySelector(`label[for="${e.id}"]`)) || e.closest('label'))).length);
      expect(unnamed).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} modal`).toEqual([]);
      const box = await dialog.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(box.l).toBeGreaterThanOrEqual(0);
      expect(box.r).toBeLessThanOrEqual(width);
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        expect(await dialog.evaluate(e => e.contains(document.activeElement)), `Tab ${i}`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

/** 任务列表加载失败：中文语境、就地重试，且不伪装成无任务空态。 */
test('Tasks 加载失败语义与就地重试', async ({ page }) => {
  await signIn(page);
  const state: { fail?: boolean } = { fail: true };
  await mockTasksFlow(page, state);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      state.fail = true;
      await openTasksTab(page);
      const banner = page.locator('[data-slot="instance-tasks-load-error"] [role="alert"]');
      await expect(banner).toContainText('任务列表加载失败：boom-tasks');
      expect(await page.locator('main').textContent()).not.toContain('No tasks for this instance');
      expect(await page.locator('[role="alert"]').filter({ hasText: 'Failed to load tasks' }).count()).toBe(0);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} fail`).toEqual([]);
      state.fail = false;
      await page.locator('[data-slot="instance-tasks-load-error"] button').click();
      await expect(banner).toHaveCount(0);
      await expect(page.locator('[role="tabpanel"] [role="button"]')).toHaveCount(6);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} recovered`).toEqual([]);
    }
  }
});

/** SearchableSelect 夹具：三个应用名（含 & 实体字符）用于量组合框与高亮渲染。 */
const SELECT_APPS = [{ id: 'app-1', name: 'alpha' },
  { id: 'app-2', name: 'beta-application-with-a-very-long-name' }, { id: 'app-3', name: 'A&B services' }];
async function mockSelectFlow(page: Page) {
  await page.route('**/api/v2/apps**', route => new URL(route.request().url()).pathname.includes('/services')
    ? route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ app_id: 'app-1', services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) })
    : route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ apps: SELECT_APPS, total: SELECT_APPS.length }) }));
  await page.route('**/api/v2/services**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ services: SERVICES_FIXTURE, total: SERVICES_FIXTURE.length }) }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
}
const selectTrigger = (page: Page) => page.locator('[data-slot="select-trigger"]:visible').last();

/** 组合框/列表框 ARIA 关联、选项语义与逐视口几何。 */
test('共享下拉组合框语义与几何', async ({ page }) => {
  await signIn(page);
  await mockSelectFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/services');
      const trigger = selectTrigger(page);
      await expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
      expect(await trigger.getAttribute('aria-expanded')).toBe('false');
      expect(await trigger.getAttribute('aria-controls')).toBeNull();
      expect(await trigger.getAttribute('class')).toContain('focus-visible:ring-primary-500');
      await trigger.click();
      const panel = page.locator('[data-slot="select-panel"]');
      await expect(panel).toHaveAttribute('role', 'listbox');
      await expect(panel).toHaveAttribute('aria-label', 'All Apps');
      expect(await panel.getAttribute('aria-busy')).toBeNull();
      expect(await trigger.getAttribute('aria-expanded')).toBe('true');
      expect(await trigger.getAttribute('aria-controls')).toBe(await panel.getAttribute('id'));
      const search = panel.locator('input');
      await expect(search).toHaveAttribute('role', 'combobox');
      await expect(search).toHaveAttribute('aria-expanded', 'true');
      await expect(search).toHaveAttribute('aria-autocomplete', 'list');
      await expect(search).toHaveAttribute('aria-haspopup', 'listbox');
      expect(await search.getAttribute('aria-controls')).toBe(await panel.getAttribute('id'));
      await expect(panel.locator('[role="option"]')).toHaveCount(3);
      expect(await panel.locator('[role="option"][data-slot="select-option"]').count()).toBe(3);
      const box = await panel.evaluate(e => { const r = e.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right) }; });
      expect(box.l).toBeGreaterThanOrEqual(0);
      expect(box.r).toBeLessThanOrEqual(width);
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
    }
  }
});

/** 组合框键盘边界：Enter/↑↓/Home/End/Escape 与焦点归还。 */
test('共享下拉键盘边界与焦点归还', async ({ page }) => {
  await signIn(page);
  await mockSelectFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/services');
      const trigger = selectTrigger(page);
      await trigger.focus();
      await page.keyboard.press('Enter');
      const panel = page.locator('[data-slot="select-panel"]');
      await expect(panel).toBeVisible();
      const search = panel.locator('input');
      await expect(search).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(panel).toBeVisible();
      const first = panel.locator('[role="option"]').first();
      expect(await search.getAttribute('aria-activedescendant')).toBe(await first.getAttribute('id'));
      expect(await first.getAttribute('data-highlighted')).toBe('true');
      const options = panel.locator('[role="option"]');
      await page.keyboard.press('End');
      expect(await search.getAttribute('aria-activedescendant')).toBe(await options.nth(2).getAttribute('id'));
      await page.keyboard.press('Home');
      expect(await search.getAttribute('aria-activedescendant')).toBe(await options.nth(0).getAttribute('id'));
      await page.keyboard.press('Escape');
      await page.keyboard.press('ArrowUp');
      await expect(panel).toBeVisible();
      expect(await search.getAttribute('aria-activedescendant')).toBe(await options.nth(2).getAttribute('id'));
      await page.keyboard.press('Enter');
      await expect(panel).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(trigger).toContainText('A&B services');
    }
  }
});

/** 搜索高亮用语义 <mark> 渲染，含 & 的标签不被 HTML 转义破坏。 */
test('共享下拉搜索高亮与实体字符', async ({ page }) => {
  await signIn(page);
  await mockSelectFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/services');
      await selectTrigger(page).click();
      const panel = page.locator('[data-slot="select-panel"]');
      const search = panel.locator('input');
      await search.fill('beta');
      await expect(panel.locator('[role="option"]')).toHaveCount(1);
      const mark = panel.locator('mark');
      await expect(mark).toHaveText('beta');
      expect(await mark.getAttribute('class')).toContain('dark:text-warning-200');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} beta`).toEqual([]);
      await search.fill('&');
      await expect(panel.locator('[role="option"]')).toHaveCount(1);
      await expect(panel.locator('[role="option"]')).toHaveText('A&B services');
      await expect(mark).toHaveText('&');
      expect(await page.locator('main').textContent()).not.toContain('&amp;');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} entity`).toEqual([]);
    }
  }
});

/** Trace 详情六个分析视图页签的 APG 语义与键盘边界。 */
test('Trace 分析视图页签语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      const list = page.locator('[role="tablist"][aria-label="Trace 分析视图页签"]');
      await expect(list).toBeVisible({ timeout: 15_000 });
      await expect(list.locator('[role="tab"]')).toHaveCount(6);
      for (const key of ['timeline','statistics','table','flamegraph','graph','json']) {
        expect(await page.locator(`#trace-view-tab-${key}`).getAttribute('aria-controls')).toBe('trace-view-panel');
      }
      expect(await page.locator('#trace-view-tab-timeline').getAttribute('aria-selected')).toBe('true');
      expect(await page.locator('#trace-view-tab-timeline').getAttribute('tabindex')).toBe('0');
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('trace-view-tab-timeline');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width}`).toEqual([]);
      // 抽屉有滑入动画，等落定后再量几何，避免把中间态当成溢出。
      await expect.poll(() => list.evaluate(e => Math.round(e.getBoundingClientRect().right)),
        { timeout: 10_000 }).toBeLessThanOrEqual(width);
      const r = await list.evaluate(e => { const x = e.getBoundingClientRect();
        return { l: Math.round(x.left), r: Math.round(x.right) }; });
      expect(r.l).toBeGreaterThanOrEqual(0);
      expect(r.r).toBeLessThanOrEqual(width);
      await page.locator('#trace-view-tab-timeline').focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#trace-view-tab-statistics')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#trace-view-tab-statistics')).toBeFocused();
      expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('trace-view-tab-statistics');
      await page.keyboard.press('End');
      await expect(page.locator('#trace-view-tab-json')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#trace-view-tab-json')).toBeFocused();
      await page.keyboard.press('Home');
      await expect(page.locator('#trace-view-tab-timeline')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#trace-view-tab-timeline')).toBeFocused();
    }
  }
});

/** 四个分析视图的小字/语义色/火焰条文字色与逐视口几何。 */
test('Trace 分析视图状态小字与语义色收敛', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      await expect(page.locator('[role="tablist"][aria-label="Trace 分析视图页签"]')).toBeVisible({ timeout: 15_000 });
      for (const key of ['statistics','table','flamegraph','graph']) {
        await page.locator(`#trace-view-tab-${key}`).click();
        expect(await page.locator('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe(`trace-view-tab-${key}`);
        expect(await page.locator('[role="dialog"] [class*="text-ink-faint"]').count()).toBe(0);
        const hard = await page.locator('[role="dialog"]').evaluate(e =>
          (e.innerHTML.match(/(?:bg|text|border|ring)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow)-\d+/g) || []).length);
        expect(hard, `${key} hard=${dark} width=${width}`).toBe(0);
        expect(await page.evaluate(STATE_CONTRAST), `${key} dark=${dark} width=${width}`).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const bars = await page.locator('[role="tabpanel"] div[style*="background-color"]').evaluateAll(es =>
          es.filter(e => (e.textContent || '').trim()).map(e => {
            const lum = (c: string) => { const [r, g, bl] = (c.match(/[\d.]+/g) || ['0']).map(Number);
              const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
              return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl); };
            const a = lum(getComputedStyle(e).color), bb = lum(getComputedStyle(e).backgroundColor);
            return (Math.max(a, bb) + 0.05) / (Math.min(a, bb) + 0.05);
          }).filter(r => r < 4.5));
        expect(bars, `${key} bars dark=${dark} width=${width}`).toEqual([]);
      }
    }
  }
  expect(errors).toEqual([]);
});

/** 统计维度页签、排序头与虚拟行的键盘可达性。 */
test('Trace 分析视图键盘交互回归', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      await expect(page.locator('#trace-view-tab-statistics')).toBeVisible({ timeout: 15_000 });
      await page.locator('#trace-view-tab-statistics').click();
      const inner = page.locator('[role="tablist"][aria-label="统计维度"]');
      await expect(inner).toBeVisible();
      await expect(inner.locator('[role="tab"]')).toHaveCount(2);
      expect(await inner.locator('[role="tab"][aria-selected="true"]').count()).toBe(1);
      await inner.getByRole('tab', { name: /By Operation/ }).click();
      await expect(inner.getByRole('tab', { name: /By Operation/ })).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('[role="tabpanel"] th').filter({ hasText: 'Operation' })).toBeVisible();
      await page.locator('#trace-view-tab-table').click();
      const sort = page.locator('[role="tabpanel"] [role="button"][aria-label="Sort by Duration"]');
      await expect(sort).toBeVisible();
      await sort.focus();
      await page.keyboard.press('Enter');
      await expect(sort).toBeFocused();
      const row = page.locator('[role="tabpanel"] [role="button"][aria-pressed]').first();
      await row.focus();
      await page.keyboard.press('Enter');
      await expect(row).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} table`).toEqual([]);
    }
  }
});

// ============================================================================
// 第一百一十二批：Trace Compare 单页语义令牌、窄屏几何与键盘收敛
// ============================================================================

const DIFF_ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DIFF_ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DIFF_LONG_SVC = 'orders-service-name-that-is-extremely-long-' + 'L'.repeat(110);
const DIFF_BASE_NANO = Date.now() * 1e6;

const diffSpan = (traceId: string, spanId: string, parent: string, name: string,
  svc: string, a: number, b: number) => ({
  traceId, spanId, parentSpanId: parent, name,
  kind: parent ? 'SPAN_KIND_INTERNAL' : 'SPAN_KIND_SERVER',
  startTimeUnixNano: String(DIFF_BASE_NANO + a * 1e8),
  endTimeUnixNano: String(DIFF_BASE_NANO + b * 1e8),
  serviceName: svc, status: { code: 'STATUS_CODE_UNSET' },
  attributes: [{ key: 'http.route', value: { stringValue: '/' + name } }],
});

const DIFF_LONG_TRACES: Record<string, ReturnType<typeof COMPARE_TRACE>> = {
  [DIFF_ID_A]: {
    traceId: DIFF_ID_A, durationNano: '900000000', spanCount: 5, serviceCount: 3,
    rootServiceName: 'gateway', rootSpanName: 'GET /checkout',
    spans: [
      diffSpan(DIFF_ID_A, 'a0', '', 'GET /checkout', 'gateway', 0, 9),
      diffSpan(DIFF_ID_A, 'a1', 'a0', 'POST /orders', DIFF_LONG_SVC, 1, 4),
      diffSpan(DIFF_ID_A, 'a2', 'a1', 'db.query', DIFF_LONG_SVC, 1.5, 2.5),
      diffSpan(DIFF_ID_A, 'a3', 'a0', 'charge', 'billing-service', 3, 6),
      diffSpan(DIFF_ID_A, 'a4', 'a0', 'render', 'gateway', 6, 8.5),
    ],
  },
  [DIFF_ID_B]: {
    traceId: DIFF_ID_B, durationNano: '1200000000', spanCount: 6, serviceCount: 3,
    rootServiceName: 'gateway', rootSpanName: 'GET /checkout',
    spans: [
      diffSpan(DIFF_ID_B, 'b0', '', 'GET /checkout', 'gateway', 0, 12),
      diffSpan(DIFF_ID_B, 'b1', 'b0', 'POST /orders', DIFF_LONG_SVC, 1, 5),
      diffSpan(DIFF_ID_B, 'b2', 'b1', 'db.query', DIFF_LONG_SVC, 1.5, 2.5),
      diffSpan(DIFF_ID_B, 'b3', 'b0', 'render', 'gateway', 7, 11),
      diffSpan(DIFF_ID_B, 'b4', 'b0', 'track', 'analytics-service-only-b', 2, 4.5),
      diffSpan(DIFF_ID_B, 'b5', 'b0', 'GET /checkout/retry', 'gateway', 11, 12),
    ],
  },
};

/** 长服务名夹具：暴露窄屏图例与身份色条的几何/令牌边界。 */
async function mockCompareLong(page: Page) {
  await page.route('**/api/v2/observability/traces/**', route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
    const trace = DIFF_LONG_TRACES[id];
    return trace ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(trace) })
      : route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"trace not found"}' });
  });
}

/** 分析区有可访问名、可聚焦滚动区与关闭后的焦点归还。 */
test('Trace Compare 分析区语义标签与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockTraceCompare(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces/compare?traceA=trace-a&traceB=trace-b');
      await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
      const s = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const labelled = (el: Element | null) => el?.getAttribute('aria-labelledby');
        const scroll = [...main.querySelectorAll('[role="region"][tabindex="0"]')].map(e => ({
          labelled: e.getAttribute('aria-labelledby'),
          exists: !!document.getElementById(e.getAttribute('aria-labelledby') || ''),
          ring: (e as HTMLElement).className.includes('focus-visible:ring-primary-500'),
        }));
        const legend = main.querySelector('[role="list"][aria-label="服务差异图例"]');
        return {
          region: !!main.querySelector('[role="region"][aria-labelledby="trace-comparison-title"]'),
          title: document.getElementById('trace-comparison-title')?.textContent?.trim(),
          labelledOk: ['span-matching-title', 'comparison-statistics-title', 'per-service-duration-title',
            'trace-diff-column-a-title', 'trace-diff-column-b-title']
            .every(id => !!document.getElementById(id)),
          scroll, legend: legend ? {
            label: legend.getAttribute('aria-label'),
            items: [...legend.querySelectorAll('[role="listitem"]')].map(e => ({
              label: e.getAttribute('aria-label'), title: e.getAttribute('title'),
              hiddenDots: e.querySelectorAll('[aria-hidden="true"]').length,
            })),
          } : null,
          closeTitle: [...main.querySelectorAll('button')]
            .find(e => e.getAttribute('aria-label') === 'Close comparison')?.getAttribute('title'),
          table: main.querySelector('table')?.getAttribute('aria-labelledby'),
          busy: main.querySelectorAll('[aria-busy]').length,
        };
      });
      expect(s.region, `region dark=${dark} width=${width}`).toBe(true);
      expect(s.title).toBe('Trace Comparison');
      expect(s.labelledOk).toBe(true);
      expect(s.scroll.length, `scroll regions dark=${dark} width=${width}`).toBe(3);
      expect(s.scroll.every(x => x.labelled && x.exists && x.ring)).toBe(true);
      expect(s.legend?.label).toBe('服务差异图例');
      expect(s.legend?.items.length).toBeGreaterThan(0);
      expect(s.legend?.items.every(x => x.label && x.title === x.label && x.hiddenDots >= 1)).toBe(true);
      expect(s.closeTitle).toBe('Close comparison');
      expect(s.table).toBe('span-matching-title');
      expect(s.busy).toBe(0);
      // 三个滚动区可用 Tab 顺序聚焦
      const first = page.locator('[role="region"][tabindex="0"]').first();
      await first.focus();
      await expect(first).toBeFocused();
      // 关闭按钮卸载后焦点回到输入面板
      await page.getByRole('button', { name: 'Close comparison' }).click();
      await expect(page.getByRole('textbox', { name: 'Trace A' })).toBeFocused();
      expect(await page.locator('[role="region"][aria-labelledby="trace-comparison-title"]').count()).toBe(0);
    }
  }
});

/** 紫色硬编码收敛到 secondary 语义令牌，长名图例在窄屏截断且不溢出。 */
test('Trace Compare 第二身份色与窄屏图例几何收敛', async ({ page }) => {
  await signIn(page);
  await mockCompareLong(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto(`/ui/traces/compare?traceA=${DIFF_ID_A}&traceB=${DIFF_ID_B}`);
      await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
      const g = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const html = main.innerHTML;
        const secondary = [...main.querySelectorAll('[class*="secondary-"]')];
        const bCard = main.querySelector('[class*="bg-secondary-50"]:not([class*="/50"])') as HTMLElement | null;
        const bCol = document.getElementById('trace-diff-column-b-title') as HTMLElement | null;
        const barLabels = [...main.querySelectorAll('span[title="Trace B"]')] as HTMLElement[];
        const bFill = main.querySelector('[class*="bg-secondary-400"].h-full') as HTMLElement | null;
        const legend = main.querySelector('[role="list"][aria-label="服务差异图例"]')!;
        const pills = [...legend.querySelectorAll('[role="listitem"]')] as HTMLElement[];
        const wide = [...main.querySelectorAll('*')].filter(e => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2 && (() => {
            let n: Element | null = e;
            while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
            return true;
          })();
        }).length;
        return {
          sw: document.documentElement.scrollWidth, iw: innerWidth, wide,
          hard: (html.match(/(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald)-\d+/g) || []).length,
          purple: (html.match(/(?:bg|text|border|ring|from|to)-purple-[\w/]+/g) || []).length,
          faint: main.querySelectorAll('[class*="text-ink-faint"]').length,
          malformed: (html.match(/(?:bg|text|border|ring)-[a-z]+-\d+\/\d+\/\d+/g) || []).length,
          secondary: secondary.length,
          card: bCard ? getComputedStyle(bCard).backgroundColor : '',
          colBg: bCol ? getComputedStyle(bCol).backgroundColor : '',
          colFg: bCol ? getComputedStyle(bCol).color : '',
          barLabel: barLabels.length ? getComputedStyle(barLabels[0]).color : '',
          fill: bFill ? getComputedStyle(bFill).backgroundColor : '',
          pills: pills.map(e => {
            const r = e.getBoundingClientRect(), name = e.querySelector('.truncate') as HTMLElement | null;
            const mark = [...e.querySelectorAll('[aria-hidden="true"]')].find(x => /\(-\)|\(\+\)/.test(x.textContent || ''));
            const mr = mark?.getBoundingClientRect();
            return { l: Math.round(r.left), r: Math.round(r.right), truncated: !!name && name.scrollWidth > name.clientWidth,
              markVisible: !!mr && mr.width > 0 && mr.right <= r.right + 1,
              label: e.getAttribute('aria-label') };
          }),
        };
      });
      expect(g.sw, `sw dark=${dark} width=${width}`).toBeLessThanOrEqual(width);
      expect(g.wide, `wide dark=${dark} width=${width}`).toBe(0);
      expect(g.hard, `hard dark=${dark} width=${width}`).toBe(0);
      expect(g.purple).toBe(0);
      expect(g.faint).toBe(0);
      expect(g.malformed).toBe(0);
      expect(g.secondary).toBeGreaterThanOrEqual(8);
      expect(g.card).toBe(dark ? 'rgba(88, 28, 135, 0.3)' : 'rgb(250, 245, 255)');
      expect(g.colBg).toBe(dark ? 'rgba(88, 28, 135, 0.2)' : 'rgba(250, 245, 255, 0.5)');
      expect(g.colFg).toBe(dark ? 'rgb(216, 180, 254)' : 'rgb(107, 33, 168)');
      expect(g.barLabel).toBe(g.colFg);
      expect(g.fill).toBe('rgb(192, 132, 252)');
      expect(g.pills.length).toBeGreaterThan(0);
      expect(g.pills.every(p => p.l >= 0 && p.r <= width)).toBe(true);
      expect(g.pills.filter(p => /（仅 Trace [AB]）/.test(p.label || '')).every(p => p.markVisible)).toBe(true);
      if (width === 390) expect(g.pills.some(p => p.truncated)).toBe(true);
      expect(g.pills.some(p => /（仅 Trace [AB]）/.test(p.label || ''))).toBe(true);
      expect(await page.evaluate(COMPARE_CONTRAST), `AA dark=${dark} width=${width}`).toEqual([]);
    }
  }
});

/** 失败态与关闭后重新对比：语义色、焦点与 URL 契约不回退。 */
test('Trace Compare 失败与重开键盘回归', async ({ page }) => {
  await signIn(page);
  await mockTraceCompare(page);
  let failing = true;
  await page.route('**/api/v2/observability/traces/**', route => {
    if (failing) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-compare"}' });
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(COMPARE_TRACES[id]) });
  });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const width of [390, 1600]) {
    await page.setViewportSize({ width, height: 950 });
    for (const state of ['error', 'loaded'] as const) {
      if (state === 'error') failing = true;
      await page.goto('/ui/traces/compare?traceA=trace-a&traceB=trace-b');
      if (state === 'error') {
        const banner = page.locator('[data-slot="trace-compare-error"] [role="alert"]');
        await expect(banner).toBeVisible({ timeout: 10_000 });
        await expect(banner).toContainText('链路对比加载失败，请重试');
        expect(await page.locator('body').innerText()).not.toContain('boom-compare');
        failing = false;
        await page.getByRole('button', { name: '重试' }).click();
      }
      await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
      const s = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        return { hard: (main.innerHTML.match(/(?:bg|text|border|ring)-purple-[\w/]+/g) || []).length,
          sw: document.documentElement.scrollWidth, iw: innerWidth,
          busy: main.querySelectorAll('[aria-busy]').length,
          regions: main.querySelectorAll('[role="region"][tabindex="0"]').length,
          meta: [...main.querySelectorAll('input')].every(e => e.getAttribute('autocomplete') === 'off'
            && e.getAttribute('spellcheck') === 'false') };
      });
      expect(s.hard).toBe(0);
      expect(s.sw).toBeLessThanOrEqual(s.iw);
      expect(s.busy).toBe(0);
      expect(s.regions).toBe(3);
      expect(s.meta).toBe(true);
      await page.getByRole('button', { name: 'Close comparison' }).click();
      await expect(page.getByRole('textbox', { name: 'Trace A' })).toBeFocused();
      await page.getByRole('textbox', { name: 'Trace B' }).press('Enter');
      await expect(page.getByRole('button', { name: 'Close comparison' })).toBeVisible({ timeout: 10_000 });
      await expect(page).toHaveURL(/traceA=trace-a/);
      await expect(page).toHaveURL(/traceB=trace-b/);
    }
  }
  expect(errors).toEqual([]);
});

// ============================================================================
// 第一百一十三批：规则编辑器弹层的语义令牌、校验播报与键盘精细打磨
// ============================================================================

const EDITOR_LONG = 'L'.repeat(110);
const EDITOR_AGENTS = { instances: [
  { agent_id: 'agent-online-' + EDITOR_LONG, service_name: 'svc-1', hostname: 'host-1',
    ip: '10.0.0.7', version: '1.2.3', status: { state: 'online' } },
  { agent_id: 'agent-offline-' + EDITOR_LONG, service_name: 'svc-1', hostname: 'host-2',
    ip: '10.0.0.8', version: '1.2.3', status: { state: 'offline' } },
] };

/** 在既有规则夹具之上补两条受控实例，供 instance 作用域与状态色使用。 */
async function mockEditorFlow(page: Page) {
  await mockRuleEditor(page);
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify(EDITOR_AGENTS) }));
}

const EDITOR_STATE = () => {
  const d = document.querySelector('[role="dialog"]');
  if (!d) return null;
  const html = d.innerHTML;
  const clone = d.cloneNode(true) as HTMLElement;
  (clone.querySelector('[class*="bg-blue-50/70"]') || clone.querySelector('[class*="bg-primary-50/70"]'))?.remove();
  const panel = d.querySelector('[class*="bg-blue-50/70"]');
  const controls = [...d.querySelectorAll('input,select,textarea')];
  const buttons = [...d.querySelectorAll('button')];
  const wide = [...d.querySelectorAll('*')].filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2 && (() => {
      let n: Element | null = e;
      while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
      return true;
    })();
  }).length;
  const region = d.querySelector('[role="region"][tabindex="0"]');
  return {
    sw: document.documentElement.scrollWidth, iw: innerWidth, wide,
    hard: (html.match(/(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald)-\d+|\btext-ink-faint\b/g) || []),
    hardOutside: (clone.innerHTML.match(/(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald)-\d+|\btext-ink-faint\b/g) || []),
    faint: d.querySelectorAll('[class*="text-ink-faint"]').length,
    panel: panel ? { color: getComputedStyle(panel).color, bg: getComputedStyle(panel).backgroundColor,
      cls: panel.className, sep: [...panel.querySelectorAll('span')].some(x => x.getAttribute('aria-hidden') === 'true') } : null,
    rings: controls.filter(e => (e.className || '').includes('focus:ring-primary-500')
      || (e.className || '').includes('focus-visible:ring-primary-500')).length,
    controls: controls.length,
    buttons: buttons.map(e => ({ t: e.textContent.trim(), ring: e.className.includes('focus-visible:ring-primary-500') })),
    required: controls.filter(e => e.getAttribute('aria-required') === 'true').map(e => e.id),
    invalid: controls.filter(e => e.getAttribute('aria-invalid') === 'true').map(e => ({
      id: e.id, described: e.getAttribute('aria-describedby') })),
    alerts: [...d.querySelectorAll('[role="alert"]')].map(e => ({ id: e.id, t: e.textContent.trim() })),
    group: d.querySelectorAll('[role="group"][aria-labelledby="rule-target-instances-title"]').length,
    region: region ? { id: region.id, labelled: region.getAttribute('aria-labelledby'),
      described: region.getAttribute('aria-describedby'), ti: region.getAttribute('tabindex'),
      ring: region.className.includes('focus-visible:ring-primary-500') } : null,
    accents: controls.filter(e => (e.className || '').includes('accent-primary-600')).length,
    status: [...d.querySelectorAll('span')].filter(e => /^(online|offline)$/.test(e.textContent.trim()))
      .map(e => ({ t: e.textContent.trim(), cls: e.className })),
    active: { tag: document.activeElement?.tagName, id: document.activeElement?.id,
      inDialog: !!document.activeElement?.closest('[role="dialog"]') },
    busy: d.querySelectorAll('[aria-busy]').length,
    bodyOverflow: document.body.style.overflow,
  };
};

const EDITOR_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const d = document.querySelector('[role="dialog"]')!;
  return [...d.querySelectorAll('h3,h4,p,span,div,button,label,input,select,textarea,i')]
    .filter(e => ((e.textContent || '').trim() || e.tagName === 'INPUT') && e.children.length === 0
      && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return +( (x + 0.05) / (y + 0.05)).toFixed(2); })
    .filter(r => r < 4.5);
};

/** 表单页语义令牌、小字 AA 与实例作用域的 group/region/键盘边界。 */
test('规则编辑器语义令牌与实例作用域键盘边界', async ({ page }) => {
  await signIn(page);
  await mockEditorFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/instrumentation');
      const { dialog } = await openRuleModal(page);
      const s = await page.evaluate(EDITOR_STATE);
      expect(s, `state dark=${dark} width=${width}`).not.toBeNull();
      expect(s!.sw).toBeLessThanOrEqual(width);
      expect(s!.wide).toBe(0);
      expect(s!.hard, `hard dark=${dark} width=${width}`).toEqual(['bg-blue-50']);
      expect(s!.hardOutside).toEqual([]);
      expect(s!.faint).toBe(0);
      expect(s!.panel?.color).toBe(dark ? 'rgb(191, 219, 254)' : 'rgb(29, 78, 216)');
      expect(s!.panel?.bg).toBe(dark ? 'rgba(30, 58, 138, 0.3)' : 'rgba(239, 246, 255, 0.7)');
      expect(s!.panel?.cls).toContain('dark:bg-primary-900/30');
      expect(s!.panel?.sep).toBe(true);
      expect(s!.rings).toBe(s!.controls); // 表单控件用语义 focus ring，checkbox 用 accent + focus-visible
      expect(s!.buttons.filter(x => x.ring).length).toBe(s!.buttons.length);
      expect(s!.required).toEqual(['rule-class-name', 'rule-method-name']);
      expect(s!.accents).toBe(1);
      expect(s!.busy).toBe(0);
      expect(s!.active.inDialog).toBe(true);
      expect(s!.bodyOverflow).toBe('hidden');
      expect(await page.evaluate(EDITOR_CONTRAST), `AA dark=${dark} width=${width}`).toEqual([]);
      const scope = dialog.locator('label').filter({ hasText: 'Scope' }).locator('select');
      await scope.selectOption('instance');
      await expect(dialog.locator('#rule-target-instances')).toBeVisible();
      const t = await page.evaluate(EDITOR_STATE);
      expect(t!.group).toBe(1);
      expect(t!.region).toEqual({ id: 'rule-target-instances', labelled: 'rule-target-instances-title',
        described: 'rule-target-instances-hint', ti: '0', ring: true });
      expect(t!.accents).toBe(3);
      expect(t!.status.map(x => x.cls).sort()).toEqual(['text-ink-muted', 'text-success-700 dark:text-success-300']);
      expect(await page.evaluate(EDITOR_CONTRAST), `AA instance dark=${dark} width=${width}`).toEqual([]);
      expect(t!.sw).toBeLessThanOrEqual(width);
      expect(t!.wide).toBe(0);
      await dialog.locator('#rule-target-instances').focus();
      await expect(dialog.locator('#rule-target-instances')).toBeFocused();
    }
  }
});

/** 三种校验失败都播报、标注并把焦点送到出错控件，恢复后清洁。 */
test('规则编辑器校验播报、字段标注与焦点送回', async ({ page }) => {
  await signIn(page);
  await mockEditorFlow(page);
  // 只挡住最后的真实创建请求，让弹层保持打开以便核对校验态已清理。
  await page.route('**/api/v2/instrumentation/rules**', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"blocked"}' })
    : route.fallback());
  for (const width of [390, 1600]) {
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/ui/instrumentation');
    const { dialog } = await openRuleModal(page);
    const submit = dialog.locator('button').filter({ hasText: 'Create Rule' });
    await submit.click();
    const alert = dialog.locator('[role="alert"]');
    await expect(alert).toContainText('请输入类名。');
    await expect(dialog.locator('#rule-class-name')).toBeFocused();
    let s = await page.evaluate(EDITOR_STATE);
    expect(s!.alerts).toEqual([{ id: 'rule-editor-error', t: '请输入类名。' }]);
    expect(s!.invalid).toEqual([{ id: 'rule-class-name', described: 'rule-editor-error' }]);
    expect(await page.evaluate(EDITOR_CONTRAST)).toEqual([]);
    await dialog.locator('#rule-class-name').fill('com.example.OrderService');
    await submit.click();
    await expect(alert).toContainText('请输入方法名。');
    await expect(dialog.locator('#rule-method-name')).toBeFocused();
    s = await page.evaluate(EDITOR_STATE);
    expect(s!.invalid).toEqual([{ id: 'rule-method-name', described: 'rule-editor-error' }]);
    await dialog.locator('#rule-method-name').fill('createOrder');
    const scope = dialog.locator('label').filter({ hasText: 'Scope' }).locator('select');
    await scope.selectOption('instance');
    await submit.click();
    await expect(alert).toContainText('实例级规则至少需要选择一个目标实例。');
    await expect(dialog.locator('#rule-target-instances')).toBeFocused();
    s = await page.evaluate(EDITOR_STATE);
    expect(s!.region?.described).toBe('rule-editor-error');
    expect(s!.invalid).toEqual([]);
    expect(await page.evaluate(EDITOR_CONTRAST)).toEqual([]);
    const checkbox = dialog.locator('#rule-target-instances input[type="checkbox"]').first();
    await checkbox.check();
    await expect(dialog.getByText('1 selected')).toBeVisible();
    await submit.click();
    s = await page.evaluate(EDITOR_STATE);
    expect(s!.alerts, `alerts width=${width}`).toEqual([]);
    expect(s!.region?.described).toBe('rule-target-instances-hint');
    expect(s!.hardOutside).toEqual([]);
  }
});

/** Escape/Tab 与状态色回归：关闭归还焦点、无页面异常、深浅色几何稳定。 */
test('规则编辑器关闭键盘回归与目标状态语义色', async ({ page }) => {
  await signIn(page);
  await mockEditorFlow(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.setViewportSize({ width: 390, height: 950 });
    await page.goto('/ui/instrumentation');
    const { trigger, dialog } = await openRuleModal(page);
    const scope = dialog.locator('label').filter({ hasText: 'Scope' }).locator('select');
    await scope.selectOption('instance');
    const checkbox = dialog.locator('#rule-target-instances input[type="checkbox"]').first();
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(dialog.getByText('1 selected')).toBeVisible();
    const s = await page.evaluate(EDITOR_STATE);
    expect(s!.sw).toBeLessThanOrEqual(390);
    expect(s!.wide).toBe(0);
    expect(s!.hardOutside).toEqual([]);
    expect(s!.status.map(x => x.cls).sort()).toEqual(['text-ink-soft', 'text-success-700 dark:text-success-300']);
    expect(await page.evaluate(EDITOR_CONTRAST)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
  }
  expect(errors).toEqual([]);
});

// ============================================================================
// 第一百一十四批：App 详情保留策略行 + 设置弹层精细打磨
// ============================================================================

const RETENTION_FIXTURE = {
  trace: { value: '168h0m0s', source: 'app', platform_default: '720h0m0s' },
  metric: { value: '984h0m0s', source: 'app', platform_default: '720h0m0s' },
  log: { value: '720h0m0s', source: 'platform', platform_default: '720h0m0s' },
};

/** 受控保留策略夹具；GET 返回三种形态，PUT/DELETE 只回成功，不写真实配置。 */
async function mockRetentionFlow(page: Page) {
  await mockApps(page);
  await page.route('**/api/v2/apps**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v2/apps') return route.fallback();
    if (path.endsWith('/retention')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(RETENTION_FIXTURE) });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"message":"ok","success":true}' });
  });
}

const RETENTION_STATE = () => {
  const ds = [...document.querySelectorAll('[role="dialog"]')];
  const drawer = ds.find(d => (d.getAttribute('aria-label') || '').includes('配置'));
  const root = drawer || document.querySelector('main') || document.body;
  const modal = document.querySelector('[data-slot="retention-edit-modal"] > div.relative');
  const rows = [...root.querySelectorAll('div[role="button"][class*="cursor-pointer"]')].map(e => ({
    aria: e.getAttribute('aria-label'), ti: e.getAttribute('tabindex'),
    ring: e.className.includes('focus-visible:ring-primary-500'),
    reset: e.querySelector('button')?.getAttribute('aria-label') || null,
    resetRing: e.querySelector('button')?.className.includes('focus-visible:ring-primary-500') || false,
    bg: getComputedStyle(e).backgroundColor,
  }));
  const chips = modal ? [...modal.querySelectorAll('button')].filter(e => /^\d+d$|^自定义$/.test(e.textContent.trim()))
    .map(e => ({ t: e.textContent.trim(), pressed: e.getAttribute('aria-pressed'),
      bg: getComputedStyle(e).backgroundColor, fg: getComputedStyle(e).color,
      ring: e.className.includes('focus-visible:ring-primary-500') })) : [];
  const custom = modal?.querySelector('input[type="number"]') as HTMLInputElement | null;
  const buttons = [...root.querySelectorAll('button')];
  const wide = [...root.querySelectorAll('*')].filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2 && (() => {
      let n: Element | null = e;
      while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
      return true;
    })();
  }).length;
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return {
    sw: document.documentElement.scrollWidth, iw: innerWidth, wide,
    hard: (root.innerHTML.match(hardRe) || []),
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    dialogs: ds.map(d => ({ role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'),
      label: d.getAttribute('aria-label'), labelledby: d.getAttribute('aria-labelledby') })),
    title: modal?.getAttribute('aria-labelledby')
      ? document.getElementById(modal.getAttribute('aria-labelledby')!)?.textContent.trim() : null,
    busy: modal?.getAttribute('aria-busy') ?? null,
    groups: root.querySelectorAll('[role="group"]').length,
    rows, chips,
    custom: custom ? { id: custom.id, label: custom.getAttribute('aria-label'),
      invalid: custom.getAttribute('aria-invalid'), described: custom.getAttribute('aria-describedby'),
      ring: custom.className.includes('focus:ring-primary-500') } : null,
    alerts: [...document.querySelectorAll('[role="alert"]')].map(e => ({ id: e.id, t: e.textContent.trim() })),
    buttons: buttons.map(e => ({ t: e.textContent.trim().slice(0, 16), aria: e.getAttribute('aria-label'),
      ring: e.className.includes('focus-visible:ring-primary-500') })),
    active: { tag: document.activeElement?.tagName, id: document.activeElement?.id,
      aria: document.activeElement?.getAttribute('aria-label'),
      inModal: !!modal?.contains(document.activeElement), inDrawer: !!drawer?.contains(document.activeElement) },
    bodyOverflow: document.body.style.overflow,
  };
};

const RETENTION_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  return [...document.querySelectorAll('[role="dialog"]')].flatMap(d =>
    [...d.querySelectorAll('span,button,div,p,label,i,h2,h3,h4,code,b,input')]
      .filter(e => ((e.textContent || '').trim() || e.tagName === 'INPUT') && e.children.length === 0
        && e.getBoundingClientRect().width > 0)
      .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
        const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
        return +((x + 0.05) / (y + 0.05)).toFixed(2); }).filter(r => r < 4.5));
};

/** 抽屉与保留行：语义令牌、可键盘行、AA 与嵌套弹层焦点边界。 */
test('Applications 保留策略行语义与嵌套弹层键盘边界', async ({ page }) => {
  await signIn(page);
  await mockRetentionFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/apps');
      const configure = page.locator('button[aria-label="Configure"]').first();
      await configure.click();
      await expect(page.locator('[role="dialog"][aria-label="应用 acme 配置"]')).toBeVisible();
      await expect(page.locator('[role="dialog"] div[role="button"][class*="cursor-pointer"]')).toHaveCount(3);
      // 配置弹层在骨架重渲染时会短暂清空行；等状态稳定再取快照，避免既有工具时序 flake
      await expect.poll(async () => (await page.evaluate(RETENTION_STATE)).rows.length, { timeout: 5_000 }).toBe(3);
      const s = await page.evaluate(RETENTION_STATE);
      expect(s.sw, `sw dark=${dark} width=${width}`).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.dialogs.length).toBe(1);
      expect(s.groups).toBe(1);
      expect(s.rows.length).toBe(3);
      expect(s.rows.every(r => r.ti === '0' && r.ring && /^设置 (trace|metric|log) 保留策略/.test(r.aria || ''))).toBe(true);
      expect(s.rows.map(r => r.reset)).toEqual(['重置 trace 保留策略', '重置 metric 保留策略', null]);
      expect(s.rows.filter(r => r.reset).every(r => r.resetRing)).toBe(true);
      expect(s.buttons.every(b => b.ring)).toBe(true);
      await expect.poll(async () => await page.evaluate(RETENTION_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const rows = page.locator('[role="dialog"] div[role="button"][class*="cursor-pointer"]');
      await rows.first().focus();
      await page.keyboard.press('Enter');
      const modal = page.locator('[data-slot="retention-edit-modal"] [role="dialog"]');
      await expect(modal).toBeVisible();
      await expect.poll(() => page.evaluate(() => !!document.querySelector('[data-slot="retention-edit-modal"] [role="dialog"]')?.contains(document.activeElement))).toBe(true);
      const t = await page.evaluate(RETENTION_STATE);
      expect(t.dialogs.length).toBe(2);
      expect(t.title).toBe('设置 Trace Retention');
      expect(t.chips.length).toBe(6);
      expect(t.chips.filter(c => c.pressed === 'true').length).toBe(1);
      expect(t.chips.every(c => c.ring)).toBe(true);
      expect(t.bodyOverflow).toBe('hidden');
      await expect.poll(async () => await page.evaluate(RETENTION_CONTRAST), { timeout: 5_000 }).toEqual([]);
      // 嵌套弹层内 Tab 循环，抽屉的 Tab 陷阱不再抢焦点
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        expect(await modal.evaluate(e => e.contains(document.activeElement)), `Tab ${i}`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      await expect(page.locator('[role="dialog"][aria-label="应用 acme 配置"]')).toBeVisible();
      await expect(rows.first()).toBeFocused();
      const u = await page.evaluate(RETENTION_STATE);
      expect(u.dialogs.length).toBe(1);
      expect(u.bodyOverflow).toBe('');
      await page.keyboard.press('Escape');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    }
  }
});

/** 预设/自定义语义、无效值播报与键盘提交恢复。 */
test('Applications 保留策略预设校验播报与键盘提交', async ({ page }) => {
  await signIn(page);
  await mockRetentionFlow(page);
  for (const width of [390, 1600]) {
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/ui/apps');
    await page.locator('button[aria-label="Configure"]').first().click();
    const rows = page.locator('[role="dialog"] div[role="button"][class*="cursor-pointer"]');
    await rows.nth(1).click();
    const modal = page.locator('[data-slot="retention-edit-modal"] [role="dialog"]');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: '14d' }).click();
    let s = await page.evaluate(RETENTION_STATE);
    expect(s.chips.find(c => c.t === '14d')?.pressed).toBe('true');
    expect(s.chips.filter(c => c.pressed === 'true').length).toBe(1);
    await expect.poll(async () => (await page.evaluate(RETENTION_STATE)).chips.find(c => c.t === '14d')?.fg,
      { timeout: 5_000 }).toBe('rgb(255, 255, 255)');
    await expect.poll(async () => await page.evaluate(RETENTION_CONTRAST), { timeout: 5_000 }).toEqual([]);
    await modal.getByRole('button', { name: '自定义' }).click();
    const input = modal.locator('#retention-custom-days');
    await expect(input).toBeFocused();
    s = await page.evaluate(RETENTION_STATE);
    expect(s.chips.find(c => c.t === '自定义')?.pressed).toBe('true');
    expect(s.custom).toEqual({ id: 'retention-custom-days', label: '自定义保留天数',
      invalid: null, described: null, ring: true });
    await modal.getByRole('button', { name: '确定' }).click();
    await expect(modal.getByRole('alert')).toContainText('请输入大于 0 的天数');
    await expect(input).toBeFocused();
    s = await page.evaluate(RETENTION_STATE);
    expect(s.alerts).toEqual([{ id: 'retention-custom-error', t: '请输入大于 0 的天数' }]);
    expect(s.custom?.invalid).toBe('true');
    expect(s.custom?.described).toBe('retention-custom-error');
    await expect.poll(async () => await page.evaluate(RETENTION_CONTRAST), { timeout: 5_000 }).toEqual([]);
    await input.fill('42');
    s = await page.evaluate(RETENTION_STATE);
    expect(s.alerts).toEqual([]);
    expect(s.custom?.invalid).toBe(null);
    await input.press('Enter');
    await expect(modal).toHaveCount(0);
    await expect(page.locator('[role="dialog"][aria-label="应用 acme 配置"]')).toBeVisible();
  }
});

/** 重置按钮不冒泡打开弹层；抽屉 Escape 与焦点归还保持稳定。 */
test('Applications 保留策略重置不冒泡且抽屉可访问名回归', async ({ page }) => {
  await signIn(page);
  await mockRetentionFlow(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.setViewportSize({ width: 390, height: 950 });
    await page.goto('/ui/apps');
    const configure = page.locator('button[aria-label="Configure"]').first();
    await configure.click();
    const drawer = page.locator('[role="dialog"][aria-label="应用 acme 配置"]');
    await expect(drawer).toBeVisible();
    const s = await page.evaluate(RETENTION_STATE);
    expect(s.buttons.find(b => b.t === '删除应用')).toBeDefined();
    expect(s.hard).toEqual([]);
    await drawer.getByRole('button', { name: '重置 trace 保留策略' }).click();
    await expect(page.locator('[data-slot="retention-edit-modal"]')).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('[role="dialog"] div[role="button"]').length),
      { timeout: 5_000 }).toBe(3);
    await expect.poll(async () => await page.evaluate(RETENTION_CONTRAST), { timeout: 5_000 }).toEqual([]);
    await page.waitForTimeout(350);
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(configure).toBeFocused();
  }
  expect(errors).toEqual([]);
});

// ============================================================================
// 第一百一十五批：Trace 详情 Timeline 视图的状态色、折叠区与键盘精细打磨
// ============================================================================

const TIMELINE_STATE = () => {
  const d = document.querySelector('[role="dialog"]');
  if (!d) return null;
  const html = d.innerHTML;
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const rows = [...d.querySelectorAll('div[role="button"][aria-expanded]')].map(e => ({
    aria: e.getAttribute('aria-label'), expanded: e.getAttribute('aria-expanded'),
    bg: getComputedStyle(e).backgroundColor, ring: e.className.includes('focus-visible:ring-primary-500'),
  }));
  const accordions = [...d.querySelectorAll('button[aria-expanded][aria-controls][id]')].map(e => {
    const panel = document.getElementById(e.getAttribute('aria-controls') || '');
    return { t: (e.textContent || '').trim().slice(0, 20), expanded: e.getAttribute('aria-expanded'),
      id: e.id, controls: e.getAttribute('aria-controls'),
      panel: panel ? { role: panel.getAttribute('role'), labelled: panel.getAttribute('aria-labelledby') } : null,
      ring: e.className.includes('focus-visible:ring-primary-500') };
  });
  const copies = [...d.querySelectorAll('button[title="Copy value"]')].map(e => ({
    aria: e.getAttribute('aria-label'), focusVisible: e.className.includes('focus-visible:opacity-100'),
    ring: e.className.includes('focus-visible:ring-primary-500'), opacity: getComputedStyle(e).opacity }));
  const pills = [...d.querySelectorAll('span')].filter(e => /^(ERROR|OK|UNSET|LINK)$/.test((e.textContent || '').trim()))
    .map(e => ({ t: (e.textContent || '').trim(), fg: getComputedStyle(e).color, cls: e.className.slice(0, 120) }));
  const values = [...d.querySelectorAll('td span span, td span')]
    .filter(e => /^(true|ERROR|404|302|200|false)$/.test((e.textContent || '').trim()))
    .map(e => ({ t: (e.textContent || '').trim(), fg: getComputedStyle(e).color, cls: e.className.slice(0, 100) }));
  const wide = [...d.querySelectorAll('*')].filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2 && (() => {
      let n: Element | null = e;
      while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
      return true;
    })();
  }).length;
  return {
    sw: document.documentElement.scrollWidth, iw: innerWidth, wide,
    hard: (html.match(hardRe) || []), faint: d.querySelectorAll('[class*="text-ink-faint"]').length,
    regions: d.querySelectorAll('[role="region"]').length,
    rows, accordions, copies, pills, values,
    table: d.querySelector('table')?.getAttribute('aria-label') ?? null,
    search: { input: !!d.querySelector('input[placeholder*="Search service"]'),
      summary: [...d.querySelectorAll('span')].map(e => (e.textContent || '').trim()).find(t => /^\d+\/\d+ matches$/.test(t)) || null },
    active: { tag: document.activeElement?.tagName, aria: document.activeElement?.getAttribute('aria-label') },
  };
};

const TIMELINE_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const d = document.querySelector('[role="dialog"]')!;
  return [...d.querySelectorAll('span,button,div,p,label,i,h3,h4,td,th,code,b,input')]
    .filter(e => ((e.textContent || '').trim() || e.tagName === 'INPUT') && e.children.length === 0
      && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
      return +((x + 0.05) / (y + 0.05)).toFixed(2); }).filter(r => r < 4.5);
};

/** Timeline 展开态的语义令牌、折叠区 ARIA 与复制控件键盘可达性。 */
test('Trace 详情 Timeline 折叠区与键值表键盘边界', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
      await page.locator('[role="dialog"] div[role="button"][aria-expanded]').first().click();
      await expect(page.locator('[role="dialog"] button[aria-expanded][aria-controls][id]').first()).toBeVisible();
      let s = await page.evaluate(TIMELINE_STATE);
      expect(s, `state dark=${dark} width=${width}`).not.toBeNull();
      expect(s!.sw).toBeLessThanOrEqual(width);
      expect(s!.wide).toBe(0);
      expect(s!.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s!.faint).toBe(0);
      expect(s!.regions).toBeGreaterThanOrEqual(1);
      expect(s!.table).toBe('Span 键值明细');
      expect(s!.accordions.length).toBeGreaterThanOrEqual(1);
      expect(s!.accordions.every(a => a.expanded === 'true' && a.id && a.controls
        && a.panel?.role === 'region' && a.panel.labelled === a.id && a.ring)).toBe(true);
      expect(s!.copies.length).toBeGreaterThan(0);
      expect(s!.copies.every(c => c.aria && c.focusVisible && c.ring)).toBe(true);
      expect(s!.rows.length).toBe(8);
      expect(s!.rows.every(r => r.ring && /^service-name-that-is-extremely-long/.test(r.aria || ''))).toBe(true);
      await expect.poll(async () => await page.evaluate(TIMELINE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const copy = page.locator('[role="dialog"] button[title="Copy value"]').first();
      await copy.focus();
      // 程序式 focus 不触发 :focus-visible；补一次键盘操作建立键盘模态，再等 opacity 过渡落定。
      await page.keyboard.press('Shift');
      await expect.poll(() => copy.evaluate(e => getComputedStyle(e).opacity), { timeout: 5_000 }).toBe('1');
      const acc = page.locator('[role="dialog"] button[aria-expanded][aria-controls][id]').first();
      await acc.focus();
      await page.keyboard.press('Enter');
      s = await page.evaluate(TIMELINE_STATE);
      expect(s!.accordions[0]?.expanded).toBe('false');
      expect(s!.regions).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => await page.evaluate(TIMELINE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 搜索聚焦/匹配/错误行与四种分析视图页签都不残留硬编码状态色。 */
test('Trace 详情搜索行语义色与页签回归', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
      await page.locator('[role="dialog"] input[placeholder*="Search service"]').fill('svc-operation-');
      await expect.poll(async () => (await page.evaluate(TIMELINE_STATE))?.search.summary).not.toBe(null);
      // 抽屉入场动画结束后再量几何，避免把动画中间态当成溢出。
      await expect.poll(async () => (await page.evaluate(TIMELINE_STATE))?.wide, { timeout: 10_000 }).toBe(0);
      let s = await page.evaluate(TIMELINE_STATE);
      expect(s!.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s!.faint).toBe(0);
      expect(s!.sw).toBeLessThanOrEqual(width);
      expect(s!.wide).toBe(0);
      const backgrounds = new Set(s!.rows.map(r => r.bg));
      expect(backgrounds.size, `row backgrounds dark=${dark} width=${width}`).toBeGreaterThan(1);
      await expect.poll(async () => await page.evaluate(TIMELINE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      for (const tab of ['Statistics', 'Table', 'Flamegraph']) {
        await page.locator(`#trace-view-tab-${tab.toLowerCase()}`).click();
        await expect.poll(async () => (await page.evaluate(TIMELINE_STATE))?.hard.length, { timeout: 5_000 }).toBe(0);
        s = await page.evaluate(TIMELINE_STATE);
        expect(s!.sw, `${tab} sw dark=${dark} width=${width}`).toBeLessThanOrEqual(width);
        expect(s!.wide).toBe(0);
      }
    }
  }
});

/** 属性值语义色、状态胶囊与 Show more 小字在深浅色都达 AA。 */
test('Trace 详情属性值与状态胶囊语义色回归', async ({ page }) => {
  await signIn(page);
  await mockDetailTrace(page);
  const now = Date.now() * 1_000_000;
  const attrs = [
    { key: 'http.status_code', value: { stringValue: '404' } },
    { key: 'error', value: { boolValue: true } },
    { key: 'cache.hit', value: { boolValue: false } },
    { key: 'long.text', value: { stringValue: 'X'.repeat(180) } },
  ];
  const spans = Array.from({ length: 4 }, (_, i) => ({
    traceId: DETAIL_TRACE_ID, spanId: 'span-' + i, parentSpanId: i === 0 ? '' : 'span-' + (i - 1),
    name: 'op-' + i, kind: 'SPAN_KIND_INTERNAL',
    startTimeUnixNano: String(now + i * 1e8), endTimeUnixNano: String(now + (i + 1) * 1e8 + 5e7),
    serviceName: 'svc-' + i, status: { code: i === 1 ? 'STATUS_CODE_ERROR' : 'STATUS_CODE_OK' },
    attributes: attrs, links: i === 0 ? [{ traceId: DETAIL_TRACE_ID, spanId: 'span-3', attributes: attrs }] : [],
  }));
  const rich = { traceId: DETAIL_TRACE_ID, durationNano: '400000000', spanCount: 4, serviceCount: 4,
    rootServiceName: spans[0]!.serviceName, rootSpanName: spans[0]!.name, spans };
  await page.route('**/api/v2/observability/traces/**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rich) }));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.setViewportSize({ width: 1600, height: 950 });
    await openDetailTrace(page);
    await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
    await page.locator('[role="dialog"] div[role="button"][aria-expanded]').first().click();
    await expect(page.locator('[role="dialog"] button[aria-expanded][aria-controls][id]').first()).toBeVisible();
    const s = await page.evaluate(TIMELINE_STATE);
    expect(s!.hard, `hard dark=${dark}`).toEqual([]);
    expect(s!.faint).toBe(0);
    expect(s!.pills.some(p => /ERROR|OK|LINK/.test(p.t))).toBe(true);
    expect(s!.pills.every(p => /danger-|success-|primary-|ink-soft|canvas/.test(p.cls))).toBe(true);
    expect(s!.values.length).toBeGreaterThan(0);
    expect(s!.values.every(v => /danger-|success-|warning-|ink-muted|break-all/.test(v.cls))).toBe(true);
    expect(s!.sw).toBeLessThanOrEqual(1600);
    expect(s!.wide).toBe(0);
    await expect.poll(async () => await page.evaluate(TIMELINE_CONTRAST), { timeout: 5_000 }).toEqual([]);
  }
});

// ============================================================================
// 第一百一十六批：TraceQL 组合框与 Span 结果表格精细打磨
// ============================================================================

const QUERY_STATE = () => {
  const bar = document.querySelector('[data-slot="trace-query-bar"]');
  const tbl = document.querySelector('[data-slot="span-result-table"]');
  const html = (bar?.innerHTML || '') + (tbl?.innerHTML || '');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const input = document.querySelector('[data-slot="traceql-input"]');
  const listbox = document.querySelector('[role="listbox"]');
  const options = [...document.querySelectorAll('[data-slot="traceql-suggestion"]')];
  const rows = [...document.querySelectorAll('[data-slot="span-result-row"]')];
  const wide = [...document.querySelectorAll('main *')].filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2 && (() => {
      let n: Element | null = e;
      while (n) { if (getComputedStyle(n).overflowX === 'auto') return false; n = n.parentElement; }
      return true;
    })();
  }).length;
  return {
    sw: document.documentElement.scrollWidth, iw: innerWidth, wide,
    hard: (html.match(hardRe) || []), faint: [...(bar?.querySelectorAll('[class*="text-ink-faint"]') || []),
      ...(tbl?.querySelectorAll('[class*="text-ink-faint"]') || [])].length,
    combobox: input ? { role: input.getAttribute('role'), expanded: input.getAttribute('aria-expanded'),
      autocomplete: input.getAttribute('aria-autocomplete'), haspopup: input.getAttribute('aria-haspopup'),
      controls: input.getAttribute('aria-controls'), active: input.getAttribute('aria-activedescendant'),
      invalid: input.getAttribute('aria-invalid'), described: input.getAttribute('aria-describedby'),
      label: input.getAttribute('aria-label'), ring: input.className.includes('focus:ring-primary-500') } : null,
    listbox: listbox ? { id: listbox.id, label: listbox.getAttribute('aria-label'), busy: listbox.getAttribute('aria-busy') } : null,
    options: options.map(e => ({ id: e.id, role: e.getAttribute('role'), sel: e.getAttribute('aria-selected'),
      ti: e.getAttribute('tabindex'), cls: e.className.slice(0, 130) })),
    validation: [...document.querySelectorAll('[data-slot="traceql-validation"]')].map(e => ({
      id: e.id, role: e.getAttribute('role'), valid: e.getAttribute('data-valid'), t: e.textContent.trim() })),
    run: [...document.querySelectorAll('[data-slot="traceql-run"]')].map(e => ({ ring: e.className.includes('focus-visible:ring-primary-500'),
      ariaDisabled: e.getAttribute('aria-disabled') })),
    table: tbl?.querySelector('table') ? { aria: tbl.querySelector('table')!.getAttribute('aria-label'),
      scopes: [...tbl.querySelectorAll('th')].filter(e => e.getAttribute('scope') === 'col').length,
      heads: tbl.querySelectorAll('th').length } : null,
    scroller: tbl ? { role: tbl.getAttribute('role'), ti: tbl.getAttribute('tabindex'),
      label: tbl.getAttribute('aria-label'), ring: tbl.className.includes('focus-visible:ring-primary-500') } : null,
    rows: rows.map(e => ({ role: e.getAttribute('role'), ti: e.getAttribute('tabindex'),
      label: e.getAttribute('aria-label'), ring: e.className.includes('focus-visible:ring-primary-500') })),
    status: [...document.querySelectorAll('[data-column-key="status"] span')].map(e => ({ t: e.textContent.trim(), cls: e.className.slice(0, 100) })),
    ids: [...document.querySelectorAll('[data-column-key="traceId"] span,[data-column-key="spanId"] span')].map(e => e.className.slice(0, 100)),
    hiddenDots: [...document.querySelectorAll('[data-column-key="name"] span[aria-hidden="true"]')].length,
    active: { tag: document.activeElement?.tagName, slot: document.activeElement?.getAttribute('data-slot') },
  };
};

const QUERY_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const roots = [document.querySelector('[data-slot="trace-query-bar"]'), document.querySelector('[data-slot="span-result-table"]')].filter(Boolean) as Element[];
  return roots.flatMap(r => [...r.querySelectorAll('span,button,div,p,label,i,td,th,input')]
    .filter(e => ((e.textContent || '').trim() || e.tagName === 'INPUT') && e.children.length === 0
      && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
      return +((x + 0.05) / (y + 0.05)).toFixed(2); }).filter(r => r < 4.5));
};

/** TraceQL 组合框语义、候选键盘与校验播报在深浅色/两视口都不退化。 */
test('Traces TraceQL 组合框语义与键盘边界', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      const requests: string[] = [];
      await mockTraces(page, requests);
      await page.goto('/ui/traces');
      const input = page.locator('[data-slot="traceql-input"]');
      await expect(input).toBeVisible({ timeout: 10_000 });
      await input.focus();
      await expect(page.locator('[data-slot="traceql-suggestions"]')).toBeVisible();
      let s = await page.evaluate(QUERY_STATE);
      expect(s.sw, `sw dark=${dark} width=${width}`).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.combobox).toMatchObject({ role: 'combobox', expanded: 'true', autocomplete: 'list',
        haspopup: 'listbox', described: 'traceql-validation', label: 'TraceQL 语句', ring: true });
      expect(s.combobox?.controls).toBe(s.listbox?.id);
      expect(s.listbox?.label).toContain('候选');
      expect(s.options.length).toBeGreaterThan(0);
      expect(s.options.every(o => o.role === 'option' && o.ti === '-1' && o.id)).toBe(true);
      expect(s.options.filter(o => o.sel === 'true').length).toBe(1);
      expect(s.options.find(o => o.sel === 'true')?.id).toBe(s.combobox?.active);
      expect(s.run.every(r => r.ring)).toBe(true);
      expect(s.validation[0]).toMatchObject({ id: 'traceql-validation', role: 'status', valid: 'true' });
      await expect.poll(async () => await page.evaluate(QUERY_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await input.press('ArrowDown');
      s = await page.evaluate(QUERY_STATE);
      expect(s.options.find(o => o.sel === 'true')?.id).toBe(s.combobox?.active);
      expect(s.options[1]?.sel).toBe('true');
      await input.press('Enter');
      expect(await input.inputValue()).toContain('name');
      await input.fill('{ unknown.field = 1 }');
      s = await page.evaluate(QUERY_STATE);
      expect(s.combobox?.invalid).toBe('true');
      expect(s.validation[0]?.role).toBe('alert');
      expect(s.validation[0]?.t).toContain('未知字段');
      await expect.poll(async () => await page.evaluate(QUERY_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** Span 结果表格：语义色、区域/行键盘可达性与列头语义。 */
test('Traces Span 结果表格语义色与键盘边界', async ({ page }) => {
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      const requests: string[] = [];
      await mockTraces(page, requests, ['svc-a']);
      await page.goto('/ui/traces');
      await expect(page.locator('[data-slot="trace-result-toolbar"]')).toBeVisible({ timeout: 10_000 });
      await page.locator('[data-slot="trace-result-view"] [data-view="spans"]').click();
      await expect(page.locator('[data-slot="span-result-row"]').first()).toBeVisible();
      const s = await page.evaluate(QUERY_STATE);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.table?.aria).toBe('Span 查询结果');
      expect(s.table?.scopes).toBe(s.table?.heads);
      expect(s.scroller).toEqual({ role: 'region', ti: '0', label: 'Span 结果表格（可横向滚动）', ring: true });
      expect(s.rows.length).toBe(2);
      expect(s.rows.every(r => r.role === 'button' && r.ti === '0' && r.ring && r.label?.startsWith('打开 Trace '))).toBe(true);
      expect(s.status.every(x => /danger-|success-|ink-muted/.test(x.cls))).toBe(true);
      expect(s.ids.every(x => /text-ink-muted/.test(x))).toBe(true);
      expect(s.hiddenDots).toBe(2);
      await expect.poll(async () => await page.evaluate(QUERY_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const scroller = page.locator('[data-slot="span-result-table"]');
      await scroller.focus();
      await expect(scroller).toBeFocused();
      const row = page.locator('[data-slot="span-result-row"]').first();
      await row.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 10_000 });
    }
  }
});

/** 候选过滤与校验清理回归，且不把技术串泄漏到页面。 */
test('Traces 候选过滤与校验清理回归', async ({ page }) => {
  await signIn(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1600, height: 950 });
  const requests: string[] = [];
  await mockTraces(page, requests, ['svc-a']);
  await page.route('**/api/v2/observability/traces/tags/**/values**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["GET","POST"]}' }));
  await page.goto('/ui/traces');
  const input = page.locator('[data-slot="traceql-input"]');
  await expect(input).toBeVisible({ timeout: 10_000 });
  await input.fill('{ http.method = ');
  const search = page.locator('[data-slot="traceql-suggestion-search"]');
  await expect(search).toBeVisible();
  await search.fill('POST');
  await expect(page.locator('[data-slot="traceql-suggestion"]')).toHaveCount(1);
  let s = await page.evaluate(QUERY_STATE);
  expect(s.options[0]?.id).toBe(s.combobox?.active);
  expect(s.validation[0]?.role).toBe('status');
  await input.fill('{ unknown.field = 1 }');
  s = await page.evaluate(QUERY_STATE);
  expect(s.combobox?.invalid).toBe('true');
  expect(s.validation[0]?.role).toBe('alert');
  await input.fill('');
  s = await page.evaluate(QUERY_STATE);
  expect(s.combobox?.invalid).toBe('false');
  expect(s.validation[0]?.role).toBe('status');
  expect(s.hard).toEqual([]);
  expect(s.faint).toBe(0);
  await expect.poll(async () => await page.evaluate(QUERY_CONTRAST), { timeout: 5_000 }).toEqual([]);
  expect(errors).toEqual([]);
});

/** Services Info 内联编辑夹具：可切换空标签态与 PUT 延迟，覆盖保存中状态。 */
async function mockServiceInfoFlow(page: Page, state: { emptyTags?: boolean; delayPut?: boolean } = {}) {
  const svcs = SERVICES_FIXTURE.map((s, i) => state.emptyTags && i === 0 ? { ...s, tags: {} } : s);
  await page.route('**/api/v2/apps**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/api/v2/apps/app-1/services') && route.request().method() === 'PUT') {
      if (state.delayPut) await new Promise(r => setTimeout(r, 900));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(svcs[0]) });
    }
    if (u.pathname.startsWith('/api/v2/apps/app-1/services')) return route.fulfill({ status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ app_id: 'app-1', services: svcs, total: svcs.length }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SERVICES_APPS) });
  });
  await page.route('**/api/v2/services**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ services: svcs, total: svcs.length }) }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
}
async function openServiceInfo(page: Page) {
  await page.goto('/ui/services');
  await expect(page.getByRole('textbox', { name: 'Search services' })).toBeVisible({ timeout: 15_000 });
  await page.locator('button').filter({ hasText: /service-name-that-is-extremely-long/ }).first().click();
  await expect(page.locator('#service-tab-info')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '编辑描述' })).toBeVisible();
}
const SERVICE_INFO_STATE = () => {
  const panel = document.querySelector('[role="tabpanel"]');
  if (!panel) return { none: true };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const slots = (sel: string) => [...panel.querySelectorAll(sel)];
  return {
    sw: document.documentElement.scrollWidth,
    wide: [...panel.querySelectorAll('*')].filter(e => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.right > innerWidth + 2;
    }).length,
    hard: [...new Set(panel.innerHTML.match(hardRe) || [])],
    faint: slots('[class*="text-ink-faint"]').length,
    groups: slots('[role="group"]').map(e => e.getAttribute('aria-label')),
    alerts: slots('[role="alert"]').map(e => e.textContent?.trim()),
    btns: slots('button').map(e => ({ slot: e.getAttribute('data-slot'),
      label: e.getAttribute('aria-label'), busy: e.getAttribute('aria-busy'),
      disabled: (e as HTMLButtonElement).disabled,
      ring: (e.className || '').includes('focus-visible:ring-primary-500') })),
    areas: slots('textarea').map(e => ({ slot: e.getAttribute('data-slot'),
      label: e.getAttribute('aria-label'), invalid: e.getAttribute('aria-invalid'),
      described: e.getAttribute('aria-describedby'),
      ring: (e.className || '').includes('focus:ring-primary-500/40') })),
    iconsHidden: slots('i').every(e => e.getAttribute('aria-hidden') === 'true'),
    emptyIcon: (() => { const i = panel.querySelector('[data-slot="service-info-empty-tags"] i');
      return i ? { cls: i.className, hidden: i.getAttribute('aria-hidden') } : null; })(),
    active: { tag: document.activeElement?.tagName,
      slot: document.activeElement?.getAttribute('data-slot'),
      label: document.activeElement?.getAttribute('aria-label') },
  };
};

/** 描述内联编辑：上下文可访问名、语义焦点环、Escape 与保存后的焦点归还。 */
test('Services 描述内联编辑可访问名与键盘归还焦点', async ({ page }) => {
  await signIn(page);
  await mockServiceInfoFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      expect(await page.getByRole('button', { name: '编辑描述' }).count()).toBe(1);
      expect(await page.getByRole('button', { name: '编辑标签' }).count()).toBe(1);
      let s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard, `info hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.btns.every(b => b.label && b.ring)).toBe(true);
      expect(s.iconsHidden).toBe(true);
      await page.getByRole('button', { name: '编辑描述' }).click();
      const editor = page.getByRole('textbox', { name: '服务描述编辑器' });
      await expect(editor).toBeVisible();
      await expect(page.locator('[role="group"][aria-label="描述编辑操作"]')).toBeVisible();
      await expect(page.getByRole('button', { name: '保存描述' })).toBeVisible();
      await expect(page.getByRole('button', { name: '取消编辑描述' })).toBeVisible();
      s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard, `edit hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.groups).toEqual(['描述编辑操作']);
      expect(s.areas.length).toBe(1);
      expect(s.areas[0]?.ring).toBe(true);
      expect(s.btns.every(b => b.label && b.ring)).toBe(true);
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(editor).toHaveCount(0);
      await expect(page.getByRole('button', { name: '编辑描述' })).toBeFocused();
      await page.getByRole('button', { name: '编辑描述' }).click();
      await editor.fill('new description');
      await page.getByRole('button', { name: '保存描述' }).click();
      await expect(page.locator('[aria-live="polite"]')).toContainText('Description updated', { timeout: 20_000 });
      await expect(editor).toHaveCount(0);
      await expect.poll(async () => (await page.evaluate(SERVICE_INFO_STATE)).active.slot).toBe('service-info-desc-edit');
    }
  }
});

/** 标签内联编辑：格式错误就地播报、错误清理与 Escape 键盘边界。 */
test('Services 标签内联编辑校验播报与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockServiceInfoFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      await page.getByRole('button', { name: '编辑标签' }).click();
      const editor = page.getByRole('textbox', { name: '服务标签编辑器' });
      await expect(editor).toBeVisible();
      await expect(page.locator('[role="group"][aria-label="标签编辑操作"]')).toBeVisible();
      expect(await editor.getAttribute('aria-describedby')).toBe('service-info-tags-help');
      expect(await page.locator('#service-info-tags-help').textContent()).toContain('key=value');
      let s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard, `tags hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.btns.every(b => b.label && b.ring)).toBe(true);
      expect(s.areas[0]?.ring).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      await editor.fill('env=prod\nbroken-tag');
      await page.getByRole('button', { name: '保存标签' }).click();
      const alert = page.locator('[data-slot="service-info-tags-error"]');
      await expect(alert).toHaveAttribute('role', 'alert');
      await expect(alert).toContainText('标签格式错误');
      await expect(editor).toHaveAttribute('aria-invalid', 'true');
      expect(await editor.getAttribute('aria-describedby')).toBe('service-info-tags-help service-info-tags-error');
      await expect(editor).toBeFocused();
      s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard).toEqual([]);
      expect(s.alerts.length).toBe(1);
      expect(await page.locator('[aria-live="assertive"]').textContent()).not.toContain('Invalid tag format');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await editor.fill('env=staging');
      await expect(alert).toHaveCount(0);
      expect(await editor.getAttribute('aria-invalid')).toBeNull();
      await page.keyboard.press('Escape');
      await expect(editor).toHaveCount(0);
      await expect(page.getByRole('button', { name: '编辑标签' })).toBeFocused();
    }
  }
});

/** Info 页签：空标签态语义图标、保存中忙碌播报与深浅色窄屏几何回归。 */
test('Services Info 空标签态与保存中语义回归', async ({ page }) => {
  await signIn(page);
  const state: { emptyTags?: boolean; delayPut?: boolean } = { emptyTags: true, delayPut: true };
  await mockServiceInfoFlow(page, state);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      await expect(page.locator('[data-slot="service-info-empty-tags"]')).toBeVisible();
      let s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard, `empty hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.emptyIcon?.hidden).toBe('true');
      expect(s.emptyIcon?.cls).toContain('text-ink-muted');
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.getByRole('button', { name: '编辑描述' }).click();
      await page.getByRole('textbox', { name: '服务描述编辑器' }).fill('saving state');
      await page.getByRole('button', { name: '保存描述' }).click();
      const save = page.getByRole('button', { name: '保存描述' });
      await expect(save).toHaveAttribute('aria-busy', 'true');
      await expect(save).toBeDisabled();
      await expect(page.getByRole('button', { name: '取消编辑描述' })).toBeDisabled();
      s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard).toEqual([]);
      expect(s.groups).toEqual(['描述编辑操作']);
      await expect(page.locator('[aria-live="polite"]')).toContainText('Description updated', { timeout: 10_000 });
      await expect(page.getByRole('textbox', { name: '服务描述编辑器' })).toHaveCount(0);
    }
  }
});

/** Metrics 组合框夹具：固定 5 个指标名与 1 序列查询，避免依赖后端数据抖动。 */
const COMBOBOX_NAMES = ['metric-a', 'metric-b', 'go_goroutines', 'go_cpu_count', 'process_cpu_seconds_total'];
async function mockMetricCombobox(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ data: COMBOBOX_NAMES }) }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60000), value: 1 }, { timeUnixMilli: String(now), value: 2 }] },
    ] }) });
  });
}
const METRIC_COMBOBOX_STATE = () => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="指标名称"]');
  const root = input?.parentElement;
  if (!root) return { none: true };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const list = root.querySelector('ul');
  const options = list ? [...list.querySelectorAll('li')] : [];
  const empty = root.querySelector('[data-slot="metric-name-no-results"]');
  return {
    hard: [...new Set(root.innerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    sw: document.documentElement.scrollWidth,
    input: { role: input?.getAttribute('role'), expanded: input?.getAttribute('aria-expanded'),
      autocomplete: input?.getAttribute('aria-autocomplete'), haspopup: input?.getAttribute('aria-haspopup'),
      controls: input?.getAttribute('aria-controls'), active: input?.getAttribute('aria-activedescendant'),
      native: input?.getAttribute('autocomplete'), spell: input?.getAttribute('spellcheck'),
      ink: input?.className.includes('text-ink') },
    listbox: list ? { id: list.id, role: list.getAttribute('role'), label: list.getAttribute('aria-label') } : null,
    options: options.map(e => ({ t: e.textContent?.trim(), id: e.id, role: e.getAttribute('role'),
      sel: e.getAttribute('aria-selected'), ti: e.getAttribute('tabindex'),
      cls: e.className, mark: e.querySelector('mark')?.className || null })),
    empty: empty ? { id: empty.id, role: empty.getAttribute('role'), t: empty.textContent?.trim(),
      cls: empty.className } : null,
  };
};
const METRIC_COMBOBOX_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const root = document.querySelector('input[aria-label="指标名称"]')?.parentElement;
  if (!root) return [];
  return [...root.querySelectorAll('input,li,mark,div,ul,span')]
    .filter(e => ((e.textContent || '').trim() || e.tagName === 'INPUT') && e.children.length === 0
      && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
      return +((x + 0.05) / (y + 0.05)).toFixed(2); })
    .filter(r => r < 4.5);
};

/** 组合框 APG 语义：展开/控件关联、↓ 高亮、Enter 接受与 Escape 只收下拉。 */
test('Metrics 指标名称组合框语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      const input = page.getByRole('combobox', { name: '指标名称' });
      await expect(input).toBeVisible();
      let s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.input?.role, `dark=${dark} width=${width}`).toBe('combobox');
      expect(s.input?.autocomplete).toBe('list');
      expect(s.input?.haspopup).toBe('listbox');
      expect(s.input?.native).toBe('off');
      expect(s.input?.spell).toBe('false');
      expect(s.input?.expanded).toBe('false');
      expect(s.input?.controls).toBeNull();
      expect(s.input?.active).toBeNull();
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.sw).toBeLessThanOrEqual(width);
      await input.fill('');
      await input.click();
      const listbox = page.getByRole('listbox', { name: '指标名称候选' });
      await expect(listbox).toBeVisible();
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.options.length).toBe(5);
      expect(s.options.every(o => o.role === 'option' && o.ti === '-1' && o.id)).toBe(true);
      expect(s.options.filter(o => o.sel === 'true').length).toBe(1);
      expect(s.options.find(o => o.sel === 'true')?.id).toBe(s.input?.active);
      expect(s.input?.controls).toBe(s.listbox?.id);
      await input.press('ArrowDown');
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.options[1]?.sel).toBe('true');
      expect(s.options[1]?.id).toBe(s.input?.active);
      await expect.poll(async () => await page.evaluate(METRIC_COMBOBOX_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await input.press('Enter');
      await expect(page).toHaveURL(/q=metric-b/);
      await expect(listbox).toHaveCount(0);
      await input.click();
      await input.press('Escape');
      await expect(input).toHaveAttribute('aria-expanded', 'false');
      await expect(listbox).toHaveCount(0);
      await expect(input).toBeFocused();
    }
  }
});

/** 候选匹配高亮与无结果播报：语义色、status 关联和 AA。 */
test('Metrics 候选高亮语义色与无结果播报', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      const input = page.getByRole('combobox', { name: '指标名称' });
      await input.fill('metric');
      await expect(page.getByRole('listbox', { name: '指标名称候选' }).getByRole('option')).toHaveCount(2);
      let s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.hard, `typing hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.options.every(o => o.mark
        && /bg-primary-100 text-primary-700 dark:bg-primary-900\/60 dark:text-primary-100/.test(o.mark))).toBe(true);
      expect(s.options.find(o => o.sel === 'true')?.cls).toContain('dark:bg-primary-900/40');
      await expect.poll(async () => await page.evaluate(METRIC_COMBOBOX_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await input.fill('zzz-no-such-metric');
      const status = page.getByRole('status').filter({ hasText: 'No matching metrics' });
      await expect(status).toBeVisible();
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.hard, `nomatch hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.empty?.role).toBe('status');
      expect(s.empty?.cls).toContain('text-ink-muted');
      expect(s.input?.controls).toBe(s.empty?.id);
      expect(s.input?.active).toBeNull();
      expect(s.options.length).toBe(0);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(METRIC_COMBOBOX_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await input.fill('');
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.input?.controls).toBe(s.listbox?.id);
      expect(s.options.length).toBe(5);
    }
  }
});

/** 第二处使用方：面板编辑器里的同名组合框不继承 label 的淡色、选项点选仍生效。 */
test('Metrics 面板编辑器组合框语义与小字回归', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect.poll(async () => await page.locator('[data-slot="metric-panel"]').count(),
        { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      await page.locator('[data-slot="metric-add-panel"]').click();
      const editor = page.locator('[data-slot="metric-panel-editor"]');
      await expect(editor).toBeVisible();
      const input = editor.getByRole('combobox', { name: '指标名称' });
      let s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.input?.ink, `dark=${dark} width=${width}`).toBe(true);
      await expect.poll(async () => await page.evaluate(METRIC_COMBOBOX_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await input.click();
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.options.length).toBe(5);
      expect(s.input?.controls).toBe(s.listbox?.id);
      expect(s.options[0]?.id).toBe(s.input?.active);
      expect(s.hard).toEqual([]);
      await editor.getByRole('option', { name: 'go_cpu_count' }).click();
      await expect(input).toHaveValue('go_cpu_count');
      await expect(input).toHaveAttribute('aria-expanded', 'false');
      s = await page.evaluate(METRIC_COMBOBOX_STATE);
      expect(s.options.length).toBe(0);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(METRIC_COMBOBOX_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 临时筛选栏夹具：label 名/取值固定，可切换取值请求延迟。 */
async function mockVariableBar(page: Page, state: { delayValues?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["metric-a","metric-b"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/values')) {
      if (state.delayValues) await new Promise(r => setTimeout(r, 900));
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: '{"data":["vm-self","customcol"]}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["job","env"]}' });
  });
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60000), value: 1 }, { timeUnixMilli: String(now), value: 2 }] },
    ] }) });
  });
}
const VARIABLE_BAR_STATE = () => {
  const bar = document.querySelector('[data-slot="metric-variable-bar"]');
  if (!bar) return { none: true };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(parse(a)!), lum(parse(b)!)].sort((p, q) => q - p);
    return +((x + 0.05) / (y + 0.05)).toFixed(2);
  };
  const toggle = bar.querySelector('[data-slot="metric-adhoc-toggle"]');
  const editor = bar.querySelector('[data-slot="metric-adhoc-editor"]');
  const chips = [...bar.querySelectorAll('[data-slot="metric-adhoc-chip"]')];
  return {
    label: bar.getAttribute('aria-label'), roles: bar.querySelectorAll('[role="group"]').length,
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(bar.innerHTML.match(hardRe) || [])],
    faint: bar.querySelectorAll('[class*="text-ink-faint"]').length,
    toggle: toggle ? { expanded: toggle.getAttribute('aria-expanded'),
      controls: toggle.getAttribute('aria-controls'), ring: toggle.className.includes('focus-visible:ring-primary-500') } : null,
    editor: editor ? { id: editor.id, label: editor.getAttribute('aria-label'),
      busy: editor.getAttribute('aria-busy') } : null,
    selects: editor ? [...editor.querySelectorAll('select')].map(e => ({ slot: e.getAttribute('data-slot'),
      label: e.getAttribute('aria-label'), ring: e.className.includes('focus-visible:ring-primary-500'),
      busy: e.getAttribute('aria-busy'),
      options: [...e.querySelectorAll('option')].map(o => o.textContent?.trim()) })) : [],
    add: editor?.querySelector('[data-slot="metric-adhoc-add"]') ? {
      disabled: (editor.querySelector('[data-slot="metric-adhoc-add"]') as HTMLButtonElement).disabled,
      ring: editor.querySelector('[data-slot="metric-adhoc-add"]')!.className.includes('focus-visible:ring-primary-500') } : null,
    chips: chips.map(e => {
      const r = e.querySelector('[data-slot="metric-adhoc-remove"]');
      const fg = getComputedStyle(e).color, bg = getComputedStyle(e).backgroundColor;
      return { t: e.textContent?.trim(), cls: e.className, textRatio: ratio(fg, bg),
        remove: r ? { label: r.getAttribute('aria-label'), ratio: ratio(getComputedStyle(r).color, bg),
          ring: r.className.includes('focus-visible:ring-primary-500'),
          iconHidden: r.querySelector('i')?.getAttribute('aria-hidden') } : null };
    }),
    iconsHidden: [...bar.querySelectorAll('i')].every(e => e.getAttribute('aria-hidden') === 'true'),
    active: document.activeElement?.getAttribute('data-slot'),
  };
};

/** Filters 栏：分组/编辑器关联、焦点环、Escape 与关闭后的焦点归还。 */
test('Metrics 临时筛选栏语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockVariableBar(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      const bar = page.locator('[data-slot="metric-variable-bar"]');
      await expect(bar).toBeVisible();
      let s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.label, `dark=${dark} width=${width}`).toBe('指标临时筛选');
      expect(s.roles).toBe(0);
      expect(s.toggle?.expanded).toBe('false');
      expect(s.toggle?.controls).toBeNull();
      expect(s.toggle?.ring).toBe(true);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.locator('[data-slot="metric-adhoc-toggle"]').click();
      const editor = page.locator('[data-slot="metric-adhoc-editor"]');
      await expect(editor).toBeVisible();
      s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.roles).toBe(1);
      expect(s.editor?.label).toBe('添加临时筛选');
      expect(s.toggle?.expanded).toBe('true');
      expect(s.toggle?.controls).toBe(s.editor?.id);
      expect(s.selects.length).toBe(3);
      expect(s.selects.every(x => x.label && x.ring)).toBe(true);
      expect(s.add?.ring).toBe(true);
      expect(s.add?.disabled).toBe(true);
      await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
      s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.add?.disabled).toBe(false);
      await page.keyboard.press('Escape');
      await expect(editor).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-adhoc-toggle"]')).toBeFocused();
      s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.toggle?.expanded).toBe('false');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 已选 chip：深浅色 AA、语义色、删除后焦点归还与 URL 状态。 */
test('Metrics 临时筛选 chip 语义色与删除焦点', async ({ page }) => {
  await signIn(page);
  await mockVariableBar(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?filters=job=vm-self,env!=prod');
      await expect(page.locator('[data-slot="metric-adhoc-chip"]')).toHaveCount(2);
      let s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.chips.length).toBe(2);
      expect(s.chips.every(c => c.textRatio >= 4.5 && c.remove.ratio >= 4.5
        && c.cls.includes('dark:bg-primary-900/30') && c.cls.includes('dark:text-primary-200')
        && c.remove.ring && c.remove.iconHidden === 'true'
        && c.remove.label?.startsWith('移除筛选'))).toBe(true);
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-variable-bar"] [data-slot="metric-adhoc-remove"]').first().click();
      await expect(page.locator('[data-slot="metric-adhoc-chip"]')).toHaveCount(1);
      await expect(page.locator('[data-slot="metric-adhoc-toggle"]')).toBeFocused();
      s = await page.evaluate(VARIABLE_BAR_STATE);
      expect(s.chips[0]?.t).toContain('env != prod');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 候选值加载：忙碌播报、Add 可用性与添加后焦点归还。 */
test('Metrics 临时筛选候选值忙碌态与添加回归', async ({ page }) => {
  await signIn(page);
  const state: { delayValues?: boolean } = { delayValues: true };
  await mockVariableBar(page, state);
  await page.setViewportSize({ width: 390, height: 950 });
  await page.goto('/ui/metrics');
  await page.locator('[data-slot="metric-adhoc-toggle"]').click();
  await page.locator('[data-slot="metric-adhoc-key"]').selectOption('job');
  let s = await page.evaluate(VARIABLE_BAR_STATE);
  expect(s.editor?.busy).toBe('true');
  expect(s.selects.find(x => x.slot === 'metric-adhoc-value')?.busy).toBe('true');
  expect(s.selects.find(x => x.slot === 'metric-adhoc-value')?.options[0]).toBe('加载候选值…');
  expect(s.add?.disabled).toBe(true);
  await expect.poll(async () => (await page.evaluate(VARIABLE_BAR_STATE)).editor?.busy, { timeout: 10_000 }).toBeNull();
  s = await page.evaluate(VARIABLE_BAR_STATE);
  expect(s.selects.find(x => x.slot === 'metric-adhoc-value')?.options).toContain('vm-self');
  await page.locator('[data-slot="metric-adhoc-value"]').selectOption('vm-self');
  s = await page.evaluate(VARIABLE_BAR_STATE);
  expect(s.add?.disabled).toBe(false);
  await page.locator('[data-slot="metric-adhoc-add"]').click();
  await expect(page).toHaveURL(/filters=job(%3D|=)vm-self/);
  await expect(page.locator('[data-slot="metric-adhoc-chip"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="metric-adhoc-editor"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-adhoc-toggle"]')).toBeFocused();
  s = await page.evaluate(VARIABLE_BAR_STATE);
  expect(s.hard).toEqual([]);
  expect(s.faint).toBe(0);
  await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
});

/** 共享 FilterGroup 夹具：Traces/Logs/Metrics 三页的固定后端响应。 */
async function mockFilterGroupSurfaces(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json',
    body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"traces":[],"total":0}' });
    if (u.pathname.includes('/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["GET","POST"]}' });
  });
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/logs') return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"logs":[],"total":0}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' });
  });
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["metric-a","metric-b"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job","env"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: {},
        values: [{ timeUnixMilli: String(now - 60000), value: 1 }, { timeUnixMilli: String(now), value: 2 }] },
    ] }) });
  });
}
const FILTER_GROUP_STATE = () => {
  const groups = [...document.querySelectorAll('[data-slot="filter-group"]')];
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(groups.map(g => g.innerHTML).join('').match(hardRe) || [])],
    faint: groups.reduce((n, g) => n + g.querySelectorAll('[class*="text-ink-faint"]').length, 0),
    groups: groups.map(g => {
      const btn = g.querySelector(':scope > button');
      const body = g.querySelector('[data-slot="filter-group-body"]');
      const chev = btn?.querySelector('i');
      return { title: btn?.textContent?.trim().slice(0, 30), expanded: btn?.getAttribute('aria-expanded'),
        controls: btn?.getAttribute('aria-controls'), id: btn?.id || null,
        ring: btn?.className.includes('focus-visible:ring-primary-500'),
        chevron: chev ? { cls: chev.className, hidden: chev.getAttribute('aria-hidden') } : null,
        body: body ? { id: body.id, role: body.getAttribute('role'),
          labelled: body.getAttribute('aria-labelledby'), hidden: body.hasAttribute('hidden') } : null,
        exists: btn?.getAttribute('aria-controls')
          ? !!document.getElementById(btn.getAttribute('aria-controls')) : null };
    }),
  };
};

/** 折叠分组：aria-controls 永远指向常驻面板，chevron 装饰化且达 AA，Enter 可展开。 */
test('共享筛选分组折叠语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockFilterGroupSurfaces(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      await expect(page.locator('[data-slot="filter-group"]')).toHaveCount(2);
      let s = await page.evaluate(FILTER_GROUP_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.groups.length).toBe(2);
      expect(s.groups.every(g => g.ring && g.controls === g.body?.id && g.id === g.body?.labelled
        && g.body?.role === 'group' && g.exists === true && g.chevron?.hidden === 'true'
        && g.chevron.cls.includes('text-ink-muted'))).toBe(true);
      expect(s.groups.map(g => g.expanded)).toEqual(['true', 'false']);
      expect(s.groups.map(g => g.body?.hidden)).toEqual([false, true]);
      await expect(page.locator('[data-slot="filter-group"]').nth(1).locator('[data-slot="filter-group-body"]')).toBeHidden();
      const advanced = page.locator('[data-slot="filter-group"] > button').filter({ hasText: '高级条件' });
      await advanced.focus();
      await page.keyboard.press('Enter');
      await expect(advanced).toHaveAttribute('aria-expanded', 'true');
      await expect(advanced).toBeFocused();
      s = await page.evaluate(FILTER_GROUP_STATE);
      expect(s.groups[1]?.body?.hidden).toBe(false);
      expect(s.groups[1]?.exists).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 两处使用方（Traces/Logs）分组一致；Metrics Query 已去掉重复左栏。 */
test('共享筛选分组三页复用一致性', async ({ page }) => {
  await signIn(page);
  await mockFilterGroupSurfaces(page);
  const surfaces: [string, number][] = [
    ['/ui/traces?service=svc-a&lookback=1h', 2],
    ['/ui/logs', 1],
    ['/ui/metrics?tab=query', 0],
  ];
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const [url, count] of surfaces) {
        await page.goto(url);
        await expect(page.locator('[data-slot="filter-group"]')).toHaveCount(count);
        const s = await page.evaluate(FILTER_GROUP_STATE);
        expect(s.hard, `hard ${url} dark=${dark} width=${width}`).toEqual([]);
        expect(s.faint).toBe(0);
        expect(s.groups.length).toBe(count);
        expect(s.groups.every(g => g.expanded === (g.body?.hidden ? 'false' : 'true')
          && g.exists === true && g.controls === g.body?.id && g.id === g.body?.labelled)).toBe(true);
        if (count === 0) {
          // 指标名只由 FROM 进入，结果区整宽，不再挂一组重复的筛选分组
          await expect(page.locator('[data-slot="metric-query-result"]')).toBeVisible();
          expect(s.groups.length).toBe(0);
        } else {
          expect(s.groups[0]?.expanded).toBe('true');
        }
        expect(s.sw).toBeLessThanOrEqual(width);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/** 全部折叠后 aria-controls 不悬空，面板隐藏且焦点环仍在。 */
test('共享筛选分组全折叠态不留悬空引用', async ({ page }) => {
  await signIn(page);
  await mockFilterGroupSurfaces(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const url of ['/ui/traces?service=svc-a&lookback=1h', '/ui/logs']) {
        await page.goto(url);
        const buttons = page.locator('[data-slot="filter-group"] > button');
        await expect(buttons.first()).toBeVisible();
        const n = await buttons.count();
        for (let i = 0; i < n; i++) {
          const btn = buttons.nth(i);
          if (await btn.getAttribute('aria-expanded') === 'true') await btn.click();
        }
        const s = await page.evaluate(FILTER_GROUP_STATE);
        expect(s.groups.every(g => g.expanded === 'false' && g.body?.hidden === true
          && g.exists === true && g.controls === g.body?.id && g.ring), `collapse ${url} dark=${dark} width=${width}`).toBe(true);
        expect(s.hard).toEqual([]);
        expect(s.faint).toBe(0);
        expect(s.sw).toBeLessThanOrEqual(width);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
      // Query 视图没有可折叠的筛选分组，也不能留下悬空的 aria-controls
      await page.goto('/ui/metrics?tab=query');
      const none = await page.evaluate(FILTER_GROUP_STATE);
      expect(none.groups.length).toBe(0);
      expect(none.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 共享表单原语夹具：Tenants / Ops Config 两页的受控响应。 */
async function mockFormPrimitives(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/instances**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"instances":[]}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/tenants**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ tenants: [
      { id: 't-alpha', name: 'Alpha', status: 'active', created_at: '2026-01-01T00:00:00Z' },
    ], total: 1 }) }));
  await page.route('**/api/v2/ops/configs**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ revision: 7,
      configs: { 'ops.alpha': 'a-saved' },
      schema: [{ key: 'ops.alpha', description: 'alpha', value_type: 'string' },
        { key: 'ops.beta', description: 'beta', value_type: 'number' }] }) }));
}
const FORM_PRIMITIVE_STATE = () => {
  const root = document.querySelector('[role="dialog"]') || document.querySelector('main');
  if (!root) return { none: true };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b|\bplaceholder:text-ink-faint\b|\bdisabled:text-ink-faint\b/g;
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element, fg: number[]) => { const [x, y] = [lum(fg), lum(bg(e))].sort((p, q) => q - p);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.innerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    inputs: [...root.querySelectorAll('input')].map(e => ({ id: e.id, cls: e.className,
      phColor: getComputedStyle(e, '::placeholder').color,
      phRatio: ratio(e, parse(getComputedStyle(e, '::placeholder').color)!),
      ring: getComputedStyle(e).boxShadow, invalid: e.getAttribute('aria-invalid'),
      described: e.getAttribute('aria-describedby') })),
    switches: [...root.querySelectorAll('[role="switch"]')].map(e => {
      const wrap = e.parentElement;
      const label = wrap?.querySelector('div.text-sm');
      const desc = wrap?.querySelector('div.text-xs');
      return { label: e.getAttribute('aria-label'), checked: e.getAttribute('aria-checked'),
        disabled: e.hasAttribute('disabled'), described: e.getAttribute('aria-describedby'),
        descId: desc?.id || null, labelCls: label?.className,
        labelRatio: label ? ratio(label, parse(getComputedStyle(label).color)!) : null };
    }),
    heading: (() => { const e = [...root.querySelectorAll('div')].find(x => x.textContent?.trim() === 'Tenant settings');
      return e ? { cls: e.className, ratio: ratio(e, parse(getComputedStyle(e).color)!) } : null; })(),
  };
};

/** 共享 Input：占位符达 AA、语义焦点环与错误关联基线。 */
test('共享 Input 占位符与焦点环语义', async ({ page }) => {
  await signIn(page);
  await mockFormPrimitives(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/tenants');
      await page.getByRole('button', { name: '+ New Tenant' }).click();
      await expect(page.locator('#tenant-name')).toBeVisible();
      let s = await page.evaluate(FORM_PRIMITIVE_STATE);
      expect(s.hard, `tenants hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.inputs.length).toBe(2);
      expect(s.inputs.every(i => i.cls.includes('placeholder:text-ink-muted')
        && i.cls.includes('disabled:text-ink-muted')
        && i.cls.includes('focus-visible:ring-primary-500/40')
        && i.phRatio >= 4.5 && i.invalid === null && i.described === null)).toBe(true);
      expect(s.heading?.cls).toContain('dark:text-primary-200');
      expect(s.heading?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.goto('/ui/ops-config');
      await expect(page.locator('input[aria-label="Value for ops.alpha"]')).toBeVisible();
      s = await page.evaluate(FORM_PRIMITIVE_STATE);
      expect(s.hard, `ops hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.inputs.length).toBe(2);
      expect(s.inputs.every(i => i.phRatio >= 4.5)).toBe(true);
      const input = page.locator('input[aria-label="Value for ops.alpha"]');
      await input.focus();
      await page.keyboard.press('Shift');
      await page.keyboard.press('Shift');
      await expect.poll(async () => (await page.evaluate(FORM_PRIMITIVE_STATE)).inputs[0]?.ring,
        { timeout: 5_000 }).toContain('rgba(59, 130, 246, 0.4)');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 共享 Switch：描述 aria-describedby 关联、禁用小字 AA 与启用切换。 */
test('共享 Switch 描述关联与禁用小字', async ({ page }) => {
  await signIn(page);
  await mockFormPrimitives(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/tenants');
      await page.getByRole('button', { name: 'Edit' }).first().click();
      const tabs = page.locator('[role="tablist"][aria-label="Tenant settings sections"] [role="tab"]');
      await expect(tabs).toHaveCount(3);
      await tabs.nth(1).click();
      const sw = page.locator('[role="switch"][aria-label="Inherit deployment default"]');
      await expect(sw).toBeVisible();
      let s = await page.evaluate(FORM_PRIMITIVE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.switches.length).toBe(2);
      expect(s.switches.every(x => x.descId && x.described === x.descId && x.labelRatio >= 4.5)).toBe(true);
      expect(s.switches.some(x => x.disabled && x.labelCls?.includes('text-ink-muted'))).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await sw.click();
      s = await page.evaluate(FORM_PRIMITIVE_STATE);
      expect(s.switches.every(x => !x.disabled && !x.labelCls?.includes('text-ink-muted'))).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 租户弹层：深色小字、表单原语与 Escape 焦点归还回归。 */
test('租户弹层深色小字与表单键盘回归', async ({ page }) => {
  await signIn(page);
  await mockFormPrimitives(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/tenants');
      await page.getByRole('button', { name: 'Edit' }).first().click();
      const dialog = page.locator('[role="dialog"][aria-label="Edit tenant"]');
      await expect(dialog).toBeVisible();
      const s = await page.evaluate(FORM_PRIMITIVE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.heading?.cls).toContain('dark:text-primary-200');
      expect(s.heading?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.inputs.every(i => i.phRatio >= 4.5)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  }
});

/** 结果控件夹具：Traces/Logs 的受控筛选与结果响应。 */
async function mockResultControls(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ traces: [{
        traceId: 'abcdef1234567890abcdef1234567890', durationNano: '1000000', spanCount: 2,
        serviceCount: 1, rootServiceName: 'svc-a', rootSpanName: '/v1/traces', spans: [] }], total: 1 }) });
    if (u.pathname.includes('/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["GET","POST"]}' });
  });
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"totalCount":0}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"logs":[],"total":0}' });
  });
}
const RESULT_CONTROL_STATE = () => {
  const bar = document.querySelector('[data-slot="trace-query-bar"]')
    || document.querySelector('[data-slot="log-query-bar"]');
  const cs = document.querySelector('[data-slot="column-setting"]');
  const tagsRoot = bar?.querySelector('[data-slot="filter-tags"]');
  const chips = [...(tagsRoot?.querySelectorAll('[data-slot="filter-tag"]') || [])];
  const toggle = cs?.querySelector('button[aria-label="列设置"]');
  const panel = cs?.querySelector('[data-slot="column-setting-panel"]');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(((bar?.innerHTML || '') + (cs?.innerHTML || '')).match(hardRe) || [])],
    tags: tagsRoot ? { role: tagsRoot.getAttribute('role'), label: tagsRoot.getAttribute('aria-label'),
      live: tagsRoot.getAttribute('aria-live'), atomic: tagsRoot.getAttribute('aria-atomic'),
      count: chips.length, keys: chips.map(e => e.getAttribute('data-filter-key')),
      icons: chips.map(e => e.querySelector('[data-slot="filter-tag-remove"] i')?.getAttribute('aria-hidden')),
      removeLabels: chips.map(e => e.querySelector('[data-slot="filter-tag-remove"]')?.getAttribute('aria-label')) } : null,
    clear: tagsRoot?.querySelector('[data-slot="filter-tags-clear"]')?.className || null,
    setting: cs ? { expanded: toggle?.getAttribute('aria-expanded'),
      controls: toggle?.getAttribute('aria-controls'),
      exists: toggle?.getAttribute('aria-controls')
        ? !!document.getElementById(toggle.getAttribute('aria-controls')) : null,
      panel: panel ? { id: panel.id, role: panel.getAttribute('role'),
        label: panel.getAttribute('aria-label'), disabled: panel.querySelectorAll('input[disabled]').length,
        checks: panel.querySelectorAll('input[type="checkbox"]').length } : null } : null,
    active: { slot: document.activeElement?.getAttribute('data-slot'),
      label: document.activeElement?.getAttribute('aria-label') },
  };
};

/** 筛选回显：分组语义、装饰图标与单删后焦点归还。 */
test('共享筛选回显分组语义与单删焦点', async ({ page }) => {
  await signIn(page);
  await mockResultControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&operation=GET%2Fx&tags=%7B%22k%22%3A%22v%22%7D&minDuration=100ms&lookback=1h');
      await expect(page.locator('[data-slot="filter-tag"]')).toHaveCount(4);
      let s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.tags?.role).toBe('group');
      expect(s.tags?.label).toBe('生效条件');
      expect(s.tags?.live).toBe('polite');
      expect(s.tags?.atomic).toBe('false');
      expect(s.tags?.icons.every(x => x === 'true')).toBe(true);
      expect(s.tags?.removeLabels.every(x => x?.startsWith('移除筛选'))).toBe(true);
      expect(s.clear).toContain('focus-visible:ring-primary-500');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-filter-key="tags"] [data-slot="filter-tag-remove"]').click();
      await expect(page.locator('[data-filter-key="tags"]')).toHaveCount(0);
      await expect.poll(async () => (await page.evaluate(RESULT_CONTROL_STATE)).active.label,
        { timeout: 5_000 }).toBe('移除筛选 Min Duration');
      s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.tags?.count).toBe(3);
      expect(s.hard).toEqual([]);
    }
  }
});

/** 列设置：折叠时无悬空引用、展开时面板关联、Escape 归还焦点。 */
test('共享列设置折叠关联与 Escape 焦点归还', async ({ page }) => {
  await signIn(page);
  await mockResultControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      const toggle = page.locator('[data-slot="column-setting"] button[aria-label="列设置"]');
      await expect(toggle).toBeVisible();
      let s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.setting?.expanded).toBe('false');
      expect(s.setting?.controls).toBeNull();
      expect(s.setting?.exists).toBeNull();
      expect(s.setting?.panel).toBeNull();
      await toggle.click();
      s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.setting?.expanded).toBe('true');
      expect(s.setting?.exists).toBe(true);
      expect(s.setting?.controls).toBe(s.setting?.panel?.id);
      expect(s.setting?.panel?.role).toBe('group');
      expect(s.setting?.panel?.label).toBe('列设置选项');
      expect(s.setting?.panel?.disabled).toBe(1);
      expect(s.setting?.panel?.checks).toBeGreaterThanOrEqual(4);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toBeFocused();
      s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.setting?.controls).toBeNull();
      expect(s.setting?.panel).toBeNull();
    }
  }
});

/** Logs 侧复用：4 个条件、单删与清空后 URL/对比度回归。 */
test('Logs 筛选回显复用与清空回归', async ({ page }) => {
  await signIn(page);
  await mockResultControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/logs?service=svc-a&query=boom&severity=ERROR&traceId=abc123');
      await expect(page.locator('[data-slot="filter-tag"]')).toHaveCount(4);
      let s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.tags?.role).toBe('group');
      expect(s.tags?.keys).toEqual(['query', 'service', 'severity', 'traceId']);
      expect(s.tags?.icons.every(x => x === 'true')).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-filter-key="severity"] [data-slot="filter-tag-remove"]').click();
      await expect(page).not.toHaveURL(/severity=/);
      await expect.poll(async () => (await page.evaluate(RESULT_CONTROL_STATE)).active.label,
        { timeout: 5_000 }).toBe('移除筛选 Trace ID');
      s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.tags?.count).toBe(3);
      await page.locator('[data-slot="filter-tags-clear"]').click();
      await expect(page.locator('[data-slot="filter-tags"]')).toHaveCount(0);
      s = await page.evaluate(RESULT_CONTROL_STATE);
      expect(s.tags).toBeNull();
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** Logs 页夹具：含 severity 分布、traceId 下钻与属性的单条日志。 */
const LOGS_SURFACE_LOG = { id: 'log-1', timeUnixNano: String(Date.now() * 1_000_000),
  severityNumber: 9, severityText: 'INFO', body: 'hello log with a fairly long body for narrow viewport',
  serviceName: 'svc-a', traceId: 'abcdef1234567890abcdef1234567890',
  attributes: [{ key: 'http.method', value: { stringValue: 'GET' } }],
  resource: [{ key: 'service.name', value: { stringValue: 'svc-a' } }] };
async function mockLogsSurface(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces/services**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' }));
  await page.route('**/api/v2/observability/logs**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.includes('/logs/stats')) return route.fulfill({ status: 200,
      contentType: 'application/json',
      body: '{"totalCount":120,"severityCounts":{"error":3,"info":100,"warn":17}}' });
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ logs: [LOGS_SURFACE_LOG], total: 1 }) });
  });
}
const LOGS_SURFACE_STATE = () => {
  const facet = document.querySelector('[data-slot="log-severity-facet"]');
  const row = document.querySelector('[data-slot="log-result-row"]');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const search = facet?.querySelector('[data-slot="log-severity-search"]');
  const opts = [...(facet?.querySelectorAll('[data-slot="log-severity-option"]') || [])];
  const btn = row?.querySelector('button');
  const panel = row && row.children.length > 1 ? row.children[1] : null;
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(((facet?.innerHTML || '') + (row?.innerHTML || '')).match(hardRe) || [])],
    faint: (facet?.querySelectorAll('[class*="text-ink-faint"]').length || 0)
      + (row?.querySelectorAll('[class*="text-ink-faint"]').length || 0),
    facet: facet ? { role: facet.getAttribute('role'), label: facet.getAttribute('aria-label'),
      described: facet.getAttribute('aria-describedby'),
      describedOk: (() => { const id = facet.getAttribute('aria-describedby');
        const e = id ? document.getElementById(id) : null;
        return !!e && e.getAttribute('data-slot') === 'log-severity-selected'; })(),
      selected: facet.querySelector('[data-slot="log-severity-selected"]')?.textContent?.trim(),
      searchIconHidden: facet.querySelector('i.fa-search')?.getAttribute('aria-hidden'),
      search: search ? { label: search.getAttribute('aria-label'), cls: search.className,
        ring: search.className.includes('focus:ring-primary-500/40'),
        native: search.getAttribute('autocomplete'), spell: search.getAttribute('spellcheck'),
        described: search.getAttribute('aria-describedby') } : null,
      options: opts.map(e => ({ t: e.textContent?.trim().slice(0, 40),
        pressed: e.getAttribute('aria-pressed'), cls: e.className,
        iconHidden: e.querySelector('i')?.getAttribute('aria-hidden'),
        dotHidden: e.querySelector('span.h-2')?.getAttribute('aria-hidden'),
        countCls: e.querySelector('[data-slot="log-severity-count"] span.w-8')?.className || '' })),
      empty: facet.querySelector('[role="status"]')?.textContent?.trim() || null } : null,
    row: row ? { expanded: btn?.getAttribute('aria-expanded'), controls: btn?.getAttribute('aria-controls'),
      buttonId: btn?.id || null, ring: btn?.className.includes('focus-visible:ring-primary-500'),
      indicatorHidden: [...btn.querySelectorAll('span')].at(-1)?.getAttribute('aria-hidden'),
      panel: panel ? { id: panel.id, role: panel.getAttribute('role'),
        labelled: panel.getAttribute('aria-labelledby') } : null,
      links: [...row.querySelectorAll('a')].map(e => e.getAttribute('href')) } : null,
  };
};

/** Severity 维度：分组/描述关联、搜索边界与键盘点击后的状态。 */
test('Logs Severity 维度分组语义与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockLogsSurface(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/logs');
      await expect(page.locator('[data-slot="log-severity-option"]').first()).toBeVisible();
      let s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.facet?.role).toBe('group');
      expect(s.facet?.label).toBe('Severity 维度筛选');
      expect(s.facet?.describedOk).toBe(true);
      expect(s.facet?.search?.described).toBe(s.facet?.described);
      expect(s.facet?.searchIconHidden).toBe('true');
      expect(s.facet?.search?.ring).toBe(true);
      expect(s.facet?.search?.native).toBe('off');
      expect(s.facet?.search?.spell).toBe('false');
      expect(s.facet?.options.every(o => o.iconHidden === 'true' && o.dotHidden === 'true')).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const option = page.locator('[data-slot="log-severity-option"]').filter({ hasText: 'ERROR' });
      await option.click();
      await expect(option).toHaveAttribute('aria-pressed', 'true');
      s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.facet?.selected).toContain('ERROR');
      expect(s.hard).toEqual([]);
    }
  }
});

/** 选中态深色语义色、计数小字 AA 与无结果播报。 */
test('Logs Severity 选中态语义色与无结果播报', async ({ page }) => {
  await signIn(page);
  await mockLogsSurface(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/logs?severity=ERROR,WARN');
      await expect(page.locator('[data-slot="log-severity-option"][aria-pressed="true"]')).toHaveCount(2);
      // 候选计数来自 /logs/stats 异步响应，先等计数徽标出现再取状态快照，
      // 否则 pressed 已经由 URL 还原而 countCls 还是空串。
      await expect(page.locator('[data-slot="log-severity-count"] span.w-8')).not.toHaveCount(0, { timeout: 5_000 });
      let s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.facet?.selected).toBe('已选：ERROR, WARN');
      expect(s.facet?.options.filter(o => o.pressed === 'true').every(o =>
        o.cls.includes('dark:bg-primary-900/40')
        && /text-primary-700 dark:text-primary-200/.test(o.countCls))).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="log-severity-search"]').fill('zzz');
      await expect(page.locator('[data-slot="log-severity-facet"] [role="status"]')).toHaveText('没有匹配的候选值');
      s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.facet?.options.length).toBe(0);
      expect(s.hard).toEqual([]);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 结果行：展开面板的 aria-controls / region 关联与 Trace 下钻保持。 */
test('Logs 结果行详情面板关联与下钻回归', async ({ page }) => {
  await signIn(page);
  await mockLogsSurface(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/logs');
      const btn = page.locator('[data-slot="log-result-row"] > button');
      await expect(btn).toBeVisible();
      let s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.row?.expanded).toBe('false');
      expect(s.row?.controls).toBeNull();
      expect(s.row?.panel).toBeNull();
      expect(s.row?.indicatorHidden).toBe('true');
      expect(s.row?.ring).toBe(true);
      await btn.click();
      s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.row?.expanded).toBe('true');
      expect(s.row?.controls).toBe(s.row?.panel?.id);
      expect(s.row?.panel?.role).toBe('region');
      expect(s.row?.panel?.labelled).toBe(s.row?.buttonId);
      expect(s.row?.links[0]).toContain('/ui/traces?traceID=');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await btn.click();
      s = await page.evaluate(LOGS_SURFACE_STATE);
      expect(s.row?.controls).toBeNull();
      expect(s.row?.panel).toBeNull();
    }
  }
});

/** 时间范围控件夹具：Traces 页头用到的最小受控响应。 */
async function mockTimeRangeControl(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"points":[{"date":"2026.12.13","bySignal":{},"byApp":{"app-2":1024}}]}' }));
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') return route.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify({ traces: [{
        traceId: 'abcdef1234567890abcdef1234567890', durationNano: '1000000', spanCount: 2,
        serviceCount: 1, rootServiceName: 'svc-a', rootSpanName: '/v1/traces', spans: [] }], total: 1 }) });
    if (u.pathname.includes('/services')) return route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":["GET","POST"]}' });
  });
}
const TIME_RANGE_STATE = () => {
  const trigger = document.querySelector('[data-slot="time-range-control"]');
  const pop = document.querySelector('#time-range-popover');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element) => { const fg = parse(getComputedStyle(e).color);
    if (!fg) return 10; const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const presets = pop ? [...pop.querySelectorAll('div.grid button')] : [];
  const hovered = presets.find(e => e.matches(':hover'));
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set([...((trigger?.outerHTML || '').match(hardRe) || []), ...((pop?.innerHTML || '').match(hardRe) || [])])],
    trigger: trigger ? { expanded: trigger.getAttribute('aria-expanded'),
      controls: trigger.getAttribute('aria-controls'), haspopup: trigger.getAttribute('aria-haspopup'),
      label: trigger.textContent?.trim().slice(0, 50),
      exists: trigger.getAttribute('aria-controls')
        ? !!document.getElementById(trigger.getAttribute('aria-controls')) : null } : null,
    popover: pop ? { role: pop.getAttribute('role'), label: pop.getAttribute('aria-label'),
      group: (() => { const g = pop.querySelector('div.grid'); return g ? { role: g.getAttribute('role'), label: g.getAttribute('aria-label') } : null; })(),
      presets: presets.map(e => ({ t: e.textContent?.trim(), cls: e.className,
        ring: e.className.includes('focus-visible:ring-primary-500'),
        darkHover: e.className.includes('dark:hover:bg-primary-900/40'), ratio: ratio(e) })),
      hovered: hovered ? { t: hovered.textContent?.trim(), ratio: ratio(hovered) } : null,
      inputs: [...pop.querySelectorAll('input[type="datetime-local"]')].map(e => ({ label: e.getAttribute('aria-label'),
        cls: e.className, ring: e.className.includes('focus:ring-primary-500/40'),
        invalid: e.getAttribute('aria-invalid'), described: e.getAttribute('aria-describedby'), ratio: ratio(e) })),
      confirm: (() => { const e = pop.querySelector('button.w-full'); return e ? { cls: e.className,
        ring: e.className.includes('focus-visible:ring-primary-500'), disabled: e.hasAttribute('disabled') } : null; })(),
      error: (() => { const e = pop.querySelector('[data-slot="time-range-error"]'); return e ? { id: e.id,
        role: e.getAttribute('role'), t: e.textContent?.trim() } : null; })() } : null,
  };
};

/** 时间范围预设：折叠关联、分组语义、焦点环与 AA。 */
test('共享时间范围控件折叠关联与预设语义', async ({ page }) => {
  await signIn(page);
  await mockTimeRangeControl(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      const trigger = page.locator('[data-slot="time-range-control"]');
      await expect(trigger).toBeVisible();
      let s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.hard, `hard dark=${dark} width=${width}`).toEqual([]);
      expect(s.trigger?.expanded).toBe('false');
      expect(s.trigger?.controls).toBeNull();
      expect(s.trigger?.exists).toBeNull();
      expect(s.trigger?.haspopup).toBe('dialog');
      await trigger.click();
      const popover = page.locator('#time-range-popover');
      await expect(popover).toBeVisible();
      s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.trigger?.controls).toBe('time-range-popover');
      expect(s.trigger?.exists).toBe(true);
      expect(s.popover?.role).toBe('dialog');
      expect(s.popover?.label).toBe('时间选择');
      expect(s.popover?.group).toEqual({ role: 'group', label: '时间范围预设' });
      expect(s.popover?.presets.length).toBeGreaterThanOrEqual(4);
      expect(s.popover?.presets.every(p => p.ring && p.ratio >= 4.5)).toBe(true);
      expect(s.popover?.inputs.length).toBe(2);
      expect(s.popover?.inputs.every(i => i.ring && i.ratio >= 4.5
        && i.cls.includes('bg-canvas') && i.cls.includes('text-ink'))).toBe(true);
      expect(s.popover?.confirm?.ring).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 深色预设 hover 与 Escape 焦点归还。 */
test('共享时间范围控件深色预设 hover 与键盘归还', async ({ page }) => {
  await signIn(page);
  await mockTimeRangeControl(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      await page.locator('[data-slot="time-range-control"]').click();
      const preset = page.locator('#time-range-popover div.grid button').filter({ hasText: '近 15 分钟' });
      await preset.hover();
      await expect.poll(async () => (await page.evaluate(TIME_RANGE_STATE)).popover?.hovered?.ratio,
        { timeout: 5_000 }).toBeGreaterThanOrEqual(4.5);
      let s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.hard).toEqual([]);
      expect(s.popover?.presets.find(p => p.t === '近 15 分钟')?.darkHover).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.locator('#time-range-popover')).toHaveCount(0);
      await expect(page.locator('[data-slot="time-range-control"]')).toBeFocused();
      s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.trigger?.controls).toBeNull();
      expect(s.trigger?.expanded).toBe('false');
    }
  }
});

/** 自定义范围：非法区间播报、确定后焦点归还与标签更新。 */
test('共享时间范围控件自定义范围校验与确认', async ({ page }) => {
  await signIn(page);
  await mockTimeRangeControl(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      await page.locator('[data-slot="time-range-control"]').click();
      const start = page.locator('#time-range-popover input[aria-label="起始时间"]');
      const end = page.locator('#time-range-popover input[aria-label="结束时间"]');
      await start.fill('2026-12-16T12:00');
      await end.fill('2026-12-16T11:00');
      const error = page.locator('[data-slot="time-range-error"]');
      await expect(error).toHaveAttribute('role', 'alert');
      let s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.popover?.inputs[1]?.invalid).toBe('true');
      expect(s.popover?.inputs[1]?.described).toBe('time-range-error');
      expect(s.popover?.confirm?.disabled).toBe(true);
      expect(s.hard).toEqual([]);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await end.fill('2026-12-16T13:00');
      await page.locator('#time-range-popover button.w-full').click();
      await expect(page.locator('#time-range-popover')).toHaveCount(0);
      await expect(page.locator('[data-slot="time-range-control"]')).toBeFocused();
      s = await page.evaluate(TIME_RANGE_STATE);
      expect(s.trigger?.label).toContain('2026-12-16');
      expect(s.trigger?.controls).toBeNull();
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 页头时间/刷新操作区状态：分组、播报、焦点环与几何。 */
const PAGE_TIME_STATE = () => {
  const root = document.querySelector('[data-slot="page-time-controls"]');
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const rect = (e: Element | null | undefined) => { if (!e) return null;
    const r = e.getBoundingClientRect();
    return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const sel = root?.querySelector('select[aria-label="自动刷新间隔"]');
  const refresh = root?.querySelector('[aria-label="Refresh"]');
  const live = root?.querySelector('[role="status"]');
  const trigger = document.querySelector('[data-slot="time-range-control"]');
  const pop = document.querySelector('#time-range-popover');
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set((root?.outerHTML || '').match(hardRe) || [])],
    faint: root?.querySelectorAll('[class*="text-ink-faint"]').length || 0,
    root: root ? { role: root.getAttribute('role'), label: root.getAttribute('aria-label'),
      rect: rect(root), sw: root.scrollWidth, cw: root.clientWidth,
      children: [...root.children].map(e => ({ tag: e.tagName, label: e.getAttribute('aria-label'), rect: rect(e) })) } : null,
    select: sel ? { label: sel.getAttribute('aria-label'), value: (sel as HTMLSelectElement).value,
      described: sel.getAttribute('aria-describedby'), cls: sel.className,
      ring: sel.className.includes('focus-visible:ring-primary-500'),
      outlineNone: sel.className.includes('focus-visible:outline-none'),
      border: sel.className.includes('focus-visible:border-primary-400'),
      fv: sel.matches(':focus-visible'), shadow: getComputedStyle(sel).boxShadow,
      ratio: ratio(sel), options: [...(sel as HTMLSelectElement).options].map(o => o.textContent?.trim()) } : null,
    refresh: refresh ? { cls: refresh.className, label: refresh.getAttribute('aria-label'),
      hovered: refresh.matches(':hover'), ratio: ratio(refresh),
      iconHidden: refresh.querySelector('i')?.getAttribute('aria-hidden') } : null,
    live: live ? { id: live.id, role: live.getAttribute('role'), announce: live.getAttribute('aria-live'),
      atomic: live.getAttribute('aria-atomic'), text: live.textContent?.trim(), cls: live.className,
      srOnly: live.className.includes('sr-only'), ratio: ratio(live), rect: rect(live),
      exists: !!document.getElementById(live.id),
      iconHidden: live.querySelector('i')?.getAttribute('aria-hidden') ?? null } : null,
    time: { trigger: trigger ? { expanded: trigger.getAttribute('aria-expanded'),
      controls: trigger.getAttribute('aria-controls') } : null,
      popover: pop ? { role: pop.getAttribute('role'), rect: rect(pop) } : null },
    active: { tag: document.activeElement?.tagName, slot: document.activeElement?.getAttribute('data-slot') },
  };
};

/** 自动刷新开关的播报/分组语义与逐视口几何。 */
test('共享页头自动刷新播报与操作区分组语义', async ({ page }) => {
  await signIn(page);
  await mockHeaderControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/dashboard');
      const root = page.locator('[data-slot="page-time-controls"]');
      await expect(root).toBeVisible();
      let s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.root?.role).toBe('group');
      expect(s.root?.label).toBe('页面时间与刷新操作');
      expect(s.root?.children.at(-1)?.label).toBe('Refresh');
      expect(s.select?.options.length).toBe(6);
      expect(s.select?.ring && s.select.outlineNone && s.select.border).toBe(true);
      expect(s.select?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.live?.role).toBe('status');
      expect(s.live?.announce).toBe('polite');
      expect(s.live?.atomic).toBe('true');
      expect(s.live?.exists).toBe(true);
      expect(s.live?.text).toBe('自动刷新已开启，30s');
      expect(s.select?.described).toBe(s.live?.id);
      expect(s.live?.iconHidden).toBe('true');
      expect(s.live?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.root?.sw).toBeLessThanOrEqual(s.root?.cw!);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('select[aria-label="自动刷新间隔"]').selectOption('off');
      s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.live?.text).toBe('自动刷新已关闭');
      expect(s.live?.srOnly).toBe(true);
      expect(s.select?.described).toBeNull();
      expect(s.root?.sw).toBeLessThanOrEqual(s.root?.cw!);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('select[aria-label="自动刷新间隔"]').selectOption('5s');
      s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.live?.text).toBe('自动刷新已开启，5s');
      expect(s.live?.srOnly).toBe(false);
      expect(s.select?.described).toBe(s.live?.id);
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 自动刷新选择的键盘焦点环、刷新 hover 与小字 AA。 */
test('共享页头自动刷新键盘焦点环与刷新 hover', async ({ page }) => {
  await signIn(page);
  await mockHeaderControls(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/dashboard');
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        if (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '自动刷新间隔')) break;
      }
      let s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.select?.fv).toBe(true);
      expect(s.select?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.hard).toEqual([]);
      await page.locator('[aria-label="Refresh"]').hover();
      s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.refresh?.hovered).toBe(true);
      expect(s.refresh?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.refresh?.iconHidden).toBe('true');
      expect(s.live?.ratio).toBeGreaterThanOrEqual(4.5);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 时间弹层与自动刷新共存，跨页复用与 Escape 归还焦点。 */
test('共享页头时间弹层与自动刷新播报共存', async ({ page }) => {
  await signIn(page);
  await mockHeaderControls(page, { traces: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces?service=svc-a&lookback=1h');
      await page.locator('select[aria-label="自动刷新间隔"]').selectOption('10s');
      let s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.root?.role).toBe('group');
      expect(s.live?.text).toBe('自动刷新已开启，10s');
      expect(s.select?.described).toBe(s.live?.id);
      await page.locator('[data-slot="time-range-control"]').click();
      await expect(page.locator('#time-range-popover')).toBeVisible();
      s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.time.trigger?.expanded).toBe('true');
      expect(s.time.trigger?.controls).toBe('time-range-popover');
      expect(s.time.popover?.role).toBe('dialog');
      expect(s.time.popover?.rect?.l).toBeGreaterThanOrEqual(0);
      expect(s.time.popover?.rect?.r).toBeLessThanOrEqual(width);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.locator('#time-range-popover')).toHaveCount(0);
      await expect(page.locator('[data-slot="time-range-control"]')).toBeFocused();
      s = await page.evaluate(PAGE_TIME_STATE);
      expect(s.time.trigger?.expanded).toBe('false');
      expect(s.live?.text).toBe('自动刷新已开启，10s');
      expect(s.hard).toEqual([]);
    }
  }
});

/** Metrics 单面板状态：折叠关联、深色条、焦点环与 AA；last=true 时固定看最后一张卡。 */
const METRIC_PANEL_STATE = (last = false) => {
  const panels = [...document.querySelectorAll('[data-slot="metric-panel"]')];
  const panel = last ? panels.at(-1)
    : (panels.find(e => e.getAttribute('data-view') === 'table') || panels.at(-1));
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const rect = (e: Element | null | undefined) => { if (!e) return null;
    const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const q = (s: string) => panel?.querySelector(s);
  const edit = q('[data-slot="metric-panel-edit"]');
  const remove = q('[data-slot="metric-panel-remove"]');
  const editor = q('[data-slot="metric-panel-editor"]');
  const pending = q('[data-slot="metric-panel-metric-pending"]');
  const apply = q('[data-slot="metric-panel-metric-apply"]');
  const table = q('[data-slot="metric-table-view"]');
  const error = q('[data-slot="metric-panel-error"]');
  const retry = q('[data-slot="metric-panel-retry"]');
  const needs = q('[data-slot="metric-panel-needs-metric"]');
  const badge = q('[data-slot="metric-panel-view-label"]');
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set((panel?.outerHTML || '').match(hardRe) || [])],
    faint: panel?.querySelectorAll('[class*="text-ink-faint"]').length || 0,
    panel: panel ? { view: panel.getAttribute('data-view'), rect: rect(panel),
      sw: panel.scrollWidth, cw: panel.clientWidth } : null,
    edit: edit ? { id: edit.id, expanded: edit.getAttribute('aria-expanded'),
      controls: edit.getAttribute('aria-controls'), label: edit.getAttribute('aria-label'),
      cls: edit.className, ring: edit.className.includes('focus-visible:ring-primary-500'),
      iconHidden: edit.querySelector('i')?.getAttribute('aria-hidden'), ratio: ratio(edit) } : null,
    remove: remove ? { cls: remove.className, ring: remove.className.includes('focus-visible:ring-primary-500'),
      iconHidden: remove.querySelector('i')?.getAttribute('aria-hidden'),
      darkHover: remove.className.includes('dark:hover:text-danger-300'),
      danger700: remove.className.includes('hover:text-danger-700'),
      hovered: remove.matches(':hover'), ratio: ratio(remove) } : null,
    editor: editor ? { id: editor.id, role: editor.getAttribute('role'),
      labelled: editor.getAttribute('aria-labelledby'), rect: rect(editor),
      exists: edit?.getAttribute('aria-controls') ? !!document.getElementById(edit.getAttribute('aria-controls')) : null,
      labelledExists: editor.getAttribute('aria-labelledby') ? !!document.getElementById(editor.getAttribute('aria-labelledby')) : null,
      labels: [...editor.querySelectorAll(':scope > label')].map(e => {
        const i = e.querySelector('input,select'), cls = (i?.className || '').toString();
        return { t: e.textContent?.trim().slice(0, 20),
          ring: cls.includes('focus-visible:ring-primary-500/40'),
          combobox: cls.includes('focus:ring-2 focus:ring-primary-500'), ratio: ratio(i) };
      }) } : null,
    pending: pending ? { cls: pending.className, t: pending.textContent?.trim(), ratio: ratio(pending),
      darkVariant: pending.className.includes('dark:bg-primary-900'),
      applyRing: apply?.className.includes('focus-visible:ring-primary-500'), applyRatio: ratio(apply) } : null,
    badge: badge ? { t: badge.textContent?.trim(), ratio: ratio(badge) } : null,
    table: table ? { ths: [...table.querySelectorAll('th')].map(e => ({ t: e.textContent?.trim(),
      scope: e.getAttribute('scope'), ratio: ratio(e) })) } : null,
    error: error ? { role: error.getAttribute('role'), retryRing: retry?.className.includes('focus-visible:ring-primary-500'),
      retryRatio: ratio(retry) } : null,
    needs: needs ? { role: needs.getAttribute('role'), ratio: ratio(needs) } : null,
    active: { slot: document.activeElement?.getAttribute('data-slot') },
  };
};

/** 面板编辑器折叠关联、装饰图标与键盘边界。 */
test('Metrics 面板编辑器折叠关联与键盘边界', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => {
      localStorage.setItem('userTheme', d ? 'dark' : 'light');
      localStorage.removeItem('otel_admin_metric_panels');
    }, dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect.poll(async () => await page.locator('[data-slot="metric-panel"]').count(),
        { timeout: 10_000 }).toBe(3);
      await page.locator('[data-slot="metric-add-panel"]').click();
      let s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.edit?.expanded).toBe('true');
      expect(s.edit?.controls).toBe(s.editor?.id);
      expect(s.editor?.exists).toBe(true);
      expect(s.editor?.role).toBe('region');
      expect(s.editor?.labelled).toBe(s.edit?.id);
      expect(s.editor?.labelledExists).toBe(true);
      expect(s.editor?.labels.length).toBe(10);
      expect(s.editor?.labels.every(x => (x.ring || x.combobox) && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.edit?.ring && s.remove?.ring).toBe(true);
      expect(s.edit?.iconHidden).toBe('true');
      expect(s.remove?.iconHidden).toBe('true');
      expect(s.remove?.danger700 && s.remove?.darkHover).toBe(true);
      expect((s.badge?.ratio ?? 0) >= 4.5 && (s.edit?.ratio ?? 0) >= 4.5).toBe(true);
      expect(s.panel?.rect?.l).toBeGreaterThanOrEqual(0);
      expect(s.panel?.rect?.r).toBeLessThanOrEqual(width);
      expect(s.editor?.rect?.r).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-panel"]').last().locator('[data-slot="metric-panel-edit"]').click();
      s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.edit?.expanded).toBe('false');
      expect(s.edit?.controls).toBeNull();
      expect(s.editor).toBeNull();
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 待应用指标的深色条、应用环与删除 hover 实测 AA。 */
test('Metrics 面板待应用深色条与删除 hover 达 AA', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => {
      localStorage.setItem('userTheme', d ? 'dark' : 'light');
      localStorage.removeItem('otel_admin_metric_panels');
    }, dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await page.locator('[data-slot="metric-add-panel"]').click();
      await page.locator('[data-slot="metric-panel"]').last().locator('input[aria-label="指标名称"]').fill('metric-a');
      let s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.pending?.t).toContain('metric-a');
      expect(s.pending?.darkVariant).toBe(true);
      expect(s.pending?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.pending?.applyRing).toBe(true);
      expect(s.pending?.applyRatio).toBeGreaterThanOrEqual(4.5);
      expect(s.hard).toEqual([]);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-panel-metric-apply"]').click();
      await expect(page.locator('[data-slot="metric-panel-metric-pending"]')).toHaveCount(0);
      await page.locator('[data-slot="metric-panel"]').last().locator('[data-slot="metric-panel-remove"]').hover();
      s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.remove?.hovered).toBe(true);
      expect(s.remove?.ratio).toBeGreaterThanOrEqual(4.5);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 数据表列头、失败态重试与空结果播报。 */
test('Metrics 面板表头语义、失败态与空结果播报', async ({ page }) => {
  await signIn(page);
  await mockMetricCombobox(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => {
      localStorage.setItem('userTheme', d ? 'dark' : 'light');
      localStorage.removeItem('otel_admin_metric_panels');
    }, dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await page.locator('[data-slot="metric-panel"]').first().locator('[data-slot="metric-panel-edit"]').click();
      await page.locator('[data-slot="metric-panel"]').first()
        .locator('[data-slot="metric-panel-view-select"]').selectOption('table');
      let s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.panel?.view).toBe('table');
      expect(s.table?.ths.length).toBe(5);
      expect(s.table?.ths.every(x => x.scope === 'col' && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-add-panel"]').click();
      s = await page.evaluate(METRIC_PANEL_STATE, true);
      expect(s.needs?.role).toBe('status');
      expect(s.needs?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.route('**/api/v2/observability/metrics/query_range**', route =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
      await page.reload();
      await expect(page.locator('[data-slot="metric-panel-error"]').first()).toBeVisible();
      s = await page.evaluate(METRIC_PANEL_STATE);
      expect(s.error?.role).toBe('alert');
      expect(s.error?.retryRing).toBe(true);
      expect(s.error?.retryRatio).toBeGreaterThanOrEqual(4.5);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
    }
  }
});

/** 把当前页限速到慢设备，暴露「rAF 早于 React 提交」的焦点归还竞态。 */
async function throttleServiceInfoCpu(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
}

/** 描述内联编辑：保存/取消/Escape 在慢设备下都把焦点还给触发按钮。 */
test('Services 描述内联编辑慢设备焦点归还', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockServiceInfoFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      await throttleServiceInfoCpu(page);
      for (let i = 0; i < 3; i++) {
        await page.getByRole('button', { name: '编辑描述' }).click();
        const editor = page.getByRole('textbox', { name: '服务描述编辑器' });
        await expect(editor).toBeVisible();
        await expect(page.locator('[role="group"][aria-label="描述编辑操作"]')).toBeVisible();
        await editor.fill('new description ' + i);
        await page.getByRole('button', { name: '保存描述' }).click();
        await expect(page.locator('[aria-live="polite"]')).toContainText('Description updated', { timeout: 20_000 });
        await expect(editor).toHaveCount(0);
        await expect.poll(async () => (await page.evaluate(SERVICE_INFO_STATE)).active.slot,
          { timeout: 5_000 }).toBe('service-info-desc-edit');
        await page.getByRole('button', { name: '编辑描述' }).click();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: '编辑描述' })).toBeFocused();
        await page.getByRole('button', { name: '编辑描述' }).click();
        await page.getByRole('button', { name: '取消编辑描述' }).click();
        await expect(page.getByRole('button', { name: '编辑描述' })).toBeFocused();
        expect(await page.evaluate(STATE_CONTRAST), `dark=${dark} width=${width} i=${i}`).toEqual([]);
      }
    }
  }
});

/** 标签内联编辑：慢设备保存与格式错误的就地聚焦、Escape 归还。 */
test('Services 标签内联编辑慢设备保存与校验焦点归还', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockServiceInfoFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      await throttleServiceInfoCpu(page);
      for (let i = 0; i < 3; i++) {
        await page.getByRole('button', { name: '编辑标签' }).click();
        const editor = page.getByRole('textbox', { name: '服务标签编辑器' });
        await expect(editor).toBeVisible();
        await editor.fill('env=prod');
        await page.getByRole('button', { name: '保存标签' }).click();
        await expect(page.locator('[aria-live="polite"]')).toContainText('Tags updated', { timeout: 20_000 });
        await expect(editor).toHaveCount(0);
        await expect.poll(async () => (await page.evaluate(SERVICE_INFO_STATE)).active.slot,
          { timeout: 5_000 }).toBe('service-info-tags-edit');
        await page.getByRole('button', { name: '编辑标签' }).click();
        await editor.fill('badline');
        await page.getByRole('button', { name: '保存标签' }).click();
        await expect(page.locator('[role="alert"]')).toContainText('标签格式错误', { timeout: 20_000 });
        let s = await page.evaluate(SERVICE_INFO_STATE);
        expect(s.areas[0]?.invalid).toBe('true');
        expect(s.active.slot).toBe('service-info-tags-editor');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: '编辑标签' })).toBeFocused();
        s = await page.evaluate(SERVICE_INFO_STATE);
        expect(s.alerts).toEqual([]);
        expect(s.groups).toEqual([]);
      }
    }
  }
});

/** 慢设备下共享语义/对比度/几何不因焦点口径调整而退化。 */
test('Services 内联编辑慢设备语义与小字 AA 回归', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockServiceInfoFlow(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openServiceInfo(page);
      await throttleServiceInfoCpu(page);
      let s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.btns.every(x => x.label && x.ring)).toBe(true);
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      expect(s.wide).toBe(0);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.getByRole('button', { name: '编辑描述' }).click();
      s = await page.evaluate(SERVICE_INFO_STATE);
      expect(s.groups).toContain('描述编辑操作');
      expect(s.areas.length).toBe(1);
      expect(s.areas[0]?.ring).toBe(true);
      expect(s.btns.every(x => x.label && x.ring)).toBe(true);
      expect(s.iconsHidden).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: '编辑描述' })).toBeFocused();
    }
  }
});

/** 共享 Tabs 状态：页签语义、装饰图标、焦点与几何。 */
const TABS_STATE = () => {
  const root = document.querySelector('[role="tablist"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element) => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const rect = e => { const r = e.getBoundingClientRect();
    return { l: Math.round(r.left), r: Math.round(r.right) }; };
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    label: root.getAttribute('aria-label'), overflowX: getComputedStyle(root).overflowX,
    rect: rect(root),
    iconsHidden: [...root.querySelectorAll('i')].every(e => e.getAttribute('aria-hidden') === 'true'),
    icons: [...root.querySelectorAll('i')].map(e => ({ cls: e.className, hidden: e.getAttribute('aria-hidden') })),
    tabs: tabs.map(e => ({ t: e.textContent?.trim(), id: e.id,
      selected: e.getAttribute('aria-selected'), ti: e.getAttribute('tabindex'),
      ring: (e.className || '').includes('focus-visible:ring-primary-500'),
      ratio: ratio(e), rect: rect(e),
      badge: (() => { const s = e.querySelector('span'); return s ? { t: s.textContent?.trim(), ratio: ratio(s) } : null; })() })),
    active: { id: document.activeElement?.id, role: document.activeElement?.getAttribute('role') },
  };
};

/** 打开四种形态的共享 Tabs；Tenants 形态在编辑弹层里。 */
async function openTabsScope(page: Page, scope: 'compact' | 'ops' | 'metrics' | 'tenants') {
  const label = { compact: 'Rule detail sections', ops: 'Ops config domains',
    metrics: 'Metrics views', tenants: 'Tenant settings sections' }[scope];
  const path = { compact: '/ui/instrumentation', ops: '/ui/ops-config',
    metrics: '/ui/metrics', tenants: '/ui/tenants' }[scope];
  await page.goto(path);
  if (scope === 'tenants') await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.locator(`[role="tablist"][aria-label="${label}"]`);
  await expect(list).toBeVisible({ timeout: 15_000 });
  return list;
}

/** 非选中页签被聚焦时方向键相对焦点移动，而不是相对选中项跳错一格。 */
test('共享 Tabs 非选中页签方向键相对焦点移动', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockTabsPages(page);
  await page.route('**/api/v2/tenants**', route => route.fulfill({ status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ tenants: [
      { id: 't-alpha', name: 'Alpha', status: 'active', created_at: '2026-01-01T00:00:00Z' }], total: 1 }) }));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const scope of ['compact', 'ops', 'metrics', 'tenants'] as const) {
        const list = await openTabsScope(page, scope);
        const tabs = list.getByRole('tab');
        const n = await tabs.count();
        let s = await page.evaluate(TABS_STATE);
        const selIdx = s.tabs.findIndex(x => x.selected === 'true');
        const targetIdx = (selIdx + 1) % n;
        const expectIdx = (targetIdx + 1) % n;
        await tabs.nth(targetIdx).evaluate(e => (e as HTMLElement).focus());
        s = await page.evaluate(TABS_STATE);
        expect(s.active?.id, `${scope} dark=${dark} width=${width} 聚焦起点`).toBe(s.tabs[targetIdx]?.id);
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await page.evaluate(TABS_STATE)).tabs
          .findIndex(x => x.selected === 'true'), { timeout: 8_000 }).toBe(expectIdx);
        s = await page.evaluate(TABS_STATE);
        expect(s.active?.id).toBe(s.tabs[expectIdx]?.id);
        expect(s.tabs[expectIdx]?.ti).toBe('0');
        expect(s.tabs.filter(x => x.ti === '0').length).toBe(1);
      }
    }
  }
});

/** 装饰图标、焦点环、roving tabindex 与深浅 AA 不因键盘口径调整而退化。 */
test('共享 Tabs 装饰图标、焦点环与深浅 AA 回归', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockTabsPages(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const scope of ['compact', 'ops', 'metrics'] as const) {
        await openTabsScope(page, scope);
        const s = await page.evaluate(TABS_STATE);
        expect(s.hard, `${scope} dark=${dark} width=${width}`).toEqual([]);
        expect(s.faint).toBe(0);
        expect(s.iconsHidden).toBe(true);
        if (scope === 'compact' || scope === 'metrics') expect(s.icons.length).toBeGreaterThan(0);
        expect(s.tabs.length).toBeGreaterThanOrEqual(2);
        expect(s.tabs.every(x => x.ring && x.id && (x.ratio ?? 0) >= 4.5
          && (!x.badge || (x.badge.ratio ?? 0) >= 4.5))).toBe(true);
        expect(s.tabs.filter(x => x.selected === 'true').length).toBe(1);
        expect(s.tabs.filter(x => x.ti === '0').length).toBe(1);
        expect(s.rect?.l).toBeGreaterThanOrEqual(0);
        expect(s.rect?.r).toBeLessThanOrEqual(width);
        expect(s.sw).toBeLessThanOrEqual(width);
        if (scope === 'compact') expect(s.overflowX).toBe('auto');
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/** 慢设备下方向键/Home/End 仍自动激活并把焦点落到新页签。 */
test('共享 Tabs 慢设备方向键与 Home/End 焦点收敛', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await mockTabsPages(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const scope of ['compact', 'ops', 'metrics'] as const) {
        const list = await openTabsScope(page, scope);
        const tabs = list.getByRole('tab');
        const n = await tabs.count();
        await tabs.nth(0).evaluate(e => (e as HTMLElement).focus());
        for (const [k, expected] of [['ArrowRight', 1], ['End', n - 1], ['Home', 0], ['ArrowLeft', n - 1]] as const) {
          await page.keyboard.press(k);
          await expect.poll(async () => (await page.evaluate(TABS_STATE)).tabs
            .findIndex(x => x.selected === 'true'), { timeout: 10_000 }).toBe(expected);
          const s = await page.evaluate(TABS_STATE);
          expect(s.active?.id, `${scope} ${k} dark=${dark} width=${width}`).toBe(s.tabs[expected]?.id);
          expect(s.tabs.filter(x => x.ti === '0').length).toBe(1);
        }
      }
    }
  }
});

/** 共享图表状态：加载/空态播报、图例统计、画布可访问名与 AA。 */
const CHART_STATE = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const status = document.querySelector('[data-slot="chart-loading"], [data-slot="chart-empty"]');
  const legend = document.querySelector('[data-slot="chart-legend-stats"]');
  const canvas = document.querySelector('[data-slot="metric-panel"] canvas, [data-slot="panel-card"] canvas, canvas');
  const wrap = canvas?.closest('[data-slot="chart-canvas"]') || null;
  const rect = (e: Element | null | undefined) => { if (!e) return null;
    const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; };
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set([...document.querySelectorAll('[role="status"]')]
      .flatMap(e => [...(e.outerHTML.match(hardRe) || [])]))],
    faint: [...document.querySelectorAll('[data-slot^="chart-"]')]
      .reduce((a, e) => a + e.querySelectorAll('[class*="text-ink-faint"]').length, 0),
    status: status ? { slot: status.getAttribute('data-slot'), role: status.getAttribute('role'),
      live: status.getAttribute('aria-live'), text: status.textContent?.trim().slice(0, 40),
      ratio: ratio(status), rect: rect(status),
      icon: (() => { const i = status.querySelector('i'); return i
        ? { cls: i.className, hidden: i.getAttribute('aria-hidden'), ratio: ratio(i) } : null; })() } : null,
    legend: legend ? { role: legend.getAttribute('role'), label: legend.getAttribute('aria-label'),
      t: legend.textContent?.trim().slice(0, 120), rect: rect(legend),
      rows: [...legend.querySelectorAll(':scope > div')].map(d => ({ title: d.getAttribute('title'),
        ratio: ratio(d), rect: rect(d),
        dot: (() => { const s = d.querySelector('span'); return s
          ? { hidden: s.getAttribute('aria-hidden'), bg: getComputedStyle(s).backgroundColor } : null; })(),
        spans: [...d.querySelectorAll('span')].filter(s => (s.textContent || '').trim())
          .map(s => ({ t: s.textContent?.trim().slice(0, 30), ratio: ratio(s) })) })) } : null,
    canvas: canvas ? { rect: rect(canvas), wrapRole: wrap?.getAttribute('role'),
      wrapAria: wrap?.getAttribute('aria-label') } : null,
  };
};

const CHART_DAILY = { points: Array.from({ length: 7 }, (_, i) => ({ date: '2026.12.' + (10 + i),
  bySignal: { traces: 1000 + i, metrics: 500 + i, logs: 2000 + i },
  byApp: { 'app-1': 1000 + i, 'app-2': 2000 + i } })) };

/** 存储页与指标查询页的受控接口；daily/query_range 可延迟或给空数据。 */
async function mockChartPages(page: Page, opts: { delayDaily?: boolean; delayQuery?: boolean; emptyDaily?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-1","name":"acme"},{"id":"app-2","name":"beta"}],"total":2}' }));
  await page.route('**/api/v2/observability/admin/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/disk-usage/daily')) {
      if (opts.delayDaily) await new Promise(r => setTimeout(r, 2600));
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify(opts.emptyDaily ? { points: [] } : CHART_DAILY) });
    }
    if (path.endsWith('/status')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"provider":"elasticsearch","healthy":true,"version":"8.12.0","indices":[]}' });
    if (path.endsWith('/health')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"healthy":true,"latency_ms":12}' });
    if (path.endsWith('/disk-usage')) return route.fulfill({ status: 200, contentType: 'application/json',
      body: '{"totalBytes":536870912000,"usedBytes":200000000000,"availableBytes":336870912000,"bySignal":{}}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_cpu_count","go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: 'go_cpu_count' },
        values: [{ timeUnixMilli: String(now - 60000), value: 12 },
          { timeUnixMilli: String(now - 30000), value: 15 },
          { timeUnixMilli: String(now), value: 18 }] }] }) });
  });
}

/** 加载态用语义图标色，浅/深都达 AA 且无硬编码色阶。 */
test('共享图表加载态语义色与播报', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockChartPages(page, { delayDaily: true, delayQuery: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const path of ['/ui/storage', '/ui/metrics?tab=query&q=go_cpu_count']) {
        await page.goto(path);
        await expect(page.locator('[data-slot="chart-loading"]')).toBeVisible({ timeout: 10_000 });
        const s = await page.evaluate(CHART_STATE);
        expect(s.hard, `${path} dark=${dark} width=${width}`).toEqual([]);
        expect(s.faint).toBe(0);
        expect(s.status?.role).toBe('status');
        expect(s.status?.live).toBe('polite');
        expect(s.status?.text).toContain('Loading...');
        expect(s.status?.icon?.cls).toContain('text-primary-600');
        expect(s.status?.icon?.cls).toContain('dark:text-primary-200');
        expect(s.status?.icon?.hidden).toBe('true');
        expect(s.status?.icon?.ratio).toBeGreaterThanOrEqual(4.5);
        expect(s.status?.rect?.r).toBeLessThanOrEqual(width);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/** 图例统计分组、装饰色点、统计小字与画布可访问名。 */
test('共享图表图例统计分组与画布可访问名', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockChartPages(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const path of ['/ui/metrics', '/ui/metrics?tab=query&q=go_cpu_count']) {
        await page.goto(path);
        await expect(page.locator('[data-slot="chart-legend-stats"]').first()).toBeVisible({ timeout: 10_000 });
        const s = await page.evaluate(CHART_STATE);
        expect(s.legend?.role).toBe('group');
        expect(s.legend?.label).toBe('序列统计');
        expect(s.legend?.t).toContain('min:12');
        expect(s.legend?.t).toContain('max:18');
        expect(s.legend?.t).toContain('avg:15');
        expect(s.legend?.t).toContain('last:18');
        expect(s.legend?.rows.length).toBeGreaterThanOrEqual(1);
        expect(s.legend?.rows.every(x => x.title && x.dot?.hidden === 'true'
          && (x.ratio ?? 0) >= 4.5 && x.spans.every(z => (z.ratio ?? 0) >= 4.5))).toBe(true);
        expect(s.canvas?.wrapRole).toBe('img');
        expect(s.canvas?.wrapAria).toBe('时间序列图');
        expect(s.canvas?.rect?.r).toBeLessThanOrEqual(width);
        expect(s.sw).toBeLessThanOrEqual(width);
        expect(s.hard).toEqual([]);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/** 空结果有播报，有数据时画布仍保持可访问名与几何。 */
test('共享图表空结果播报与画布形态回归', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockChartPages(page, { emptyDaily: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/storage');
      await expect(page.locator('[data-slot="chart-empty"]')).toBeVisible({ timeout: 10_000 });
      let s = await page.evaluate(CHART_STATE);
      expect(s.status?.role).toBe('status');
      expect(s.status?.text).toBe('No data');
      expect(s.status?.icon?.hidden).toBe('true');
      expect(s.status?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.canvas).toBeNull();
      expect(s.hard).toEqual([]);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.unroute('**/api/v2/observability/admin/**');
      await mockChartPages(page);
      await page.reload();
      await expect(page.locator('canvas').first()).toBeVisible({ timeout: 10_000 });
      s = await page.evaluate(CHART_STATE);
      expect(s.canvas?.wrapRole).toBe('img');
      expect(s.canvas?.wrapAria).toBe('时间序列图');
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/admin/**');
      await mockChartPages(page, { emptyDaily: true });
    }
  }
});

/** Metrics Browser 状态：工具栏、卡片、空态、忙碌与失败态语义。 */
const BROWSER_STATE = () => {
  const root = document.querySelector('[data-slot="metrics-browser"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const q = (s: string) => root.querySelector(s);
  const input = q('[data-slot="metrics-browser-search"]');
  const sort = q('[data-slot="metrics-browser-sort"]');
  const layout = q('[data-slot="metrics-browser-layout"]');
  const grid = q('[data-slot="metrics-browser-grid"]');
  const cards = [...root.querySelectorAll('[data-slot="metrics-browser-card"]')];
  const empty = q('[data-slot="metrics-browser-empty"]');
  const more = q('[data-slot="metrics-browser-more"]');
  const rect = (e: Element | null | undefined) => { if (!e) return null;
    const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; };
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    iconHidden: input?.parentElement?.querySelector('i')?.getAttribute('aria-hidden'),
    input: input ? { label: input.getAttribute('aria-label'), value: (input as HTMLInputElement).value,
      cls: input.className, auto: input.getAttribute('autocomplete'), spell: input.getAttribute('spellcheck'),
      ring: input.className.includes('focus-visible:ring-primary-500/40'),
      fv: input.matches(':focus-visible'), shadow: getComputedStyle(input).boxShadow, ratio: ratio(input) } : null,
    count: q('[data-slot="metrics-browser-count"]')?.textContent?.trim(),
    sort: sort ? { label: sort.getAttribute('aria-label'), value: (sort as HTMLSelectElement).value,
      cls: sort.className, ring: sort.className.includes('focus-visible:ring-primary-500/40'), ratio: ratio(sort) } : null,
    layout: layout ? { role: layout.getAttribute('role'), label: layout.getAttribute('aria-label'),
      buttons: [...layout.querySelectorAll('button')].map(e => ({ t: e.textContent?.trim(),
        pressed: e.getAttribute('aria-pressed'), cls: e.className,
        ring: e.className.includes('focus-visible:ring-primary-500'), ratio: ratio(e) })) } : null,
    grid: grid ? { layout: grid.getAttribute('data-layout'), busy: grid.getAttribute('aria-busy'), rect: rect(grid) } : null,
    cards: cards.slice(0, 3).map(c => ({ role: c.getAttribute('role'),
      labelled: c.getAttribute('aria-labelledby'),
      labelledExists: c.getAttribute('aria-labelledby') ? !!document.getElementById(c.getAttribute('aria-labelledby')) : null,
      titleId: c.querySelector('h4')?.id, titleRatio: ratio(c.querySelector('h4')), rect: rect(c),
      select: (() => { const e = c.querySelector('[data-slot="metrics-browser-select"]'); return e
        ? { cls: e.className, ring: e.className.includes('focus-visible:ring-primary-500'),
          dark: e.className.includes('dark:bg-primary-900'), ratio: ratio(e) } : null; })(),
      avgDot: (() => { const e = c.lastElementChild?.querySelector('span'); return e
        ? { hidden: e.getAttribute('aria-hidden') } : null; })(),
      preview: (() => { const e = c.querySelector('[data-slot="metrics-browser-preview"] > div'); return e
        ? { t: e.textContent?.trim().slice(0, 20), role: e.getAttribute('role'), ratio: ratio(e) } : null; })(),
      error: (() => { const e = c.querySelector('[data-slot="metrics-browser-error"]'); return e
        ? { role: e.getAttribute('role'), retry: e.querySelector('[data-slot="metrics-browser-retry"]')
          ?.className.includes('focus-visible:ring-primary-500') } : null; })() })),
    cardCount: cards.length,
    empty: empty ? { role: empty.getAttribute('role'), t: empty.textContent?.trim(), ratio: ratio(empty),
      clearRing: q('[data-slot="metrics-browser-clear"]')?.className.includes('focus-visible:ring-primary-500') } : null,
    more: more ? { t: more.textContent?.trim(), cls: more.className,
      ring: more.className.includes('focus-visible:ring-primary-500'), ratio: ratio(more) } : null,
    active: { slot: document.activeElement?.getAttribute('data-slot') },
  };
};

const BROWSER_NAMES = Array.from({ length: 20 }, (_, i) => i === 0 ? 'go_goroutines' : `metric_${i}`);

/** 指标预览网格的受控接口；query_range 可失败或延迟。 */
async function mockMetricsBrowser(page: Page, opts: { failQuery?: boolean; delayQuery?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ data: BROWSER_NAMES }) }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 },
          { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
}

/** 工具栏：搜索边界、排序/布局分组语义与键盘焦点环。 */
test('Metrics Browser 工具栏语义、分组与键盘边界', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metrics-browser"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(BROWSER_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.iconHidden).toBe('true');
      expect(s.input?.label).toBe('Search metric');
      expect(s.input?.auto).toBe('off');
      expect(s.input?.spell).toBe('false');
      expect(s.input?.ring && s.sort?.ring).toBe(true);
      expect(s.layout?.role).toBe('group');
      expect(s.layout?.label).toBe('布局方式');
      expect(s.layout?.buttons.length).toBe(2);
      expect(s.layout?.buttons.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.layout?.buttons.filter(x => x.pressed === 'true').length).toBe(1);
      await expect.poll(async () => (await page.evaluate(BROWSER_STATE)).count, { timeout: 10_000 }).toBe('20');
      s = await page.evaluate(BROWSER_STATE);
      expect(s.count).toBe('20');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metrics-browser-search"]').focus();
      s = await page.evaluate(BROWSER_STATE);
      expect(s.input?.fv).toBe(true);
      expect(s.input?.shadow).toContain('rgba(59, 130, 246, 0.4)');
      await page.locator('[data-slot="metrics-browser-layout"] [data-layout="rows"]').click();
      s = await page.evaluate(BROWSER_STATE);
      expect(s.grid?.layout).toBe('rows');
      expect(s.layout?.buttons.find(x => x.t === 'Rows')?.pressed).toBe('true');
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 卡片区域语义、深色 Select、avg 装饰点与空结果播报。 */
test('Metrics Browser 卡片区域语义、深色 Select 与空结果播报', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metrics-browser-card"]').first()).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(BROWSER_STATE);
      expect(s.cardCount).toBe(12);
      expect(s.cards.every(x => x.role === 'region' && x.labelled && x.labelledExists
        && x.labelled === x.titleId && (x.titleRatio ?? 0) >= 4.5
        && x.select?.ring && x.select.dark && (x.select.ratio ?? 0) >= 4.5
        && x.avgDot?.hidden === 'true')).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metrics-browser-search"]').fill('zzzz');
      await expect(page.locator('[data-slot="metrics-browser-empty"]')).toBeVisible();
      s = await page.evaluate(BROWSER_STATE);
      expect(s.cardCount).toBe(0);
      expect(s.empty?.role).toBe('status');
      expect(s.empty?.t).toContain('zzzz');
      expect(s.empty?.clearRing).toBe(true);
      expect(s.empty?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metrics-browser-clear"]').click();
      await expect(page.locator('[data-slot="metrics-browser-search"]')).toHaveValue('');
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 预览忙碌、失败态就地重试与加载更多键盘环。 */
test('Metrics Browser 忙碌态、失败播报与加载更多键盘环', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metrics-browser-more"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(BROWSER_STATE);
      expect(s.more?.ring).toBe(true);
      expect(s.more?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metrics-browser-more"]').click();
      await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(20);
      s = await page.evaluate(BROWSER_STATE);
      expect(s.more).toBeNull();
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page, { failQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metrics-browser-error"]').first()).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(BROWSER_STATE);
      expect(s.cards.every(x => x.error?.role === 'alert' && x.error.retry === true)).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page, { delayQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metrics-browser-grid"]')).toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      s = await page.evaluate(BROWSER_STATE);
      expect(s.cards.every(x => x.preview?.role === 'status' && x.preview.t === '加载中…')).toBe(true);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page);
    }
  }
});

/** Metrics Query 面板状态：分组语义、标签组合框、chip、Code 与选项。 */
const METRIC_QUERY_PANEL_STATE = () => {
  const root = document.querySelector('[data-slot="metric-query-bar"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const q = (s: string) => root.querySelector(s);
  const qa = (s: string) => [...root.querySelectorAll(s)];
  const cls = (e: Element | null | undefined) => (e?.className || '').toString();
  const ring = (e: Element | null | undefined) => cls(e).includes('focus-visible:ring-primary-500');
  const rect = (e: Element | null | undefined) => { if (!e) return null;
    const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; };
  const mode = q('[data-slot="metric-query-mode"]');
  const modeBox = mode?.querySelector('[data-mode]')?.parentElement;
  const gi = q('input[aria-label="按标签分组"]');
  const listbox = q('[data-slot="metric-query-dropdown"]');
  const options = qa('[data-slot="metric-query-option"]');
  const chips = qa('input[aria-label="按标签分组"]').flatMap(i => [...(i.parentElement?.querySelectorAll('span') || [])])
    .filter(s => s.querySelector('button'));
  const opts = q('[data-slot="metric-query-options"]');
  const runBtn = qa('button').find(e => e.textContent?.trim() === 'Run Query');
  const examples = qa('button').filter(e => ['HTTP Duration', 'HTTP Count', 'CPU Usage', 'Memory', 'Goroutines']
    .includes(e.textContent?.trim() || ''));
  const errAlert = qa('[role="alert"]').find(e => e.querySelector('i.fa-exclamation-circle'));
  return {
    sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    mode: { role: modeBox?.getAttribute('role'), label: modeBox?.getAttribute('aria-label'),
      buttons: [...(mode?.querySelectorAll('[data-mode]') || [])].map(e => ({ t: e.textContent?.trim(),
        pressed: e.getAttribute('aria-pressed'), ring: ring(e), ratio: ratio(e), rect: rect(e) })) },
    agg: (() => { const e = q('select[aria-label="聚合函数"]'); return e
      ? { ring: ring(e), ratio: ratio(e), rect: rect(e) } : null; })(),
    service: (() => { const e = q('input[aria-label="服务过滤"]'); return e
      ? { ring: ring(e), ratio: ratio(e), rect: rect(e) } : null; })(),
    labels: (() => { const e = q('[data-slot="metric-query-labels"]'); return e
      ? { ring: ring(e), ratio: ratio(e), rect: rect(e) } : null; })(),
    fill: (() => { const e = q('select[aria-label="填充策略"]'); return e
      ? { ring: ring(e), ratio: ratio(e), rect: rect(e) } : null; })(),
    groupInput: gi ? { role: gi.getAttribute('role'), label: gi.getAttribute('aria-label'),
      expanded: gi.getAttribute('aria-expanded'), controls: gi.getAttribute('aria-controls'),
      controlsExists: !!(gi.getAttribute('aria-controls') && document.getElementById(gi.getAttribute('aria-controls')!)),
      active: gi.getAttribute('aria-activedescendant'), activeExists: !!(gi.getAttribute('aria-activedescendant')
        && document.getElementById(gi.getAttribute('aria-activedescendant')!)),
      auto: gi.getAttribute('autocomplete'), spell: gi.getAttribute('spellcheck'),
      fv: gi.matches(':focus-visible'), shadow: getComputedStyle(gi).boxShadow, ratio: ratio(gi), rect: rect(gi) } : null,
    listbox: listbox ? { role: listbox.getAttribute('role'), label: listbox.getAttribute('aria-label'), rect: rect(listbox) } : null,
    options: options.map(e => ({ t: e.textContent?.trim(), role: e.getAttribute('role'),
      selected: e.getAttribute('aria-selected'), ratio: ratio(e) })),
    chips: chips.map(c => ({ t: c.textContent?.trim(), cls: cls(c), ratio: ratio(c), rect: rect(c),
      remove: (() => { const e = c.querySelector('button'); return e
        ? { label: e.getAttribute('aria-label'), ring: ring(e), ratio: ratio(e) } : null; })() })),
    examplesGroup: (() => { const e = qa('[role="group"]').find(x => x.getAttribute('aria-label') === '示例指标');
      return e ? { role: e.getAttribute('role'), label: e.getAttribute('aria-label') } : null; })(),
    examples: examples.map(e => ({ t: e.textContent?.trim(), ring: ring(e), ratio: ratio(e), rect: rect(e) })),
    run: runBtn ? { ring: ring(runBtn), ariaDisabled: runBtn.getAttribute('aria-disabled'), ratio: ratio(runBtn),
      iconHidden: runBtn.querySelector('i')?.getAttribute('aria-hidden'), shadow: getComputedStyle(runBtn).boxShadow,
      fv: runBtn.matches(':focus-visible'), rect: rect(runBtn) } : null,
    optionsRow: opts ? { role: opts.getAttribute('role'), label: opts.getAttribute('aria-label'), rect: rect(opts),
      selects: [...opts.querySelectorAll('select')].map(e => ({ slot: e.getAttribute('data-slot'),
        ring: ring(e), ratio: ratio(e), rect: rect(e) })) } : null,
    code: { textarea: (() => { const e = q('[data-slot="metric-query-expr"]'); return e
        ? { ring: ring(e), label: e.getAttribute('aria-label'), ratio: ratio(e), rect: rect(e),
          fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow } : null; })(),
      run: (() => { const e = q('[data-slot="metric-query-code-run"]'); return e
        ? { ring: ring(e), iconHidden: e.querySelector('i')?.getAttribute('aria-hidden'), ratio: ratio(e), rect: rect(e) } : null; })(),
      error: (() => { const e = q('[data-slot="metric-query-code-error"]'); return e
        ? { role: e.getAttribute('role'), t: e.textContent?.trim().slice(0, 30), ratio: ratio(e) } : null; })() },
    errAlert: errAlert ? { role: errAlert.getAttribute('role'), ratio: ratio(errAlert),
      iconHidden: errAlert.querySelector('i')?.getAttribute('aria-hidden') } : null,
    active: { tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') },
  };
};

/** Query 面板的受控接口；query_range 可失败或延迟。 */
async function mockMetricsQuery(page: Page, opts: { failQuery?: boolean; delayQuery?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","go_cpu_count","metric_long_name_example"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job","instance","service_name","method"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/service_name/values**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
}

/** 分组语义、Builder 表单键盘环与标签组合框方向键/Enter/Escape/Backspace。 */
test('Metrics Query 工具栏分组、标签组合框键盘与深色 chip', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-options"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.mode.role).toBe('group');
      expect(s.mode.label).toBe('查询模式');
      expect(s.mode.buttons.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect([s.agg, s.service, s.labels, s.fill].every(x => x?.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.examplesGroup?.label).toBe('示例指标');
      expect(s.examples).toHaveLength(5);
      expect(s.examples.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.run?.ring && s.run.iconHidden).toBe('true');
      expect(s.optionsRow?.role).toBe('group');
      expect(s.optionsRow?.label).toBe('查询选项');
      expect(s.optionsRow?.selects.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const gi = page.locator('input[aria-label="按标签分组"]');
      await gi.click();
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.groupInput?.role).toBe('combobox');
      expect(s.groupInput?.expanded).toBe('true');
      expect(s.groupInput?.controlsExists).toBe(true);
      expect(s.groupInput?.auto).toBe('off');
      expect(s.groupInput?.spell).toBe('false');
      expect(s.listbox?.role).toBe('listbox');
      expect(s.listbox?.label).toBe('可用分组标签');
      expect(s.options).toHaveLength(4);
      expect(s.options.every(x => x.role === 'option' && (x.ratio ?? 0) >= 4.5)).toBe(true);
      await gi.press('ArrowDown');
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.groupInput?.active).toMatch(/-opt-0$/);
      expect(s.groupInput?.activeExists).toBe(true);
      expect(s.options[0]?.selected).toBe('true');
      await gi.press('Enter');
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.chips).toHaveLength(1);
      expect(s.chips[0]?.cls).toContain('dark:text-primary-200');
      expect(s.chips[0]?.remove?.label).toBe('移除分组标签 job');
      expect(s.chips[0]?.remove?.ring).toBe(true);
      expect(s.chips[0]?.remove?.ratio).toBeGreaterThanOrEqual(4.5);
      await gi.press('Escape');
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.groupInput?.expanded).toBe('false');
      expect(s.listbox).toBeNull();
      await gi.press('Backspace');
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.chips).toHaveLength(0);
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** Code 编辑器键盘环、表达式错误播报与查询失败条语义色。 */
test('Metrics Query Code 编辑器、错误播报与查询失败语义', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-mode"] [data-mode="code"]')).toBeVisible({ timeout: 15_000 });
      await page.locator('[data-slot="metric-query-mode"] [data-mode="code"]').click();
      await expect(page.locator('[data-slot="metric-query-expr"]')).toBeVisible();
      let s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.code.textarea?.label).toBe('MetricsQL 表达式');
      expect(s.code.textarea?.ring).toBe(true);
      expect(s.code.textarea?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.code.run?.ring && s.code.run.iconHidden).toBe('true');
      await page.locator('[data-slot="metric-query-expr"]').focus();
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.code.textarea?.fv).toBe(true);
      expect(s.code.textarea?.shadow).toContain('rgba(59, 130, 246, 0.4)');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-query-expr"]').fill('sum by (job) (metric-a)');
      await page.locator('[data-slot="metric-query-code-run"]').click();
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.code.error?.role).toBe('alert');
      expect(s.code.error?.t).toContain('只支持');
      expect(s.code.error?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page, { failQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metric-query-bar"] [role="alert"][data-request-id], [data-slot="metric-query-bar"] [role="alert"]').first())
        .toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.errAlert?.role).toBe('alert');
      expect(s.errAlert?.iconHidden).toBe('true');
      expect(s.errAlert?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page);
    }
  }
});

/** 忙碌态按钮、Table 选项收敛与窄屏几何/键盘环回归。 */
test('Metrics Query 忙碌态、Table 选项与窄屏几何键盘回归', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-format"]')).toBeVisible({ timeout: 15_000 });
      await page.locator('[data-slot="metric-query-format"]').selectOption('table');
      let s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.optionsRow?.selects.map(x => x.slot)).toEqual(['metric-query-step', 'metric-query-format']);
      expect(s.optionsRow?.selects.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      await page.locator('[data-slot="metric-query-step"]').focus();
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.optionsRow?.role).toBe('group');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page, { delayQuery: true });
      await page.reload();
      await expect(page.locator('button:has-text("Run Query")')).toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      s = await page.evaluate(METRIC_QUERY_PANEL_STATE);
      expect(s.run?.iconHidden).toBe('true');
      expect(s.run?.ring).toBe(true);
      expect(s.mode.buttons.every(x => x.ring)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page);
    }
  }
});

/** 预览曲线状态：身份色、avg 图例、坐标轴像素与画布几何。 */
const SPARKLINE_STATE = () => {
  const root = document.querySelector('[data-slot="metrics-browser"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bgOf = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const hexToRgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const colorRatio = (h: string, e: Element) => {
    const [x, y] = [lum(hexToRgb(h)), lum(bgOf(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2);
  };
  const rect = (e: Element | null) => { if (!e) return null;
    const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height) }; };
  const pix = (canvas: HTMLCanvasElement | null, declared: string | null) => {
    if (!canvas || !declared) return null;
    const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const d = ctx.getImageData(0, 0, w, h).data, want = hexToRgb(declared);
    let leftText = 0, bottomText = 0, colorMatch = 0, low = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, a = d[p + 3]!;
      if (a === 0) continue;
      if (a > 200) {
        if (x < 38) leftText++;
        if (y > h - 22) bottomText++;
        if (Math.abs(d[p]! - want[0]!) < 14 && Math.abs(d[p + 1]! - want[1]!) < 14
          && Math.abs(d[p + 2]! - want[2]!) < 14) colorMatch++;
      } else low++;
    }
    return { leftText, bottomText, colorMatch, low, cssH: Math.round(canvas.getBoundingClientRect().height) };
  };
  const cards = [...root.querySelectorAll('[data-slot="metrics-browser-card"]')];
  return {
    sw: document.documentElement.scrollWidth,
    count: root.querySelector('[data-slot="metrics-browser-count"]')?.textContent?.trim(),
    gridLayout: root.querySelector('[data-slot="metrics-browser-grid"]')?.getAttribute('data-layout'),
    cardCount: cards.length,
    cards: cards.slice(0, 4).map(c => {
      const spark = c.querySelector('[data-slot="metric-sparkline"]');
      const declared = spark?.getAttribute('data-series-color') ?? null;
      const dot = c.querySelector('[data-slot="metrics-browser-avg-dot"]');
      const canvas = c.querySelector('canvas');
      return { metric: c.getAttribute('data-metric'), declared,
        dotColor: dot ? getComputedStyle(dot).backgroundColor : null,
        dotDeclared: dot?.getAttribute('data-series-color') ?? null,
        dotHidden: dot?.getAttribute('aria-hidden') ?? null,
        colorRatio: declared ? colorRatio(declared, c) : null,
        labelRatio: colorRatio(document.documentElement.classList.contains('dark') ? '#cbd5e1' : '#6b7280', c),
        cardBg: getComputedStyle(c).backgroundColor,
        canvas: pix(canvas, declared), canvasRect: rect(canvas), cardRect: rect(c),
        preview: (() => { const e = c.querySelector('[data-slot="metrics-browser-preview"] > div'); return e
          ? { t: e.textContent?.trim().slice(0, 20), role: e.getAttribute('role'), h: rect(e)?.h } : null; })() };
    }),
  };
};

const SPARKLINE_PALETTE = ['#3b82f6', '#16a34a', '#d97706', '#dc2626', '#0891b2', '#ea580c', '#a855f7', '#db2777'];
const SPARKLINE_RGB = (h: string) => 'rgb(' + [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(', ') + ')';
/** 独立复算指标名的稳定分类色，作为产品实现的对照口径。 */
const SPARKLINE_COLOR = (name: string) => {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); }
  return SPARKLINE_PALETTE[(h >>> 0) % SPARKLINE_PALETTE.length]!;
};

/** 预览曲线有坐标轴与刻度、身份色稳定且 avg 图例同色。 */
test('Metrics Browser 预览图坐标轴、分类身份色与 avg 图例一致', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metric-sparkline"] canvas').first()).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await page.evaluate(SPARKLINE_STATE)).count, { timeout: 10_000 }).toBe('20');
      await page.waitForTimeout(400);
      let s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cardCount).toBe(12);
      expect(s.cards.every(x => x.declared && SPARKLINE_PALETTE.includes(x.declared))).toBe(true);
      expect(new Set(s.cards.map(x => x.declared)).size).toBeGreaterThanOrEqual(3);
      expect(s.cards.every(x => x.dotDeclared === x.declared && x.dotColor === SPARKLINE_RGB(x.declared!)
        && x.dotHidden === 'true' && (x.colorRatio ?? 0) >= 3 && (x.labelRatio ?? 0) >= 4.5)).toBe(true);
      expect(s.cards.every(x => x.canvas && x.canvas.cssH === 138 && x.canvas.leftText >= 30
        && x.canvas.bottomText >= 60 && x.canvas.colorMatch >= 100 && x.canvas.low > 1000)).toBe(true);
      expect(s.cards.every(x => x.cardRect && x.cardRect.l >= 0 && x.cardRect.r <= width
        && x.canvasRect && x.canvasRect.l >= 0 && x.canvasRect.r <= width)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 布局/排序/搜索/加载更多切换时，指标身份色与坐标刻度不漂移。 */
test('Metrics Browser 布局与排序下身份色稳定、画布不越界', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metric-sparkline"] canvas').first()).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await page.evaluate(SPARKLINE_STATE)).count, { timeout: 10_000 }).toBe('20');
      await page.waitForTimeout(400);
      let s = await page.evaluate(SPARKLINE_STATE);
      await page.locator('[data-slot="metrics-browser-layout"] [data-layout="rows"]').click();
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.gridLayout).toBe('rows');
      expect(s.cards.every(x => x.declared === SPARKLINE_COLOR(x.metric!))).toBe(true);
      expect(s.cards.every(x => x.canvasRect && x.canvasRect.l >= 0 && x.canvasRect.r <= width)).toBe(true);
      await page.locator('[data-slot="metrics-browser-sort"]').selectOption('name');
      await page.locator('[data-slot="metrics-browser-search"]').fill('go_');
      await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(1);
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cards[0]?.declared).toBe(SPARKLINE_COLOR('go_goroutines'));
      expect(s.cards[0]?.canvas?.cssH).toBe(138);
      await page.locator('[data-slot="metrics-browser-search"]').fill('');
      await page.locator('[data-slot="metrics-browser-more"]').click();
      await expect(page.locator('[data-slot="metrics-browser-card"]')).toHaveCount(20);
      await expect(page.locator('[data-slot="metric-sparkline"]').first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(400);
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cards.every(x => (x.declared === null || x.declared === SPARKLINE_COLOR(x.metric!))
        && x.dotDeclared === SPARKLINE_COLOR(x.metric!))).toBe(true);
      expect(s.cards.some(x => x.declared)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 忙碌、失败与空结果态没有残留画布，占位高度与播报语义保持。 */
test('Metrics Browser 忙碌与失败态占位高度、播报与身份色', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowser(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await expect(page.locator('[data-slot="metric-sparkline"] canvas').first()).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(SPARKLINE_STATE);
      const color = s.cards[0]?.declared;
      await page.locator('[data-slot="metrics-browser-search"]').fill('zzzz');
      await expect(page.locator('[data-slot="metrics-browser-empty"]')).toBeVisible();
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cardCount).toBe(0);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.locator('[data-slot="metrics-browser-clear"]').click();
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page, { failQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metrics-browser-error"]').first()).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cards.every(x => x.canvas === null && x.preview?.role === 'alert' && x.preview.h === 138
        && x.dotDeclared && SPARKLINE_PALETTE.includes(x.dotDeclared) && x.dotHidden === 'true')).toBe(true);
      expect(s.cards[0]?.dotDeclared).toBe(color);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page, { delayQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metrics-browser-grid"]')).toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      s = await page.evaluate(SPARKLINE_STATE);
      expect(s.cards.every(x => x.canvas === null && x.preview?.role === 'status' && x.preview.t === '加载中…'
        && x.preview.h === 138 && x.dotDeclared && SPARKLINE_PALETTE.includes(x.dotDeclared))).toBe(true);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBrowser(page);
    }
  }
});

/** Query 编辑器表单字段的语义底色、文字色、占位符与焦点环。 */
const QUERY_FIELDS_STATE = () => {
  const root = document.querySelector('[data-slot="metric-query-bar"]');
  if (!root) return { none: true };
  const cs = getComputedStyle(document.documentElement);
  const tok = (n: string) => 'rgb(' + cs.getPropertyValue(n).trim().split(/\s+/).join(', ') + ')';
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (fg: number[], b: number[]) => {
    const [x, y] = [lum(fg), lum(b)].sort((a, c) => c - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2);
  };
  const q = (s: string) => root.querySelector(s);
  const field = (e: Element | null, key: string) => {
    if (!e) return null;
    const s = getComputedStyle(e), p = getComputedStyle(e, '::placeholder'), c = (e.className || '').toString();
    const fg = parse(s.color), ph = parse(p.color);
    return { key, bg: s.backgroundColor, fg: s.color, placeholder: p.color,
      ratio: fg ? ratio(fg, bg(e)) : null, phRatio: ph ? ratio(ph, bg(e)) : null,
      cls: c, inkToken: c.includes('text-ink'), placeholderToken: c.includes('placeholder:text-ink-muted'),
      ring: c.includes('focus-visible:ring-primary-500'),
      fv: e.matches(':focus-visible'), shadow: s.boxShadow };
  };
  const defs: Array<[string, Element | null]> = [
    ['metric', q('input[aria-label="指标名称"]')],
    ['agg', q('select[aria-label="聚合函数"]')],
    ['service', q('input[aria-label="服务过滤"]')],
    ['labels', q('[data-slot="metric-query-labels"]')],
    ['group', q('input[aria-label="按标签分组"]')],
    ['fill', q('select[aria-label="填充策略"]')],
    ['expr', q('[data-slot="metric-query-expr"]')],
    ['legend', q('[data-slot="metric-query-legend"]')],
    ['step', q('[data-slot="metric-query-step"]')],
    ['format', q('[data-slot="metric-query-format"]')],
  ];
  return {
    tokens: { canvas: tok('--ui-canvas'), surface: tok('--ui-surface'), ink: tok('--ui-ink'), muted: tok('--ui-ink-muted') },
    sw: document.documentElement.scrollWidth,
    fields: Object.fromEntries(defs.map(([k, e]) => [k, field(e, k)]).filter(([, v]) => v)) as Record<string, ReturnType<typeof field>>,
    combobox: (() => { const e = q('input[aria-label="按标签分组"]'); return e
      ? { role: e.getAttribute('role'), expanded: e.getAttribute('aria-expanded'), controls: e.getAttribute('aria-controls') } : null; })(),
    listbox: (() => { const e = q('[data-slot="metric-query-dropdown"]'); return e
      ? { role: e.getAttribute('role'), options: e.querySelectorAll('[role="option"]').length } : null; })(),
    run: (() => { const e = [...root.querySelectorAll('button')].find(x => x.textContent?.trim() === 'Run Query'); return e
      ? { ring: (e.className || '').includes('focus-visible:ring-primary-500'), disabled: e.getAttribute('aria-disabled') } : null; })(),
  };
};

/** 深浅 × 390/1600：字段底色/文字/占位符全部走语义令牌且达 AA。 */
test('Metrics Query 表单语义色、占位符对比度与聚焦环', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-options"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(QUERY_FIELDS_STATE);
      const canvasKeys = ['metric', 'service', 'labels', 'legend', 'step', 'format'];
      const surfaceKeys = ['agg', 'fill'];
      for (const k of [...canvasKeys, ...surfaceKeys]) {
        const f = s.fields[k];
        expect(f, `${dark}/${width} ${k} 存在`).toBeTruthy();
        expect(f!.bg).toBe(canvasKeys.includes(k) ? s.tokens.canvas : s.tokens.surface);
        expect(f!.fg).toBe(s.tokens.ink);
        expect(f!.inkToken).toBe(true);
        expect(f!.ratio).toBeGreaterThanOrEqual(4.5);
      }
      for (const k of ['metric', 'service', 'labels', 'group']) {
        const f = s.fields[k];
        expect(f!.placeholderToken).toBe(true);
        expect(f!.phRatio).toBeGreaterThanOrEqual(4.5);
      }
      expect(s.fields['group']!.bg).toBe('rgba(0, 0, 0, 0)');
      expect(s.fields['group']!.fg).toBe(s.tokens.ink);
      await page.locator('input[aria-label="服务过滤"]').focus();
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['service']!.fv).toBe(true);
      expect(s.fields['service']!.shadow).toContain('rgba(59, 130, 246, 0.4)');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** Code/Table/失败态切换后，字段语义色与占位符不回退到浏览器默认。 */
test('Metrics Query Code 与 Table 模式字段语义色不回退', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-format"]')).toBeVisible({ timeout: 15_000 });
      await page.locator('[data-slot="metric-query-format"]').selectOption('table');
      await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveCount(0);
      let s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['legend']).toBeUndefined();
      expect(s.fields['step']!.fg).toBe(s.tokens.ink);
      expect(s.fields['format']!.fg).toBe(s.tokens.ink);
      expect(s.fields['format']!.bg).toBe(s.tokens.canvas);
      expect(s.fields['step']!.ratio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metric-query-mode"] [data-mode="code"]').click();
      await expect(page.locator('[data-slot="metric-query-expr"]')).toBeVisible();
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['expr']!.bg).toBe(s.tokens.canvas);
      expect(s.fields['expr']!.fg).toBe(s.tokens.ink);
      expect(s.fields['expr']!.placeholderToken).toBe(true);
      expect(s.fields['expr']!.phRatio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metric-query-expr"]').focus();
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['expr']!.fv).toBe(true);
      expect(s.fields['expr']!.shadow).toContain('rgba(59, 130, 246, 0.4)');
      await page.locator('[data-slot="metric-query-expr"]').fill('sum by (job) (metric-a)');
      await page.locator('[data-slot="metric-query-code-run"]').click();
      await expect(page.locator('[data-slot="metric-query-code-error"]')).toBeVisible();
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['expr']!.fg).toBe(s.tokens.ink);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 组合框展开、已选标签与忙碌态下，字段底色不漂移且 APG 语义不变。 */
test('Metrics Query 组合框展开、标签与忙碌态字段底色稳定', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQuery(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('input[aria-label="按标签分组"]')).toBeVisible({ timeout: 15_000 });
      const gi = page.locator('input[aria-label="按标签分组"]');
      await gi.click();
      let s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.combobox?.role).toBe('combobox');
      expect(s.combobox?.expanded).toBe('true');
      expect(s.listbox?.role).toBe('listbox');
      expect(s.listbox!.options).toBeGreaterThan(0);
      expect(s.fields['group']!.phRatio).toBeGreaterThanOrEqual(4.5);
      expect(s.fields['metric']!.bg).toBe(s.tokens.canvas);
      await gi.press('ArrowDown');
      await gi.press('Enter');
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['group']!.fg).toBe(s.tokens.ink);
      expect(s.fields['metric']!.placeholder).toBe(s.tokens.muted);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page, { delayQuery: true });
      await page.reload();
      await expect(page.locator('button:has-text("Run Query")')).toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      s = await page.evaluate(QUERY_FIELDS_STATE);
      expect(s.fields['metric']!.bg).toBe(s.tokens.canvas);
      expect(s.fields['service']!.fg).toBe(s.tokens.ink);
      expect(s.run?.ring).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQuery(page);
    }
  }
});

/** Dashboard 工具栏/网格状态：分组、键盘环、播报与面板计数。 */
const DASHBOARD_STATE = () => {
  const root = document.querySelector('[data-slot="metric-dashboard"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const q = (s: string) => root.querySelector(s), qa = (s: string) => [...root.querySelectorAll(s)];
  const cls = (e: Element | null) => (e?.className || '').toString();
  const btn = (s: string) => { const e = q(s); if (!e) return null;
    return { t: e.textContent?.trim(), cls: cls(e), role: e.getAttribute('role'),
      ring: cls(e).includes('focus-visible:ring-primary-500'), offset: cls(e).includes('focus-visible:ring-offset-2'),
      live: e.getAttribute('aria-live'), pressed: e.getAttribute('aria-pressed'),
      iconHidden: e.querySelector('i')?.getAttribute('aria-hidden'),
      fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow, ratio: ratio(e) }; };
  const layout = q('[data-slot="metric-layout"]');
  const grid = q('[data-slot="metric-panel-grid"]');
  const empty = q('[data-slot="metric-dashboard-empty"]');
  const count = qa('span').find(e => /^\d+ panels$/.test(e.textContent?.trim() || '')) ?? null;
  const save = q('[data-slot="metric-save-view"]');
  return { sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(/(?:bg|text|border|ring)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+/g) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    add: btn('[data-slot="metric-add-panel"]'), refresh: btn('[data-slot="metric-refresh-panels"]'),
    reset: btn('[data-slot="metric-reset-panels"]'),
    col1: (() => { const e = layout?.querySelector('[data-columns="1"]'); return e ? { t: e.textContent?.trim(),
      pressed: e.getAttribute('aria-pressed'), ring: cls(e).includes('focus-visible:ring-primary-500'),
      fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow, ratio: ratio(e) } : null; })(),
    col2: (() => { const e = layout?.querySelector('[data-columns="2"]'); return e ? { t: e.textContent?.trim(),
      pressed: e.getAttribute('aria-pressed'), ring: cls(e).includes('focus-visible:ring-primary-500'),
      fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow, ratio: ratio(e) } : null; })(),
    layout: layout ? { role: layout.getAttribute('role'), label: layout.getAttribute('aria-label') } : null,
    count: count ? { t: count.textContent?.trim(), role: count.getAttribute('role'),
      live: count.getAttribute('aria-live'), atomic: count.getAttribute('aria-atomic'), ratio: ratio(count) } : null,
    save: save ? { role: save.getAttribute('role'), t: save.textContent?.trim(),
      iconHidden: save.querySelector('i')?.getAttribute('aria-hidden'), ratio: ratio(save) } : null,
    grid: grid ? { role: grid.getAttribute('role'), label: grid.getAttribute('aria-label'),
      cols: grid.getAttribute('data-columns'), busy: grid.getAttribute('aria-busy'),
      panelCount: grid.querySelectorAll('[data-slot="metric-panel"]').length } : null,
    empty: empty ? { role: empty.getAttribute('role'), t: empty.textContent?.trim().slice(0, 50), ratio: ratio(empty) } : null,
    alerts: qa('[role="alert"]').map(e => e.textContent?.trim().slice(0, 40)) };
};

/** Dashboard 面板查询受控接口；可失败或延迟。 */
async function mockMetricsDashboard(page: Page, opts: { failQuery?: boolean; delayQuery?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","process_cpu_seconds_total","otelcol_process_memory_rss"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
}

/** 工具栏分组、装饰图标、键盘环与计数/保存播报。 */
test('Metrics Dashboard 工具栏分组、焦点环与播报语义', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsDashboard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(DASHBOARD_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.layout?.role).toBe('group');
      expect(s.layout?.label).toBe('面板列数');
      expect([s.add, s.refresh, s.reset, s.col1, s.col2].every(x => x?.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect([s.add, s.refresh, s.reset].every(x => x?.iconHidden === 'true')).toBe(true);
      expect(s.add?.offset).toBe(true);
      expect(s.count?.role).toBe('status');
      expect(s.count?.live).toBe('polite');
      expect(s.count?.atomic).toBe('true');
      expect(s.count?.t).toBe('3 panels');
      expect(s.save?.role).toBe('status');
      expect(s.save?.iconHidden).toBe('true');
      expect(s.reset?.live).toBe('polite');
      expect(s.grid?.role).toBe('group');
      expect(s.grid?.label).toBe('指标面板网格');
      expect(s.grid?.panelCount).toBe(3);
      await page.locator('[data-slot="metric-layout"] [data-columns="2"]').focus();
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.col2?.fv).toBe(true);
      expect(s.col2?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 单列切换、重置确认语义色、新增面板计数播报。 */
test('Metrics Dashboard 单列、重置确认与新增面板播报', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsDashboard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect(page.locator('[data-slot="metric-layout"]')).toBeVisible({ timeout: 15_000 });
      await page.locator('[data-slot="metric-layout"] [data-columns="1"]').click();
      let s = await page.evaluate(DASHBOARD_STATE);
      expect(s.grid?.cols).toBe('1');
      expect(s.col1?.pressed).toBe('true');
      expect(s.col2?.pressed).toBe('false');
      await page.locator('[data-slot="metric-reset-panels"]').click();
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.reset?.t).toBe('确认重置？');
      expect(s.reset?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.reset?.iconHidden).toBe('true');
      await page.locator('[data-slot="metric-reset-panels"]').click();
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.reset?.t).toBe('Reset');
      expect(s.grid?.panelCount).toBe(3);
      await page.locator('[data-slot="metric-add-panel"]').click();
      await expect.poll(async () => (await page.evaluate(DASHBOARD_STATE)).count?.t, { timeout: 5_000 }).toBe('4 panels');
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.grid?.panelCount).toBe(4);
      expect(s.save?.role).toBe('status');
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** 空结果、忙碌与失败态下播报语义和工具栏不退化。 */
test('Metrics Dashboard 空结果、忙碌与失败态播报回归', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsDashboard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect(page.locator('[data-slot="metric-dashboard"]')).toBeVisible({ timeout: 15_000 });
      await page.evaluate(() => localStorage.setItem('otel_admin_metric_panels', '[]'));
      await page.reload();
      await expect(page.locator('[data-slot="metric-dashboard-empty"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(DASHBOARD_STATE);
      expect(s.empty?.role).toBe('status');
      expect(s.empty?.t).toContain('Add panel');
      expect(s.empty?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.grid).toBeNull();
      expect(s.add?.ring).toBe(true);
      await page.evaluate(() => localStorage.removeItem('otel_admin_metric_panels'));
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsDashboard(page, { delayQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metric-panel-grid"]')).toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.grid?.busy).toBe('true');
      expect(s.grid?.role).toBe('group');
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsDashboard(page, { failQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metric-panel-error"]').first()).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(DASHBOARD_STATE);
      expect(s.alerts.length).toBeGreaterThan(0);
      expect(s.layout?.role).toBe('group');
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsDashboard(page);
      await page.evaluate(() => localStorage.removeItem('otel_admin_metric_panels'));
    }
  }
});

/** Query 结果区状态：计数播报、可视化分组、忙碌 spinner、空/失败态语义。 */
const RESULT_AREA_STATE = () => {
  const root = document.querySelector('[data-slot="panel-card"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const q = (s: string) => document.querySelector(s), qa = (s: string) => [...document.querySelectorAll(s)];
  const cls = (e: Element | null) => (e?.className || '').toString();
  const btn = (e: Element | null) => e ? { t: e.textContent?.trim(), cls: cls(e),
    ring: cls(e).includes('focus-visible:ring-primary-500'), ratio: ratio(e),
    fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow } : null;
  const toolbar = q('[data-slot="metric-result-toolbar"] span');
  const viz = q('[data-slot="metric-viz-switch"]');
  const box = viz?.querySelector('[data-viz]')?.parentElement;
  const spinner = viz?.querySelector('i.fa-spin');
  const hint = q('[data-slot="metric-empty-hint"]');
  const error = q('[data-slot="metric-query-error"]');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return { sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    toolbar: toolbar ? { t: toolbar.textContent?.trim(), role: toolbar.getAttribute('role'),
      live: toolbar.getAttribute('aria-live'), atomic: toolbar.getAttribute('aria-atomic'), ratio: ratio(toolbar) } : null,
    viz: viz ? { role: viz.getAttribute('role'), label: viz.getAttribute('aria-label'),
      series: [...viz.querySelectorAll('span')].find(e => /series$/.test(e.textContent?.trim() || ''))?.textContent?.trim() || null,
      seriesRatio: ratio([...viz.querySelectorAll('span')].find(e => /series$/.test(e.textContent?.trim() || ''))) } : null,
    box: box ? { role: box.getAttribute('role'), label: box.getAttribute('aria-label') } : null,
    buttons: [...(viz?.querySelectorAll('[data-viz]') || [])].map(e => ({ viz: e.getAttribute('data-viz'),
      pressed: e.getAttribute('aria-pressed'), ...btn(e) })),
    spinner: spinner ? { hidden: spinner.getAttribute('aria-hidden'), ratio: ratio(spinner),
      wrapRole: spinner.parentElement?.getAttribute('role'),
      wrapRatio: ratio(spinner.parentElement),
      sr: spinner.parentElement?.querySelector('.sr-only')?.textContent?.trim() || null } : null,
    hint: hint ? { role: hint.getAttribute('role'), ratio: ratio(hint), clear: btn(hint.querySelector('button')) } : null,
    error: error ? { role: error.getAttribute('role'), retry: btn(q('[data-slot="metric-query-retry"]')),
      iconHidden: error.querySelector('i')?.getAttribute('aria-hidden') || null } : null,
    panel: { busy: root.getAttribute('aria-busy'), canvas: !!root.querySelector('canvas'), table: !!root.querySelector('table') },
    statuses: qa('[role="status"]').map(e => e.textContent?.trim().slice(0, 40)) };
};

/** Query 结果区受控接口；可失败、空结果，或仅延迟第二次取数。 */
async function mockMetricsResultArea(page: Page,
  opts: { failQuery?: boolean; emptyQuery?: boolean; delayRefresh?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  let req = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    req += 1;
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    if (opts.delayRefresh && req === 2) await new Promise(r => setTimeout(r, 2600));
    if (opts.emptyQuery) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
}

/** 结果计数播报、可视化分组与 6 个类型按钮的键盘环。 */
test('Metrics Query 结果计数播报、可视化分组与键盘环', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsResultArea(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz]').first()).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.toolbar?.role).toBe('status');
      expect(s.toolbar?.live).toBe('polite');
      expect(s.toolbar?.atomic).toBe('true');
      expect(s.toolbar?.t).toBe('Found 1 series');
      expect(s.toolbar?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.viz?.role).toBe('group');
      expect(s.viz?.label).toBe('结果展示');
      expect(s.box?.role).toBe('group');
      expect(s.box?.label).toBe('图表类型');
      expect(s.buttons.length).toBe(6);
      expect(s.buttons.every(x => x.ring && (x.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.buttons.filter(x => x.pressed === 'true').length).toBe(1);
      expect(s.viz?.series).toBe('1 series');
      expect(s.viz?.seriesRatio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metric-viz-switch"] [data-viz="area"]').focus();
      s = await page.evaluate(RESULT_AREA_STATE);
      const focused = s.buttons.find(x => x.viz === 'area');
      expect(focused?.fv).toBe(true);
      expect(focused?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 忙碌 spinner 语义、Table/Legend 模式下分组与无效按钮收敛。 */
test('Metrics Query 忙碌播报与 Table 模式结果区收敛', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsResultArea(page, { delayRefresh: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsResultArea(page, { delayRefresh: true });
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 1 series', { timeout: 15_000 });
      await page.getByRole('button', { name: 'Run Query' }).click();
      await expect(page.locator('[data-slot="panel-card"]')).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 });
      let s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.toolbar?.t).toBe('正在更新…');
      expect(s.toolbar?.role).toBe('status');
      expect(s.spinner?.hidden).toBe('true');
      expect(s.spinner?.wrapRole).toBe('status');
      expect(s.spinner?.sr).toBe('更新中');
      expect(s.spinner?.wrapRatio).toBeGreaterThanOrEqual(4.5);
      expect(s.spinner?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.statuses).toContain('更新中');
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      await expect(page.locator('[data-slot="panel-card"]')).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      await page.locator('[data-slot="metric-query-format"]').selectOption('table');
      s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.buttons.length).toBe(0);
      expect(s.viz?.role).toBe('group');
      expect(s.viz?.series).toBe('1 series');
      expect(s.panel.table).toBe(true);
      expect(s.panel.canvas).toBe(false);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.locator('[data-slot="metric-query-format"]').selectOption('timeseries');
      await page.locator('[data-slot="metric-query-legend"]').selectOption('hidden');
      s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.buttons.length).toBe(6);
      expect(s.box?.label).toBe('图表类型');
      await expect.poll(async () => (await page.evaluate(RESULT_AREA_STATE)).panel.canvas, { timeout: 10_000 }).toBe(true);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 空筛选提示与失败态重试：语义色、播报和键盘环。 */
test('Metrics Query 空筛选提示与失败态重试的语义色和键盘环', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsResultArea(page, { emptyQuery: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&filters=job=svc-a');
      await expect(page.locator('[data-slot="metric-empty-hint"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(RESULT_AREA_STATE);
      await expect.poll(async () => { s = await page.evaluate(RESULT_AREA_STATE);
        return s.hint?.ratio ?? -1; }, { timeout: 10_000 }).toBeGreaterThanOrEqual(4.5);
      expect(s.hint?.role).toBe('status');
      expect(s.hint?.clear?.ring).toBe(true);
      expect(s.hint?.clear?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.hint?.clear?.cls).toContain('dark:text-primary-');
      await page.locator('[data-slot="metric-empty-hint"] button').focus();
      s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.hint?.clear?.fv).toBe(true);
      expect(s.hint?.clear?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.locator('[data-slot="metric-empty-hint"] button').click();
      await expect(page).not.toHaveURL(/filters=/);
      await expect(page.locator('[data-slot="metric-empty-hint"]')).toHaveCount(0);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsResultArea(page, { failQuery: true });
      await page.reload();
      await expect(page.locator('[data-slot="metric-query-error"]')).toContainText('查询失败', { timeout: 15_000 });
      await expect.poll(async () => { s = await page.evaluate(RESULT_AREA_STATE);
        return s.error?.retry?.ratio ?? -1; }, { timeout: 10_000 }).toBeGreaterThanOrEqual(4.5);
      expect(s.error?.role).toBe('alert');
      expect(s.error?.iconHidden).toBe('true');
      expect(s.error?.retry?.ring).toBe(true);
      expect(s.error?.retry?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-slot="metric-query-retry"]').focus();
      s = await page.evaluate(RESULT_AREA_STATE);
      expect(s.error?.retry?.fv).toBe(true);
      expect(s.error?.retry?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsResultArea(page, { emptyQuery: true });
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** Format=Table 状态：滚动区语义、表头作用域、语义色与播报。 */
const TABLE_STATE = () => {
  const root = document.querySelector('[data-slot="metric-query-table"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const cls = (e: Element | null) => (e?.className || '').toString();
  const table = root.querySelector('table'), thead = table?.querySelector('thead');
  const ths = [...(table?.querySelectorAll('th') || [])];
  const rows = [...(table?.querySelectorAll('tbody tr') || [])];
  const icon = root.querySelector('i');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  const box = (e: Element | null) => { const r = e?.getBoundingClientRect();
    return r ? { l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height) } : null; };
  return { sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    root: { role: root.getAttribute('role'), label: root.getAttribute('aria-label'),
      live: root.getAttribute('aria-live'), busy: root.getAttribute('aria-busy'),
      overflow: getComputedStyle(root).overflow, scrollH: root.scrollHeight, clientH: root.clientHeight,
      rect: box(root) },
    table: table ? { caption: table.querySelector('caption')?.textContent?.trim() || null, rect: box(table) } : null,
    thead: thead ? { position: getComputedStyle(thead).position, bg: getComputedStyle(thead).backgroundColor,
      rect: box(thead) } : null,
    ths: ths.map(e => ({ t: e.textContent?.trim(), scope: e.getAttribute('scope'), ratio: ratio(e) })),
    rows: rows.map(r => ({ cells: [...r.querySelectorAll('td')].map(e => ({ t: e.textContent?.trim(),
      title: e.getAttribute('title'), cls: cls(e), ratio: ratio(e) })) })),
    icon: icon ? { cls: cls(icon), hidden: icon.getAttribute('aria-hidden'), ratio: ratio(icon),
      boxCls: cls(icon.parentElement) } : null,
    status: { role: root.closest('[role="status"]')?.getAttribute('role') || null,
      t: root.closest('[role="status"]')?.textContent?.trim().slice(0, 40) || null },
    statuses: document.querySelectorAll('[role="status"]').length };
};

/** Format=Table 受控接口；可指定序列数、空结果，或仅延迟第二次取数。 */
async function mockMetricsTable(page: Page,
  opts: { count?: number; empty?: boolean; delayRefresh?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["svc-a"]}' }));
  let req = 0;
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    req += 1;
    if (opts.delayRefresh && req === 2) await new Promise(r => setTimeout(r, 2600));
    if (opts.empty) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    const u = new URL(route.request().url()), now = Date.now(), n = opts.count ?? 1;
    const metric = u.searchParams.get('metric') || 'go_goroutines';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data:
      Array.from({ length: n }, (_, i) => ({ metric: metric + (i ? '-' + i : ''),
        labels: { __name__: metric }, values: [{ timeUnixMilli: String(now - 60000), value: 5 + i },
          { timeUnixMilli: String(now), value: 9 + i }] })) }) });
  });
}

/** 滚动区可访问名、表头作用域与达 AA 的表头/单元格。 */
test('Metrics Query Table 滚动区语义、表头作用域与 AA', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsTable(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&format=table');
      await expect.poll(async () => (await page.evaluate(TABLE_STATE)).table?.caption,
        { timeout: 15_000 }).toBe('指标序列统计：min/max/avg/last');
      const s = await page.evaluate(TABLE_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.root?.role).toBe('region');
      expect(s.root?.label).toBe('指标序列统计表');
      expect(s.root?.overflow).toBe('auto');
      expect(s.thead?.position).toBe('sticky');
      expect(s.thead?.bg).not.toMatch(/transparent|rgba\([^)]*,\s*0\)/);
      expect(s.ths.map(t => t.t)).toEqual(['Series', 'min', 'max', 'avg', 'last']);
      expect(s.ths.every(t => t.scope === 'col' && (t.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.rows.length).toBe(1);
      expect(s.rows[0]?.cells.length).toBe(5);
      expect(s.rows[0]?.cells.every(c => (c.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.rows[0]?.cells[0]?.title).toBe('go_goroutines');
      expect(s.root?.rect?.h).toBe(360);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 多序列滚动、固定表头与格式来回切换不退化。 */
test('Metrics Query Table 多序列滚动与格式切换收敛', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsTable(page, { count: 14 });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&format=table');
      await expect(page.locator('[data-slot="metric-query-table"] tbody tr')).toHaveCount(14, { timeout: 15_000 });
      let s = await page.evaluate(TABLE_STATE);
      expect(s.root?.scrollH).toBeGreaterThan(s.root?.clientH ?? 0);
      expect(s.thead?.rect?.h).toBe(33);
      expect(s.ths.every(t => t.scope === 'col')).toBe(true);
      expect(s.rows.every(r => r.cells.length === 5 && r.cells.every(c => (c.ratio ?? 0) >= 4.5))).toBe(true);
      expect(s.rows[0]?.cells.slice(1).every(c => c.cls.includes('tabular-nums'))).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.locator('[data-slot="metric-query-format"]').selectOption('timeseries');
      await expect(page.locator('[data-slot="panel-card"] canvas')).toHaveCount(1, { timeout: 10_000 });
      await page.locator('[data-slot="metric-query-format"]').selectOption('table');
      s = await page.evaluate(TABLE_STATE);
      expect(s.root?.role).toBe('region');
      expect(s.table?.caption).toBe('指标序列统计：min/max/avg/last');
      expect(s.rows.length).toBe(14);
      expect(s.hard).toEqual([]);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 忙碌/空结果播报、装饰图标语义色与 AA。 */
test('Metrics Query Table 忙碌与空结果播报、语义色收敛', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsTable(page, { delayRefresh: true });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsTable(page, { delayRefresh: true });
      await page.goto('/ui/metrics?tab=query&format=table');
      await expect(page.locator('[data-slot="metric-query-table"] tbody tr')).toHaveCount(1, { timeout: 15_000 });
      await page.getByRole('button', { name: 'Run Query' }).click();
      await expect(page.locator('[data-slot="metric-query-table"]')).toHaveAttribute('role', 'status', { timeout: 10_000 });
      let s = await page.evaluate(TABLE_STATE);
      expect(s.root?.live).toBe('polite');
      expect(s.status?.t).toContain('Loading...');
      expect(s.icon?.hidden).toBe('true');
      expect(s.icon?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.icon?.cls).toContain('text-primary-700');
      expect(s.icon?.cls).toContain('dark:text-primary-200');
      expect(s.icon?.boxCls).toContain('bg-primary-50');
      expect(s.icon?.boxCls).toContain('dark:bg-primary-900/40');
      expect(s.hard).toEqual([]);
      expect(s.rows.length).toBe(0);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsTable(page, { empty: true });
      await page.reload();
      await expect(page.locator('[data-slot="metric-query-table"]')).toContainText('No data', { timeout: 15_000 });
      s = await page.evaluate(TABLE_STATE);
      expect(s.root?.role).toBe('status');
      expect(s.status?.t).toBe('No data');
      expect(s.icon?.hidden).toBe('true');
      expect(s.icon?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 面板卡片状态：身份、键盘、视图语义与播报。 */
const PANEL_CARD_STATE = () => {
  const root = document.querySelector('[data-slot="metric-panel"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const q = (s: string) => document.querySelector(s);
  const cls = (e: Element | null) => (e?.className || '').toString();
  const btn = (s: string) => { const e = root.querySelector(s); return e ? { id: e.id, cls: cls(e),
    label: e.getAttribute('aria-label'), ring: cls(e).includes('focus-visible:ring-primary-500'),
    expanded: e.getAttribute('aria-expanded'), controls: e.getAttribute('aria-controls'),
    fv: e.matches(':focus-visible'), shadow: getComputedStyle(e).boxShadow, ratio: ratio(e),
    iconHidden: e.querySelector('i')?.getAttribute('aria-hidden') || null } : null; };
  const title = root.querySelector('h4'), editor = q('[data-slot="metric-panel-editor"]');
  const stat = q('[data-slot="metric-stat-view"]'), tableWrap = q('[data-slot="metric-table-view"]');
  const table = tableWrap?.querySelector('table');
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return { sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    labelled: root.getAttribute('aria-labelledby'), titleId: title?.id || null,
    title: title?.textContent?.trim(), titleRatio: ratio(title),
    edit: btn('[data-slot="metric-panel-edit"]'), remove: btn('[data-slot="metric-panel-remove"]'),
    retry: btn('[data-slot="metric-panel-retry"]'), apply: btn('[data-slot="metric-panel-metric-apply"]'),
    editor: editor ? { id: editor.id, role: editor.getAttribute('role'),
      labelled: editor.getAttribute('aria-labelledby'),
      pending: q('[data-slot="metric-panel-metric-pending"]')?.textContent?.trim() || null } : null,
    stat: stat ? { role: stat.getAttribute('role'), label: stat.getAttribute('aria-label') } : null,
    table: tableWrap ? { role: tableWrap.getAttribute('role'), label: tableWrap.getAttribute('aria-label'),
      overflow: getComputedStyle(tableWrap).overflowX,
      caption: table?.querySelector('caption')?.textContent?.trim() || null,
      ths: [...(table?.querySelectorAll('th') || [])].map(e => ({ scope: e.getAttribute('scope'), ratio: ratio(e) })),
      cells: [...(table?.querySelectorAll('td') || [])].map(e => ratio(e)) } : null,
    status: (() => { const e = root.querySelector('[role="status"]');
      return e ? { t: e.textContent?.trim().slice(0, 30), ratio: ratio(e) } : null; })(),
    alert: (() => { const e = root.querySelector('[role="alert"]');
      return e ? { t: e.textContent?.trim().slice(0, 30),
        iconHidden: e.querySelector('i')?.getAttribute('aria-hidden') || null,
        iconRatio: ratio(e.querySelector('i')) } : null; })() };
};

/** 单面板受控接口；可失败或延迟。 */
async function mockMetricsPanelCard(page: Page, opts: { failQuery?: boolean; delayQuery?: boolean } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url()), now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: u.searchParams.get('metric'), labels: { __name__: u.searchParams.get('metric') },
        values: [{ timeUnixMilli: String(now - 60000), value: 5 }, { timeUnixMilli: String(now), value: 9 }] }] }) });
  });
}

/** 把面板配置写进 localStorage 并重载。 */
async function setMetricPanels(page: Page, view?: 'timeseries' | 'stat' | 'table', metric = 'go_goroutines') {
  await page.evaluate(({ view, metric }) => {
    const p = { id: 'panel-a', title: 'Goroutines', metric, labels: '', aggregation: 'avg',
      chartType: 'line', unit: 'none', threshold: '', ...(view ? { view } : {}) };
    localStorage.setItem('otel_admin_metric_panels', JSON.stringify([p]));
    localStorage.setItem('otel_admin_metric_panel_columns', '1');
  }, { view, metric });
  await page.reload();
}

/** 面板身份、编辑区关联与实算键盘环。 */
test('Metrics 面板身份、编辑区关联与键盘环', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsPanelCard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await setMetricPanels(page);
      await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(1, { timeout: 15_000 });
      let s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.labelled).toBeTruthy();
      expect(s.labelled).toBe(s.titleId);
      expect(s.title).toBe('Goroutines');
      expect(s.titleRatio).toBeGreaterThanOrEqual(4.5);
      expect(s.edit?.ring).toBe(true);
      expect(s.remove?.ring).toBe(true);
      expect(s.edit?.iconHidden).toBe('true');
      expect(s.remove?.iconHidden).toBe('true');
      expect(s.edit?.label).toBe('编辑面板');
      expect(s.remove?.label).toBe('删除面板');
      await page.locator('[data-slot="metric-panel-remove"]').focus();
      s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.remove?.fv).toBe(true);
      expect(s.remove?.shadow).toContain('rgb(59, 130, 246)');
      await page.locator('[data-slot="metric-panel-edit"]').click();
      s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.editor?.role).toBe('region');
      expect(s.editor?.labelled).toBe(s.edit?.id);
      expect(s.editor?.id).toBe(s.edit?.controls);
      expect(s.edit?.expanded).toBe('true');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** Stat/Table 视图的分组、可访问名与表头语义。 */
test('Metrics 面板 Stat/Table 视图分组与可访问名', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsPanelCard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await setMetricPanels(page, 'stat');
      await expect(page.locator('[data-slot="metric-stat-view"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.stat?.role).toBe('group');
      expect(s.stat?.label).toBe('指标单值视图');
      expect(s.labelled).toBe(s.titleId);
      expect(s.hard).toEqual([]);
      await setMetricPanels(page, 'table');
      await expect(page.locator('[data-slot="metric-table-view"]')).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.table?.role).toBe('region');
      expect(s.table?.label).toBe('指标面板统计表');
      expect(s.table?.overflow).toBe('auto');
      expect(s.table?.caption).toBe('面板统计：min/max/avg/last');
      expect(s.table?.ths.length).toBe(5);
      expect(s.table?.ths.every(t => t.scope === 'col' && (t.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.table?.cells.every(r => (r ?? 0) >= 4.5)).toBe(true);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 忙碌/失败/待选指标态下身份语义与键盘/播报不退化。 */
test('Metrics 面板忙碌、失败与待选指标态语义回归', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsPanelCard(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await setMetricPanels(page, undefined, '');
      await expect(page.locator('[data-slot="metric-panel-needs-metric"]')).toBeVisible({ timeout: 15_000 });
      let s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.status?.t).toContain('在上方编辑器');
      expect(s.labelled).toBeTruthy();
      expect(s.labelled).toBe(s.titleId);
      expect(s.editor?.role).toBe('region');
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsPanelCard(page, { failQuery: true });
      await setMetricPanels(page);
      await expect(page.locator('[data-slot="metric-panel-error"]')).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.alert?.iconHidden).toBe('true');
      expect(s.alert?.iconRatio).toBeGreaterThanOrEqual(3);
      expect(s.retry?.ring).toBe(true);
      await page.locator('[data-slot="metric-panel-retry"]').focus();
      s = await page.evaluate(PANEL_CARD_STATE);
      expect(s.retry?.fv).toBe(true);
      expect(s.retry?.shadow).toContain('rgb(59, 130, 246)');
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsPanelCard(page, { delayQuery: true });
      await setMetricPanels(page);
      await expect.poll(async () => { s = await page.evaluate(PANEL_CARD_STATE);
        return !!s.status?.t?.includes('加载中') && (s.status?.ratio ?? 0) >= 4.5; },
        { timeout: 10_000 }).toBe(true);
      expect(s.status?.t).toContain('加载中');
      expect(s.status?.ratio).toBeGreaterThanOrEqual(4.5);
      expect(s.labelled).toBe(s.titleId);
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsPanelCard(page);
    }
  }
});

/** Breakdown 状态：导航、分组控件、聚合与维度值芯片。 */
const BREAKDOWN_STATE = () => {
  const root = document.querySelector('[data-slot="metric-breakdown"]');
  if (!root) return { none: true };
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  const ratio = (e: Element | null | undefined) => { if (!e) return null;
    const fg = parse(getComputedStyle(e).color); if (!fg) return null;
    const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a);
    return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const q = (s: string) => document.querySelector(s);
  const cls = (e: Element | null) => (e?.className || '').toString();
  const rect = (e: Element | null) => { const r = e?.getBoundingClientRect();
    return r ? { l: Math.round(r.left), r: Math.round(r.right) } : null; };
  const cards = [...document.querySelectorAll('[data-slot="metric-breakdown-card"]')];
  const by = q('[data-slot="metric-breakdown-by"]') as HTMLSelectElement | null;
  const hardRe = /(?:bg|text|border|ring|from|to)-(?:blue|gray|red|green|orange|indigo|purple|amber|yellow|emerald|sky|slate)-[\d/]+|\btext-ink-faint\b/g;
  return { sw: document.documentElement.scrollWidth,
    hard: [...new Set(root.outerHTML.match(hardRe) || [])],
    faint: root.querySelectorAll('[class*="text-ink-faint"]').length,
    metric: root.getAttribute('data-metric'), groupby: root.getAttribute('data-groupby'),
    op: root.getAttribute('data-op'), total: root.getAttribute('data-total'),
    opGroup: (() => { const e = q('[data-slot="metric-breakdown-op"]'); return e ? {
      role: e.getAttribute('role'), label: e.getAttribute('aria-label'),
      buttons: [...e.querySelectorAll('[data-slot="metric-breakdown-op-button"]')].map(b => ({
        op: b.getAttribute('data-op'), pressed: b.getAttribute('aria-pressed'),
        ring: cls(b).includes('focus-visible:ring-primary-500'), ratio: ratio(b) })) } : null; })(),
    dimCount: q('[data-slot="metric-breakdown-dim-count"]')?.textContent?.trim() || null,
    staleHint: q('[data-slot="metric-breakdown-stale-hint"]')?.textContent?.trim() || null,
    path: (() => { const e = q('[data-slot="metric-breakdown-path"]'); return e ? {
      depth: e.getAttribute('data-depth'),
      steps: [...e.querySelectorAll('[data-slot="metric-breakdown-path-step"]')].map(x => ({
        depth: x.getAttribute('data-depth'), op: x.getAttribute('data-op'),
        current: x.getAttribute('aria-current'), t: x.textContent?.trim(), ratio: ratio(x) })),
      removes: [...e.querySelectorAll('[data-slot="metric-breakdown-path-remove"]')].map(x => ({
        depth: x.getAttribute('data-depth'), label: x.getAttribute('aria-label'),
        ring: cls(x).includes('focus-visible:ring-primary-500'), ratio: ratio(x) })) } : null; })(),
    back: (() => { const e = q('[data-slot="metric-breakdown-back"]'); return e ? {
      ring: cls(e).includes('focus-visible:ring-primary-500'), iconHidden: e.querySelector('i')?.getAttribute('aria-hidden'),
      ratio: ratio(e) } : null; })(),
    crumb: q('[data-slot="metric-breakdown-crumb"]')?.textContent?.trim() || null,
    by: by ? { value: by.value, options: [...by.options].map(o => o.value), ring: cls(by).includes('focus-visible:ring-primary-500') } : null,
    layout: (() => { const e = q('[data-slot="metric-breakdown-layout"]'); return e ? {
      role: e.getAttribute('role'), label: e.getAttribute('aria-label'),
      buttons: [...e.querySelectorAll('button')].map(b => ({ v: b.getAttribute('data-layout'),
        pressed: b.getAttribute('aria-pressed'), ring: cls(b).includes('focus-visible:ring-primary-500'),
        ratio: ratio(b) })) } : null; })(),
    top: (() => { const e = q('[data-slot="metric-breakdown-top"]'); return e ? {
      title: e.querySelector('h3')?.textContent?.trim(), desc: e.querySelector('p')?.textContent?.trim(),
      canvas: e.querySelectorAll('canvas').length, avg: [...e.querySelectorAll('[role="status"]')].map(x => x.textContent?.trim()) } : null; })(),
    grid: (() => { const e = q('[data-slot="metric-breakdown-grid"]'); return e ? {
      role: e.getAttribute('role'), label: e.getAttribute('aria-label'), layout: e.getAttribute('data-layout'),
      rect: rect(e) } : null; })(),
    cards: cards.map(c => ({ label: c.getAttribute('data-label'), role: c.getAttribute('role'),
      labelled: c.getAttribute('aria-labelledby'), titleId: c.querySelector('h4')?.id || null,
      title: c.querySelector('h4')?.textContent?.trim(), canvas: c.querySelectorAll('canvas').length,
      rect: rect(c),
      select: (() => { const e = c.querySelector('[data-slot="metric-breakdown-select"]'); return e ? {
        pressed: e.getAttribute('aria-pressed'), label: e.getAttribute('aria-label'),
        ring: cls(e).includes('focus-visible:ring-primary-500'), ratio: ratio(e) } : null; })(),
      values: [...c.querySelectorAll('[data-slot="metric-breakdown-value"]')].map(e => ({ tag: e.tagName,
        t: e.textContent?.trim().slice(0, 40), value: e.getAttribute('data-value'),
        label: e.getAttribute('aria-label'), title: e.getAttribute('title'),
        ring: cls(e).includes('focus-visible:ring-primary-500'), ratio: ratio(e),
        dot: e.querySelector('[data-slot="metric-breakdown-dot"]')?.getAttribute('data-series-color') || null })) })),
    status: (() => { const e = q('[data-slot="metric-breakdown-loading"], [data-slot="metric-breakdown-empty"]');
      return e ? { slot: e.getAttribute('data-slot'), role: e.getAttribute('role'),
        t: e.textContent?.trim(), ratio: ratio(e) } : null; })(),
    alert: (() => { const e = q('[data-slot="metric-breakdown-error"]');
      return e ? { role: e.getAttribute('role'), t: e.textContent?.trim().slice(0, 50) } : null; })(),
    browser: !!q('[data-slot="metrics-browser"]'), dashboard: !!q('[data-slot="metric-dashboard"]') };
};

/** Breakdown 受控接口：9 条序列、3 个组件 × 3 个状态码，可失败/延迟/空。 */
async function mockMetricsBreakdown(page: Page,
  opts: { failQuery?: boolean; delayQuery?: boolean; emptyQuery?: boolean; onQuery?: (u: URL) => void } = {}) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["active_requests","go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["component","http_response_status_code"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["demo"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', async route => {
    if (opts.failQuery) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"vm down"}' });
    if (opts.delayQuery) await new Promise(r => setTimeout(r, 2600));
    const u = new URL(route.request().url());
    opts.onQuery?.(u);
    let labels = [];
    for (const component of ['httpasyncclient', 'elasticsearch-rest', 'tomcat'])
      for (const code of ['200', '201', '404']) labels.push({ component, http_response_status_code: code,
        operation: code === '404' ? 'GET' : 'POST', service_name: 'demo', time_bucket: code === '200' ? '0-1' : '1-5' });
    const scoped = u.searchParams.get('labels');
    const scopedNot = u.searchParams.get('labelNot');
    if (scoped) for (const part of scoped.split(',')) {
      const i = part.indexOf(':'); if (i < 0) continue;
      labels = labels.filter((l: Record<string, string>) => l[part.slice(0, i)] === part.slice(i + 1));
    }
    if (scopedNot) for (const part of scopedNot.split(',')) {
      const i = part.indexOf(':'); if (i < 0) continue;
      labels = labels.filter((l: Record<string, string>) => l[part.slice(0, i)] !== part.slice(i + 1));
    }
    // 真实数据里某些 label 只出现在部分序列上：筛掉一个 component 后
    // time_bucket 维度就整列消失，用来复现「分组键过期」的分享链接。
    if (scoped?.includes('component:tomcat')) labels = labels.map((l: Record<string, string>) => {
      const { time_bucket: _, ...rest } = l; return rest; });
    if (opts.emptyQuery || u.searchParams.get('metric') !== 'active_requests') labels = [];
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data:
      labels.map((l: object, i: number) => ({ metric: 'active_requests', labels: { __name__: 'active_requests', ...l },
        values: [{ timeUnixMilli: String(now - 60000), value: 1 + i }, { timeUnixMilli: String(now), value: 2 + i }] })) }) });
  });
}

/** Select 进入 Breakdown：1 条 avg + 每维度卡 + 取值作为一等展示。 */
test('Metrics Breakdown Select 下钻主流程与维度值展示', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser');
      await page.locator('[data-slot="metrics-browser-card"][data-metric="active_requests"] [data-slot="metrics-browser-select"]').click();
      await expect(page).toHaveURL(/breakdown=active_requests/);
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      let s = await page.evaluate(BREAKDOWN_STATE);
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.top?.canvas; },
        { timeout: 10_000 }).toBe(1);
      expect(s.hard).toEqual([]);
      expect(s.faint).toBe(0);
      expect(s.metric).toBe('active_requests');
      expect(s.browser).toBe(false);
      expect(s.dashboard).toBe(false);
      expect(s.crumb).toContain('active_requests › Breakdown');
      expect(s.back?.ring).toBe(true);
      expect(s.back?.iconHidden).toBe('true');
      expect(s.top?.canvas).toBe(1);
      expect(s.top?.desc).toContain('avg · 共 9 条原始序列');
      expect(s.top?.avg).toContain('avg');
      expect(s.grid?.role).toBe('group');
      expect(s.layout?.role).toBe('group');
      expect(s.layout?.buttons.every(b => b.ring && (b.ratio ?? 0) >= 4.5)).toBe(true);
      expect(s.by?.options).toEqual(['all', 'component', 'http_response_status_code', 'operation', 'service_name', 'time_bucket']);
      expect(s.cards.length).toBe(5);
      expect(s.cards.every(c => c.role === 'region' && c.labelled === c.titleId && c.canvas === 1)).toBe(true);
      expect(s.cards.every(c => c.values.length === Number((c.title?.match(/\((\d+)\)/) || [])[1]))).toBe(true);
      const codeCard = s.cards.find(c => c.label === 'http_response_status_code');
      expect(codeCard?.values.map(v => v.value)).toEqual(['200', '201', '404']);
      expect(codeCard?.values.every(v => v.ring && (v.ratio ?? 0) >= 4.5)).toBe(true);
      expect(codeCard?.values.map(v => v.dot)).toEqual(['#5470c6', '#91cc75', '#fac858']);
      expect(codeCard?.values[0]?.label).toBe('筛选 http_response_status_code=200');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** By label / Grid-Rows / 维度 Select 的下钻收敛与 URL 状态。 */
test('Metrics Breakdown By label 与布局收敛', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      let s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.cards.length).toBe(5);
      await page.locator('[data-slot="metric-breakdown-by"]').selectOption('http_response_status_code');
      await expect(page).toHaveURL(/byLabel=http_response_status_code/);
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.groupby).toBe('http_response_status_code');
      // Grafana 口径：第二次下钻展开「一个取值一张图」，不是把 3 个取值压进单张图。
      const valueGrid = page.locator('[data-slot="metric-breakdown-value-grid"]');
      await expect(valueGrid).toHaveAttribute('data-label', 'http_response_status_code');
      await expect(valueGrid).toHaveAttribute('data-count', '3');
      await expect(page.locator('[data-slot="metric-breakdown-value-panel"]')).toHaveCount(3);
      await expect(page.locator('[data-slot="metric-breakdown-value-panel"] [data-slot="chart-canvas"] canvas')).toHaveCount(3);
      await expect(page.locator('[data-slot="metric-breakdown-value-filter"]')).toHaveCount(3);
      await expect(page.locator('[data-slot="metric-breakdown-grouped-hint"]')).toContainText('3 个取值面板');
      await expect(page.locator('[data-slot="metric-breakdown-dim-count"]')).toHaveText('3 个取值面板');
      await expect(page.locator('[data-slot="metric-breakdown-card"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-top"] [data-slot="chart-canvas"] canvas')).toBeVisible();
      await page.locator('[data-slot="metric-breakdown-layout"] [data-layout="rows"]').click();
      await expect(page).toHaveURL(/bdLayout=rows/);
      await expect(valueGrid).toHaveAttribute('data-layout', 'rows');
      await expect(page.locator('[data-slot="metric-breakdown-layout"] [data-layout="rows"]')).toHaveAttribute('aria-pressed', 'true');
      // Add to filters 写入筛选、清掉 byLabel、回到全部维度卡，多级下钻继续可用。
      await page.locator('[data-slot="metric-breakdown-value-filter"][data-value="200"]').click();
      await expect(page).toHaveURL(/filters=http_response_status_code/);
      await expect(page).not.toHaveURL(/byLabel=/);
      await expect(page.locator('[data-slot="metric-breakdown-card"]')).toHaveCount(5);
      await expect(page.locator('[data-slot="metric-breakdown-value-panel"]')).toHaveCount(0);
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.total; },
        { timeout: 10_000 }).toBe('3');
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 取值下钻、返回与忙碌/失败/空态语义回归。 */
test('Metrics Breakdown 取值下钻、返回与状态播报', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBreakdown(page);
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      await page.locator('[data-slot="metric-breakdown-card"][data-label="http_response_status_code"] [data-slot="metric-breakdown-value"][data-value="200"]').click();
      await expect(page).toHaveURL(/filters=http_response_status_code/);
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('3');
      let s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.cards.find(c => c.label === 'http_response_status_code')?.values.map(v => v.value)).toEqual(['200']);
      await page.locator('[data-slot="metric-breakdown-back"]').click();
      await expect(page).not.toHaveURL(/breakdown=/);
      // URL 先于 React 卸载 breakdown 根节点，等 DOM 收敛再取状态。
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).none,
        { timeout: 10_000 }).toBe(true);
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.none).toBe(true);
      await expect(page.locator('[data-slot="metrics-browser"]')).toBeVisible();
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBreakdown(page, { failQuery: true });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect(page.locator('[data-slot="metric-breakdown-error"]')).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.alert?.role).toBe('alert');
      expect(s.hard).toEqual([]);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBreakdown(page, { delayQuery: true });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect(page.locator('[data-slot="metric-breakdown-loading"]')).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.status?.role).toBe('status');
      expect(s.status?.ratio).toBeGreaterThanOrEqual(4.5);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBreakdown(page, { emptyQuery: true });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect(page.locator('[data-slot="metric-breakdown-empty"]')).toBeVisible({ timeout: 15_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.status?.slot).toBe('metric-breakdown-empty');
      expect(s.sw).toBeLessThanOrEqual(width);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsBreakdown(page);
    }
  }
});
/** 多级下钻路径：每一级可点、可逐级回退、已应用取值可撤销。 */
test('Metrics Breakdown 多级下钻路径与逐级回退', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      let s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.hard).toEqual([]);
      await page.locator('[data-slot="metric-breakdown-card"][data-label="http_response_status_code"] [data-value="200"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '1', { timeout: 10_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      await expect(page.locator('[data-slot="metric-breakdown-value"][data-applied="true"][data-value="200"]')).toHaveCount(1, { timeout: 10_000 });
      const applied = page.locator('[data-slot="metric-breakdown-value"][data-applied="true"]').first();
      await expect(applied).toHaveAttribute('aria-pressed', 'true');
      expect(await applied.getAttribute('aria-label')).toContain('撤销第 1 级筛选');
      await page.locator('[data-slot="metric-breakdown-card"][data-label="operation"] [data-value="POST"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '2', { timeout: 10_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(page.url()).toContain('filters=http_response_status_code');
      expect(page.url()).toContain('operation');
      expect(s.hard).toEqual([]);
      // 逐级回退：点第 1 级台阶只保留第一条筛选
      await page.locator('[data-slot="metric-breakdown-path-step"][data-depth="1"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '1', { timeout: 10_000 });
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.total).toBe('3');
      // 已应用取值芯片可撤销该级
      await page.locator('[data-slot="metric-breakdown-value"][data-applied="true"]').first().click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '0', { timeout: 10_000 });
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.total; },
        { timeout: 10_000 }).toBe('9');
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** histogram bucket 指标在别的 app 下：空结果给出可执行的换应用出路。 */
async function mockMetricsBreakdownApps(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"collector-self","name":"collector-self"},{"id":"test102","name":"test102"},{"id":"test003","name":"test003"}],"total":3}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["http_server_request_body_size_bucket"]}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url()), now = Date.now();
    const metric = u.searchParams.get('metric') || '';
    const owner = metric === 'http_server_request_body_size_bucket' && u.searchParams.get('app_id') === 'collector-self';
    const labels = owner ? ['+Inf', '1', '2', '4'].map(le => ({ le, service_name: 'customcol' })) : [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data:
      labels.map((l, i) => ({ metric, labels: { __name__: metric, ...l },
        values: [{ timeUnixMilli: String(now - 60000), value: 1 + i }, { timeUnixMilli: String(now), value: 2 + i }] })) }) });
  });
}

test('Metrics Breakdown 跨应用空结果与切换出路', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdownApps(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=http_server_request_body_size_bucket&app_id=test003');
      await expect(page.locator('[data-slot="metric-breakdown-empty"]')).toContainText('该指标可能属于其它应用', { timeout: 15_000 });
      const sw = page.locator('[data-slot="metric-breakdown-app-switch"]').first();
      await expect(sw).toBeVisible({ timeout: 10_000 });
      expect(await sw.getAttribute('aria-label')).toContain('collector-self');
      expect(await sw.getAttribute('aria-label')).toContain('4 条序列');
      await sw.click();
      await expect(page).toHaveURL(/app_id=collector-self/);
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('4');
      const s = await page.evaluate(BREAKDOWN_STATE);
      // bucket 指标切到有数据的应用后是热力图口径：le 作 Y 轴，不再是一张普通维度卡
      const h = await page.evaluate(HEATMAP_STATE);
      expect(h.view).toBe('heatmap');
      expect(h.heat?.buckets).toBe('4');
      expect(h.leCard).toBe(false);
      expect(h.lineCanvases).toBe(0);
      expect(h.cards).toBe(0);
      expect(h.toggle).toBe(false);
      expect(h.board).toBe(true);
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 排除算子：点维度取值写 labelNot，路径上显式标出 != 且每级可直接撤销。 */
test('Metrics Breakdown 排除算子与下钻路径撤销', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const params: string[] = [];
  await mockMetricsBreakdown(page, { onQuery: u => params.push(u.searchParams.get('labelNot') || '') });
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests');
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      let s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.op).toBe('=');
      expect(s.opGroup?.role).toBe('group');
      expect(s.opGroup?.buttons.map(b => b.op)).toEqual(['=', '!=']);
      expect(s.opGroup?.buttons.map(b => b.pressed)).toEqual(['true', 'false']);
      expect(s.opGroup?.buttons.every(b => b.ring)).toBe(true);
      await page.locator('[data-slot="metric-breakdown-op-button"][data-op="!="]').click();
      await expect(page).toHaveURL(/bdOp=exclude/);
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.op; },
        { timeout: 5_000 }).toBe('!=');
      expect(s.opGroup?.buttons.map(b => b.pressed)).toEqual(['false', 'true']);
      const chip = page.locator('[data-slot="metric-breakdown-card"][data-label="http_response_status_code"] [data-value="200"]');
      expect(await chip.getAttribute('aria-label')).toBe('排除 http_response_status_code!=200');
      expect(await chip.getAttribute('title')).toBe('http_response_status_code!=200');
      await chip.click();
      await expect(page).toHaveURL(/filters=http_response_status_code%21%3D200/);
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('6');
      s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.cards.find(c => c.label === 'http_response_status_code')?.values.map(v => v.value)).toEqual(['201', '404']);
      expect(s.path?.depth).toBe('1');
      expect(s.path?.steps[1]?.op).toBe('!=');
      expect(s.path?.steps[1]?.t).toContain('http_response_status_code!=200');
      expect(s.path?.removes).toHaveLength(1);
      expect(s.path?.removes[0]?.label).toContain('撤销第 1 级及之后筛选');
      expect(s.path?.removes[0]?.ring).toBe(true);
      expect(params.some(v => v.includes('http_response_status_code:200'))).toBe(true);
      // 已排除的取值不再出现在卡片上，唯一出路是路径上的 ×
      await page.locator('[data-slot="metric-breakdown-path-remove"][data-depth="0"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '0', { timeout: 10_000 });
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('9');
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 同一取值的 = / != 互转：改算子而不是叠加互斥条件。 */
test('Metrics Breakdown 包含排除算子互转', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&filters=http_response_status_code=200&bdOp=exclude');
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('3');
      const chip = page.locator('[data-slot="metric-breakdown-card"][data-label="http_response_status_code"] [data-value="200"]');
      expect(await chip.getAttribute('aria-label')).toBe('改为排除 http_response_status_code!=200');
      expect(await chip.getAttribute('aria-pressed')).toBe('true');
      expect(await chip.getAttribute('data-other-op')).toBe('true');
      await chip.click();
      await expect(page).toHaveURL(/filters=http_response_status_code%21%3D200/);
      await expect(page).not.toHaveURL(/http_response_status_code%3D200/);
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('6');
      let s = await page.evaluate(BREAKDOWN_STATE);
      expect(s.path?.depth).toBe('1');
      expect(s.path?.steps[1]?.op).toBe('!=');
      expect(s.path?.removes).toHaveLength(1);
      expect(s.cards.find(c => c.label === 'http_response_status_code')?.values.map(v => v.value)).toEqual(['201', '404']);
      await expect(page.locator('[data-slot="metric-breakdown-empty"]')).toHaveCount(0);
      await page.locator('[data-slot="metric-breakdown-op-button"][data-op="="]').click();
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.op; },
        { timeout: 5_000 }).toBe('=');
      const back = page.locator('[data-slot="metric-breakdown-card"][data-label="http_response_status_code"] [data-value="201"]');
      expect(await back.getAttribute('aria-label')).toBe('筛选 http_response_status_code=201');
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** 分享链接里分组键因筛选消失：自愈到全部维度，不留 0 维度 / 空 Select。 */
test('Metrics Breakdown 过期分组键自愈', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=time_bucket&filters=component=tomcat');
      await expect(page).not.toHaveURL(/byLabel=/, { timeout: 10_000 });
      await expect.poll(async () => (await page.evaluate(BREAKDOWN_STATE)).total, { timeout: 10_000 }).toBe('3');
      let s = await page.evaluate(BREAKDOWN_STATE);
      await expect.poll(async () => { s = await page.evaluate(BREAKDOWN_STATE); return s.cards.length; },
        { timeout: 10_000 }).toBe(4);
      expect(s.groupby).toBe('all');
      expect(s.by?.value).toBe('all');
      expect(s.dimCount).toBe('4 个维度');
      expect(s.cards.map(c => c.label)).not.toContain('time_bucket');
      expect(s.path?.steps[1]?.t).toContain('component=tomcat');
      expect(s.hard).toEqual([]);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** _bucket 指标：Grafana 式 le × 时间热力图与可访问数值表。 */
const HEATMAP_STATE = () => {
  const q = (s: string) => document.querySelector(s);
  const root = q('[data-slot="metric-breakdown"]');
  const heat = q('[data-slot="bucket-heatmap"]');
  const table = q('[data-slot="bucket-heatmap-table"]');
  return {
    view: root?.getAttribute('data-view') || null,
    board: !!q('[data-slot="bucket-label-board"]'),
    boardHint: q('[data-slot="bucket-label-hint"]')?.textContent?.trim() || null,
    groups: [...document.querySelectorAll('[data-slot="bucket-label-group"]')].map(e => e.getAttribute('data-label')),
    chips: document.querySelectorAll('[data-slot="bucket-label-value"]').length,
    leChip: document.querySelectorAll('[data-slot="bucket-label-group"][data-label="le"]').length,
    byOptions: (() => { const e = q('[data-slot="metric-breakdown-by"]') as HTMLSelectElement | null;
      return e ? [...e.options].map(o => o.value) : []; })(),
    lineCanvases: [...document.querySelectorAll('canvas')].filter(e => !e.closest('[data-slot="bucket-heatmap"]')).length,
    cards: document.querySelectorAll('[data-slot="metric-breakdown-card"]').length,
    toggle: !!q('[data-slot="bucket-heatmap-line"]') || !!q('[data-slot="bucket-heatmap-view"]'),
    total: root?.getAttribute('data-total') || null,
    heat: heat ? {
      buckets: heat.getAttribute('data-buckets'), cells: heat.getAttribute('data-cells'),
      nonzero: heat.getAttribute('data-nonzero'), min: heat.getAttribute('data-min'), max: heat.getAttribute('data-max'),
      canvas: heat.querySelectorAll('canvas').length,
      imgLabel: q('[data-slot="bucket-heatmap-canvas"]')?.getAttribute('aria-label'),
      scaleLabel: q('[data-slot="bucket-heatmap-scale"]')?.getAttribute('aria-label'),
      summary: q('[data-slot="bucket-heatmap-summary"]')?.textContent?.trim(),
      details: q('[data-slot="bucket-heatmap-details"]')?.tagName,
      caption: table?.querySelector('caption')?.textContent?.trim(),
      thCol: [...(table?.querySelectorAll('thead th') || [])].map(e => e.getAttribute('scope')),
      thRow: [...(table?.querySelectorAll('tbody th') || [])].map(e => e.getAttribute('scope')),
      rows: [...(table?.querySelectorAll('tbody tr') || [])].map(e => e.querySelector('th')?.textContent?.trim()),
    } : null,
    leCard: !!q('[data-slot="metric-breakdown-card"][data-label="le"]'),
    leHint: q('[data-slot="bucket-heatmap-le-hint"]')?.textContent?.trim() || null,
    cards: document.querySelectorAll('[data-slot="metric-breakdown-card"]').length,
    dim: q('[data-slot="metric-breakdown-dim-count"]')?.textContent?.trim() || null,
    topCanvas: q('[data-slot="metric-breakdown-top"]')?.querySelectorAll('canvas').length || 0,
  };
};

/** 4 个 le 桶 × 2 个 service_name，累计计数含一次 reset，用来验证钳零口径。 */
async function mockMetricsBucket(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-bucket","name":"bucket-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["http_server_request_body_size_bucket"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["alpha"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    const metric = u.searchParams.get('metric') || '';
    const now = Date.now();
    const times = [now - 60000, now - 45000, now - 30000, now - 15000, now];
    const data = [];
    for (const le of ['5', '10', '50', '+Inf']) for (const svc of ['alpha', 'beta']) {
      const values = le === '+Inf'
        ? [0, 10, 20, 30, 40]
        : le === '50' ? [0, 0, 5, 5, 10] : [0, 0, 0, 0, 0];
      // 模拟一次计数器 reset，热力图里不能出现负速率
      if (le === '+Inf' && svc === 'beta') values[3] = 2;
      data.push({ metric, labels: { __name__: metric, le, service_name: svc },
        values: values.map((v, i) => ({ timeUnixMilli: String(times[i]), value: v })) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
}

test('Metrics _bucket 指标热力图与数值表', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBucket(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=http_server_request_body_size_bucket&app_id=app-bucket');
      await expect.poll(async () => (await page.evaluate(HEATMAP_STATE)).heat?.canvas, { timeout: 10_000 }).toBe(1);
      const s = await page.evaluate(HEATMAP_STATE);
      expect(s.view).toBe('heatmap');
      expect(s.total).toBe('8');
      expect(s.heat?.buckets).toBe('4');
      expect(s.heat?.cells).toBe('16');
      expect(Number(s.heat?.nonzero)).toBeGreaterThan(0);
      expect(Number(s.heat?.min)).toBeGreaterThan(0);
      expect(Number(s.heat?.max)).toBeGreaterThanOrEqual(Number(s.heat?.min));
      expect(s.heat?.imgLabel).toContain('直方图桶热力图');
      expect(s.heat?.scaleLabel).toContain('色阶');
      expect(s.heat?.summary).toContain('个 le 桶');
      expect(s.heat?.details).toBe('DETAILS');
      expect(s.heat?.caption).toContain('各 le 桶每秒速率');
      expect(s.heat?.thCol).toEqual(['col', 'col', 'col', 'col', 'col']);
      expect(s.heat?.thRow).toEqual(['row', 'row', 'row', 'row']);
      expect(s.heat?.rows).toEqual(['5', '10', '50', '+Inf']);
      // 直方图指标不再有累计计数折线：整页只有热力图一个 canvas
      expect(s.lineCanvases).toBe(0);
      expect(s.cards).toBe(0);
      expect(s.toggle).toBe(false);
      expect(s.board).toBe(true);
      expect(s.boardHint).toContain('热力图');
      expect(s.groups).toEqual(['service_name']);
      expect(s.chips).toBe(2);
      expect(s.leChip).toBe(0);
      expect(s.byOptions).toEqual(['all', 'service_name']);
      expect(s.leCard).toBe(false);
      expect(s.leHint).toContain('热力图 Y 轴');
      expect(s.dim).toBe('1 个维度');
      expect(s.topCanvas).toBe(1);
      const bd = await page.evaluate(BREAKDOWN_STATE);
      expect(bd.hard).toEqual([]);
      expect(bd.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      // 取值芯片继续收窄热力图，而不是切回折线
      await page.locator('[data-slot="bucket-label-value"][data-value="alpha"]').click();
      await expect(page).toHaveURL(/filters=service_name/);
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '1', { timeout: 10_000 });
      await expect.poll(async () => (await page.evaluate(HEATMAP_STATE)).heat?.canvas,
        { timeout: 10_000 }).toBe(1);
      const d = await page.evaluate(HEATMAP_STATE);
      expect(d.heat?.canvas).toBe(1);
      expect(d.lineCanvases).toBe(0);
      expect(d.cards).toBe(0);
      await page.locator('[data-slot="metric-breakdown-path-remove"][data-depth="0"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-path"]')).toHaveAttribute('data-depth', '0', { timeout: 10_000 });
      // 刷新/分享链接不带任何折线开关，仍是热力图口径
      await page.goto('/ui/metrics?tab=browser&breakdown=http_server_request_body_size_bucket&app_id=app-bucket');
      await expect.poll(async () => (await page.evaluate(HEATMAP_STATE)).heat?.canvas,
        { timeout: 10_000 }).toBe(1);
      expect((await page.evaluate(HEATMAP_STATE)).lineCanvases).toBe(0);
    }
  }
});

/** Metrics Browser 预览卡：_bucket 指标是热力图 + 色阶，普通指标仍是 avg 曲线。 */
const BROWSER_PREVIEW_STATE = () => {
  const cards = [...document.querySelectorAll('[data-slot="metrics-browser-card"]')];
  return { sw: document.documentElement.scrollWidth,
    cards: cards.map(c => {
      const heat = c.querySelector('[data-slot="metric-bucket-preview"]');
      return { metric: c.getAttribute('data-metric'),
        sparkline: c.querySelectorAll('[data-slot="metric-sparkline"]').length,
        heat: heat ? {
          buckets: heat.getAttribute('data-buckets'), cells: heat.getAttribute('data-cells'),
          nonzero: heat.getAttribute('data-nonzero'), min: heat.getAttribute('data-min'),
          max: heat.getAttribute('data-max'), canvas: heat.querySelectorAll('canvas').length,
          img: c.querySelector('[data-slot="metric-bucket-preview-canvas"]')?.getAttribute('aria-label'),
          scale: c.querySelector('[data-slot="metric-bucket-preview-scale"]')?.getAttribute('aria-label'),
        } : null,
        footer: c.querySelector('[data-slot="metrics-browser-bucket-footer"]')?.textContent?.trim() || null,
        avgDot: !!c.querySelector('[data-slot="metrics-browser-avg-dot"]'),
        status: c.querySelector('[data-slot="metrics-browser-preview"] [role="status"]')?.textContent?.trim() || null,
      };
    }) };
};

async function mockMetricsBrowserBucket(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-bucket","name":"bucket-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["active_requests","empty_bucket","go_goroutines","http_server_request_body_size_bucket"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["alpha"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url()), metric = u.searchParams.get('metric') || '';
    const now = Date.now(), times = [now - 60000, now - 45000, now - 30000, now - 15000, now];
    const data: object[] = [];
    if (metric === 'http_server_request_body_size_bucket') {
      for (const le of ['5', '10', '50', '+Inf']) for (const svc of ['alpha', 'beta']) {
        const vals = le === '+Inf' ? [0, 10, 20, 30, 40] : le === '50' ? [0, 0, 5, 5, 10] : [0, 0, 0, 0, 0];
        data.push({ metric, labels: { __name__: metric, le, service_name: svc },
          values: vals.map((v, i) => ({ timeUnixMilli: String(times[i]), value: v })) });
      }
    } else if (metric === 'go_goroutines') {
      data.push({ metric, labels: { __name__: metric, service_name: 'alpha' },
        values: [10, 11, 12, 13, 14].map((v, i) => ({ timeUnixMilli: String(times[i]), value: v })) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
}

test('Metrics Browser _bucket 预览热力图与普通指标曲线分流', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBrowserBucket(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&app_id=app-bucket&browserQ=_bucket');
      await expect.poll(async () => (await page.evaluate(BROWSER_PREVIEW_STATE)).cards.length,
        { timeout: 10_000 }).toBe(2);
      await expect.poll(async () => (await page.evaluate(BROWSER_PREVIEW_STATE))
        .cards.find(c => c.metric === 'http_server_request_body_size_bucket')?.heat?.canvas,
        { timeout: 10_000 }).toBe(1);
      let s = await page.evaluate(BROWSER_PREVIEW_STATE);
      const heat = s.cards.find(c => c.metric === 'http_server_request_body_size_bucket');
      expect(heat?.sparkline).toBe(0);
      expect(heat?.avgDot).toBe(false);
      expect(heat?.heat?.buckets).toBe('4');
      expect(heat?.heat?.cells).toBe('16');
      expect(Number(heat?.heat?.nonzero)).toBeGreaterThan(0);
      expect(Number(heat?.heat?.min)).toBeGreaterThan(0);
      expect(heat?.heat?.img).toContain('直方图热力图');
      expect(heat?.heat?.scale).toContain('色阶');
      expect(heat?.footer).toContain('直方图热力图');
      // 没有数据的 _bucket 指标也不能退化成 avg 折线口径
      const empty = s.cards.find(c => c.metric === 'empty_bucket');
      expect(empty?.sparkline).toBe(0);
      expect(empty?.heat).toBe(null);
      expect(empty?.status).toContain('No data');
      expect(empty?.footer).toContain('直方图热力图');
      expect(empty?.avgDot).toBe(false);
      expect(s.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      // 普通指标仍是 avg 曲线 + 身份色点
      await page.goto('/ui/metrics?tab=browser&app_id=app-bucket&browserQ=go_goroutines');
      await expect.poll(async () => {
        s = await page.evaluate(BROWSER_PREVIEW_STATE);
        return s.cards.find(c => c.metric === 'go_goroutines')?.sparkline;
      }, { timeout: 10_000 }).toBe(1);
      const line = s.cards.find(c => c.metric === 'go_goroutines');
      expect(line?.heat).toBe(null);
      expect(line?.avgDot).toBe(true);
      expect(line?.footer).toBe(null);
      expect(s.sw).toBeLessThanOrEqual(width);
    }
  }
});

/** Grafana 式时间平移/缩放：半窗移动、中点翻倍、URL 固化绝对范围。 */
const TIME_NAV_STATE = () => {
  const nav = document.querySelector('[data-slot="page-time-nav"]');
  const range = new URL(location.href).searchParams.get('range') || '';
  const m = range.match(/^custom_(\d+)_(\d+)$/);
  return { url: location.href.slice(0, 260), range,
    win: m ? { start: +m[1], end: +m[2], len: (+m[2] - +m[1]) / 60000 } : null,
    label: document.querySelector('[data-slot="time-range-control"]')?.textContent?.trim() || '',
    nav: nav ? { role: nav.getAttribute('role'), label: nav.getAttribute('aria-label'),
      buttons: [...nav.querySelectorAll('button')].map(e => ({ slot: e.getAttribute('data-slot'),
        aria: e.getAttribute('aria-label'), title: e.getAttribute('title'),
        ring: e.className.includes('focus-visible:ring-primary-500'),
        icon: e.querySelector('i')?.getAttribute('aria-hidden') })) } : null,
  };
};

test('共享时间范围平移与缩放按半窗口径写回 URL', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?range=1h');
      await page.waitForSelector('[data-slot="page-time-nav"]', { timeout: 15_000 });
      let s = await page.evaluate(TIME_NAV_STATE);
      expect(s.nav?.role).toBe('group');
      expect(s.nav?.label).toBe('时间范围平移与缩放');
      expect(s.nav?.buttons.map(b => b.slot)).toEqual(['page-time-back', 'page-time-forward', 'page-time-zoom']);
      expect(s.nav?.buttons.every(b => b.ring && b.icon === 'true' && b.aria && b.title)).toBe(true);
      const t0 = Date.now();
      await page.locator('[data-slot="page-time-back"]').click();
      await expect(page).toHaveURL(/range=custom_/);
      let back = await page.evaluate(TIME_NAV_STATE);
      expect(back.win?.len).toBeCloseTo(60, 1);
      expect(back.win?.end).toBeLessThanOrEqual(t0 - 29 * 60000);
      expect(back.win?.end).toBeGreaterThanOrEqual(t0 - 31 * 60000);
      expect(back.label).toContain('→');
      await page.locator('[data-slot="page-time-back"]').click();
      await expect.poll(async () => (await page.evaluate(TIME_NAV_STATE)).win?.end,
        { timeout: 5_000 }).toBeLessThan(back.win!.end - 29 * 60000);
      await page.locator('[data-slot="page-time-forward"]').click();
      const fwd = await page.evaluate(TIME_NAV_STATE);
      expect(fwd.win?.end).toBeGreaterThan(back.win!.end - 6000);
      expect(fwd.win?.end).toBeLessThan(back.win!.end + 6000);
      await page.locator('[data-slot="page-time-zoom"]').click();
      const zoom = await page.evaluate(TIME_NAV_STATE);
      expect(zoom.win?.len).toBeCloseTo(120, 1);
      expect(Math.abs((zoom.win!.start + zoom.win!.end) / 2 - (fwd.win!.start + fwd.win!.end) / 2))
        .toBeLessThan(6000);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      for (const path of ['/ui/dashboard', '/ui/traces', '/ui/logs']) {
        await page.goto(path);
        await expect(page.locator('[data-slot="page-time-nav"]')).toBeVisible();
        expect((await page.evaluate(TIME_NAV_STATE)).nav?.buttons).toHaveLength(3);
      }
    }
  }
});

/** Metric Query 高基数结果：图例不压曲线、表单不失衡、Table 有可执行出路。 */
async function mockMetricsQueryMany(page: Page, count: number) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-q","name":"query-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","duration_bucket"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["component","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["demo"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now(), times = [now - 60000, now - 30000, now];
    const data = Array.from({ length: count }, (_, i) => ({
      metric: 'go_goroutines',
      labels: { __name__: 'go_goroutines', component: String(i), operation: 'GET',
        service_name: 'springboot-jdk8u202-otel-demo', time_bucket: `${i * 10}-${i * 10 + 10}` },
      values: times.map((t, j) => ({ timeUnixMilli: String(t), value: 1 + i + j })),
    }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
}

test('Metric Query 高基数结果图例折叠与表单栅格', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsQueryMany(page, 12);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&q=go_goroutines&app_id=app-q');
      await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 12 series', { timeout: 15_000 });
      await expect(page.locator('[data-slot="chart-canvas"]')).toHaveAttribute('data-legend', 'hidden', { timeout: 10_000 });
      const hint = page.locator('[data-slot="metric-query-high-cardinality"]');
      await expect(hint).toContainText('图例已折叠');
      await expect(hint).toContainText('Table');
      await expect(page.locator('[data-slot="chart-legend-stats-summary"]')).toContainText('Table');
      const geo = await page.evaluate(() => {
        const r = (s: string) => { const e = document.querySelector(s)?.getBoundingClientRect();
          return e ? { w: Math.round(e.width), x: Math.round(e.x) } : null; };
        return { sw: document.documentElement.scrollWidth,
          from: r('[data-slot="metric-query-from"] input'), groupby: r('[data-slot="metric-query-groupby"]'),
          select: r('[data-slot="metric-query-select"]'), canvas: r('[data-slot="chart-canvas"] canvas') };
      });
      expect(geo.from!.w).toBeGreaterThanOrEqual(width < 500 ? 280 : 500);
      expect(geo.from!.w).toBeLessThanOrEqual(600);
      expect(geo.groupby!.w).toBeLessThanOrEqual(600);
      expect(geo.select!.w).toBeGreaterThanOrEqual(100);
      expect(geo.sw).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-query-to-table"]').click();
      await expect(page).toHaveURL(/format=table/);
      await expect(page.locator('[data-slot="metric-query-table"]')).toBeVisible({ timeout: 10_000 });
      await expect(hint).toHaveCount(0);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQueryMany(page, 3);
      await page.goto('/ui/metrics?tab=query&q=go_goroutines&app_id=app-q');
      await expect(page.locator('[data-slot="chart-canvas"]')).toHaveAttribute('data-legend', 'scroll', { timeout: 15_000 });
      await expect(page.locator('[data-slot="metric-query-high-cardinality"]')).toHaveCount(0);
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockMetricsQueryMany(page, 12);
    }
  }
});

/** 矮视口 / 浏览器高缩放：结果区不再被 shell 裁掉，纵向 chrome 收敛且左栏有明确展开出口。 */
async function mockShortViewportQuery(page: Page) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-q","name":"query-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ data: Array.from({ length: 42 }, (_, i) => i === 0 ? 'go_goroutines' : `metric_candidate_${i}`) }) }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["demo"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now(), times = [now - 60000, now - 30000, now];
    const data = Array.from({ length: 12 }, (_, i) => ({ metric: 'go_goroutines',
      labels: { __name__: 'go_goroutines', component: String(i) },
      values: times.map((t, j) => ({ timeUnixMilli: String(t), value: 1 + i + j })) }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
}

test('矮视口 Metric Query 结果可达且查询栏与左栏纵向收敛', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockShortViewportQuery(page);
  const geo = () => page.evaluate(() => {
    const r = (s: string) => { const e = document.querySelector(s); const b = e?.getBoundingClientRect();
      return b ? { y: Math.round(b.y), b: Math.round(b.bottom), h: Math.round(b.height) } : null; };
    const m = document.querySelector('main')!;
    const result = document.querySelector('[data-slot="metric-query-result"]');
    return { vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth,
      oy: getComputedStyle(m).overflowY, ox: getComputedStyle(m).overflowX,
      top: m.scrollTop, client: m.clientHeight, scroll: m.scrollHeight,
      bar: r('[data-slot="metric-query-bar"]'), options: r('[data-slot="metric-query-options"]'),
      chart: r('[data-slot="chart-canvas"]'), legend: r('[data-slot="chart-legend-stats"]'),
      resultW: result ? Math.round(result.getBoundingClientRect().width) : 0,
      barW: Math.round((document.querySelector('[data-slot="metric-query-bar"]')?.getBoundingClientRect().width) ?? 0),
      sidebar: document.querySelectorAll('[data-slot="metric-filter-sidebar"]').length,
      facets: document.querySelectorAll('[data-slot="trace-facet"]').length,
      examplesInOptions: !!document.querySelector('[data-slot="metric-query-options"] [aria-label="示例指标"]'),
    };
  });
  for (const [width, height] of [[1458, 903], [1366, 768]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/ui/metrics?tab=query&q=go_goroutines&app_id=app-q');
    await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 12 series', { timeout: 15_000 });
    await expect(page.locator('[data-slot="chart-canvas"] canvas')).toBeVisible({ timeout: 10_000 });
    const s = await geo();
    expect(s.oy, `${width}x${height} 主内容区可纵向滚动`).toBe('auto');
    expect(s.ox).toBe('hidden');
    expect(s.scroll, '结果确实高于首屏').toBeGreaterThan(height);
    expect(s.sw).toBeLessThanOrEqual(width);
    expect(s.bar!.h, '查询卡压缩到矮视口口径').toBeLessThanOrEqual(260);
    expect(s.chart!.y, '曲线更早进入首屏').toBeLessThanOrEqual(640);
    expect(s.chart!.h).toBeGreaterThanOrEqual(240);
    expect(s.chart!.h).toBeLessThanOrEqual(360);
    expect(s.examplesInOptions, 'Examples 并入 Options 同一行').toBe(true);
    expect(s.options!.h, 'Options + Examples 不换行').toBeLessThanOrEqual(44);
    expect(s.sidebar, '重复的候选指标左栏已移除').toBe(0);
    expect(s.facets).toBe(0);
    expect(s.resultW, '结果区拿到完整宽度').toBeGreaterThanOrEqual(s.barW - 2);
    await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    // 用真实滚轮把结果区滚进来：底部统计不再是不可达的裁切内容。
    await page.mouse.move(Math.round(width * 0.6), Math.round(height * 0.6));
    await page.mouse.wheel(0, 600);
    await expect.poll(async () => (await geo()).top, { timeout: 5_000 }).toBeGreaterThan(0);
    const after = await geo();
    expect(after.legend!.b, '一次滚轮后统计尾部可见').toBeLessThanOrEqual(height);
    expect(after.sw).toBeLessThanOrEqual(width);
  }
  // 常规高度仍是 360 契约，不为矮视口擅自改掉桌面默认口径。
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/ui/metrics?tab=query&q=go_goroutines&app_id=app-q');
  await expect(page.locator('[data-slot="chart-canvas"] canvas')).toBeVisible({ timeout: 15_000 });
  const tall = await geo();
  expect(tall.chart!.h).toBe(360);
  expect(tall.oy).toBe('auto');
  expect(tall.sw).toBeLessThanOrEqual(1600);
});

/** _bucket 指标在 Query 结果区与 Browser 预览 / Breakdown 共用热力图口径，不混用折线语义。 */
async function mockBucketQuery(page: Page, metric: string, labelKey: string, count = 12) {
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-q","name":"query-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["duration_bucket","go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","component","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["demo"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now(), times = [now - 60000, now - 30000, now];
    const data = Array.from({ length: count }, (_, i) => ({ metric,
      labels: { __name__: metric, [labelKey]: labelKey === 'le' ? String(i * 0.1) : `component-${i}`,
        operation: 'GET', service_name: 'springboot-jdk8u202-otel-demo' },
      values: times.map((t, j) => ({ timeUnixMilli: String(t), value: 10 + i + j * (2 + i) })) }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
}

test('Metric Query 的 _bucket 指标结果统一热力图口径', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await mockBucketQuery(page, 'duration_bucket', 'le');
      await page.goto('/ui/metrics?tab=query&q=duration_bucket&app_id=app-q');
      await expect(page.locator('[data-slot="metric-result-toolbar"]')).toContainText('Found 12 series', { timeout: 15_000 });
      const heat = page.locator('[data-slot="bucket-heatmap"]');
      await expect(heat).toBeVisible({ timeout: 10_000 });
      await expect(heat).toHaveAttribute('data-buckets', '12');
      expect(Number(await heat.getAttribute('data-cells'))).toBeGreaterThan(0);
      expect(Number(await heat.getAttribute('data-nonzero'))).toBeGreaterThan(0);
      await expect(page.locator('[data-slot="bucket-heatmap-canvas"] canvas')).toBeVisible();
      await expect(page.locator('[data-slot="bucket-heatmap-scale"]')).toBeVisible();
      await expect(page.locator('[data-slot="chart-canvas"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="chart-legend-stats-summary"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-viz-switch"]')).toHaveAttribute('data-view', 'heatmap');
      await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-query-view-kind"]')).toContainText('直方图热力图');
      await expect(page.locator('[data-slot="metric-query-legend"]')).toHaveCount(0);
      const hint = page.locator('[data-slot="metric-query-high-cardinality"]');
      await expect(hint).toHaveAttribute('data-view', 'heatmap');
      await expect(hint).toContainText('按 le 桶聚合成热力图');
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(sw).toBeLessThanOrEqual(width);
      // Table 仍是查看全部序列统计的出路，不是另一种图表语义。
      await page.locator('[data-slot="metric-query-to-table"]').click();
      await expect(page).toHaveURL(/format=table/);
      await expect(page.locator('[data-slot="metric-query-table"]')).toBeVisible({ timeout: 10_000 });
      await expect(heat).toHaveCount(0);
      await page.locator('[data-slot="metric-query-format"]').selectOption('timeseries');
      await expect(heat).toBeVisible({ timeout: 10_000 });
      // 普通指标仍走折线：Legend / 图形切换 / 高基数图例折叠都保持原口径。
      await page.unroute('**/api/v2/observability/metrics/query_range**');
      await mockBucketQuery(page, 'go_goroutines', 'component');
      await page.goto('/ui/metrics?tab=query&q=go_goroutines&app_id=app-q');
      await expect(page.locator('[data-slot="chart-canvas"]')).toHaveAttribute('data-legend', 'hidden', { timeout: 15_000 });
      await expect(page.locator('[data-slot="bucket-heatmap"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-viz-switch"]')).toHaveAttribute('data-view', 'lines');
      await expect(page.locator('[data-slot="metric-viz-switch"] [data-viz]')).toHaveCount(6);
      await expect(page.locator('[data-slot="metric-query-legend"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-query-high-cardinality"]')).toHaveAttribute('data-view', 'lines');
      await page.unroute('**/api/v2/observability/metrics/query_range**');
    }
  }
});

/** Grafana 单选组口径：histogram Breakdown 默认 Heatmap，显式切 Percentiles 才出 p50/p90/p99。 */
test('Metrics Breakdown 直方图 Heatmap/Percentiles 显式单选口径', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBucket(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=http_server_request_body_size_bucket&app_id=app-bucket');
      await expect.poll(async () => (await page.evaluate(HEATMAP_STATE)).heat?.canvas, { timeout: 10_000 }).toBe(1);
      const statGroup = page.locator('[data-slot="metric-breakdown-stat"]');
      await expect(statGroup).toHaveAttribute('role', 'radiogroup');
      await expect(statGroup).toHaveAttribute('data-stat', 'heatmap');
      await expect(page.locator('[data-slot="metric-breakdown-stat-button"]')).toHaveCount(2);
      await expect(page.locator('[data-slot="metric-breakdown-stat-button"][data-stat="heatmap"]'))
        .toHaveAttribute('aria-checked', 'true');
      await expect(page.locator('[data-slot="metric-breakdown-stat-button"][data-stat="percentiles"]'))
        .toHaveAttribute('aria-checked', 'false');
      const s = await page.evaluate(HEATMAP_STATE);
      expect(s.view).toBe('heatmap');
      expect(s.toggle).toBe(false);
      expect(s.leHint).toContain('热力图 Y 轴');
      expect(s.boardHint).toContain('热力图');
      expect(s.board).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      await page.locator('[data-slot="metric-breakdown-stat-button"][data-stat="percentiles"]').click();
      await expect(page).toHaveURL(/bdStat=percentiles/);
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-view', 'percentiles');
      await expect(statGroup).toHaveAttribute('data-stat', 'percentiles');
      await expect(page.locator('[data-slot="metric-breakdown-stat-button"][data-stat="percentiles"]'))
        .toHaveAttribute('aria-checked', 'true');
      const pct = page.locator('[data-slot="metric-breakdown-percentiles"]');
      await expect(pct).toHaveAttribute('data-series', '3');
      await expect(pct).toHaveAttribute('data-monotonic', 'true');
      expect(Number(await pct.getAttribute('data-points'))).toBeGreaterThan(0);
      await expect(pct.locator('[data-slot="chart-canvas"] canvas')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-slot="bucket-heatmap"]')).toHaveCount(0);
      const after = await page.evaluate(HEATMAP_STATE);
      expect(after.board).toBe(true);
      expect(after.toggle).toBe(false);
      expect(after.leHint).toContain('分位数计算');
      expect(after.boardHint).toContain('分位数');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);

      // URL 是事实源：刷新后仍是显式选中的 percentiles，而不是偷偷回到默认。
      await page.reload();
      await expect(page.locator('[data-slot="metric-breakdown-percentiles"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-view', 'percentiles');
      await page.locator('[data-slot="metric-breakdown-stat-button"][data-stat="heatmap"]').click();
      await expect(page).not.toHaveURL(/bdStat=/);
      await expect(page.locator('[data-slot="bucket-heatmap"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-view', 'heatmap');
    }
  }
});

/** Grafana 三段页签：顶图常驻、相关指标可 Select、相关日志给出 Logs 深链，URL 即状态。 */
test('Metrics Breakdown 三段页签与相关指标/日志出路', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBucket(page);
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ data: [
      'http_server_request_body_size_bucket', 'http_server_request_body_size_count',
      'http_server_request_body_size_sum', 'http_server_request_duration_bucket',
      'http_server_response_body_size_bucket', 'go_goroutines',
    ] }) }));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=http_server_request_body_size_bucket&app_id=app-bucket');
      await expect.poll(async () => (await page.evaluate(HEATMAP_STATE)).heat?.canvas, { timeout: 10_000 }).toBe(1);
      const tabs = page.locator('[data-slot="metric-breakdown-tabs"]');
      await expect(tabs).toHaveAttribute('role', 'tablist');
      await expect(page.locator('[data-slot="metric-breakdown-tab"]')).toHaveCount(3);
      await expect(page.locator('[data-slot="metric-breakdown-tab"][data-tab="breakdown"]')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('[data-slot="metric-related-metrics"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-related-logs"]')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      await page.locator('[data-slot="metric-breakdown-tab"][data-tab="related"]').click();
      await expect(page).toHaveURL(/bdTab=related/);
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-tab', 'related');
      await expect(page.locator('[data-slot="metric-breakdown-tab"][data-tab="related"]')).toHaveAttribute('aria-selected', 'true');
      const related = page.locator('[data-slot="metric-related-metrics"]');
      await expect(related).toHaveAttribute('role', 'tabpanel');
      const count = Number(await related.getAttribute('data-count'));
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(12);
      await expect(page.locator('[data-slot="metric-related-select"]')).toHaveCount(count);
      await expect(page.locator('[data-slot="metric-related-hint"]')).toContainText('不做 Grafana 的标签关联度排序');
      await expect(page.locator('[data-slot="bucket-heatmap"]')).toBeVisible();
      await expect(page.locator('[data-slot="bucket-label-board"]')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);

      const target = await page.locator('[data-slot="metric-related-select"]').first().getAttribute('data-metric');
      await page.locator('[data-slot="metric-related-select"]').first().click();
      await expect(page).toHaveURL(new RegExp(`breakdown=${target}`));
      await expect(page).not.toHaveURL(/bdTab=/);
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-tab', 'breakdown');

      await page.locator('[data-slot="metric-breakdown-tab"][data-tab="logs"]').click();
      await expect(page).toHaveURL(/bdTab=logs/);
      const logs = page.locator('[data-slot="metric-related-logs"]');
      await expect(logs).toHaveAttribute('data-count', '0');
      await expect(page.locator('[data-slot="metric-related-logs-open"]')).toBeVisible();
      await expect(logs).toContainText('关联度计算尚未实现');
      await expect(page.locator('[data-slot="metric-breakdown-top"]')).toBeVisible();
      await page.reload();
      await expect(page.locator('[data-slot="metric-breakdown"]')).toHaveAttribute('data-tab', 'logs', { timeout: 15_000 });
      await page.locator('[data-slot="metric-related-logs-open"]').click();
      await expect(page).toHaveURL(/\/ui\/logs\?/);
      await expect(page).toHaveURL(/range=custom_/);
    }
  }
});

/**
 * Grafana 一小时热力图是约 60~80 个宽时间列的连续色带，不是 240 根 4px 竖虚线。
 * 用 9 个 le × 241 个 15s 采样点的密集夹具把「分散」问题钉成产品断言。
 */
test('直方图热力图密集采样合并为宽时间窗色带', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-q","name":"query-owner"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["duration_bucket"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["demo"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const les = ['0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '+Inf'];
    const now = Date.now(), step = 15_000, points = 241;
    const data = les.map((le, j) => {
      let acc = 0;
      const values = [];
      for (let i = 0; i < points; i += 1) {
        // 低 le 桶约 29% 采样有增量，高 le 桶约 6%：复刻「稀疏竖虚线」截图
        if ((i * 7 + j * 13) % 17 < (j < 3 ? 5 : 1)) acc += 3;
        values.push({ timeUnixMilli: String(now - (points - 1 - i) * step), value: acc });
      }
      return { metric: 'duration_bucket', labels: { __name__: 'duration_bucket', le }, values };
    });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
  await page.goto('/ui/metrics?tab=query&q=duration_bucket&app_id=app-q');
  const heat = page.locator('[data-slot="bucket-heatmap"]');
  await expect(heat).toBeVisible({ timeout: 15_000 });
  // 路由拦截的首帧可能还是空热力图：等密集夹具落盘再读状态属性，避免把时序抖动当失败。
  await expect.poll(async () => Number(await heat.getAttribute('data-columns')), { timeout: 10_000 }).toBe(80);
  const columns = Number(await heat.getAttribute('data-columns'));
  const cells = Number(await heat.getAttribute('data-cells'));
  const nonzero = Number(await heat.getAttribute('data-nonzero'));
  expect(columns).toBe(80);
  expect(cells).toBe(9 * columns);
  // 相邻采样合并后，低 le 桶形成连续色带，高 le 桶仍留白，不是满屏条纹。
  expect(nonzero / cells).toBeGreaterThan(0.25);
  expect(nonzero / cells).toBeLessThan(0.9);
  await expect(page.locator('[data-slot="bucket-heatmap-summary"]')).toContainText('80 个时间窗');
  await expect(page.locator('[data-slot="bucket-heatmap-canvas"] canvas')).toBeVisible();
  await expect(page.locator('[data-slot="chart-canvas"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="metric-viz-switch"]')).toHaveAttribute('data-view', 'heatmap');
  expect(Number(await heat.getAttribute('data-max'))).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1600);
  await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
});

/**
 * Grafana Tempo 抽屉把「相对偏移」放在瀑布轴、把「绝对时间」精确到毫秒；
 * 详情里不能再把 duration 格式的偏移标成 Start Time、绝对时间只到秒。
 */
test('Trace 详情相对起点与绝对时间精度口径', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockDetailTrace(page);
  const precise = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/;
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await openDetailTrace(page);
      await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
      const start = page.locator('[data-slot="trace-start-time"]');
      await expect(start).toHaveAttribute('title', /毫秒精度/);
      expect(precise.test((await start.innerText()).trim())).toBe(true);
      const ruler = page.locator('[data-slot="trace-timeline-ruler"]');
      await expect(ruler).toHaveAttribute('title', /相对于 trace 起点的偏移/);
      expect(await ruler.locator('span').count()).toBe(5);
      await expect(page.locator('[role="dialog"]')).not.toContainText('START TIME');
      await page.locator('[role="dialog"] div[role="button"][aria-expanded]').first().click();
      const offset = page.locator('[data-slot="span-start-offset"]');
      await expect(offset).toHaveText('+0μs');
      await expect(offset).toHaveAttribute('title', /相对于 trace 起点的偏移/);
      const absolute = page.locator('[data-slot="span-absolute-time"]');
      await expect(absolute).toHaveAttribute('title', /毫秒精度/);
      expect(precise.test((await absolute.innerText()).trim())).toBe(true);
      await expect(page.locator('[role="dialog"]')).toContainText(/start offset/i);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 后端 AgentInfo 没有 pid 字段，网关把 GetProcessId() 写进 labels['process.pid']；
 * PID 卡必须回退 metadata，不能永远显示 `-`，也不能伪造来源。
 */
test('实例详情 PID 按 process.pid 回退且缺失时如实显示', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const mock = async (mode: 'metadata' | 'field' | 'missing') => {
    const now = Date.now();
    const base = { agent_id: 'agent-pid', app_id: 'app-1', app_name: 'alpha',
      service_name: 'svc-alpha', hostname: 'host-pid', ip: '10.0.0.9', version: '1.2.3',
      start_time: now - 3600000, status: { state: 'online' },
      registered_at: now - 7200000, last_heartbeat: now };
    const instance = mode === 'metadata' ? { ...base, labels: { 'process.pid': '1' } }
      : mode === 'field' ? { ...base, pid: 4242, labels: { env: 'prod' } }
        : { ...base, labels: { env: 'prod' } };
    await page.unroute('**/api/v2/instances**');
    await page.route('**/api/v2/instances**', route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v2/instances') return route.fulfill({ status: 200,
        contentType: 'application/json', body: JSON.stringify({ instances: [instance], total: 1 }) });
      if (u.pathname === '/api/v2/instances/stats') return route.fulfill({ status: 200,
        contentType: 'application/json', body: '{"total":1,"online":1,"offline":0,"by_app":{"app-1":1},"by_service":{}}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"apps":[{"id":"app-1","name":"alpha"}],"total":1}' }));
    await page.route('**/api/v2/tasks**', route => route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"tasks":[],"has_more":false}' }));
    await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  };
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const mode of ['metadata', 'field', 'missing'] as const) {
        await mock(mode);
        await page.goto('/ui/instances');
        await expect(page.getByRole('textbox', { name: 'Search instances' })).toBeVisible({ timeout: 15_000 });
        const pid = page.locator('[data-slot="instance-pid"]');
        await expect(pid).toBeVisible();
        await expect(pid).toHaveText(mode === 'metadata' ? '1' : mode === 'field' ? '4242' : '-');
        await expect(pid).toHaveAttribute('title',
          mode === 'metadata' ? /metadata process\.pid/
            : mode === 'field' ? /实例字段/ : /没有上报 PID/);
        if (mode === 'metadata') {
          await expect(page.locator('section').filter({ hasText: 'Metadata' })).toContainText('process.pid');
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/**
 * Grafana Tempo 抽屉头部有 GET / 200 徽标、Trace ID 复制、Target 与 Share；
 * 这些都从根 span 的 OTel 语义属性派生，不新增后端接口。
 */
test('Trace 详情头部语义徽标、Target 与 Share 深链', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const mock = async (status: string) => {
    const now = Date.now() * 1_000_000;
    const fixture = { traceId: 'fedcba0987654321fedcba0987654321', durationNano: '400000000',
      spanCount: 1, serviceCount: 1, rootServiceName: 'customcol',
      rootSpanName: 'GET /es/items/{id}', spans: [{
        traceId: 'fedcba0987654321fedcba0987654321', spanId: 'span-root', parentSpanId: '',
        name: 'GET /es/items/{id}', kind: 'SPAN_KIND_SERVER',
        startTimeUnixNano: String(now), endTimeUnixNano: String(now + 400000000),
        serviceName: 'customcol', status: { code: 'STATUS_CODE_UNSET' },
        attributes: [
          { key: 'http.request.method', value: { stringValue: 'GET' } },
          { key: 'http.response.status_code', value: { stringValue: status } },
          { key: 'http.target', value: { stringValue: '/es/items/{id}' } },
        ],
      }] };
    await page.unroute('**/api/v2/observability/traces**');
    await page.route('**/api/v2/observability/traces**', route => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith('/traces') || u.pathname.endsWith(fixture.traceId)) {
        return route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify(u.pathname.endsWith('/traces') ? { traces: [fixture], total: 1 } : fixture) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
    });
    await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
      contentType: 'application/json', body: '{"apps":[{"id":"app-1","name":"alpha"}],"total":1}' }));
    await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));
  };
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      for (const status of ['200', '500']) {
        await mock(status);
        await page.goto('/ui/traces?traceID=fedcba0987654321fedcba0987654321');
        await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('[data-slot="trace-method"]')).toHaveText('GET');
        const badge = page.locator('[data-slot="trace-status"]');
        await expect(badge).toHaveText(status);
        await expect(badge).toHaveAttribute('data-status', status === '200' ? 'success' : 'error');
        const share = page.locator('[data-slot="trace-share"]');
        await expect(share).toHaveAttribute('aria-label', 'Share trace link');
        await share.click();
        await expect(page.locator('[aria-live="polite"], [aria-live="assertive"]').filter({ hasText: 'Trace 深链' }).first())
          .toBeVisible({ timeout: 5_000 });
        if (width === 1600) {
          await expect(page.locator('[data-slot="trace-target"]')).toContainText('/es/items/{id}');
          await expect(page.locator('[data-slot="trace-id"]')).toHaveAttribute('title', /Trace ID/);
          await expect(page.locator('[data-slot="trace-id-copy"]')).toBeVisible();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      }
    }
  }
});

/**
 * Grafana 分组取值视图的 Search label value / Sort by：搜索与排序只作用于面板，
 * 状态写回 URL，排序是明确的名称排序而不是伪造智能排序。
 */
test('Metrics Breakdown 分组取值搜索与排序', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  const values = () => page.locator('[data-slot="metric-breakdown-value-panel"]').evaluateAll(
    els => els.map(e => e.getAttribute('data-value')));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=component&app_id=app-2');
      // Sort by 偏好存在 localStorage，上一轮 selectOption 会留到本轮；
      // 每个视口从无偏好的干净态（默认 Outlying series）开始，和 Grafana 口径一致。
      await page.evaluate(() => localStorage.removeItem('otel_admin_breakdown_sort'));
      await page.reload();
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3', { timeout: 15_000 });
      await expect(page.locator('[data-slot="metric-breakdown-value-search"]')).toHaveAttribute('aria-label', 'Search label value');
      await expect(page.locator('[data-slot="metric-breakdown-sort-hint"]')).toContainText('本地近似，不宣称复刻 Grafana 的 WASM DBSCAN');
      expect(await values()).toEqual(['elasticsearch-rest', 'httpasyncclient', 'tomcat']);
      await expect(page.locator('[data-slot="metric-breakdown-value-search-count"]')).toHaveText('Search 3/3');

      await page.locator('[data-slot="metric-breakdown-value-sort"]').selectOption('name-desc');
      await expect(page).toHaveURL(/bdSort=name-desc/);
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-sort', 'name-desc');
      expect(await values()).toEqual(['tomcat', 'httpasyncclient', 'elasticsearch-rest']);

      await page.locator('[data-slot="metric-breakdown-value-search"]').fill('tomcat');
      await expect(page).toHaveURL(/bdSearch=tomcat/);
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '1');
      await expect(page.locator('[data-slot="metric-breakdown-value-search-count"]')).toHaveText('Search 1/3');
      await expect(page.locator('[data-slot="metric-breakdown-dim-count"]')).toHaveText('1 个取值面板');
      expect(await values()).toEqual(['tomcat']);
      await page.reload();
      await expect(page.locator('[data-slot="metric-breakdown-value-search"]')).toHaveValue('tomcat', { timeout: 15_000 });
      await expect(page.locator('[data-slot="metric-breakdown-value-sort"]')).toHaveValue('name-desc');

      await page.locator('[data-slot="metric-breakdown-value-search"]').fill('zzz');
      await expect(page.locator('[data-slot="metric-breakdown-value-empty"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '0');
      await expect(page.locator('[data-slot="metric-breakdown-value-search-count"]')).toHaveText('Search 0/3');
      await page.locator('[data-slot="metric-breakdown-value-empty-clear"]').click();
      await expect(page).not.toHaveURL(/bdSearch=/);
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3');

      // Add to filters 离开分组视图时清掉搜索/排序，不留悬空状态。
      await page.locator('[data-slot="metric-breakdown-value-filter"]').first().click();
      await expect(page).toHaveURL(/filters=component/);
      await expect(page).not.toHaveURL(/bdSearch=|bdSort=|byLabel=/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * Grafana 的 View Single：只在分组视图给 Single/Grid/Rows，显式选 Single 才把
 * 所有取值叠进一张图；切回 Grid/Rows 仍是「一取值一图」多面板。
 */
test('Metrics Breakdown 分组 View Single 与多面板互斥', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await mockMetricsBreakdown(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=component&app_id=app-2');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3', { timeout: 15_000 });
      const layout = page.locator('[data-slot="metric-breakdown-layout"]');
      await expect(layout).toHaveAttribute('data-view-options', 'single,grid,rows');
      await expect(layout.locator('[data-layout="single"]')).toHaveAttribute('aria-pressed', 'false');
      await layout.locator('[data-layout="single"]').click();
      await expect(page).toHaveURL(/bdLayout=single/);
      const single = page.locator('[data-slot="metric-breakdown-single"]');
      await expect(single).toHaveAttribute('data-values', '3');
      await expect(single).toHaveAttribute('data-view', 'line');
      await expect(page.locator('[data-slot="metric-breakdown-single"] [data-slot="chart-canvas"] canvas')).toBeVisible();
      await expect(page.locator('[data-slot="metric-breakdown-single-hint"]')).toContainText('叠在一张图里');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-value-search"], [data-slot="metric-breakdown-value-sort"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-value-filter"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-dim-count"]')).toHaveText('单面板视图 · 3 个取值');
      await expect(page.locator('[data-slot="metric-breakdown-top"] [data-slot="chart-canvas"] canvas')).toBeVisible();

      await page.reload();
      await expect(page.locator('[data-slot="metric-breakdown-single"]')).toHaveAttribute('data-values', '3', { timeout: 15_000 });

      // Grafana 口径：Single 隐藏 Search / Sort by，但 URL 保留筛选；单面板叠全部取值，
      // 切回多面板时还原被过滤的视图，不悄悄丢掉用户的搜索与排序。
      await layout.locator('[data-layout="grid"]').click();
      await expect(page).not.toHaveURL(/bdLayout=single/);
      await page.locator('[data-slot="metric-breakdown-value-search"]').fill('tomcat');
      await page.locator('[data-slot="metric-breakdown-value-sort"]').selectOption('name-desc');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '1');
      await layout.locator('[data-layout="single"]').click();
      await expect(page).toHaveURL(/bdLayout=single/);
      await expect(page).toHaveURL(/bdSearch=tomcat/);
      await expect(page).toHaveURL(/bdSort=name-desc/);
      await expect(single).toHaveAttribute('data-values', '3');
      await expect(page.locator('[data-slot="metric-breakdown-value-search"], [data-slot="metric-breakdown-value-sort"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-dim-count"]')).toHaveText('单面板视图 · 3 个取值');
      await layout.locator('[data-layout="grid"]').click();
      await expect(page.locator('[data-slot="metric-breakdown-value-search"]')).toHaveValue('tomcat');
      await expect(page.locator('[data-slot="metric-breakdown-value-sort"]')).toHaveValue('name-desc');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '1');
      await page.locator('[data-slot="metric-breakdown-value-search-clear"]').click();
      await page.locator('[data-slot="metric-breakdown-value-sort"]').selectOption('name');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3');

      await layout.locator('[data-layout="rows"]').click();
      await expect(page).toHaveURL(/bdLayout=rows/);
      await expect(page.locator('[data-slot="metric-breakdown-single"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-layout', 'rows');
      await expect(page.locator('[data-slot="metric-breakdown-value-panel"]')).toHaveCount(3);
      await expect(page.locator('[data-slot="metric-breakdown-value-search"]')).toBeVisible();

      // 全部维度视图不该残留 Single：URL 与画面自愈到 Grid。
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&app_id=app-2&bdLayout=single');
      await expect.poll(async () => page.url().includes('bdLayout=') ? 'stale' : 'healed', { timeout: 10_000 }).toBe('healed');
      await expect(layout).toHaveAttribute('data-view-options', 'grid,rows');
      await expect(page.locator('[data-slot="metric-breakdown-single"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-breakdown-grid"]')).toHaveAttribute('data-layout', 'grid');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * Grafana 的 Sort by 默认 Outlying series（WASM DBSCAN，按离群区间数排序）。
 * 本批把默认口径与本地偏好对齐，URL 显式值优先；离群检测仍是本地时序偏离度近似。
 */
test('Metrics Breakdown 分组 Outlying series 本地偏离度排序', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-2","name":"beta"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["active_requests"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["component"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["alpha"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now();
    const times = Array.from({ length: 11 }, (_, i) => now - (10 - i) * 60000);
    const shapes: Record<string, number[]> = {
      alpha: Array.from({ length: 11 }, (_, i) => i + 1),
      beta: Array.from({ length: 11 }, (_, i) => i + 1),
      gamma: [1, 2, 9, 4, 11, 12, 13, 14, 15, 16, 17],
    };
    const data = Object.entries(shapes).map(([component, values]) => ({ metric: 'active_requests',
      labels: { __name__: 'active_requests', component },
      values: values.map((value, i) => ({ timeUnixMilli: String(times[i]), value })) }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });
  const values = () => page.locator('[data-slot="metric-breakdown-value-panel"]').evaluateAll(
    els => els.map(e => e.getAttribute('data-value')));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=component&app_id=app-2');
      // 每个视口从无偏好的干净态开始：Grafana 默认 Outlying series，偏好存本地而非 URL。
      await page.evaluate(() => localStorage.removeItem('otel_admin_breakdown_sort'));
      await page.reload();
      const sort = page.locator('[data-slot="metric-breakdown-value-sort"]');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3', { timeout: 15_000 });
      await expect(sort).toHaveAttribute('data-sort-options', 'outlying,name,name-desc');
      await expect(sort.locator('option')).toHaveText(['Outlying series', 'Name [A-Z]', 'Name [Z-A]']);
      await expect(sort).toHaveValue('outlying');
      await expect(page).not.toHaveURL(/bdSort=/);
      expect(await values()).toEqual(['gamma', 'alpha', 'beta']);
      await expect(page.locator('[data-slot="metric-breakdown-sort-hint"]')).toContainText('本地近似');
      await expect(page.locator('[data-slot="metric-breakdown-sort-hint"]')).toContainText('默认选中 Outlying series');

      // 先切到 Name [A-Z] 再切回，确保两次都是真实 onChange，而非选中态没变。
      await sort.selectOption('name');
      await expect(page).not.toHaveURL(/bdSort=/);
      expect(await values()).toEqual(['alpha', 'beta', 'gamma']);
      expect(await page.evaluate(() => localStorage.getItem('otel_admin_breakdown_sort'))).toBe('name');
      await page.reload();
      await expect(sort).toHaveValue('name', { timeout: 15_000 });
      expect(await values()).toEqual(['alpha', 'beta', 'gamma']);

      await sort.selectOption('outlying');
      await expect(page).toHaveURL(/bdSort=outlying/);
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-sort', 'outlying');
      expect(await values()).toEqual(['gamma', 'alpha', 'beta']);
      await page.reload();
      await expect(sort).toHaveValue('outlying', { timeout: 15_000 });
      expect(await values()).toEqual(['gamma', 'alpha', 'beta']);

      // URL 显式值优先于本地偏好：name-desc 覆盖本地保存的 outlying。
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=component&app_id=app-2&bdSort=name-desc');
      await expect(sort).toHaveValue('name-desc', { timeout: 15_000 });
      expect(await values()).toEqual(['gamma', 'beta', 'alpha']);
      await page.goto('/ui/metrics?tab=browser&breakdown=active_requests&byLabel=component&app_id=app-2');

      // 搜索在排序前过滤：3 条仍按离群重排；只剩 1 条时退化为名称序。
      await page.locator('[data-slot="metric-breakdown-value-search"]').fill('a');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '3');
      expect(await values()).toEqual(['gamma', 'alpha', 'beta']);
      await page.locator('[data-slot="metric-breakdown-value-search"]').fill('mm');
      await expect(page.locator('[data-slot="metric-breakdown-value-grid"]')).toHaveAttribute('data-count', '1');
      expect(await values()).toEqual(['gamma']);
      await page.locator('[data-slot="metric-breakdown-value-search-clear"]').click();

      await sort.selectOption('name');
      await expect(page).not.toHaveURL(/bdSort=/);
      expect(await values()).toEqual(['alpha', 'beta', 'gamma']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * FROM 名单按 Application 隔离：names 请求带 app_id + 时间范围，
 * 切 App 后重新取该 App 的指标名单，不复用全局名单。
 */
test('Metrics Query FROM 名单按 Application 隔离', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const namesByApp: Record<string, string[]> = {
    'app-a': ['app_a_only', 'shared_metric'],
    'app-b': ['app_b_only', 'shared_metric'],
    'app-empty': [],
  };
  const namesRequests: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"},{"id":"app-b","name":"应用 B"},{"id":"app-empty","name":"空应用"}],"total":3}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["app_id","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["customcol"]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => {
    const u = new URL(route.request().url());
    namesRequests.push(u.search);
    const app = u.searchParams.get('app_id') ?? '';
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: app ? (namesByApp[app] ?? []) : ['global_metric'] }) });
  });
  await page.route('**/api/v2/observability/metrics/query_range**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[]}' }));
  const scope = page.locator('[data-slot="metric-query-app-scope"]');
  const input = page.locator('[data-slot="metric-name-combobox"] input');
  const options = () => page.locator('[data-slot="metric-name-option"]').allTextContents();
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    // 每轮从单选框默认项开始，避免上一轮选中的应用通过 localStorage 带入。
    await page.addInitScript(() => localStorage.setItem('otel_admin_selected_app_id', 'app-a'));
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      namesRequests.length = 0;
      await page.goto('/ui/metrics?tab=query');
      await expect(scope).toHaveAttribute('data-app-id', 'app-a', { timeout: 15_000 });
      await expect(scope).toHaveAttribute('data-loading', 'false');
      await expect(scope).toContainText('FROM 名单按应用「应用 A」隔离 · 2 个指标');
      expect(namesRequests.some(q => q.includes('app_id=app-a') && q.includes('start=') && q.includes('end='))).toBe(true);
      expect(namesRequests.some(q => !q.includes('app_id='))).toBe(false);
      await input.fill('');
      expect(await options()).toEqual(['app_a_only', 'shared_metric']);

      await page.locator('[data-slot="app-filter-select"]').selectOption('app-b');
      await expect(page).toHaveURL(/app_id=app-b/);
      await expect(scope).toHaveAttribute('data-app-id', 'app-b');
      await expect(scope).toContainText('FROM 名单按应用「应用 B」隔离 · 2 个指标');
      expect(namesRequests.filter(q => q.includes('app_id=app-b')).length).toBeGreaterThanOrEqual(1);
      await input.fill('');
      expect(await options()).toEqual(['app_b_only', 'shared_metric']);

      // 没有指标数据的 Application 给可操作空态，不回退到全局名单。
      await page.locator('[data-slot="app-filter-select"]').selectOption('app-empty');
      await expect(scope).toHaveAttribute('data-app-id', 'app-empty');
      await expect(scope).toContainText('在当前时间范围没有指标数据');
      await input.fill('anything');
      await expect(page.locator('[data-slot="metric-name-no-results"]')).toBeVisible();

      await page.reload();
      await expect(scope).toHaveAttribute('data-app-id', 'app-empty', { timeout: 15_000 });
      await expect(page.locator('[data-slot="app-filter-select"]')).toHaveValue('app-empty');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/** Grafana Edit panel 式抽屉：复用 Metric Query 组件，草稿与 URL / Query 页相互独立。 */
test('Dashboard Edit panel 抽屉复用 Query 组件且状态独立', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const queries: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["collector"]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","other_metric"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    queries.push(u.search);
    const metric = u.searchParams.get('metric') || 'go_goroutines';
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric, labels: { __name__: metric, job: 'collector', service_name: 'svc-a' },
        values: [{ timeUnixMilli: String(now - 60000), value: 12 }, { timeUnixMilli: String(now), value: 18 }] },
      { metric, labels: { __name__: metric, job: 'worker', service_name: 'svc-b' },
        values: [{ timeUnixMilli: String(now - 60000), value: 3 }, { timeUnixMilli: String(now), value: 7 }] },
    ] }) });
  });
  const dialog = page.locator('[data-slot="metric-panel-editor-dialog"]');
  for (const dark of [false, true]) {
    await page.addInitScript(d => {
      localStorage.setItem('userTheme', d ? 'dark' : 'light');
      localStorage.removeItem('otel_admin_metric_panels');
    }, dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics');
      await expect(page.locator('[data-slot="metric-panel"]')).toHaveCount(3, { timeout: 15_000 });
      const url = page.url();
      const open = page.locator('[data-slot="metric-panel-open-editor"]').first();
      await expect(open).toHaveAttribute('aria-haspopup', 'dialog');
      await open.click();
      await expect(dialog).toHaveAttribute('role', 'dialog');
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      // 真正复用 MetricQueryPanel：FROM / SELECT / GROUP BY / Options 都在抽屉里。
      await expect(dialog.locator('[data-slot="metric-query-from"]')).toBeVisible();
      await expect(dialog.locator('[data-slot="metric-query-select"]')).toBeVisible();
      await expect(dialog.locator('[data-slot="metric-query-groupby"]')).toBeVisible();
      await expect(dialog.locator('[data-slot="metric-query-options"]')).toBeVisible();
      await expect(dialog.locator('button:has-text("预览查询")')).toBeVisible();
      await expect(page.locator('button:has-text("Run Query")')).toHaveCount(0);
      await expect(dialog.locator('[data-slot="metric-query-app-scope"]')).toContainText('应用 A');

      // 抽屉内预览查询用本地 hook 实例，不写 URL，也不改面板配置。
      const before = queries.length;
      await dialog.locator('[data-slot="metric-name-combobox"] input').fill('other_metric');
      await dialog.locator('button:has-text("预览查询")').click();
      await expect.poll(() => queries.slice(before).some(q => new URLSearchParams(q).get('metric') === 'other_metric'),
        { timeout: 10_000 }).toBe(true);
      await expect(page.locator('[data-slot="metric-panel-editor-preview"]'))
        .toHaveAttribute('data-legend-names', /other_metric/);
      expect(page.url()).toBe(url);

      // Options 的草稿在 Cancel / Escape 后都不落地。
      await page.locator('[data-slot="metric-panel-editor-tab-options"]').click();
      await expect(page.locator('[data-slot="metric-panel-editor-options-preview"] canvas')).toBeVisible();
      await page.locator('[data-slot="metric-panel-editor-title"]').fill('草稿标题');
      await page.locator('[data-slot="metric-panel-editor-cancel"]').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-panel"]').first()).not.toContainText('草稿标题');
      await open.click();
      await expect(page.locator('[data-slot="metric-panel-editor-dialog"] [data-slot="metric-name-combobox"] input'))
        .toHaveValue('go_goroutines');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-slot')))
        .toBe('metric-panel-open-editor');
      expect(page.url()).toBe(url);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);

      // 抽屉里查过 other_metric，Metric Query 页的 FROM 仍是自己的默认指标。
      await page.goto('/ui/metrics?tab=query');
      await expect(page.locator('[data-slot="metric-query-bar"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-query-bar"] [data-slot="metric-name-combobox"] input'))
        .toHaveValue('go_goroutines');
    }
  }
});

/** 自定义 Display name / Legend 模板：三种视图同名，刷新后仍在，其它面板不受影响。 */
test('Dashboard 自定义 Legend 模板按视图统一命名', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["job"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["collector"]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [
      { metric: 'go_goroutines', labels: { __name__: 'go_goroutines', job: 'collector' },
        values: [{ timeUnixMilli: String(now - 60000), value: 12 }, { timeUnixMilli: String(now), value: 18 }] },
      { metric: 'go_goroutines', labels: { __name__: 'go_goroutines', job: 'worker' },
        values: [{ timeUnixMilli: String(now - 60000), value: 3 }, { timeUnixMilli: String(now), value: 7 }] },
    ] }) });
  });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto('/ui/metrics');
  // 只在开头清一次：addInitScript 会在 reload 时重复执行，掩盖真实的持久化结果。
  await page.evaluate(() => localStorage.removeItem('otel_admin_metric_panels'));
  await page.reload();
  const first = page.locator('[data-slot="metric-panel"]').first();
  await expect(first).toHaveAttribute('data-legend-names', /go_goroutines\{job="collector"\}/);
  await page.locator('[data-slot="metric-panel-open-editor"]').first().click();
  await page.locator('[data-slot="metric-panel-editor-tab-options"]').click();
  await page.locator('[data-slot="metric-panel-editor-legend-template"]').fill('{{metric}} / {{job}}');
  await expect(page.locator('[data-slot="metric-panel-editor-legend-preview"]'))
    .toHaveAttribute('data-legend-names', 'go_goroutines / collector|go_goroutines / worker');
  await page.locator('[data-slot="metric-panel-editor-apply"]').click();
  await expect(first).toHaveAttribute('data-legend-names', 'go_goroutines / collector|go_goroutines / worker');
  await expect(first.locator('canvas')).toBeVisible();
  await expect(page.locator('[data-slot="metric-panel"]').nth(1)).toHaveAttribute('data-legend-names',
    /go_goroutines\{job="collector"\}/);

  // 同一模板在 Table 首列与 Stat 小字上生效，不再一处改名一处原名。
  await page.locator('[data-slot="metric-panel-open-editor"]').first().click();
  await page.locator('[data-slot="metric-panel-editor-tab-options"]').click();
  await page.locator('[data-slot="metric-panel-editor-view"]').selectOption('table');
  await page.locator('[data-slot="metric-panel-editor-apply"]').click();
  await expect(first.locator('[data-slot="metric-table-view"] tbody td:first-child').first())
    .toHaveText('go_goroutines / collector');
  await page.locator('[data-slot="metric-panel-open-editor"]').first().click();
  await page.locator('[data-slot="metric-panel-editor-tab-options"]').click();
  await page.locator('[data-slot="metric-panel-editor-view"]').selectOption('stat');
  await page.locator('[data-slot="metric-panel-editor-apply"]').click();
  await expect(first.locator('[data-slot="metric-stat-view"] div[title]').first())
    .toHaveText('go_goroutines / collector');

  await page.reload();
  await expect(first).toHaveAttribute('data-legend-names', 'go_goroutines / collector|go_goroutines / worker');
  await expect(first.locator('[data-slot="metric-stat-view"] div[title]').first())
    .toHaveText('go_goroutines / collector');
  await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
});

/** GROUP BY 标签与候选值按 Application 隔离（与 FROM 名单同一口径）。 */
test('Metrics Query GROUP BY 标签与取值按 Application 隔离', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const labelsByApp: Record<string, string[]> = {
    'app-a': ['job', 'service_name'],
    'app-b': ['pool_name', 'service_name'],
    'app-empty': [],
  };
  const valuesByApp: Record<string, string[]> = {
    'app-a': ['demo'], 'app-b': ['customcol', 'collector'], 'app-empty': [],
  };
  const labelReqs: string[] = [];
  const valueReqs: string[] = [];
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"},{"id":"app-b","name":"应用 B"},{"id":"app-empty","name":"空应用"}],"total":3}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => {
    const app = new URL(route.request().url()).searchParams.get('app_id') ?? '';
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: app === 'app-empty' ? [] : app ? ['a_metric'] : ['global_metric'] }) });
  });
  await page.route('**/api/v2/observability/metrics/labels**', route => {
    const u = new URL(route.request().url());
    labelReqs.push(u.search);
    const app = u.searchParams.get('app_id') ?? '';
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: app ? (labelsByApp[app] ?? []) : ['global_label'] }) });
  });
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => {
    const u = new URL(route.request().url());
    valueReqs.push(u.search);
    const app = u.searchParams.get('app_id') ?? '';
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: app ? (valuesByApp[app] ?? []) : ['global_value'] }) });
  });
  await page.route('**/api/v2/observability/metrics/query_range**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":[]}' }));
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.addInitScript(() => localStorage.setItem('otel_admin_selected_app_id', 'app-a'));
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      labelReqs.length = 0; valueReqs.length = 0;
      await page.goto('/ui/metrics?tab=query');
      const scope = page.locator('[data-slot="metric-query-app-scope"]');
      await expect(scope).toHaveAttribute('data-app-id', 'app-a', { timeout: 15_000 });
      await expect(scope).toHaveAttribute('data-labels-app-id', 'app-a');
      await expect(scope).toHaveAttribute('data-label-count', '2');
      await expect(scope).toContainText('FROM 名单按应用「应用 A」隔离 · 1 个指标');
      await expect(scope).toContainText('GROUP BY 标签同应用（2 个）');
      expect(labelReqs.some(q => q.includes('app_id=app-a') && q.includes('start=') && q.includes('end='))).toBe(true);
      expect(labelReqs.some(q => !q.includes('app_id='))).toBe(false);
      expect(valueReqs.every(q => q.includes('app_id=app-a'))).toBe(true);
      await expect(page.locator('[data-slot="metric-service-variable"] option').nth(1)).toHaveText('demo');

      // GROUP BY 下拉候选只来自当前应用
      await page.locator('[data-slot="metric-query-groupby"] [role="combobox"]').click();
      const opts = await page.locator('[data-slot="metric-query-option"]').allTextContents();
      expect(opts.every(o => labelsByApp['app-a']!.includes(o.trim()))).toBe(true);
      await page.keyboard.press('Escape');

      // ad hoc filter 的 key 与 value 候选都用同一应用的候选集
      await page.locator('[data-slot="metric-adhoc-toggle"]').click();
      const keys = await page.locator('[data-slot="metric-adhoc-key"] option').evaluateAll(es => es.map(e => e.value).filter(Boolean));
      expect(keys).toEqual(labelsByApp['app-a']);
      await page.locator('[data-slot="metric-adhoc-key"]').selectOption('service_name');
      await expect.poll(async () => await page.locator('[data-slot="metric-adhoc-value"] option').evaluateAll(es => es.map(e => e.value).filter(Boolean)),
        { timeout: 5_000 }).toEqual(valuesByApp['app-a']);
      await page.locator('[data-slot="metric-adhoc-toggle"]').click();

      const valuesBeforeSwitch = valueReqs.length;
      await page.locator('[data-slot="app-filter-select"]').selectOption('app-b');
      await expect(scope).toHaveAttribute('data-labels-app-id', 'app-b');
      await expect(scope).toContainText('GROUP BY 标签同应用（2 个）');
      expect(labelReqs.filter(q => q.includes('app_id=app-b')).length).toBeGreaterThanOrEqual(1);
      expect(valueReqs.slice(valuesBeforeSwitch).length).toBeGreaterThanOrEqual(1);
      expect(valueReqs.slice(valuesBeforeSwitch).every(q => q.includes('app_id=app-b'))).toBe(true);
      await expect(page.locator('[data-slot="metric-service-variable"] option').nth(1)).toHaveText('customcol');

      await page.locator('[data-slot="app-filter-select"]').selectOption('app-empty');
      await expect(scope).toHaveAttribute('data-label-count', '0');
      await expect(scope).toContainText('在当前时间范围没有指标数据');
      await page.reload();
      await expect(scope).toHaveAttribute('data-labels-app-id', 'app-empty', { timeout: 15_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 第一百六十批：Dashboard 视图的 _bucket 指标不再混用折线语义。
 * Grafana 12.2 Metrics Drilldown 对 http_server_request_body_size_bucket
 * 呈现 percentiles heatmap（le 桶 × 时间、每秒速率色阶），本仓库的
 * Metrics Query / Browser / Breakdown 早已共用 BucketHeatmap，
 * 这一批把 Dashboard 卡片与 Edit panel 抽屉的两个预览对齐。
 */
test('Dashboard _bucket 面板与 Edit panel 抽屉统一热力图语义', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const panel = { id: 'panel-bucket-e2e', title: 'Bucket panel', metric: 'http_server_request_body_size_bucket',
    labels: '', aggregation: 'avg', chartType: 'line', unit: 'none', threshold: '', view: 'timeseries' };
  await page.addInitScript(p => {
    localStorage.setItem('otel_admin_metric_panels', JSON.stringify([p]));
  }, panel);
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"points":[]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["collector"]}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["http_server_request_body_size_bucket","go_goroutines"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const u = new URL(route.request().url());
    const metric = u.searchParams.get('metric') || 'go_goroutines';
    const now = Date.now();
    const times = Array.from({ length: 6 }, (_, i) => now - (5 - i) * 15000);
    const data = metric.endsWith('_bucket')
      ? ['0.5', '5', '+Inf'].flatMap((le, li) => [0, 1].map(k => ({ metric,
        labels: { __name__: metric, le, service_name: k ? 'worker' : 'collector' },
        values: times.map((t, i) => ({ timeUnixMilli: String(t), value: (li + 1) * (i + 1) * (k + 1) })) })))
      : [{ metric, labels: { __name__: metric, service_name: 'collector' },
        values: times.map((t, i) => ({ timeUnixMilli: String(t), value: 10 + i })) }];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });

  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=dashboard&range=1h');
      const heat = page.locator('[data-slot="bucket-heatmap"]');
      await expect(heat).toBeVisible({ timeout: 15_000 });
      await expect(heat).toHaveAttribute('data-buckets', '3');
      expect(Number(await heat.getAttribute('data-cells'))).toBeGreaterThan(0);
      expect(Number(await heat.getAttribute('data-nonzero'))).toBeGreaterThan(0);
      await expect(page.locator('[data-slot="bucket-heatmap-summary"]')).toContainText('每秒速率');
      await expect(page.locator('[data-slot="metric-panel-view"] [data-slot="chart-canvas"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="chart-legend-stats"]')).toHaveCount(0);

      // 快速设置不展示对热力图无效的折线/图例/单位/阈值控件。
      await page.locator('[data-slot="metric-panel-edit"]').click();
      await expect(page.locator('[data-slot="metric-panel-bucket-hint"]')).toContainText('le 桶 × 时间');
      await expect(page.locator('[data-slot="metric-panel-legend-placement"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="metric-panel-view-select"]')).toBeVisible();
      await page.locator('[data-slot="metric-panel-view-select"]').selectOption('table');
      await expect(page.locator('[data-slot="metric-table-view"]')).toBeVisible();
      await expect(heat).toHaveCount(0);
      await page.locator('[data-slot="metric-panel-view-select"]').selectOption('stat');
      await expect(page.locator('[data-slot="metric-stat-view"]')).toBeVisible();
      await expect(heat).toHaveCount(0);
      await page.locator('[data-slot="metric-panel-view-select"]').selectOption('timeseries');
      await expect(heat).toBeVisible();
      await page.locator('[data-slot="metric-panel-edit"]').click();

      // 抽屉 Queries / Options 两处预览都必须是同一张热力图。
      const dialog = page.locator('[data-slot="metric-panel-editor-dialog"]');
      await page.locator('[data-slot="metric-panel-open-editor"]').click();
      await expect(dialog).toHaveAttribute('role', 'dialog');
      await expect(page.locator('[data-slot="metric-panel-editor-preview"] [data-slot="bucket-heatmap"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-panel-editor-preview"] [data-slot="chart-canvas"]')).toHaveCount(0);
      await page.locator('[data-slot="metric-panel-editor-tab-options"]').click();
      await expect(page.locator('[data-slot="metric-panel-editor-options-preview"] [data-slot="bucket-heatmap"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-panel-editor-bucket-hint"]')).toContainText('热力图');
      await expect(page.locator('[data-slot="metric-panel-editor-heatmap-caption"]')).toContainText('每秒速率');
      for (const slot of ['metric-panel-editor-chart-type', 'metric-panel-editor-legend-template',
        'metric-panel-editor-legend-stats', 'metric-panel-editor-unit', 'metric-panel-editor-threshold']) {
        await expect(page.locator(`[data-slot="${slot}"]`)).toHaveCount(0);
      }
      // 切到 Table 时抽屉不把直方图桶序列退回折线。
      await page.locator('[data-slot="metric-panel-editor-view"]').selectOption('table');
      await expect(page.locator('[data-slot="metric-panel-editor-alt-view-hint"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-panel-editor-options-preview"] [data-slot="chart-canvas"]')).toHaveCount(0);
      await page.locator('[data-slot="metric-panel-editor-view"]').selectOption('timeseries');
      await expect(page.locator('[data-slot="metric-panel-editor-options-preview"] [data-slot="bucket-heatmap"]')).toBeVisible();
      await page.locator('[data-slot="metric-panel-editor-cancel"]').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * Trace 鸟瞰图用 `sr-only` 承载窄条上放不下的时长文本；它被 clip 到 1px，
 * 不是可见文本，因此不纳入全站 STATE_CONTRAST 的可见对比度口径。
 */
const VISIBLE_STATE_CONTRAST = () => {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const bg = (e: Element): number[] => { let n: Element | null = e;
    while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
      if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
    return [255, 255, 255]; };
  return [...document.querySelectorAll('h1,h2,h3,p,span,div,button,summary,pre')]
    .filter(e => !e.classList.contains('sr-only') && (e.textContent || '').trim()
      && e.children.length === 0 && e.getBoundingClientRect().width > 0)
    .map(e => { const fg = parse(getComputedStyle(e).color); if (!fg) return 10;
      const [x, y] = [lum(fg), lum(bg(e))].sort((a, b) => b - a); return (x + 0.05) / (y + 0.05); })
    .filter(r => r < 4.5);
};

/**
 * 第一百六十一批：Trace 详情补齐 Grafana TraceView 的 Span Filters 口径。
 * Grafana 12.2 的 trace 抽屉展开后给出 Service name / Span name /
 * Duration > / Duration < / Tags / Clear / Show matches only，以及
 * "Prev result button" / "Next result button" 的结果集导航；本批让结构化
 * 条件与已有自由文本搜索共用同一个匹配集合与 Prev/Next。
 */
test('Trace 详情 Span Filters 与 Prev/Next 共用结构化结果集', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const tid = 'fedcba0987654321fedcba0987654322';
  const now = Date.now() * 1_000_000;
  const rows = [
    { service: 'collector', name: 'GET /es/items/{id}', ms: 2.29, status: '200', method: 'GET' },
    { service: 'collector', name: 'ES /_search', ms: 40, status: '500', method: 'POST' },
    { service: 'writer', name: 'ES /_bulk', ms: 120, status: '200', method: 'POST' },
    { service: 'writer', name: 'ES /_search', ms: 8, status: '200', method: 'GET' },
  ];
  const spans = rows.map((r, i) => ({
    traceId: tid, spanId: 'span-' + i, parentSpanId: i === 0 ? '' : 'span-' + (i - 1),
    name: r.name, kind: 'SPAN_KIND_INTERNAL', serviceName: r.service,
    startTimeUnixNano: String(now + i * 1e8), endTimeUnixNano: String(now + i * 1e8 + r.ms * 1e6),
    durationNano: String(r.ms * 1e6),
    status: { code: r.status === '500' ? 'STATUS_CODE_ERROR' : 'STATUS_CODE_UNSET' },
    attributes: [
      { key: 'http.response_status_code', value: { stringValue: r.status } },
      { key: 'http.method', value: { stringValue: r.method } },
      { key: 'service.name', value: { stringValue: r.service } },
    ],
  }));
  const fixture = { traceId: tid, durationNano: '400000000', spanCount: 4, serviceCount: 2,
    rootServiceName: 'collector', rootSpanName: 'GET /es/items/{id}', spans };
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [fixture], total: 1 }) });
    }
    if (u.pathname === '/api/v2/observability/traces/' + tid) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });

  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto(`/ui/traces?traceID=${tid}`);
      await expect(page.getByRole('button', { name: 'Close trace detail' })).toBeVisible({ timeout: 15_000 });

      const root = page.locator('[data-slot="trace-span-filters"]');
      const toggle = page.locator('[data-slot="trace-span-filters-toggle"]');
      const active = page.locator('[data-slot="trace-span-filters-active"]');
      const panel = page.locator('[data-slot="trace-span-filters-panel"]');
      const summary = page.locator('[data-slot="span-filter-summary"]');
      const clear = page.locator('[data-slot="span-filter-clear"]');
      const prev = page.locator('[data-slot="span-filter-prev"]');
      const next = page.locator('[data-slot="span-filter-next"]');
      const toolbar = page.locator('[role="dialog"] span.tabular-nums').filter({ hasText: /spans|matches/ }).first();
      await expect(root).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(active).toHaveAttribute('data-active', 'false');
      await expect(active).toHaveText('4 spans');
      await expect(panel).toHaveCount(0);

      // 展开后控件集合与 Grafana 口径一致，初始不可用状态明确。
      await toggle.click();
      await expect(panel).toHaveAttribute('role', 'group');
      await expect(panel).toHaveAttribute('aria-label', 'Span Filters');
      expect(await page.locator('[data-slot="span-filter-service"] option').evaluateAll(es => es.map(e => (e as HTMLOptionElement).value)))
        .toEqual(['', 'collector', 'writer']);
      expect(await page.locator('[data-slot="span-filter-operation"] option').evaluateAll(es => es.map(e => (e as HTMLOptionElement).value)))
        .toEqual(['', 'ES /_bulk', 'ES /_search', 'GET /es/items/{id}']);
      await expect(page.locator('[data-slot="span-filter-min-duration"]')).toHaveAttribute('placeholder', 'e.g. 0.1');
      await expect(page.locator('[data-slot="span-filter-max-duration"]')).toHaveAttribute('placeholder', 'e.g. 100');
      await expect(page.locator('[data-slot="span-filter-tag-value"]')).toBeDisabled();
      await expect(clear).toHaveAttribute('aria-label', 'Clear filters button');
      await expect(page.locator('[data-slot="span-filter-matches-only"]')).toHaveAttribute('aria-label', 'Show matches only switch');
      await expect(prev).toHaveAttribute('aria-label', 'Prev result button');
      await expect(next).toHaveAttribute('aria-label', 'Next result button');
      await expect(clear).toBeDisabled();
      await expect(prev).toBeDisabled();
      await expect(next).toBeDisabled();
      await expect(summary).toHaveText('4 spans');
      await expect(summary).toHaveAttribute('data-matches', '0');

      // Service 过滤产生结果集，两处 Prev/Next 与顶部工具栏共用匹配索引。
      await page.locator('[data-slot="span-filter-service"]').selectOption('collector');
      await expect(active).toHaveAttribute('data-active', 'true');
      await expect(active).toHaveText('已设置');
      await expect(summary).toHaveText('2 matches');
      await expect(summary).toHaveAttribute('data-matches', '2');
      await expect(prev).toBeEnabled();
      await expect(next).toBeEnabled();
      await expect(toolbar).toHaveText('1/2 matches');
      await next.click();
      await expect(toolbar).toHaveText('2/2 matches');
      await prev.click();
      await expect(toolbar).toHaveText('1/2 matches');

      // Show matches only 收窄可见集合，导航索引仍相对可见集合。
      await page.locator('[data-slot="span-filter-matches-only"]').check();
      await expect(summary).toHaveText('2 matches');
      if (width === 1600) {
        await expect.poll(async () => page.locator('[role="dialog"] [data-index]').evaluateAll(
          es => es.filter(e => getComputedStyle(e).display !== 'none').length), { timeout: 5_000 })
          .toBeGreaterThan(0);
        await expect.poll(async () => page.locator('[role="dialog"] [data-index]').count(),
          { timeout: 5_000 }).toBe(2);
      }
      await page.locator('[data-slot="span-filter-matches-only"]').uncheck();

      // 条件之间是 AND：collector + ES /_search 只剩一个 span。
      await page.locator('[data-slot="span-filter-operation"]').selectOption('ES /_search');
      await expect(summary).toHaveText('1 matches');
      await expect(toolbar).toHaveText('1/1 matches');
      await clear.click();
      await expect(active).toHaveAttribute('data-active', 'false');
      await expect(summary).toHaveText('4 spans');
      await expect(clear).toBeDisabled();
      await expect(prev).toBeDisabled();

      // 不可能的 Duration 下限给 0 results，按钮不误导用户。
      await page.locator('[data-slot="span-filter-min-duration"]').fill('999999');
      await expect(summary).toHaveText('0 matches');
      await expect(summary).toHaveAttribute('data-matches', '0');
      await expect(prev).toBeDisabled();
      await expect(next).toBeDisabled();
      await clear.click();
      await page.locator('[data-slot="span-filter-max-duration"]').fill('10');
      await expect(summary).toHaveText('2 matches'); // 2.29ms 与 8ms
      await clear.click();

      // Tags key/value 级联，且与自由文本搜索共用 AND 语义。
      await page.locator('[data-slot="span-filter-tag-key"]').selectOption('http.response_status_code');
      await expect(page.locator('[data-slot="span-filter-tag-value"]')).toBeEnabled();
      expect(await page.locator('[data-slot="span-filter-tag-value"] option').evaluateAll(es => es.map(e => (e as HTMLOptionElement).value)))
        .toEqual(['', '200', '500']);
      await page.locator('[data-slot="span-filter-tag-value"]').selectOption('500');
      await expect(summary).toHaveText('1 matches');
      const search = page.getByPlaceholder('Search service, operation, attributes...');
      await search.fill('writer');
      await expect(summary).toHaveText('0 matches');
      await clear.click();
      await expect(summary).toHaveText('2 matches'); // 仍受自由文本搜索约束
      await page.locator('[aria-label="Clear search"]').click();
      await expect(summary).toHaveText('4 spans');
      await expect(active).toHaveAttribute('data-active', 'false');

      // 窄屏标题不再被挤成 6px 单字竖排；两视口都不横向溢出。
      if (width === 390) {
        expect(await page.locator('[role="dialog"] h3').first().evaluate(e => e.getBoundingClientRect().width))
          .toBeGreaterThan(200);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(VISIBLE_STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 第一百六十二批：Metrics Query 补齐 Grafana Explore 式 Query history。
 * 真实 Grafana 12.2 的 explore.bf3d9a70cdfcc91fa967.js 有
 * `Query history` / `Starred` / `Filter history` / `Search queries` /
 * `Newest first` / `Star query` / `Unstar query` / `Run query` /
 * `Delete query` / `Close query history` 口径；这里按同一组控件与语义实现。
 */
test('Metrics Query 的 Query history 记录、检索、星标与重跑', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"},{"id":"app-b","name":"应用 B"}],"total":2}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","otelcol_exporter_queue_size"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["collector"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: JSON.stringify({ data: [{ metric: 'go_goroutines',
      labels: { __name__: 'go_goroutines' }, values: [{ timeUnixMilli: String(Date.now()), value: 7 }] }] }) }));

  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&q=go_goroutines');
      const toggle = page.locator('[data-slot="query-history-toggle"]');
      const count = page.locator('[data-slot="query-history-count"]');
      const dialog = page.locator('[data-slot="query-history-dialog"]');
      const items = page.locator('[data-slot="query-history-item"]');
      const summary = page.locator('[data-slot="query-history-summary"]');
      await expect(toggle).toBeVisible({ timeout: 15_000 });
      // 深链恢复的 silent 重查不写历史
      await expect(count).toHaveText('0');
      await toggle.click();
      await expect(dialog).toHaveAttribute('role', 'dialog');
      await expect(page.locator('[data-slot="query-history-search"]')).toHaveAttribute('placeholder', 'Search queries');
      await expect(page.locator('[data-slot="query-history-sort"]')).toHaveValue('newest');
      await expect(page.locator('[data-slot="query-history-filters"]')).toContainText('Filter history');
      await expect(page.locator('[data-slot="query-history-app"]')).toContainText('应用');
      await expect(page.locator('[data-slot="query-history-empty"]')).toContainText('运行一次查询');
      await expect(page.locator('[data-slot="query-history-clear"]')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);

      const run = page.locator('[data-slot="metric-query-bar"] button').filter({ hasText: 'Run Query' }).first();
      await run.click();
      await expect(count).toHaveText('1');
      await page.locator('input[aria-label="指标名称"]').fill('otelcol_exporter_queue_size');
      await run.click();
      await expect(count).toHaveText('2');
      await toggle.click();
      await expect(items).toHaveCount(2);
      await expect(summary).toHaveAttribute('data-count', '2');
      await expect(page.locator('[data-slot="query-history-group"]').first()).toHaveAttribute('data-group', 'today');
      await expect(items.first().locator('code')).toContainText('otelcol_exporter_queue_size');
      await expect(items.first().locator('[data-slot="query-history-star"]')).toHaveAttribute('aria-label', 'Star query');
      await expect(items.first().locator('[data-slot="query-history-run"]')).toHaveAttribute('aria-label', 'Run query');
      await expect(items.first().locator('[data-slot="query-history-delete"]')).toHaveAttribute('aria-label', 'Delete query');

      await page.locator('[data-slot="query-history-search"]').fill('queue');
      await expect(items).toHaveCount(1);
      await expect(summary).toHaveAttribute('data-count', '1');
      await page.locator('[data-slot="query-history-search"]').fill('nomatch');
      await expect(page.locator('[data-slot="query-history-empty"]')).toContainText('没有匹配');
      await page.locator('[data-slot="query-history-search"]').fill('');
      await page.locator('[data-slot="query-history-star"]').first().click();
      await expect(items.first()).toHaveAttribute('data-starred', 'true');
      await expect(items.first().locator('[data-slot="query-history-star"]')).toHaveAttribute('aria-label', 'Unstar query');
      await page.locator('[aria-label="Query history views"] [role="tab"]').nth(1).click();
      await expect(items).toHaveCount(1);
      await expect(summary).toHaveAttribute('data-tab', 'starred');
      await page.locator('[aria-label="Query history views"] [role="tab"]').first().click();
      await page.locator('[data-slot="query-history-sort"]').selectOption('oldest');
      await expect(items.first().locator('code')).toContainText('go_goroutines');
      await page.locator('[data-slot="query-history-sort"]').selectOption('newest');

      // 重跑一条历史：抽屉关闭、URL 与编辑器口径一致，同口径不重复入历史。
      await page.locator('[data-slot="query-history-run"]').first().click();
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(/q=otelcol_exporter_queue_size/);
      await expect(page.locator('input[aria-label="指标名称"]')).toHaveValue('otelcol_exporter_queue_size');
      await expect(count).toHaveText('2');
      await page.reload();
      await expect(toggle).toBeVisible({ timeout: 15_000 });
      await expect(count).toHaveText('2');

      // Code 模式的历史记录带 mode=code，重跑后回到 Code 编辑器。
      await page.locator('[data-slot="metric-query-mode"] [data-mode="code"]').click();
      await page.locator('[data-slot="metric-query-expr"]').fill('max(go_goroutines)');
      await page.locator('[data-slot="metric-query-code-run"]').click();
      await expect(count).toHaveText('3');
      await toggle.click();
      await expect(items.first()).toHaveAttribute('data-mode', 'code');
      await expect(items.first().locator('code')).toHaveText('max(go_goroutines)');
      await page.locator('[data-slot="query-history-run"]').first().click();
      await expect(page.locator('[data-slot="metric-query-expr"]')).toHaveValue('max(go_goroutines)');
      await expect(page).toHaveURL(/queryMode=code/);
      await expect(count).toHaveText('3');

      // 按 Application 隔离：切到另一个 App 后不显示原 App 的记录。
      await page.locator('[data-slot="app-filter-select"]').selectOption('app-b');
      await expect(count).toHaveText('0');
      await page.locator('[data-slot="app-filter-select"]').selectOption('app-a');
      await expect(count).toHaveText('3');
      await toggle.click();
      await expect(page.locator('[data-slot="query-history-app"]')).toHaveText('应用 A');
      await page.locator('[data-slot="query-history-delete"]').first().click();
      await expect(items).toHaveCount(2);
      await page.locator('[data-slot="query-history-clear"]').click();
      await expect(items).toHaveCount(0);
      await expect(summary).toHaveAttribute('data-count', '0');
      await expect(page.locator('[data-slot="query-history-empty"]')).toContainText('运行一次查询');
      await expect(page.locator('[data-slot="query-history-clear"]')).toBeDisabled();
      await page.locator('[data-slot="query-history-dialog"] button[aria-label="Close"]').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 第一百六十三批：补齐 Grafana 12.2 的 ctrl+k 命令面板。
 * 真实 Grafana 证据：输入框 role=combobox / aria-controls=kbar-listbox /
 * aria-activedescendant=kbar-listbox-item-N / placeholder "Search or jump to..."，
 * listbox + option、Actions/Pages 分组、ArrowDown 移动高亮、Esc 关闭。
 */
test('ctrl+k 命令面板检索、键盘导航与跨页动作', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/traces');
      await expect(page.locator('nav').first()).toBeVisible({ timeout: 15_000 });
      const palette = page.locator('[data-slot="command-palette"]');
      const input = page.locator('[data-slot="command-palette-input"]');
      const listbox = page.locator('[data-slot="command-palette-listbox"]');
      const options = page.locator('[data-slot="command-palette-option"]');
      await page.keyboard.press('Control+k');
      await expect(palette).toHaveAttribute('role', 'dialog');
      await expect(input).toHaveAttribute('role', 'combobox');
      await expect(input).toHaveAttribute('aria-expanded', 'true');
      await expect(input).toHaveAttribute('aria-controls', 'command-palette-listbox');
      await expect(input).toHaveAttribute('placeholder', 'Search or jump to...');
      await expect(listbox).toHaveAttribute('role', 'listbox');
      expect(Number(await listbox.getAttribute('data-count'))).toBeGreaterThan(8);
      for (const g of ['Actions', 'Management', 'Observability']) {
        await expect(page.locator(`[data-slot="command-palette-group"][data-group="${g}"]`)).toBeVisible();
      }
      await expect(options.filter({ hasText: 'Traces' })).toHaveCount(1);
      expect(await options.evaluateAll(es => es.filter(e => e.getAttribute('aria-selected') === 'true').length)).toBe(1);
      const active = await input.getAttribute('aria-activedescendant');
      expect(active).toMatch(/^command-palette-option-/);

      await input.fill('config');
      expect(Number(await listbox.getAttribute('data-count'))).toBeGreaterThanOrEqual(2);
      const before = await input.getAttribute('aria-activedescendant');
      await page.keyboard.press('ArrowDown');
      expect(await input.getAttribute('aria-activedescendant')).not.toBe(before);
      await page.keyboard.press('ArrowUp');
      expect(await input.getAttribute('aria-activedescendant')).toBe(before);
      await input.fill('zzzz-no-command');
      await expect(page.locator('[data-slot="command-palette-empty"]')).toHaveText('No commands found');
      await input.fill('traces');
      await page.keyboard.press('Enter');
      await expect(palette).toHaveCount(0);
      await expect(page).toHaveURL(/\/ui\/traces/);

      // 主题动作随当前主题改变文案，并真实切换 html.dark
      await page.keyboard.press('Control+k');
      await input.fill('theme');
      await expect(options).toHaveCount(1);
      await expect(options.first()).toContainText(dark ? 'Switch to light theme' : 'Switch to dark theme');
      await page.keyboard.press('Enter');
      await expect(page.locator('html.dark')).toHaveCount(dark ? 0 : 1);
      await page.keyboard.press('Control+k');
      await input.fill('theme');
      await page.keyboard.press('Enter');
      await expect(page.locator('html.dark')).toHaveCount(dark ? 1 : 0);

      // 侧栏触发按钮与 Esc 焦点归还（宽屏）；窄屏同样用 Esc 关闭
      const trigger = page.locator('[data-slot="command-palette-trigger"]');
      if (width === 1600) {
        await trigger.click();
        await expect(input).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);
        expect(await trigger.evaluate(e => e === document.activeElement)).toBe(true);
      } else {
        await page.keyboard.press('Control+k');
        await expect(input).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);
      }

      // Open Query history：跨页意图事件 + 目标页挂载后的一次性消费
      await page.keyboard.press('Control+k');
      await input.fill('query history');
      await expect(page.locator('[data-command-id="action-history"]')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-slot="query-history-dialog"]')).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveURL(/\/ui\/metrics/);
      await page.locator('[data-slot="query-history-dialog"] button[aria-label="Close"]').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 第一百六十五批：Metrics Query 页的多视口交互/布局审计（不新增功能）。
 * 真实浏览器逐视口量点击目标、横向溢出、对比度、浮层几何与长表达式截断；
 * 覆盖上两批新增的 Query history 抽屉与 ctrl+k 命令面板，以及 125% 缩放。
 */
test('Metrics Query 多视口点击目标、对比度与浮层几何审计', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const AUDIT = () => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element): number[] => { let n: Element | null = e;
      while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
      return [255, 255, 255]; };
    const r = document.querySelector('[data-slot="command-palette"],[data-slot="query-history-dialog"]')?.getBoundingClientRect();
    return {
      sw: document.documentElement.scrollWidth, iw: innerWidth,
      tiny: [...document.querySelectorAll('button,select,input')]
        .filter(e => { const q = e.getBoundingClientRect(); return q.width > 0 && q.height > 0 && (q.height < 24 || q.width < 24); })
        .map(e => e.getAttribute('data-slot') || e.getAttribute('aria-label') || e.textContent?.trim().slice(0, 20)),
      dialog: r ? { x: r.x, w: r.width, bottom: r.bottom, vh: innerHeight } : null,
      footer: (() => { const f = document.querySelector('[data-slot="command-palette-footer"],[data-slot="query-history-clear"]');
        return f ? Math.round(f.getBoundingClientRect().bottom) : null; })(),
    };
  };
  const audit = async (tag: string, width: number) => {
    const s = await page.evaluate(AUDIT);
    expect(s.tiny, `${tag} 点击目标 ≥24px`).toEqual([]);
    expect(s.sw, `${tag} 无横向溢出`).toBeLessThanOrEqual(width + 2);
    expect(await page.evaluate(STATE_CONTRAST), `${tag} 可见文本达 AA`).toEqual([]);
    if (s.dialog) {
      expect(s.dialog.x).toBeGreaterThanOrEqual(0);
      expect(s.dialog.w).toBeLessThanOrEqual(width + 2);
      expect(s.dialog.bottom).toBeLessThanOrEqual(s.dialog.vh + 2);
      expect(s.footer).toBeLessThanOrEqual(s.dialog.vh + 2);
    }
  };
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const [width, height, zoom] of [[390, 844, 1], [1280, 720, 1], [1600, 1000, 1], [1280, 720, 1.25]]) {
      const tag = `dark=${dark} ${width}x${height} zoom=${zoom}`;
      await page.setViewportSize({ width, height });
      await page.goto('/ui/metrics?tab=query&q=go_goroutines');
      await expect(page.locator('[data-slot="query-history-toggle"]')).toBeVisible({ timeout: 15_000 });
      if (zoom !== 1) await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, zoom);
      await audit(`${tag} base`, width);
      // 侧栏页脚两个既有小按钮不再需要测试豁免
      const themeBtn = page.getByRole('button', { name: 'Toggle theme' }).first();
      const box = await themeBtn.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(24);

      await page.locator('input[aria-label="指标名称"]').fill('http_server_request_duration_seconds_bucket_with_a_very_long_label_name_for_truncation');
      await page.locator('[data-slot="metric-query-bar"] button').filter({ hasText: 'Run Query' }).first().click();
      await page.locator('[data-slot="query-history-toggle"]').click();
      const code = page.locator('[data-slot="query-history-item"] code').first();
      await expect(code).toBeVisible();
      expect(await code.evaluate(e => e.scrollWidth > e.clientWidth && !!e.getAttribute('title'))).toBe(true);
      await audit(`${tag} history`, width);
      await page.locator('[data-slot="query-history-dialog"] button[aria-label="Close"]').click();

      await page.keyboard.press('Control+k');
      await expect(page.locator('[data-slot="command-palette"]')).toBeVisible();
      await audit(`${tag} palette`, width);
      await page.keyboard.press('Escape');
    }
  }
  expect(errors).toEqual([]);
});

/**
 * 第一百六十六批：Trace 详情的多视口交互/布局打磨（不新增功能）。
 * 真实浏览器审计 Span Filters 抽屉在 390/768/1024/1280/1600 与 125% zoom 下
 * 的点击目标、对比度、标题几何与面板边界；鸟瞰图细条是密集时间轴上的
 * 键盘可达标记（title + focus ring），单独豁免尺寸，其余控件一律 ≥24px。
 */
test('Trace 详情多视口点击目标、标题几何与过滤面板审计', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const TRACE = '63e038575a7a9c6471b531f0af899c94';
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const AUDIT = () => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0]!, +m[1]!, +m[2]!] : null; };
    const lum = (c: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const bg = (e: Element): number[] => { let n: Element | null = e;
      while (n) { const raw = getComputedStyle(n).backgroundColor, c = parse(raw);
        if (c && !/rgba?\([^)]*,\s*0\)|transparent/.test(raw)) return c; n = n.parentElement; }
      return [255, 255, 255]; };
    const h3 = document.querySelector('[role="dialog"] h3')?.getBoundingClientRect();
    const panel = document.querySelector('[data-slot="trace-span-filters-panel"]')?.getBoundingClientRect();
    return {
      sw: document.documentElement.scrollWidth, iw: innerWidth,
      tiny: [...document.querySelectorAll('button,select,input[type="checkbox"],input[type="text"],input[type="number"]')]
        .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.getAttribute('data-slot') !== 'trace-minimap-bar'; })
        .map(e => { const q = (e.tagName === 'INPUT' && (e as HTMLInputElement).type === 'checkbox' && e.closest('label')) || e;
          const r = q.getBoundingClientRect();
          return { h: Math.round(r.height), w: Math.round(r.width), t: e.getAttribute('data-slot') || e.getAttribute('aria-label') || '' }; })
        .filter(x => x.h < 24 || x.w < 24),
      h3: h3 ? { w: Math.round(h3.width), h: Math.round(h3.height) } : null,
      panel: panel ? { x: Math.round(panel.x), right: Math.round(panel.right) } : null,
      minimapKeyboard: [...document.querySelectorAll('[data-slot="trace-minimap-bar"]')]
        .every(e => e.tagName === 'BUTTON' && !!e.getAttribute('title') && /focus-visible:ring/.test(e.className)),
    };
  };
  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const [width, height, zoom] of [[390, 844, 1], [768, 1024, 1], [1024, 768, 1], [1280, 720, 1.25], [1600, 1000, 1]]) {
      const tag = `dark=${dark} ${width}x${height} zoom=${zoom}`;
      await page.setViewportSize({ width, height });
      await page.goto(`/ui/traces?traceID=${TRACE}`);
      await expect(page.locator('[data-slot="trace-span-filters-toggle"]')).toBeVisible({ timeout: 15_000 });
      // DetailDrawer slides in for 250ms; toBeVisible resolves while the
      // transform is still in flight, so geometry audits must wait for CSS
      // animations to settle rather than measure a translated drawer.
      // Infinite animations (the status dot's animate-pulse) never finish.
      await page.evaluate(async () => {
        const finite = document.getAnimations().filter(a => {
          const iterations = a.effect?.getTiming().iterations;
          return Number.isFinite(iterations) && a.playState === 'running';
        });
        await Promise.all(finite.map(a => a.finished.catch(() => {})));
      });
      if (zoom !== 1) await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, zoom);
      let s = await page.evaluate(AUDIT);
      expect(s.tiny, `${tag} 点击目标 ≥24px`).toEqual([]);
      expect(s.sw, `${tag} 无横向溢出`).toBeLessThanOrEqual(width + 2);
      expect(await page.evaluate(STATE_CONTRAST), `${tag} 可见文本达 AA`).toEqual([]);
      expect(s.minimapKeyboard, `${tag} 鸟瞰图细条键盘可达`).toBe(true);
      if (width < 1280) expect(s.h3 && s.h3.w >= 250 && s.h3.h <= 60, `${tag} 窄屏标题不被挤窄`).toBe(true);
      await page.locator('[data-slot="trace-span-filters-toggle"]').click();
      await expect(page.locator('[data-slot="trace-span-filters-panel"]')).toBeVisible();
      s = await page.evaluate(AUDIT);
      expect(s.tiny, `${tag} 展开态点击目标 ≥24px`).toEqual([]);
      expect(s.panel && s.panel.x >= 0 && s.panel.right <= width + 2, `${tag} 过滤面板不越界`).toBe(true);
      expect(await page.evaluate(STATE_CONTRAST), `${tag} 展开态可见文本达 AA`).toEqual([]);
    }
  }
  expect(errors).toEqual([]);
});

/**
 * 第一百六十七批：补齐 Grafana Explore 的 Split 双查询面板。
 * 真实 Grafana 12.2 证据：Split 按钮 aria-label="Split the pane"，
 * 打开后 URL panes 变成两份独立 queries/range，右栏有
 * "Close split pane"；本批让 B 栏独立持有查询/可视化状态与 URL 键，
 * 且 _bucket 指标在两栏都走热力图（同类型指标不混用图表语义）。
 */
test('Metric Query 的 Split 双面板独立查询、热力图语义与还原', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: '{"apps":[{"id":"app-a","name":"应用 A"}],"total":1}' }));
  await page.route('**/api/v2/observability/metrics/names**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["go_goroutines","otelcol_exporter_queue_size","http_server_request_body_size_bucket"]}' }));
  await page.route('**/api/v2/observability/metrics/labels**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["le","service_name"]}' }));
  await page.route('**/api/v2/observability/metrics/labels/*/values**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"data":["collector"]}' }));
  await page.route('**/api/v2/observability/metrics/query_range**', route => {
    const metric = new URL(route.request().url()).searchParams.get('metric') || 'go_goroutines';
    const now = Date.now();
    const times = Array.from({ length: 5 }, (_, i) => now - (4 - i) * 15000);
    const data = metric.endsWith('_bucket')
      ? ['0.5', '5', '+Inf'].map((le, li) => ({ metric, labels: { __name__: metric, le },
        values: times.map((t, i) => ({ timeUnixMilli: String(t), value: (li + 1) * (i + 1) })) }))
      : [{ metric, labels: { __name__: metric, service_name: 'collector' },
        values: times.map((t, i) => ({ timeUnixMilli: String(t), value: 10 + i })) }];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
  });

  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/ui/metrics?tab=query&q=go_goroutines');
      const toggle = page.locator('[data-slot="metric-split-toggle"]');
      const paneA = page.locator('[data-slot="metric-split-pane"][data-pane="a"]');
      const paneB = page.locator('[data-slot="metric-split-pane"][data-pane="b"]');
      await expect(toggle).toHaveAttribute('aria-label', 'Split the pane');
      await expect(page.locator('[data-slot="metric-split-pane"]')).toHaveCount(0);
      await toggle.click();
      await expect(paneB).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-slot="metric-split-layout"]')).toBeVisible();
      await expect(page.locator('[data-slot="metric-split-close"]')).toHaveAttribute('aria-label', 'Close split pane');
      await expect(page).toHaveURL(/split=1/);
      await expect(page).toHaveURL(/q2=go_goroutines/);
      await expect(paneA.locator('[data-slot="metric-split-pane-label"]')).toHaveText('A · 主查询');
      await expect(paneB.locator('[data-slot="metric-split-pane-label"]')).toHaveText('B · 独立查询');
      await expect(paneB.locator('input[aria-label="指标名称"]')).toHaveValue('go_goroutines');
      const boxes = await page.locator('[data-slot="metric-split-pane"]').evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().x)));
      expect(width >= 1280 ? boxes[0]! < boxes[1]! : boxes[0] === boxes[1]).toBe(true);

      // B 栏显式提交只写 q2，A 栏的 q 不动
      await paneB.locator('input[aria-label="指标名称"]').fill('otelcol_exporter_queue_size');
      await paneB.locator('button').filter({ hasText: 'Run Query' }).first().click();
      await expect(page).toHaveURL(/q2=otelcol_exporter_queue_size/);
      await expect(page).toHaveURL(/q=go_goroutines/);
      await expect(paneA.locator('input[aria-label="指标名称"]')).toHaveValue('go_goroutines');
      await expect(paneB.locator('[data-slot="metric-split-result-toolbar"]')).toContainText('Found 1 series');
      // A 栏显式提交只写 q，q2 不动
      await paneA.locator('input[aria-label="指标名称"]').fill('otelcol_exporter_queue_size');
      await paneA.locator('button').filter({ hasText: 'Run Query' }).first().click();
      await expect(page).toHaveURL(/q=otelcol_exporter_queue_size/);
      await expect(page).toHaveURL(/q2=otelcol_exporter_queue_size/);
      // B 栏 _bucket 走热力图，A 栏非桶指标仍是折线
      await paneB.locator('input[aria-label="指标名称"]').fill('http_server_request_body_size_bucket');
      await paneB.locator('button').filter({ hasText: 'Run Query' }).first().click();
      await expect(paneB.locator('[data-slot="bucket-heatmap"]')).toBeVisible();
      await expect(paneB.locator('[data-slot="chart-canvas"]')).toHaveCount(0);
      await expect(paneA.locator('[data-slot="bucket-heatmap"]')).toHaveCount(0);
      await expect(paneA.locator('[data-slot="chart-canvas"] canvas')).toHaveCount(1);
      // 刷新还原双栏与两个查询；关闭后清掉 B 栏 URL 键
      await page.reload();
      await expect(paneB).toBeVisible({ timeout: 15_000 });
      await expect(paneB.locator('input[aria-label="指标名称"]')).toHaveValue('http_server_request_body_size_bucket');
      await expect(paneA.locator('input[aria-label="指标名称"]')).toHaveValue('otelcol_exporter_queue_size');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
      await page.locator('[data-slot="metric-split-close"]').click();
      await expect(paneB).toHaveCount(0);
      await expect(page).not.toHaveURL(/split=1/);
      await expect(page).not.toHaveURL(/q2=/);
    }
  }
});

/**
 * 第一百六十八批复验：W3C 传播串起来的跨组件自监控 trace，
 * 在 Trace 详情的 Timeline / Graph / Statistics 三个分析视图里
 * 必须保持同一份 service 与父子链口径（不依赖线上真实数据）。
 */
test('Trace 详情跨组件 trace 的 Timeline / Graph / Statistics 口径', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tid = 'ccdd001122334455ccdd001122334455';
  const now = Date.now() * 1_000_000;
  const span = (id: string, parent: string, name: string, kind: string, svc: string,
    offsetMs: number, durationMs: number) => ({
    traceId: tid, spanId: id, parentSpanId: parent, name, kind,
    startTimeUnixNano: String(now + offsetMs * 1_000_000),
    endTimeUnixNano: String(now + (offsetMs + durationMs) * 1_000_000),
    serviceName: svc, status: { code: 'STATUS_CODE_UNSET' }, attributes: [],
  });
  // 真实链路形状：ingress → controller SERVER → controller CLIENT →
  // query-api SERVER（两次桥调用），外加一条从同一 traceparent 派生的
  // all-in-one customcol SERVER；共 8 spans / 3 services / 1 条跨服务依赖。
  const fixture = {
    traceId: tid, durationNano: '90000000', spanCount: 8, serviceCount: 3,
    rootServiceName: 'controller', rootSpanName: 'GET /api/v2/observability/traces/services',
    spans: [
      span('c1', 'ingress-root', 'GET /api/v2/observability/traces/services', 'SPAN_KIND_SERVER', 'controller', 0, 9),
      span('c2', 'c1', 'POST /internal/v1/query', 'SPAN_KIND_CLIENT', 'controller', 1, 9),
      span('q1', 'c2', 'POST /internal/v1/query', 'SPAN_KIND_SERVER', 'query-api', 1.5, 8),
      span('c3', 'ingress-root', 'GET /api/v2/observability/traces', 'SPAN_KIND_SERVER', 'controller', 30, 35),
      span('c4', 'c3', 'POST /internal/v1/query', 'SPAN_KIND_CLIENT', 'controller', 30.5, 34),
      span('q2', 'c4', 'POST /internal/v1/query', 'SPAN_KIND_SERVER', 'query-api', 31, 33),
      span('c5', 'ingress-root', 'GET /api/v2/tenants', 'SPAN_KIND_SERVER', 'controller', 70, 1),
      span('u1', 'ingress-root', 'GET /api/v2/observability/traces/services', 'SPAN_KIND_SERVER', 'customcol', 75, 12),
    ],
  };
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [fixture], total: 1 }) });
    }
    if (/^\/api\/v2\/observability\/traces\/[^/]+$/.test(u.pathname)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-1","name":"alpha"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));

  for (const dark of [false, true]) {
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    for (const width of [390, 1600]) {
      await page.setViewportSize({ width, height: 950 });
      await page.goto(`/ui/traces?traceID=${tid}`);
      await expect(page.locator('[data-slot="trace-span-filters"]')).toBeVisible({ timeout: 15_000 });
      // DetailDrawer 有 250ms slide-in；几何/文本断言等有限次 CSS 动画结束。
      await page.evaluate(async () => {
        const finite = document.getAnimations().filter(a => Number.isFinite(a.effect?.getTiming().iterations));
        await Promise.all(finite.map(a => a.finished.catch(() => {})));
      });
      const body = page.locator('body');
      await expect(body).toContainText('8 spans');
      await expect(body).toContainText('POST /internal/v1/query');
      await expect(body).toContainText('query-api');
      if (width >= 1280) {
        await expect(body).toContainText('3 services');
        await expect(body).toContainText('customcol');
      }
      await page.locator('#trace-view-tab-graph').click();
      await expect(body).toContainText('3 services · 1 dependencies');
      await expect(body).toContainText('controller(5)');
      await expect(body).toContainText('query-api(2)');
      await page.locator('#trace-view-tab-statistics').click();
      await expect(body).toContainText('query-api');
      await expect(body).toContainText('controller');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
    }
  }
});

/**
 * 第一百七十批：远端父 span 不在本后端时，列表与详情必须用同一套根定义，
 * 不能让列表退化成 unknown :: unknown（真实探针复现见 docs 同批节）。
 */
test('Trace 列表与详情共用远端父 span 的根口径', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tid = 'ddeeff0011223344ddeeff0011223344';
  const now = Date.now() * 1_000_000;
  const span = (id: string, parent: string, name: string, kind: string, svc: string, offset: number) => ({
    traceId: tid, spanId: id, parentSpanId: parent, name, kind,
    startTimeUnixNano: String(now + offset * 1_000_000),
    endTimeUnixNano: String(now + (offset + 5) * 1_000_000),
    serviceName: svc, status: { code: 'STATUS_CODE_UNSET' }, attributes: [],
  });
  // remote-parent 不在本 trace：所有 span 的 parentSpanId 非空。
  const fixture = {
    traceId: tid, durationNano: '20000000', spanCount: 3, serviceCount: 2,
    spans: [
      span('s1', 'remote-parent', 'GET /api/v2/observability/traces/services', 'SPAN_KIND_SERVER', 'controller', 0),
      span('s2', 's1', 'POST /internal/v1/query', 'SPAN_KIND_CLIENT', 'controller', 1),
      span('s3', 's2', 'elasticsearch.search', 'SPAN_KIND_CLIENT', 'query-api', 2),
    ],
  };
  await page.route('**/api/v2/observability/traces**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/v2/observability/traces') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ traces: [fixture], total: 1 }) });
    }
    if (/^\/api\/v2\/observability\/traces\/[^/]+$/.test(u.pathname)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' });
  });
  await page.route('**/api/v2/apps**', route => route.fulfill({ status: 200,
    contentType: 'application/json', body: '{"apps":[{"id":"app-1","name":"alpha"}],"total":1}' }));
  await page.route('**/api/v2/observability/admin/disk-usage/daily**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"points":[]}' }));

  for (const [width, dark] of [[1440, false], [1440, true], [390, false]] as const) {
    await page.setViewportSize({ width, height: 950 });
    await page.addInitScript(d => localStorage.setItem('userTheme', d ? 'dark' : 'light'), dark);
    await page.goto('/ui/traces?service=controller');
    const row = page.locator('[data-slot="trace-list-row"]').first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText('controller');
    await expect(row).toContainText('GET /api/v2/observability/traces/services');
    await expect(row).not.toContainText('unknown');
    await row.click();
    const header = page.locator('[role="dialog"] h3').first();
    await expect(header).toBeVisible({ timeout: 15_000 });
    await expect(header).toContainText('controller');
    await expect(header).toContainText('GET /api/v2/observability/traces/services');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 2);
    await expect.poll(async () => await page.evaluate(STATE_CONTRAST), { timeout: 5_000 }).toEqual([]);
  }
});
