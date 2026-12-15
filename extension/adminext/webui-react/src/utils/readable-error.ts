/**
 * readableError — 后端错误信封的可读文案 vs 客户端异常的兜底文案
 *
 * apiClient 把网络/解析异常抛成没有 status 的对象（或 message: 'Request failed'），
 * 这类技术细节不上屏；带 status 的后端信封 message 属于操作者可行动的信息，照常展示。
 */
export function readableError(e: unknown, fallback: string): string {
  const err = e as { status?: number; message?: string };
  return typeof err.status === 'number' && err.message && err.message !== 'Request failed'
    ? err.message
    : fallback;
}
