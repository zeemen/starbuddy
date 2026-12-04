// 错题再练的学生端页面（specs/practice-loop-stage1 PR 4，spec 第 6 节）：
//   - 列表 /s/{studentId}/learn/{subject}/practice：这一科的错题条目（来源、知识点、层次、再练状态、轮次、下一轮时间）；
//   - 作答 /s/{studentId}/learn/{subject}/practice/{entryId}：取一道同类题、作答、只显示判分结论与条目新状态（PracticeItem）。
// 两页都先过前端开关（关时 404，不读会话、不发请求），再只认学生本人（requireOwnStudent：家长会话转到家长那一侧，那里没有再练入口；
// 别人的学生 404）；BFF 再按会话与数据库判断一次（家长 403、非本人 404）。
// 只陈述事实：不显示错因、掌握度、星态与任何评价；空原因编码、题目引用、复测与同族标记都不上页面（src/practice/view.ts 挑字段）。
// 条目来源只以文案占位出现，不另放进 DOM 属性；知识节点编号不合前端口径时这一格留空，其余照常。
// 讲评课入口（specs/lesson-catalog PR D，E2）：讲评课开关开着、原题有讲评课时，页面先取一次列表找到这一条的讲评课引用，
// 交给作答组件；组件只在判分结果出来之后显示“看这道题的讲评课”，作答前不显示（规格第五节第 7 条）。
import { notFound, redirect } from 'next/navigation';
import { isLessonSubject, lessonEnabled } from '../lesson/features.ts';
import { entryLessonRef, lessonHref } from '../lesson/view.ts';
import { fetchPracticeQueue } from '../lib/practice-api.ts';
import { PRACTICE, PRACTICE_LEVEL, PRACTICE_PENDING_REVIEW_WAIT, PRACTICE_SOURCE, PRACTICE_STATUS, subjectLabel } from '../shell/copy.ts';
import { requireOwnStudent } from '../shell/guard.ts';
import { isPracticeSubject, practiceEnabled } from './features.ts';
import { PracticeItem } from './PracticeItem.tsx';
import { pickQueue, shanghaiMinute, UUID } from './view.ts';

const listPath = (studentId: string, subject: string) => `/s/${studentId}/learn/${subject}/practice`;

/** 科目页上的入口：开关关、学科不在再练范围时返回 null（不渲染任何元素）。只在学生端科目页使用，家长端不引用 */
export function PracticeLink({ studentId, subject }: { studentId: string; subject: string }) {
  if (!practiceEnabled() || !isPracticeSubject(subject)) return null;
  return <p><a href={listPath(studentId, subject)} data-testid="practice-entry">{PRACTICE.entry}</a></p>;
}

export async function PracticeListPage({ studentId, subject }: { studentId: string; subject: string }) {
  if (!practiceEnabled()) notFound();
  if (!isPracticeSubject(subject)) notFound();
  const ps = await requireOwnStudent(studentId);
  const r = await fetchPracticeQueue(ps.session, studentId, subject);
  if (!r.ok && r.status === 401) redirect('/login');
  if (!r.ok && r.status === 404) notFound();
  const entries = r.ok ? pickQueue(r.value) : null;
  return (
    <main data-testid="practice-list" data-practice-root="list" data-subject={subject}>
      <p><a href={`/s/${studentId}/learn/${subject}`} data-testid="practice-back">{PRACTICE.back}</a></p>
      <h1>{PRACTICE.heading}</h1>
      <p className="muted">{subjectLabel(subject)}</p>
      {!entries ? <p className="muted" data-unavailable="practice">{PRACTICE.unavailable}</p>
        : entries.length === 0 ? <p className="muted" data-testid="practice-list-empty">{PRACTICE.empty}</p> : (
          <div className="table-scroll">
            {/* 手机宽度下按卡片排列（globals.css 的 .card-table）：每格前带列名（data-label，取表头同一条文案）；
                显式 role 保住读屏软件的表格语义（display: block 会让部分浏览器丢掉表格角色）。specs/practice-retest-list-polish */}
            <table className="trust-table practice-table card-table" data-testid="practice-entries" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">{PRACTICE.colSource}</th><th scope="col" role="columnheader">{PRACTICE.colNode}</th>
                  <th scope="col" role="columnheader">{PRACTICE.colLevel}</th><th scope="col" role="columnheader">{PRACTICE.colStatus}</th>
                  <th scope="col" role="columnheader">{PRACTICE.colRound}</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {entries.map((e) => (
                  <tr key={e.entry_id} data-entry-id={e.entry_id} data-entry-status={e.status} role="row"
                      data-pending-review={e.waiting_reason === 'pending_review' ? 'true' : 'false'}>
                    <td role="cell" data-label={PRACTICE.colSource}>{PRACTICE_SOURCE[e.source]}</td>
                    <td role="cell" data-label={PRACTICE.colNode}>{e.node_name ? <span data-value="node-name">{e.node_name}</span>
                      : e.node_id ? <span data-value="node">{e.node_id}</span> : null}</td>
                    <td role="cell" data-label={PRACTICE.colLevel}>{PRACTICE_LEVEL[e.cognitive_level]}</td>
                    <td role="cell" data-label={PRACTICE.colStatus}>
                      {e.status === 'due' ? (
                        <a href={`${listPath(studentId, subject)}/${e.entry_id}`} data-testid="practice-start">{PRACTICE.start}</a>
                      ) : <span>{e.waiting_reason === 'pending_review' ? PRACTICE_PENDING_REVIEW_WAIT.status : PRACTICE_STATUS[e.status]}</span>}
                      {e.status === 'waiting' && e.waiting_reason !== 'pending_review' && e.next_round_at ? (
                        <>
                          <br /><span className="muted">{PRACTICE.nextRoundAt}</span>{' '}<span data-value="next-round-at">{shanghaiMinute(e.next_round_at)}</span>
                        </>
                      ) : null}
                    </td>
                    <td role="cell" data-label={PRACTICE.colRound}>
                      <span data-value="round">{e.round}</span>{' '}<span className="muted">{PRACTICE.roundOf}</span>{' '}<span data-value="max-rounds">{e.max_rounds}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </main>
  );
}

export async function PracticeItemPage({ studentId, subject, entryId }: { studentId: string; subject: string; entryId: string }) {
  if (!practiceEnabled()) notFound();
  if (!isPracticeSubject(subject) || !UUID.test(entryId)) notFound();
  const ps = await requireOwnStudent(studentId);
  const q = lessonEnabled() && isLessonSubject(subject) ? await fetchPracticeQueue(ps.session, studentId, subject) : null;
  const ref = q?.ok ? entryLessonRef(q.value, entryId) : null;  // 取不到就是没有入口，作答照常
  return (
    <main data-testid="practice-page" data-practice-root="item" data-subject={subject}>
      <h1>{PRACTICE.heading}</h1>
      <p className="muted">{subjectLabel(subject)}</p>
      <PracticeItem csrf={ps.session.csrf} student={studentId} subject={subject} entry={entryId} listHref={listPath(studentId, subject)}
                    lessonHref={ref ? lessonHref(studentId, subject, ref) : null} />
    </main>
  );
}
