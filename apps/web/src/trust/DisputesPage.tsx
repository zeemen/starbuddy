// 异议状态页（冲刺 5-H 设计要点 2）：自己提出的异议与状态（BFF 按 0032 RLS 只给自己提出的，家长须有效绑定）。
// 类型、状态只按编码映射到占位；结论码不显示（没有文案，不能把编码直接给人看）；不显示验证任务、复核任务与原始事实引用。
// 撤回（sie-deletion-generation 3c）：还没有结束（待处理、验证中）的行带一张撤回表单，经 BFF 转洞察服务 insight.dispute_withdraw；
// 列表本身只有自己提出的，BFF 与洞察服务再各核一次“本人提出”。结果只显示“已撤回”或出错提示的占位文案。
import { randomUUID } from 'node:crypto';
import { notFound, redirect } from 'next/navigation';
import { ResultForm } from '../auth/ResultForm.tsx';
import { fetchDisputes } from '../lib/trust-api.ts';
import { DISPUTE, DISPUTE_KIND, DISPUTE_STATUS, DISPUTE_WITHDRAW_RESULT, TRUST } from '../shell/copy.ts';
import { trustEnabled } from '../shell/features.ts';
import { requireGuardian, requireOwnStudent, requireTrust } from '../shell/guard.ts';
import { sideBase } from './links.tsx';
import { withdrawDisputeAction } from './actions.ts';
import { newIdempotencyKey, pickDisputes, shanghaiDay, type Audience } from './view.ts';

/** 还没有结束、可以撤回的状态（与 0032 流转表的撤回起点一致） */
const WITHDRAWABLE = new Set(['open', 'verifying']);

export async function DisputesPage({ studentId, audience }: { studentId: string; audience: Audience }) {
  requireTrust('dispute');
  const ps = audience === 'student' ? await requireOwnStudent(studentId) : await requireGuardian(studentId);
  const r = await fetchDisputes(ps.session, studentId);
  if (!r.ok && r.status === 401) redirect('/login');
  if (!r.ok && r.status === 404) notFound();
  const rows = r.ok ? pickDisputes(r.value) : null;
  const base = sideBase(audience, studentId);
  return (
    <main data-testid="disputes-page" data-trust-root="disputes">
      <p><a href={audience === 'student' ? `${base}/today` : base}>{TRUST.back}</a></p>
      <h1>{DISPUTE.listHeading}</h1>
      {!rows ? <p className="muted" data-unavailable="disputes">{TRUST.unavailable}</p>
        : rows.length === 0 ? <p className="muted" data-testid="disputes-empty">{DISPUTE.empty}</p> : (
          // 手机宽度下按卡片排列（同“为什么”的证据表）：只改布局，格子里的文字不变（规则 11，specs/trust-tables-mobile）
          <table className="trust-table card-table" data-testid="disputes" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">{DISPUTE.colKind}</th><th scope="col" role="columnheader">{DISPUTE.colStatus}</th>
                <th scope="col" role="columnheader">{DISPUTE.colCreated}</th><th scope="col" role="columnheader">{DISPUTE.colResolved}</th>
                <th scope="col" role="columnheader">{DISPUTE.colClaim}</th>
                <th scope="col" role="columnheader">{DISPUTE.colAction}</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((d) => (
                <tr key={d.dispute_id} data-dispute-status={d.status} role="row">
                  <td role="cell" data-label={DISPUTE.colKind}>{DISPUTE_KIND[d.kind]}</td>
                  <td role="cell" data-label={DISPUTE.colStatus}>{DISPUTE_STATUS[d.status]}</td>
                  <td role="cell" data-label={DISPUTE.colCreated}><span data-value="date">{shanghaiDay(d.created_at)}</span></td>
                  <td role="cell" data-label={DISPUTE.colResolved}>{d.resolved_at ? <span data-value="date">{shanghaiDay(d.resolved_at)}</span> : null}</td>
                  <td role="cell" data-label={DISPUTE.colClaim}>{trustEnabled('why') ? <a href={`${base}/why/${d.claim_id}`}>{DISPUTE.openClaim}</a> : null}</td>
                  <td role="cell" data-label={DISPUTE.colAction}>
                    {WITHDRAWABLE.has(d.status) ? (
                      <ResultForm action={withdrawDisputeAction} labels={DISPUTE_WITHDRAW_RESULT} testId="dispute-withdraw" className="shell-form">
                        <input type="hidden" name="student" value={studentId} />
                        <input type="hidden" name="dispute" value={d.dispute_id} />
                        <input type="hidden" name="idempotency_key" value={newIdempotencyKey(randomUUID())} />
                        <input type="hidden" name="side" value={audience === 'student' ? 's' : 'family'} />
                        <input type="hidden" name="csrf" value={ps.session.csrf} />
                        <button type="submit">{DISPUTE.withdraw}</button>
                      </ResultForm>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </main>
  );
}
