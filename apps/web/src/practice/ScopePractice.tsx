// 考试页上“范围里可以再练的题”（specs/exam-scope-practice）：把这场考试的范围与错题再练列表按知识点对上，只列现在能练与下一轮还没开始的。
//   - 只在学生本人的考试页用（家长没有再练入口）；再练开关关、学科没有再练时不渲染任何元素，也不发请求；
//   - 只陈述再练列表里已有的事实（知识点、能不能练、下一轮时间），不评价、不预测、不说哪里弱；
//   - 对不上任何条目时整栏不显示：没有错题记录不等于都会了，不写“没有要练的”；
//   - 知识点只显示名称；名称取不到时显示“已调整”，不显示编号（与范围一栏同一口径）。
import { fetchPracticeQueue } from '../lib/practice-api.ts';
import { EXAM, EXAM_PRACTICE, PRACTICE, PRACTICE_PENDING_REVIEW_WAIT, PRACTICE_STATUS } from '../shell/copy.ts';
import { practiceEnabled } from './features.ts';
import { EXAM_PRACTICE_SUBJECT, entriesInScope, pickQueue, shanghaiMinute } from './view.ts';

export async function ScopePractice({ session, studentId, scope }: {
  session: Parameters<typeof fetchPracticeQueue>[0]; studentId: string; scope: { subject: string; nodeIds: readonly string[] };
}) {
  const subject = EXAM_PRACTICE_SUBJECT[scope.subject];
  if (!practiceEnabled() || !subject) return null;
  const r = await fetchPracticeQueue(session, studentId, subject);
  const queue = r.ok ? pickQueue(r.value) : null;
  if (!queue && !r.ok && r.status === 404) return null;  // BFF 没开再练：当作没有这一栏
  const rows = queue ? entriesInScope(queue, scope.nodeIds) : null;
  if (rows?.length === 0) return null;
  return (
    <section aria-labelledby="exam-practice-heading" data-testid="exam-practice">
      <h2 id="exam-practice-heading">{EXAM_PRACTICE.heading}</h2>
      {!rows ? <p className="muted" data-unavailable="exam-practice">{PRACTICE.unavailable}</p> : (
        <ul className="shell-list">
          {rows.map((e) => (
            <li key={e.entry_id}>
              {e.node_name ? <span data-value="node">{e.node_name}</span> : <span className="muted">{EXAM.scopeAdjusted}</span>}{' '}
              {e.status === 'due' ? (
                <a href={`/s/${studentId}/learn/${subject}/practice/${e.entry_id}`} data-testid="exam-practice-start">{PRACTICE.start}</a>
              ) : (
                <span className="muted">{e.waiting_reason === 'pending_review' ? PRACTICE_PENDING_REVIEW_WAIT.status : PRACTICE_STATUS[e.status]}</span>
              )}
              {e.status === 'waiting' && e.waiting_reason !== 'pending_review' && e.next_round_at ? (
                <>{' '}<span className="muted">{PRACTICE.nextRoundAt}</span>{' '}<span data-value="next-round-at">{shanghaiMinute(e.next_round_at)}</span></>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
