// 学生本人的“我的数据”页（B16 本人入口 PR 3，开关 self_data_rights）：满 14 周岁的学生在学生模式里导出自己的数据、申请删除自己的档案
// （二次确认、冷静期倒计时、本人撤回、执行后的回执）。只给学生本人（requireOwnStudent）；是否满 14 周岁由 BFF 与库函数判断：
// 本人删除申请列表 404（不满 14 周岁、出生年月为空、BFF 开关关）时整页 404，与不存在同一个结果，页面不推断年龄。
// 满 14 周岁之后又失去资格（出生年月被改、账号停用）但还有本人发起的申请时，列表仍是 200：照样能看状态、撤回（与 BFF 同一口径）。
// 文字一律来自 src/shell/copy.ts 的占位（面向学生的说明人写人审，必停）；关于学生的陈述一句也没有（规则 11）。
import { notFound, redirect } from 'next/navigation';
import { fetchOwnErasures } from '../lib/trust-api.ts';
import { DATA_RIGHTS, SELF_DATA, TRUST } from '../shell/copy.ts';
import { requireOwnStudent, requireTrust } from '../shell/guard.ts';
import { ErasurePanel, ExportPanel } from './DataPanels.tsx';
import { ErasureItem } from './DataRightsPage.tsx';
import { pickErasures } from './view.ts';

export async function SelfDataPage({ studentId }: { studentId: string }) {
  requireTrust('self_data_rights');
  const ps = await requireOwnStudent(studentId);
  const r = await fetchOwnErasures(ps.session);
  if (!r.ok && r.status === 401) redirect('/login');
  if (!r.ok && r.status === 404) notFound();
  const rows = r.ok ? pickErasures(r.value) : null;
  const now = Date.now();
  const csrf = ps.session.csrf;
  return (
    <main data-testid="self-data-page" data-trust-root="self-data">
      <p><a href={`/s/${studentId}/today`}>{TRUST.back}</a></p>
      <h1>{SELF_DATA.heading}</h1>

      <section aria-labelledby="self-export-heading">
        <h2 id="self-export-heading">{DATA_RIGHTS.exportHeading}</h2>
        <p className="muted">{SELF_DATA.exportNote}</p>
        <ExportPanel studentId={studentId} csrf={csrf} self />
      </section>

      <section aria-labelledby="self-erasure-heading">
        <h2 id="self-erasure-heading">{DATA_RIGHTS.erasureHeading}</h2>
        <p className="muted">{SELF_DATA.erasureNote}</p>
        <p className="muted" data-testid="self-erasure-guardian">{SELF_DATA.guardianNotice}</p>
        <ErasurePanel studentId={studentId} csrf={csrf} self />
        <h3>{SELF_DATA.requestsHeading}</h3>
        {!rows ? <p className="muted" data-unavailable="erasure">{TRUST.unavailable}</p>
          : rows.length === 0 ? <p className="muted" data-testid="erasure-none">{DATA_RIGHTS.none}</p>
            : <ul className="shell-list" data-testid="erasure-requests">{rows.map((x) => <ErasureItem key={x.request_id} row={x} studentId={studentId} csrf={csrf} now={now} side="self" />)}</ul>}
      </section>
    </main>
  );
}
