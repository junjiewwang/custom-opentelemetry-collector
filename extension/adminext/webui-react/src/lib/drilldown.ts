/**
 * 跨信号下钻契约
 *
 * 下钻链接集中在一处构造，统一携带 referer（来源页路由），使深链可分享、可回退；
 * 指标卡、图表点、表格行都通过同一组语义函数产出带上下文的跳转。
 *
 * 约定：
 * - 路径写法与 react-router 的 <Link to> / navigate 一致（不含 /ui basename）；
 * - referer 记录的是路由内路径（同样不含 basename），由 RefererBackLink 消费；
 * - 只接受站内相对路径，避免把外部 URL 当返回目标。
 */

import { encodeCustomRange } from '@/utils/metric';

/** 下钻查询参数名：页面侧只读写这些常量，不再各自拼字符串。 */
export const DRILLDOWN = {
  traceID: 'traceID',
  service: 'service',
  lookback: 'lookback',
  /** 图表点下钻携带的绝对起止时间（Unix ms） */
  start: 'start',
  end: 'end',
  /** 精确到预设或 custom_<start>_<end> 的时间范围，刷新后优先于 lookback */
  range: 'range',
  referer: 'referer',
  metric: 'metric',
  tab: 'tab',
  appID: 'app_id',
  serviceName: 'service_name',
} as const;

export type DrilldownParams = Record<string, string | number | boolean | undefined | null>;

/** 当前页面在路由内的 pathname + search，作为下钻来源标记。 */
export function currentReferer(): string {
  const { pathname, search } = window.location;
  // BrowserRouter basename="/ui"：剥掉前缀，否则跳回时会拼成 /ui/ui/...
  const route = pathname === '/ui' ? '/' : pathname.startsWith('/ui/') ? pathname.slice(3) : pathname;
  return route + search;
}

/** 构造下钻链接；空值跳过，referer 放在最后便于人工阅读 URL。 */
export function buildDrilldown(path: string, params: DrilldownParams = {}, from?: string | null): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  if (from) query.set(DRILLDOWN.referer, from);
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

/** 图表点下钻的 start/end 转成与 useTimeRange 一致的 custom 范围编码。 */
export function customRangeFromParams(params: URLSearchParams): string | null {
  const start = Number(params.get(DRILLDOWN.start));
  const end = Number(params.get(DRILLDOWN.end));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return encodeCustomRange(start, end);
}

/** 只接受站内相对路径，避免开放重定向。 */
export function resolveReferer(params: URLSearchParams | string | null): string | null {
  const value = typeof params === 'string'
    ? new URLSearchParams(params.replace(/^\?/, '')).get(DRILLDOWN.referer)
    : params?.get(DRILLDOWN.referer);
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;
  // 契约值是剥掉 basename 的站内路由（currentReferer 生成）；兼容历史/手工拼接的
  // /ui/... 形式，避免 <Link> 再加 basename 变成 /ui/ui/... 而落到兜底路由。
  const route = value === '/ui' ? '/' : value.startsWith('/ui/') ? value.slice(3) : value;
  return route.startsWith('//') ? null : route;
}

/** 日志 / 指标 → 直接打开某条 Trace 详情（TracesPage 消费 traceID）。 */
export const toTraceDetail = (traceID: string, from?: string | null) =>
  buildDrilldown('/traces', { [DRILLDOWN.traceID]: traceID }, from);

/** 指标 / 服务 → Trace 检索，按 service + lookback 预填筛选。 */
export const toTraces = (opts: { service?: string; lookback?: string }, from?: string | null) =>
  buildDrilldown('/traces', { [DRILLDOWN.service]: opts.service, [DRILLDOWN.lookback]: opts.lookback }, from);

/** Trace 详情 → Metrics 面板网格，按 service 预填变量。 */
export const toMetrics = (service: string, from?: string | null) =>
  buildDrilldown('/metrics', { [DRILLDOWN.service]: service }, from);

/** 服务列表 → 动态增强工作台。 */
export const toInstrumentation = (appID: string, serviceName: string, from?: string | null) =>
  buildDrilldown('/instrumentation', { [DRILLDOWN.appID]: appID, [DRILLDOWN.serviceName]: serviceName }, from);
