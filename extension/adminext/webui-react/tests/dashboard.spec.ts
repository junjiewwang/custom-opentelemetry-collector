/**
 * Dashboard 概览区护栏 —— 覆盖「信号胶囊 → 图表 → Top5 → 下钻」信息层次。
 *
 * 用受控响应造出不同时间桶与不同接口，断言聚合口径、下钻 URL 与失败态；
 * 真实数据下的视觉与数值另由真实页面检查覆盖（见实施记录）。
 */

import { expect, test, type Page } from '@playwright/test';

const API_KEY = process.env.VERIFY_API_KEY || 'local-verify-key';

async function signIn(page: Page) {
  await page.addInitScript(key => {
    localStorage.setItem('otel_admin_remember_key', 'true');
    localStorage.setItem('otel_admin_api_key', key);
  }, API_KEY);
}

function mkTrace(id: string, name: string, startNano: number, error = false) {
  return {
    traceId: id,
    durationNano: '1000000',
    spanCount: 1,
    serviceCount: 1,
    rootServiceName: 'svc-a',
    rootSpanName: name,
    spans: [{
      traceId: id,
      spanId: 'span-' + id,
      name,
      kind: 'SPAN_KIND_SERVER',
      startTimeUnixNano: String(startNano),
      endTimeUnixNano: String(startNano + 1_000_000),
      serviceName: 'svc-a',
      status: error ? { code: 'STATUS_CODE_ERROR' } : undefined,
    }],
  };
}

const NOW_NANO = Date.now() * 1_000_000;
const TRACES = [
  mkTrace('aaa', '/v1/traces', NOW_NANO - 600_000_000_000),
  mkTrace('bbb', '/v1/traces', NOW_NANO - 500_000_000_000),
  mkTrace('ccc', '/v1/logs', NOW_NANO - 400_000_000_000),
  mkTrace('ddd', '/v1/metrics', NOW_NANO - 300_000_000_000, true),
];

test('Dashboard 概览区：聚合榜单、图表与下钻', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v2/observability/traces/services**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' }));
  await page.route('**/api/v2/observability/traces?**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ traces: TRACES, total: 4 }) }));
  await page.route('**/api/v2/observability/logs/stats**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":42,"severityCounts":{"info":40,"warn":2}}' }));

  await page.goto('/ui/dashboard');
  const overview = page.locator('[data-slot="observability-overview"]');
  await expect(overview).toBeVisible({ timeout: 10_000 });

  // 信号胶囊：数字来自真实响应聚合
  const pills = page.locator('[data-slot="overview-pill"]');
  await expect(pills).toHaveCount(4); // Traces / Logs / Warn / 异常 Trace
  await expect(page.locator('[data-slot="overview-pill"][data-metric="traces"]')).toContainText('4');
  await expect(page.locator('[data-slot="overview-pill"][data-metric="logs"]')).toContainText('42');
  await expect(page.locator('[data-slot="overview-pill"][data-metric="warn"]')).toContainText('2');
  await expect(page.locator('[data-slot="overview-pill"][data-metric="errors"]')).toContainText('1');

  // Top5 榜单按计数降序，进度条按最大值归一
  const items = page.locator('[data-slot="overview-top-item"]');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('/v1/traces');
  await expect(items.nth(0)).toContainText('2');
  const widths = await items.locator('div.h-full').evaluateAll(els => els.map(e => (e as HTMLElement).style.width));
  expect(widths[0]).toBe('100%');
  expect(widths[1]).toBe('50%');

  // 图表与卡壳
  await expect(page.locator('[data-slot="panel-card"]')).toHaveCount(2);
  await expect(overview.locator('canvas')).toHaveCount(1);
  expect(await overview.evaluate(el => el.scrollWidth > el.clientWidth), '概览区溢出').toBe(false);

  // 胶囊下钻与 Top 项下钻都带 referer 与 metric 上下文
  await page.locator('[data-slot="overview-pill"][data-metric="logs"]').click();
  await expect(page).toHaveURL(/\/ui\/logs\?/);
  await expect(page).toHaveURL(/service=svc-a/);
  await expect(page).toHaveURL(/metric=log_count/);
  // 返回来源页时保留全站共享的 app 筛选（URL 即状态），因此 href 允许带 app_id
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', /^\/ui\/dashboard(?:\?app_id=[^&]+)?$/);

  await page.goto('/ui/dashboard');
  await expect(page.locator('[data-slot="overview-top-item"]')).toHaveCount(3);
  await page.locator('[data-slot="overview-top-item"] button').first().click();
  await expect(page).toHaveURL(/\/ui\/traces\?/);
  await expect(page).toHaveURL(/operation=/);
  await expect(page).toHaveURL(/metric=top_operation/);
  // 返回来源页时保留全站共享的 app 筛选（URL 即状态），因此 href 允许带 app_id
  await expect(page.locator('[data-slot="referer-back"]')).toHaveAttribute('href', /^\/ui\/dashboard(?:\?app_id=[^&]+)?$/);
});

test('Dashboard 概览区：失败可见且可重试', async ({ page }) => {
  await signIn(page);
  let calls = 0;
  let fail = true;
  await page.route('**/api/v2/observability/traces/services**', route => {
    calls += 1;
    return fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom-overview"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"name":"svc-a"}]}' });
  });
  await page.route('**/api/v2/observability/traces?**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"traces":[],"total":0}' }));
  await page.route('**/api/v2/observability/logs/stats**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"totalCount":0}' }));

  await page.goto('/ui/dashboard');
  const banner = page.locator('[data-slot="overview-error"] [role="alert"]');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('boom-overview');
  const before = calls;
  await banner.getByRole('button', { name: '重试' }).click();
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThan(before);
  fail = false;
  await banner.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('[data-slot="observability-overview"]')).toBeVisible({ timeout: 10_000 });
});
