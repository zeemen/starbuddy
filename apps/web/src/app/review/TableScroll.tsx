// 审核台表格的横向滚动区（specs/table-scroll-focus）：表里没有链接或控件时，有的浏览器键盘进不了滚动区，读屏软件也读不出名称。
// 名称引用表格自己的 <caption>（captionId 在一页里不重复）。每行都有链接或控件的表格不用它，免得多一个 Tab 停靠点。
import type { ReactNode } from 'react';

export function TableScroll({ captionId, children }: { captionId: string; children: ReactNode }) {
  return <div className="table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>{children}</div>;
}
