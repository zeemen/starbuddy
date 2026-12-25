// 点点“今天先做什么”的回答（specs/t5-tutoring 第四节）：今日计划跨科列表的第一项与它已有的理由，在服务端渲染。
// 理由用壳的同一个 Reason（关于学生的句子仍只在 src/shell/TaskList.tsx 里以 data-claim-id 渲染，规则 11）；没有理由就照实说没有，不编。
// 点点不改顺序、不挑任务（点点规格书 4.2）：只看 BFF 给的第一项。没有跨科列表（开关关、BFF 没返回）时只指到“今日”页。
import type { Today } from '../lib/shell-api.ts';
import { DIANDIAN_QA as C, subjectLabel, TODAY_ORCH, TODAY_ORCH_KIND } from '../shell/copy.ts';
import { Reason } from '../shell/TaskList.tsx';
import { goHref } from '../today/orch.ts';

export function TodayAnswer({ today, studentId, orch }: { today: Today | null; studentId: string; orch: boolean }) {
  const ordered = today?.ordered;
  if (today === null || (orch && ordered === null)) return <p data-testid="diandian-qa-unavailable">{TODAY_ORCH.unavailable}</p>;
  if (!orch || !ordered) {
    return <p data-testid="diandian-qa-today-page">{C.todayPage} <a href={`/s/${studentId}/today`}>{C.todayGo}</a></p>;
  }
  const t = ordered.items[0];
  if (!t) return <p data-testid="diandian-qa-empty">{ordered.partial ? TODAY_ORCH.partial : TODAY_ORCH.empty}</p>;
  const href = goHref(studentId, t);
  return (
    <div data-testid="diandian-qa-first">
      <p>{C.todayLead}</p>
      <p>
        <span className="muted">{subjectLabel(t.subject)}</span>{' '}
        <span className="task-kind">{TODAY_ORCH_KIND[t.kind] ?? TODAY_ORCH.untitled}</span>{' '}
        {t.node_name ? <span data-value="node">{t.node_name}</span> : null}{' '}
        <span className="muted">{TODAY_ORCH.minutes} <span data-value="minutes">{t.estimated_minutes}</span></span>
      </p>
      {t.rationale ? <Reason r={t.rationale} audience="student" studentId={studentId} /> : <p data-testid="diandian-qa-no-reason">{C.todayNoReason}</p>}
      {href ? <a href={href} data-testid="diandian-qa-go">{TODAY_ORCH.go}</a> : null}
    </div>
  );
}
