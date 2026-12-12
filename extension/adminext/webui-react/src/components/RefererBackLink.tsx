/**
 * RefererBackLink — 下钻契约的消费方
 *
 * 对应 tapm-web 把来源压缩进 referer 再用返回按钮还原的做法
 * （`system/SystemList.tsx:187-193`、`span-detail/Detail.tsx:489-494`）。
 * 只有 URL 带合法站内 referer 时才渲染，作为 PageHeader 的 leading 插槽使用。
 */

import { Link } from 'react-router-dom';
import { resolveReferer } from '@/lib/drilldown';
import { useUrlState } from '@/hooks/useUrlState';

export function RefererBackLink() {
  const { searchParams } = useUrlState();
  const back = resolveReferer(searchParams);
  if (!back) return null;
  return (
    <Link
      to={back}
      data-slot="referer-back"
      aria-label="返回来源页"
      title="返回来源页"
      className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border border-line text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
    >
      <i className="fas fa-arrow-left text-xs" />
    </Link>
  );
}

export default RefererBackLink;
