// 科目页正文（数学、道法、语文共用）：只显示这一科今天的任务；再练、复测、诊断、讲评课入口由科目页按各自开关挂。
// 数据来自 BFF 的今日计划（不调原产品、不读适配器内容包，规则 1）。
import type { TodaySection } from '../lib/shell-api.ts';
import { SUBJECTS, TODAY } from '../shell/copy.ts';
import { TaskList } from '../shell/TaskList.tsx';

export function SubjectToday({ section, audience, studentId }: { section: TodaySection | null; audience: 'student' | 'guardian'; studentId?: string }) {
  return (
    <section aria-labelledby="subject-today">
      <h2 id="subject-today">{SUBJECTS.todayTasks}</h2>
      {!section ? <p className="muted">{SUBJECTS.notEnrolled}</p>
        : section.status !== 'ok' || section.tasks.length === 0 ? <p className="muted" data-testid="nothing-today">{TODAY.nothingToday}</p>
          : <TaskList section={section} audience={audience} studentId={studentId} />}
    </section>
  );
}
