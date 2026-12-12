// 建档页（SIE-01）：学生版与家长版由登录身份决定（BFF 经库判断；4-H H2 起身份只来自真实会话），每页一题，可跳过、可返回。
// 只显示当前登录人自己填过的内容（互不可见由库保证）；例外是孩子对 5 项自述的回答（迁移 0074 / 0075），家长端单独列出、标明是孩子填的，
// 与家长自己的回答分开（规则 6：说法不同两边都在）。不缓存，不用浏览器存储，进度只存服务端。文案是占位，待教研定稿。
import { notFound, redirect } from 'next/navigation';
import { childAnswerText, EXAM_TYPES, getOnboarding, GUARDIAN_NOTE_HINT, GUARDIAN_VISIBLE_SELF_FIELDS, isGuardianVisibleSelfField, RANK_BANDS, SCHOOL_COMMUNICATION_FIELD, STEPS, SUBJECT_OPTIONS, TEXTBOOK_OPTIONS, TEXTBOOK_SUBJECTS,
  type ExamItem, type OnboardingView, type Step } from '../../../lib/onboarding.ts';
import { pageSession } from '../../../lib/session.ts';
import { isUuid } from '../../../lib/star-map.ts';
import { childDeleteAction, schoolNoteAction, startAction, stepAction } from '../actions.ts';

export const dynamic = 'force-dynamic';

function Fields({ step, view }: { step: Step; view: OnboardingView }) {
  if (step.kind === 'single' || step.kind === 'multi') {
    const current = view.reports[step.field]?.[step.prop];
    const chosen = new Set((Array.isArray(current) ? current : current === undefined ? [] : [current]).map(String));
    return (
      <fieldset>
        <legend>{step.title}</legend>
        {step.options.map((o) => (
          <p key={o.code}>
            <input type={step.kind === 'single' ? 'radio' : 'checkbox'} id={`c-${o.code}`} name="choice" value={o.code} defaultChecked={chosen.has(o.code)} />{' '}
            <label htmlFor={`c-${o.code}`}>{o.label}</label>
          </p>
        ))}
        {step.kind === 'multi' && step.note ? (
          <p>
            <label htmlFor="note">补充说明（可不填，200 字以内）</label>
            <input id="note" name="note" maxLength={200} defaultValue={String(view.reports[step.field]?.['note'] ?? '')} />
          </p>
        ) : null}
      </fieldset>
    );
  }
  if (step.kind === 'text') {
    return (
      <p>
        <label htmlFor="text">{step.title}</label>
        <input id="text" name="text" maxLength={200} defaultValue={String(view.reports[step.field]?.[step.prop] ?? '')} />
        {step.hint ? <><br /><span className="muted" data-testid="note-hint">{step.hint}</span></> : null}
      </p>
    );
  }
  if (step.kind === 'textbooks') {
    return (
      <fieldset>
        <legend>{step.title}</legend>
        {TEXTBOOK_SUBJECTS.map((s) => {
          const cur = s.code in view.textbooks ? (view.textbooks[s.code] ?? 'unknown') : '';
          return (
            <p key={s.code}>
              <label htmlFor={`tb-${s.code}`}>{s.label}</label>{' '}
              <select id={`tb-${s.code}`} name={`textbook_${s.code}`} defaultValue={cur}>
                <option value="">（不填）</option>
                {TEXTBOOK_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
              </select>
            </p>
          );
        })}
      </fieldset>
    );
  }
  return (
    <fieldset>
      <legend>{step.title}</legend>
      <p>
        <label htmlFor="exam-subject">学科</label>{' '}
        <select id="exam-subject" name="subject" defaultValue="aya">
          {SUBJECT_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
        </select>{' '}
        <label htmlFor="exam-type">考试</label>{' '}
        <select id="exam-type" name="exam_type" defaultValue="midterm">
          {EXAM_TYPES.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
        </select>
      </p>
      <p>
        <label htmlFor="exam-date">日期</label> <input id="exam-date" name="exam_date" type="date" />{' '}
        <label htmlFor="exam-raw">得分</label> <input id="exam-raw" name="raw_score" inputMode="decimal" size={5} />{' '}
        <label htmlFor="exam-full">满分</label> <input id="exam-full" name="full_score" inputMode="decimal" size={5} defaultValue="100" />
      </p>
      {view.role === 'guardian' ? (
        <p>
          <label htmlFor="exam-rank">大致排名（只给平台参考，不会给孩子看）</label>{' '}
          <select id="exam-rank" name="rank_band" defaultValue="unknown">
            {RANK_BANDS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
        </p>
      ) : null}
    </fieldset>
  );
}

const label = (list: readonly { code: string; label: string }[], code: string): string => list.find((o) => o.code === code)?.label ?? code;

/** 已录的考试记录：本人录的带删除按钮（只有这些能删，库里再核）；家长看到孩子录的成绩，只标“孩子录的”，不能删 */
function ExamRecords({ view }: { view: OnboardingView }) {
  const rows: { item: ExamItem; plan: boolean }[] = [
    ...view.exams.map((item) => ({ item, plan: false })), ...(view.exam_plans ?? []).map((item) => ({ item, plan: true })),
  ];
  if (rows.length === 0) return null;
  const by = (e: ExamItem): string => (e.mine ? (view.role === 'self' ? '你录的' : '您录的') : e.entered_by_role === 'self' ? '孩子录的' : '另一位家长录的');
  return (
    <section aria-labelledby="exam-records-heading" data-testid="exam-records">
      <h2 id="exam-records-heading">已录的考试</h2>
      <ul>
        {rows.map(({ item, plan }) => (
          <li key={item.id} data-testid="exam-record" data-exam-id={item.id} data-mine={item.mine ? 'true' : 'false'} data-kind={plan ? 'plan' : 'score'}>
            {item.exam_date} {label(SUBJECT_OPTIONS, item.subject)} {label(EXAM_TYPES, item.exam_type)}{' '}
            {plan ? `（考试安排，满分 ${item.full_score}）` : `${item.raw_score} / ${item.full_score}`}{' '}
            <span className="muted">{by(item)}</span>{' '}
            {item.mine ? (
              <button type="submit" name="delete_exam" value={item.id} formNoValidate data-testid="delete-exam">删掉这条</button>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="muted">删掉后不能恢复；删掉考试安排时，按它录的成绩会留下，但不再对应这场安排。</p>
    </section>
  );
}

/** 家长端：孩子对 5 项的回答（只含对家长可见的），与家长自己的回答分开列出、标明“孩子填的”；每条可删（删的是孩子那一条，孩子之后还能重填） */
function ChildAnswers({ view, studentId, csrf }: { view: OnboardingView; studentId: string; csrf: string }) {
  const got = view.child_reports ?? {};
  const rows = GUARDIAN_VISIBLE_SELF_FIELDS.filter((f) => got[f.field]);
  return (
    <section aria-labelledby="child-answers-heading" data-testid="child-answers">
      <h2 id="child-answers-heading">孩子填的</h2>
      {rows.length === 0 ? (
        <p className="muted" data-testid="child-answers-empty">孩子还没有填这几项，或者是在这几项对您可见之前填的、之后没有改过。</p>
      ) : (
        <form action={childDeleteAction}>
          <input type="hidden" name="student" value={studentId} />
          <input type="hidden" name="csrf" value={csrf} />
          <ul>
            {rows.map(({ field, label: name }) => {
              const a = got[field]!;
              return (
                <li key={field} data-testid="child-answer" data-field={field}>
                  {name}：{childAnswerText(field, a.value)}{' '}
                  <span className="muted">（孩子填的，{a.answered_at.slice(0, 10)}）</span>{' '}
                  <button type="submit" name="child" value={`${field}|${a.generation}`} data-testid="delete-child-answer">删掉孩子这一项的回答</button>
                </li>
              );
            })}
          </ul>
          <p className="muted">删掉后孩子那边也看不到这条回答，不能恢复；孩子之后可以重新填。</p>
        </form>
      )}
    </section>
  );
}

/** 家长端：自己填的四项家长观察原文（迁移 0076），列在首页；改与删回到对应那一步（沿用每一步的改写与删除） */
function GuardianNotes({ view, studentId }: { view: OnboardingView; studentId: string }) {
  const steps = STEPS.guardian;
  const rows = steps.map((st, i) => ({ st, n: i + 1 })).filter(({ st }) => st.kind === 'text' && st.field.startsWith('outer.g8.'));
  return (
    <section aria-labelledby="guardian-notes-heading" data-testid="guardian-notes">
      <h2 id="guardian-notes-heading">您填的家庭情况</h2>
      <ul>
        {rows.map(({ st, n }) => {
          const v = 'field' in st ? view.reports[st.field]?.['text'] : undefined;
          return (
            <li key={st.key} data-testid="guardian-note" data-step={st.key}>
              {st.title.replace(/（.*）$/, '')}：{typeof v === 'string' ? v : <span className="muted">没填</span>}{' '}
              <a href={`/onboarding/${studentId}?step=${n}`}>{typeof v === 'string' ? '改或删' : '去填'}</a>
            </li>
          );
        })}
      </ul>
      <p className="muted">这几项只有您自己看得到，孩子和其他监护人看不到。</p>
    </section>
  );
}

/** 家长端：家校沟通情况（迁移 0076）。不进建档步骤，首页随时可填、可改、可删；只有填的家长自己看得到 */
function SchoolNote({ view, studentId, csrf }: { view: OnboardingView; studentId: string; csrf: string }) {
  const cur = view.reports[SCHOOL_COMMUNICATION_FIELD]?.['text'];
  return (
    <section aria-labelledby="school-note-heading" data-testid="school-note">
      <h2 id="school-note-heading">家校沟通情况（随时可填）</h2>
      <form action={schoolNoteAction}>
        <input type="hidden" name="student" value={studentId} />
        <input type="hidden" name="csrf" value={csrf} />
        <input type="hidden" name="generation" value={view.generations?.[SCHOOL_COMMUNICATION_FIELD] ?? 0} />
        <p>
          <label htmlFor="school-note">最近和学校、老师沟通得怎么样？（一两句话）</label>
          <input id="school-note" name="text" maxLength={200} defaultValue={typeof cur === 'string' ? cur : ''} />
          <br /><span className="muted">{GUARDIAN_NOTE_HINT}只有您自己看得到，孩子看不到。</span>
        </p>
        <p>
          <button type="submit" name="op" value="save">保存</button>{' '}
          {typeof cur === 'string' ? (
            <><button type="submit" name="op" value="delete" formNoValidate data-testid="delete-school-note">删掉这一项</button>{' '}
              <span className="muted">删掉后以前填过的也一并删除，不能恢复。</span></>
          ) : null}
        </p>
      </form>
    </section>
  );
}

export default async function OnboardingPage({ params, searchParams }: {
  params: Promise<{ studentId: string }>;
  searchParams: Promise<{ step?: string; error?: string; deleted?: string; exam_deleted?: string; child_deleted?: string; school?: string }>;
}) {
  const { studentId } = await params;
  // 身份只来自真实会话（4-H H2）：没有或失效去登录页；学生版、家长版由 BFF 按会话身份判断
  const ps = await pageSession();
  if (!ps) redirect('/login');
  if (!isUuid(studentId)) notFound();
  const r = await getOnboarding(ps.session, studentId);
  if (!r.ok) notFound();
  const view = r.value;
  const steps = STEPS[view.role];
  const sp = await searchParams;
  const who = view.role === 'self' ? '学生版' : '家长版';

  if (sp.step === 'done') {
    return (
      <main data-testid="onboarding" data-role={view.role}>
        <h1>建档 · {who}</h1>
        <p data-testid="done">填好了，谢谢！以后随时可以回来改。</p>
        <p><a href={`/onboarding/${studentId}?step=1`}>回去改答案</a></p>
      </main>
    );
  }
  const n = Number(sp.step);
  if (!sp.step || !Number.isInteger(n) || n < 1 || n > steps.length) {
    const started = view.progress.some((p) => p.step === 'onboarding' && p.status === 'started');
    return (
      <main data-testid="onboarding" data-role={view.role}>
        <h1>建档 · {who}</h1>
        <p data-testid="visibility-note">大约 5 分钟，共 {steps.length} 页。每一页都可以跳过，也可以返回修改。{view.role === 'self'
          ? '你填的“最想先提高哪一科”“最近的目标”“每周学习时间”这几题，从现在起新填或改过的答案家长能看到，也能删掉；其余答案和教材版本家长看不到，家长填的你也看不到；你录的考试成绩家长能看到。'
          : '孩子对重点科目、近期目标、每周学习时间、学习设备、校外补习这几项的回答（这几项对您可见之后孩子新填或改过的）您能看到，也能删掉，下面单独列出；孩子的其余答案和教材版本您看不到，您填的孩子也看不到；孩子录的考试成绩您能看到，您录的成绩与排名孩子看不到（其他监护人能看到）。'}</p>
        {sp.child_deleted === '1' ? <p role="status" data-testid="child-deleted">孩子这一项的回答已经删掉了。</p> : null}
        {sp.error === 'child_stale' ? <p role="alert" data-testid="child-stale">孩子刚改过这一项，下面已换成最新的回答，请看一下再删。</p> : null}
        {sp.error === 'child_gone' ? <p role="alert" data-testid="child-gone">这条回答已经不在了（孩子可能已经删掉或改过），没有删除。</p> : null}
        {sp.error === '1' ? <p role="alert" data-testid="error">没有删成，请稍后再试。</p> : null}
        {sp.school === 'saved' ? <p role="status" data-testid="school-saved">家校沟通情况已保存。</p> : null}
        {sp.school === 'deleted' ? <p role="status" data-testid="school-deleted">家校沟通情况已经删掉了。</p> : null}
        {sp.error === 'school_stale' ? <p role="alert" data-testid="school-stale">这一项刚在别处改过，下面已换成最新的内容，请看一下再保存。</p> : null}
        {sp.error === 'school' ? <p role="alert" data-testid="school-error">没有保存成，请检查内容（1–200 字）后再试。</p> : null}
        <p className="muted">问题与选项是占位文案，待教研定稿。</p>
        <form action={startAction}>
          <input type="hidden" name="student" value={studentId} />
          <input type="hidden" name="csrf" value={ps.session.csrf} />
          <button type="submit">{started ? '继续填写' : '开始'}</button>
        </form>
        {view.role === 'guardian' ? <ChildAnswers view={view} studentId={studentId} csrf={ps.session.csrf} /> : null}
        {view.role === 'guardian' ? <GuardianNotes view={view} studentId={studentId} /> : null}
        {view.role === 'guardian' ? <SchoolNote view={view} studentId={studentId} csrf={ps.session.csrf} /> : null}
      </main>
    );
  }
  const step = steps[n - 1]!;
  return (
    <main data-testid="onboarding" data-role={view.role} data-step={step.key}>
      <h1>建档 · {who}</h1>
      <p className="muted">第 {n} / {steps.length} 页</p>
      {sp.error === '1' ? <p role="alert" data-testid="error">这一页的填写不完整或格式不对，请再看一下，或者直接跳过。</p> : null}
      {sp.error === 'stale' ? <p role="alert" data-testid="stale">这一题刚在别处改过，下面已换成最新的答案，请看一下再提交。</p> : null}
      {sp.deleted === '1' ? <p role="status" data-testid="deleted">这一题的答案已经删掉了，可以重新填，也可以跳过。</p> : null}
      {sp.exam_deleted === '1' ? <p role="status" data-testid="exam-deleted">这条考试记录已经删掉了。</p> : null}
      {sp.error === 'exam_gone' ? <p role="alert" data-testid="exam-gone">这条考试记录已经不在了，或者不是你录的，没有删除。</p> : null}
      <form action={stepAction}>
        <input type="hidden" name="student" value={studentId} />
        <input type="hidden" name="csrf" value={ps.session.csrf} />
        <input type="hidden" name="step" value={n} />
        {'field' in step ? <input type="hidden" name="generation" value={view.generations?.[step.field] ?? 0} /> : null}
        {view.role === 'self' && 'field' in step && isGuardianVisibleSelfField(step.field)
          ? <p className="muted" data-testid="guardian-visible">这一题的答案家长能看到，也能删掉。</p> : null}
        <Fields step={step} view={view} />
        <p>
          {n > 1 ? <><a href={`/onboarding/${studentId}?step=${n - 1}`}>上一步</a>{' '}</> : null}
          <button type="submit" name="op" value="skip" formNoValidate>跳过</button>{' '}
          <button type="submit" name="op" value="answer">{n === steps.length ? '完成' : '下一步'}</button>
        </p>
        {/* 放在“跳过 / 下一步”之后：回车提交用的是表单里第一个提交按钮，不能是删除 */}
        {step.kind === 'exam' ? <ExamRecords view={view} /> : null}
        {'field' in step && step.field in view.reports ? (
          <p>
            <button type="submit" name="op" value="delete" formNoValidate data-testid="delete-answer">删掉这一题的答案</button>{' '}
            <span className="muted">删掉后以前填过的也一并删除，不能恢复。</span>
          </p>
        ) : null}
      </form>
    </main>
  );
}
