import type { Page } from '@playwright/test';

/** 改动前用 CDP 采集的计算样式基线，作为视觉回归的期望值。 */
export const BASELINE = {
  shellBg: 'rgb(248, 250, 252)',
  shellPad: '32px',
  innerMaxW: '1152px',
  innerCls: 'mx-auto max-w-6xl space-y-5',
  titleColor: 'rgb(15, 23, 42)',
  cardBg: 'rgb(255, 255, 255)',
  cardBorder: 'rgb(226, 232, 240)',
  cardRadius: '10px',
  labelColor: 'rgb(100, 116, 139)',
  badgeRadius: '9999px',
};

/** PageShell（.min-h-full）+ variant="token" 页面的 10 项基线。 */
export async function collectBaseline(page: Page, title: string) {
  return page.evaluate(({ title }) => {
    const cs = (e: Element | null | undefined) => (e ? getComputedStyle(e) : null);
    const shell = document.querySelector('.min-h-full');
    const inner = shell?.firstElementChild;
    const h1 = [...document.querySelectorAll('h1')].find(x => x.textContent?.trim() === title);
    const card = [...document.querySelectorAll('div')].find(
      x => typeof x.className === 'string' && x.className.includes('rounded-ui') &&
        x.className.includes('border-line') && x.className.includes('bg-surface'));
    const label = [...document.querySelectorAll('*')].find(
      x => typeof x.className === 'string' && x.className.includes('text-ink-muted'));
    const badge = [...document.querySelectorAll('span')].find(
      x => x.className.includes('rounded-full') && x.className.includes('border'));
    return {
      shellBg: cs(shell)?.backgroundColor,
      shellPad: cs(shell)?.padding,
      innerMaxW: cs(inner)?.maxWidth,
      innerCls: inner?.className,
      titleColor: cs(h1)?.color,
      cardBg: cs(card)?.backgroundColor,
      cardBorder: cs(card)?.borderColor,
      cardRadius: cs(card)?.borderRadius,
      labelColor: cs(label)?.color,
      badgeRadius: cs(badge)?.borderRadius,
    };
  }, { title });
}

export type VisualBaseline = Record<string, string | undefined>;

/**
 * 非 PageShell 页面的通用视觉基线采集。
 * 这些页面由 MainLayout 的 .h-screen 提供 canvas 底色，标题是 PageHeader 的 h2，
 * 卡片用 rounded-xl/rounded-lg 而非 rounded-ui，因此不能套用 BASELINE 的 10 项。
 */
export async function collectVisualBaseline(page: Page): Promise<VisualBaseline> {
  return page.evaluate(() => {
    const cs = (e: Element | null | undefined) => (e ? getComputedStyle(e) : null);
    const shell = document.querySelector('.min-h-full') || document.querySelector('.h-screen') || document.body;
    const inner = shell?.firstElementChild;
    const heading = [...document.querySelectorAll('h1,h2')].find(
      h => typeof h.className === 'string' && h.className.includes('text-ink'));
    const card = [...document.querySelectorAll('div')].find(
      x => typeof x.className === 'string' && x.className.includes('bg-surface') &&
        x.className.includes('border-line'));
    const label = [...document.querySelectorAll('*')].find(
      x => typeof x.className === 'string' && x.className.includes('text-ink-muted'));
    const badge = [...document.querySelectorAll('span')].find(
      x => x.className.includes('rounded-full') && x.className.includes('border'));
    return {
      htmlClass: document.documentElement.className,
      shellBg: cs(shell)?.backgroundColor,
      shellPad: cs(shell)?.padding,
      innerMaxW: cs(inner)?.maxWidth,
      headingTag: heading?.tagName,
      headingText: heading?.textContent?.trim(),
      headingColor: cs(heading)?.color,
      cardBg: cs(card)?.backgroundColor,
      cardBorder: cs(card)?.borderColor,
      cardRadius: cs(card)?.borderRadius,
      labelColor: cs(label)?.color,
      badgeRadius: cs(badge)?.borderRadius,
    };
  });
}

/** 5 个主要页面改动前采集的稳定项；缺失项不纳入断言，避免用 undefined 伪造通过。 */
export const VISUAL_BASELINES: Record<string, VisualBaseline> = {
  '/ui/dashboard': {
    shellBg: 'rgb(248, 250, 252)', shellPad: '0px', innerMaxW: 'none',
    headingTag: 'H2', headingText: 'Dashboard Overview', headingColor: 'rgb(15, 23, 42)',
    cardBg: 'rgb(255, 255, 255)', cardBorder: 'rgb(226, 232, 240)', cardRadius: '12px',
    labelColor: 'rgb(100, 116, 139)',
  },
  '/ui/traces': {
    shellBg: 'rgb(248, 250, 252)', shellPad: '0px', innerMaxW: 'none',
    headingTag: 'H2', headingText: 'Traces', headingColor: 'rgb(15, 23, 42)',
    cardBg: 'rgb(255, 255, 255)', cardBorder: 'rgb(226, 232, 240)', cardRadius: '12px',
    labelColor: 'rgb(100, 116, 139)',
  },
  '/ui/instrumentation': {
    shellBg: 'rgb(248, 250, 252)', shellPad: '0px', innerMaxW: 'none',
    headingTag: 'H2', headingText: 'Instrumentation', headingColor: 'rgb(15, 23, 42)',
    cardBg: 'rgb(255, 255, 255)', cardBorder: 'rgba(226, 232, 240, 0.8)', cardRadius: '12px',
    labelColor: 'rgb(100, 116, 139)', badgeRadius: '9999px',
  },
  '/ui/logs': {
    shellBg: 'rgb(248, 250, 252)', shellPad: '0px', innerMaxW: 'none',
    headingTag: 'H2', headingText: '日志查询', headingColor: 'rgb(15, 23, 42)',
    cardBg: 'rgb(255, 255, 255)', cardBorder: 'rgb(226, 232, 240)', cardRadius: '8px',
  },
  '/ui/tenants': {
    shellBg: 'rgb(248, 250, 252)', shellPad: '0px', innerMaxW: 'none',
    headingTag: 'H2', headingText: 'Tenants', headingColor: 'rgb(15, 23, 42)',
    labelColor: 'rgb(100, 116, 139)',
  },
};
