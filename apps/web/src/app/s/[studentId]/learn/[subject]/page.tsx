// 学生端科目页 /s/{studentId}/learn/{subject}（spec 第 18 节）：按清单挂各科的入口组件；英语与清单外的学科 404。
// 每个科目页都能一步回到星图（顶栏常驻“星图”，页内另有一个）。只调 BFF，不调原产品，不用 iframe。
// 错题再练入口（specs/practice-loop-stage1 PR 4）：PracticeLink 在开关关、学科不在再练范围时返回 null（与开关打开前零差异）。
// 复测入口（specs/retest-delivery-kge05）：RetestLink 同理，开关 STARBUDDY_RETEST_UI 关时返回 null。
// 诊断入口（数学 specs/diagnosis-student-entry、道法 specs/zhixing-diagnosis-session）：DiagnosisLink 只在数学、道法且开关 STARBUDDY_DIAGNOSIS_UI 开时渲染，关时返回 null。
// 讲评课列表（specs/lesson-catalog PR D）：LessonList 只在数学、开关 STARBUDDY_LESSON 开时渲染（并取一次目录），关时返回 null。
import { notFound, redirect } from 'next/navigation';
import { fetchToday } from '../../../../../lib/shell-api.ts';
import { subjectLabel, SUBJECTS } from '../../../../../shell/copy.ts';
import { requireStudent } from '../../../../../shell/guard.ts';
import { ChineseEntry } from '../../../../../subjects/chinese/Entry.tsx';
import { MathEntry } from '../../../../../subjects/math/Entry.tsx';
import { DiagnosisLink } from '../../../../../diagnosis/DiagnosisPages.tsx';
import { LessonList } from '../../../../../lesson/LessonList.tsx';
import { PoliticsEntry } from '../../../../../subjects/politics/Entry.tsx';
import { PracticeLink } from '../../../../../practice/PracticePages.tsx';
import { RetestLink } from '../../../../../retest/RetestPages.tsx';
import { subjectModule } from '../../../../../subjects/registry.ts';

export const dynamic = 'force-dynamic';

export default async function SubjectPage({ params }: { params: Promise<{ studentId: string; subject: string }> }) {
  const { studentId, subject } = await params;
  const m = subjectModule(subject);
  if (!m) notFound();
  const ps = await requireStudent(studentId);
  let body;
  if (m.code === 'math') {
    const r = await fetchToday(ps.session, studentId);
    if (!r.ok) {
      if (r.status === 401) redirect('/login');
      notFound();
    }
    body = <MathEntry section={r.value.subjects.find((s) => s.subject === 'math') ?? null} audience="student" studentId={studentId} />;
  } else {
    body = m.code === 'politics' ? <PoliticsEntry /> : <ChineseEntry />;
  }
  const name = subjectLabel(m.code);
  return (
    <main data-testid="subject-page" data-subject={m.code} data-status={m.status}>
      <h1>{name}</h1>
      <p><a href={`/s/${studentId}/star-map`} data-testid="back-to-star-map">{SUBJECTS.backToStarMap}</a></p>
      <PracticeLink studentId={studentId} subject={m.code} />
      <RetestLink studentId={studentId} subject={m.code} />
      <DiagnosisLink studentId={studentId} subject={m.code} />
      {body}
      <LessonList session={ps.session} studentId={studentId} subject={m.code} />
    </main>
  );
}
