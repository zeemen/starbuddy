'use server';
// 建档的写操作（server action）：身份只来自真实会话（4-H H2），表单里的 CSRF 令牌必须等于 CSRF cookie，再连同 Origin 经 BFF 写入；
// 每一步都能提交、跳过，写完跳到下一步。
// 表单只收步骤定义里的选项（valueFor），库里再按字段形状校验一次。出错只带一个固定的提示标记回到本步，不回显输入。
import { notFound, redirect } from 'next/navigation';
import type { BffSession } from '../../lib/bff.ts';
import { deleteAnswer, deleteChildAnswer, deleteExam, EXAM_TYPES, generationFrom, getOnboarding, postExam, postProgress, putAnswer, putTextbook, RANK_BANDS, STEPS, SUBJECT_OPTIONS,
  SCHOOL_COMMUNICATION_FIELD, TEXTBOOK_OPTIONS, TEXTBOOK_SUBJECTS, isGuardianVisibleSelfField, valueFor } from '../../lib/onboarding.ts';
import { actionSession } from '../../lib/session.ts';
import { isUuid } from '../../lib/star-map.ts';

const text = (f: FormData, k: string): string => (typeof f.get(k) === 'string' ? (f.get(k) as string) : '');

async function who(f: FormData, student: string): Promise<{ account: BffSession; role: 'self' | 'guardian' }> {
  const account = await actionSession(f.get('csrf'));
  if (!account) redirect('/login');
  if (!isUuid(student)) notFound();
  const v = await getOnboarding(account, student);
  if (!v.ok) notFound();
  return { account, role: v.value.role };
}

export async function startAction(f: FormData): Promise<void> {
  const student = text(f, 'student');
  const { account } = await who(f, student);
  await postProgress(account, student, 'onboarding', 'started');
  redirect(`/onboarding/${student}?step=1`);
}

export async function stepAction(f: FormData): Promise<void> {
  const student = text(f, 'student');
  const { account, role } = await who(f, student);
  const steps = STEPS[role];
  const n = Number(text(f, 'step'));
  const step = Number.isInteger(n) && n >= 1 && n <= steps.length ? steps[n - 1]! : null;
  if (!step) redirect(`/onboarding/${student}`);
  const here = `/onboarding/${student}?step=${n}`;
  const examId = text(f, 'delete_exam');
  if (examId) {
    // 删除一条考试记录（迁移 0072）：只能删本人录的；别人录的或已删过 404 → 提示“已不在或不是你录的”；删完留在本步，不记进度
    const r = isUuid(examId) ? await deleteExam(account, student, examId) : null;
    if (r && !r.ok && r.status === 404) redirect(`${here}&error=exam_gone`);
    redirect(r !== null && r.ok ? `${here}&exam_deleted=1` : `${here}&error=1`);
  }
  if (text(f, 'op') === 'delete') {
    // 删除这一题的答案（迁移 0069）：带页面读到的代号；别处已改过回 409，回到本步显示最新答案；删完留在本步，不记进度
    const generation = generationFrom(f);
    const r = 'field' in step && generation !== null ? await deleteAnswer(account, student, step.field, generation) : null;
    if (r && !r.ok && r.status === 409) redirect(`${here}&error=stale`);
    redirect(r !== null && r.ok ? `${here}&deleted=1` : `${here}&error=1`);
  }
  if (text(f, 'op') === 'skip') {
    await postProgress(account, student, step.key, 'skipped');
  } else {
    let ok = true;
    if (step.kind === 'textbooks') {
      for (const s of TEXTBOOK_SUBJECTS) {
        const v = text(f, `textbook_${s.code}`);
        if (!v) continue;
        if (!TEXTBOOK_OPTIONS.some((o) => o.code === v)) { ok = false; break; }
        ok = (await putTextbook(account, student, s.code, v === 'unknown' ? null : v)).ok && ok;
      }
    } else if (step.kind === 'exam') {
      const subject = text(f, 'subject');
      const examType = text(f, 'exam_type');
      const rank = text(f, 'rank_band');
      const exam = {
        subject, exam_type: examType, exam_date: text(f, 'exam_date'),
        full_score: Number(text(f, 'full_score')), raw_score: Number(text(f, 'raw_score')),
        rank_band: role === 'guardian' && RANK_BANDS.some((o) => o.code === rank) ? rank : null,
      };
      ok = SUBJECT_OPTIONS.some((o) => o.code === subject) && EXAM_TYPES.some((o) => o.code === examType)
        && Number.isFinite(exam.full_score) && Number.isFinite(exam.raw_score)
        && (await postExam(account, student, exam)).ok;
    } else {
      // 带上页面读到的代号（迁移 0068）：别处已改过这一题时 BFF 回 409 STALE_GENERATION，不写入，回到本步显示最新答案
      const value = valueFor(step, f);
      const generation = generationFrom(f);
      const r = value !== null && generation !== null ? await putAnswer(account, student, step.field, value, generation) : null;
      if (r && !r.ok && r.status === 409) redirect(`${here}&error=stale`);
      ok = r !== null && r.ok;
    }
    if (!ok) redirect(`${here}&error=1`);
    await postProgress(account, student, step.key, 'completed');
  }
  if (n === steps.length) {
    await postProgress(account, student, 'onboarding', 'completed');
    redirect(`/onboarding/${student}?step=done`);
  }
  redirect(`/onboarding/${student}?step=${n + 1}`);
}

/** 家长删孩子对一项的回答（迁移 0074）：按钮值是“字段|代号”，只收 5 项名单内的字段与非负整数代号；只给家长（学生会话直接回首页，BFF 与库里再核）。
 *  孩子那边刚改过 → 409 → 提示重新看一下；已不在（孩子删了或改回看不到的状态）→ 404 → 提示已不在。删完回到建档首页 */
export async function childDeleteAction(f: FormData): Promise<void> {
  const student = text(f, 'student');
  const { account, role } = await who(f, student);
  const home = `/onboarding/${student}`;
  if (role !== 'guardian') redirect(home);
  const m = /^([a-z]+\.g[1-9]\.[a-z0-9_]{2,48})\|(0|[1-9][0-9]{0,8})$/.exec(text(f, 'child'));
  const r = m && isGuardianVisibleSelfField(m[1]!) ? await deleteChildAnswer(account, student, m[1]!, Number(m[2])) : null;
  if (r && !r.ok && r.status === 409) redirect(`${home}?error=child_stale`);
  if (r && !r.ok && r.status === 404) redirect(`${home}?error=child_gone`);
  redirect(r !== null && r.ok ? `${home}?child_deleted=1` : `${home}?error=1`);
}

/** 家长的家校沟通情况（迁移 0076）：首页随时可填、可删，不进建档步骤、不记进度；只给家长（学生会话直接回首页，BFF 与库里再核）。
 *  带页面读到的代号：别处改过 409 → 提示看一下最新内容；原文 1–200 字，空的当填写不完整 */
export async function schoolNoteAction(f: FormData): Promise<void> {
  const student = text(f, 'student');
  const { account, role } = await who(f, student);
  const home = `/onboarding/${student}`;
  if (role !== 'guardian') redirect(home);
  const generation = generationFrom(f);
  if (text(f, 'op') === 'delete') {
    const r = generation !== null ? await deleteAnswer(account, student, SCHOOL_COMMUNICATION_FIELD, generation) : null;
    if (r && !r.ok && r.status === 409) redirect(`${home}?error=school_stale`);
    redirect(r !== null && r.ok ? `${home}?school=deleted` : `${home}?error=school`);
  }
  const t = text(f, 'text').trim();
  const r = t && generation !== null ? await putAnswer(account, student, SCHOOL_COMMUNICATION_FIELD, { text: t.slice(0, 200) }, generation) : null;
  if (r && !r.ok && r.status === 409) redirect(`${home}?error=school_stale`);
  redirect(r !== null && r.ok ? `${home}?school=saved` : `${home}?error=school`);
}
