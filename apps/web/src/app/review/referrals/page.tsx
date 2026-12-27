// 审核台 · 转介跟进（specs/t6-referral-record PR 2）：没跟进完的转介记录，最早的在前；领取、接手、标记结果。
// 可见范围：没有跟进权限的在职教研只看到汇总一句；有权限的看到列表，学生只有不透明指针；领取之后才给学生 ID（TakeForm），
// 领取人再点一次才给监护人手机号（ContactForm）。
// 这里没有学生说的话，也不写任何对学生状态的说法：记录只说明系统给过转介话术，误报很常见。
import { redirect } from 'next/navigation';
import { currentSession } from '../../../lib/review-session.ts';
import {
  REFERRAL_LIMIT, REFERRAL_OUTCOMES, REFERRAL_OUTCOME_LABEL, REFERRAL_RESULT_LABEL, REFERRAL_SOURCE_LABEL, formatTime, listReferrals,
} from '../../../lib/review.ts';
import { Worklist, WorklistForm } from '../Worklist.tsx';
import { resolveReferralAction } from '../actions.ts';
import { ReferralOverviewLine } from './ReferralOverviewLine.tsx';
import { ContactForm } from './ContactForm.tsx';
import { TakeForm } from './TakeForm.tsx';

export const dynamic = 'force-dynamic';

export default async function ReferralsPage() {
  const staff = await currentSession();
  if (!staff) redirect('/review/login');
  const r = await listReferrals(staff);
  if (!r.ok && r.problem.status === 401) redirect('/review/login');
  return (
    <main>
      <h1>转介跟进</h1>
      <p className="muted">
        学生在讲题对话或点点入口说到要找大人的事时，系统会给一句转介话术，并在这里留一条记录。系统没有保存学生说的话；记录只表示触发过，可能是误报。
      </p>
      <ReferralOverviewLine staff={staff} />
      <Worklist action={resolveReferralAction} labels={REFERRAL_RESULT_LABEL}>
      {!r.ok ? (
        <p className="review-result error" data-testid="referral-refused" data-code={r.problem.code}>
          {REFERRAL_RESULT_LABEL[r.problem.code] ?? REFERRAL_RESULT_LABEL['INTERNAL']}
        </p>
      ) : r.value.items.length === 0 ? (
        <p data-testid="referral-empty">没有待跟进的记录</p>
      ) : (
        <>
        <p className="muted">
          领取后显示学生 ID，领取的人和看过的人都会记录。结果标记后不能改。
          领取人可以再点一次查看监护人手机号，每次查看都会记录；只用来跟进这一条。起因也可能在家里，联系之前先想好找谁、怎么说。
          {r.value.items.length >= REFERRAL_LIMIT ? `这里只列最早的 ${REFERRAL_LIMIT} 条，处理完后会列出后面的。` : ''}
        </p>
        <div className="table-scroll">
          <table className="review-table" data-testid="referral-list">
            <caption>待跟进的转介记录（最早的在前）</caption>
            <thead>
              <tr>
                <th scope="col">第一次</th><th scope="col">最近一次</th><th scope="col">次数</th><th scope="col">入口</th>
                <th scope="col">学生指针</th><th scope="col">领取</th><th scope="col">跟进结果</th>
              </tr>
            </thead>
            <tbody>
              {r.value.items.map((x) => {
                const label = `${formatTime(x.first_at)} · ${REFERRAL_SOURCE_LABEL[x.source]} · ${x.student_ref}`;
                return (
                  <tr key={x.id} data-referral={x.id} data-state={x.mine ? 'mine' : x.taken ? 'taken' : 'open'}>
                    <td>{formatTime(x.first_at)}</td>
                    <td>{formatTime(x.last_at)}</td>
                    <td>{x.times}</td>
                    <td>{REFERRAL_SOURCE_LABEL[x.source]}</td>
                    <td><code>{x.student_ref}</code></td>
                    <td>
                      {x.mine ? '我已领取' : x.taken ? '他人已领取' : '未领取'}
                      <TakeForm id={x.id} taken={x.taken} mine={x.mine} label={label} />
                      {x.mine ? <ContactForm id={x.id} label={label} /> : null}
                    </td>
                    <td>
                      {x.mine ? (
                        <WorklistForm entryId={x.id} testId={`referral-resolve-${x.id}`} label={label}>
                          <input type="hidden" name="referral" value={x.id} />
                          <label htmlFor={`ro-${x.id}`}>结果</label>{' '}
                          <select id={`ro-${x.id}`} name="outcome" defaultValue="" required>
                            <option value="" disabled>请选择</option>
                            {REFERRAL_OUTCOMES.map((o) => <option key={o} value={o}>{REFERRAL_OUTCOME_LABEL[o]}</option>)}
                          </select>{' '}
                          <button type="submit">标记结果</button>
                        </WorklistForm>
                      ) : '领取后标记'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
      </Worklist>
    </main>
  );
}
