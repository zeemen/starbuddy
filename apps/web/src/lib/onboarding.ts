// 建档（SIE-01，specs/sie-01-onboarding/spec.md 设计要点 3）：步骤定义与 BFF 客户端（只在服务端调用）。
// 学生版与家长版分开；每页一题，都能跳过、返回。选项编码与库里 insight.valid_report_value 一致；文案是占位，待教研定稿。
// 前端不判断身份与授权：BFF 经库函数按当前账号核对，并按身份裁剪返回内容（互不可见）。
import { bffBaseUrl, bffFetch, bffHeaders, type BffSession } from './bff.ts';
import { isUuid } from './star-map.ts';

export type Role = 'self' | 'guardian';

export interface Option { code: string; label: string }

export type Step =
  | { key: string; kind: 'single'; field: string; prop: string; title: string; options: readonly Option[]; numeric?: boolean }
  | { key: string; kind: 'multi'; field: string; prop: string; title: string; options: readonly Option[]; min: number; note?: boolean }
  | { key: string; kind: 'text'; field: string; prop: string; title: string; hint?: string }
  | { key: string; kind: 'textbooks'; title: string }
  | { key: string; kind: 'exam'; title: string };

export const SUBJECT_OPTIONS: readonly Option[] = [
  { code: 'aya', label: '数学' }, { code: 'wenli', label: '语文' }, { code: 'zhixing', label: '道法' }, { code: 'echo', label: '英语' },
];
const MINUTES: readonly Option[] = [60, 120, 180, 240, 300, 420, 600].map((m) => ({ code: String(m), label: `每周约 ${m / 60} 小时` }));
export const TEXTBOOK_OPTIONS: readonly Option[] = [
  { code: 'bubian-2024', label: '部编版（2024）' }, { code: 'suke-2024', label: '苏科版（2024）' }, { code: 'unknown', label: '不清楚' },
];
export const TEXTBOOK_SUBJECTS: readonly Option[] = SUBJECT_OPTIONS.filter((s) => s.code !== 'echo');
export const EXAM_TYPES: readonly Option[] = [
  { code: 'monthly', label: '月考' }, { code: 'midterm', label: '期中' }, { code: 'final', label: '期末' },
  { code: 'mock1', label: '一模' }, { code: 'mock2', label: '二模' }, { code: 'other', label: '其他' },
];
export const RANK_BANDS: readonly Option[] = [
  { code: 'top10', label: '前 10%' }, { code: 'top30', label: '前 30%' }, { code: 'middle', label: '中间' },
  { code: 'bottom30', label: '后 30%' }, { code: 'unknown', label: '不清楚' },
];

/** 家长观察原文的输入提示（规格第七节第 6 条；文案待教研定稿） */
export const GUARDIAN_NOTE_HINT = '请不要写孩子的身体、心理情况，也不要写学校、班级、老师的名字。';
/** 家校沟通情况（迁移 0076）：不进建档步骤，只在家长建档首页随时可填（规格第七节第 4 条） */
export const SCHOOL_COMMUNICATION_FIELD = 'outer.g8.school_communication';

export const STEPS: Record<Role, readonly Step[]> = {
  self: [
    { key: 'focus_subject', kind: 'single', field: 'through.g9.focus_subject', prop: 'subject', title: '你最想先提高哪一科？', options: SUBJECT_OPTIONS },
    { key: 'goal', kind: 'text', field: 'through.g9.near_term_goal', prop: 'text', title: '最近想达到的一个目标是什么？（一句话）' },
    { key: 'time', kind: 'single', field: 'outer.g1.weekly_available_time', prop: 'minutes', title: '每周大约能拿出多少时间在这里学习？', options: MINUTES, numeric: true },
    { key: 'mode', kind: 'single', field: 'middle.g6.learning_mode_preference', prop: 'mode', title: '你更喜欢怎么学？', options: [
      { code: 'step_by_step', label: '一步步引导' }, { code: 'explain_then_practice', label: '先讲再练' },
      { code: 'independent', label: '多自己试' }, { code: 'challenge', label: '闯关' }] },
    { key: 'pain_points', kind: 'multi', field: 'middle.g6.self_pain_points', prop: 'points', title: '做题时最常卡在哪里？（可多选，也可以跳过）', min: 0, note: true, options: [
      { code: 'concept', label: '概念没弄懂' }, { code: 'decompose', label: '不会拆题' }, { code: 'read_question', label: '审题出错' },
      { code: 'time', label: '时间不够' }, { code: 'writing', label: '不会写过程' }] },
    { key: 'textbooks', kind: 'textbooks', title: '各科用的是哪一版教材？' },
    { key: 'exam', kind: 'exam', title: '最近一次大考的成绩（可以跳过）' },
  ],
  guardian: [
    { key: 'time', kind: 'single', field: 'outer.g1.weekly_available_time', prop: 'minutes', title: '您觉得孩子每周大约能拿出多少时间在这里学习？', options: MINUTES, numeric: true },
    { key: 'devices', kind: 'multi', field: 'outer.g1.devices', prop: 'devices', title: '孩子学习时能用哪些设备？', min: 1, options: [
      { code: 'phone', label: '手机' }, { code: 'tablet', label: '平板' }, { code: 'computer', label: '电脑' }, { code: 'none', label: '都没有' }] },
    { key: 'tutoring', kind: 'multi', field: 'outer.g1.tutoring', prop: 'subjects', title: '孩子在校外补习哪些科目？（自愿填写，没有就直接提交）', min: 0, options: [
      ...SUBJECT_OPTIONS, { code: 'other', label: '其他' }] },
    { key: 'cooperation', kind: 'single', field: 'outer.g8.cooperation_capacity', prop: 'level', title: '您平时能配合孩子学习的程度？', options: [
      { code: 'none', label: '基本没时间' }, { code: 'occasional', label: '偶尔' }, { code: 'regular', label: '经常' }] },
    // 家长观察原文（迁移 0076，specs/sie-guardian-observation）：都可跳过；只有填的家长自己看得到、能删，孩子看不到，平台暂不读它们做任何安排
    { key: 'routine', kind: 'text', field: 'outer.g8.study_routine', prop: 'text', title: '孩子平时的作息和学习安排大致是怎样的？（一两句话，可以跳过）', hint: GUARDIAN_NOTE_HINT },
    { key: 'sleep', kind: 'text', field: 'outer.g8.sleep_schedule', prop: 'text', title: '孩子一般几点睡、几点起？（可以跳过）', hint: GUARDIAN_NOTE_HINT },
    { key: 'accompany', kind: 'text', field: 'outer.g8.accompany_style', prop: 'text', title: '您平时怎样陪孩子学习？（可以跳过）', hint: GUARDIAN_NOTE_HINT },
    { key: 'expectation', kind: 'text', field: 'outer.g8.expectation', prop: 'text', title: '您对孩子这一阶段学习的期望是什么？（一两句话，可以跳过）', hint: GUARDIAN_NOTE_HINT },
    { key: 'textbooks', kind: 'textbooks', title: '孩子各科用的是哪一版教材？' },
    { key: 'exam', kind: 'exam', title: '孩子最近一次大考的成绩（可以跳过）' },
  ],
};

export interface OnboardingView {
  role: Role;
  reports: Record<string, Record<string, unknown>>;
  /** 自己那一方各字段的最大代号（迁移 0068）；没写过的字段不出现，按 0。提交答案时原样带回，别处改过就 409 */
  generations: Record<string, number>;
  /** 已录成绩（学生只看到自己录的，家长看到全部）；mine = 调用者本人录的，只有这些能删（迁移 0073） */
  exams: ExamItem[];
  /** 还没出分的考试安排，可见范围同成绩（迁移 0073）；旧版 BFF 没有这一项时按空 */
  exam_plans?: ExamItem[];
  textbooks: Record<string, string | null>;
  progress: { step: string; status: string }[];
  /** 只在家长视图出现（迁移 0074 / 0075）：孩子对 5 项自述的当前回答，只含对家长可见的；与 reports（家长自己的）分开显示、标明来源 */
  child_reports?: Record<string, ChildAnswer>;
}

/** 孩子的一条自述回答：值、代号（家长删除时带回）、填写时间 */
export interface ChildAnswer { value: Record<string, unknown>; generation: number; answered_at: string }

/** 对家长可见、家长可删的 5 项学生自述（与库里 insight.guardian_visible_self_field、字段字典一致；顺序即家长端显示顺序）。
 *  名称是家长端的叫法，文案是占位，待教研定稿 */
export const GUARDIAN_VISIBLE_SELF_FIELDS: readonly { field: string; label: string }[] = [
  { field: 'through.g9.focus_subject', label: '最想先提高的科目' },
  { field: 'through.g9.near_term_goal', label: '最近想达到的目标' },
  { field: 'outer.g1.weekly_available_time', label: '每周能拿出的学习时间' },
  { field: 'outer.g1.devices', label: '学习时能用的设备' },
  { field: 'outer.g1.tutoring', label: '校外补习的科目' },
];
export const isGuardianVisibleSelfField = (field: string): boolean => GUARDIAN_VISIBLE_SELF_FIELDS.some((f) => f.field === field);

/** 把孩子的一条回答转成给家长看的文字：选项按建档步骤里的选项名显示，认不出的选项原样显示，自由文本原样（React 会转义） */
export function childAnswerText(field: string, value: Record<string, unknown>): string {
  const step = [...STEPS.self, ...STEPS.guardian].find((s) => 'field' in s && s.field === field);
  if (!step || !('prop' in step)) return '';
  const raw = value[step.prop];
  if (step.kind === 'text') return typeof raw === 'string' ? raw : '';
  const name = (code: unknown): string => {
    const c = String(code);
    return step.kind === 'single' || step.kind === 'multi' ? (step.options.find((o) => o.code === c)?.label ?? c) : c;
  };
  const parts = Array.isArray(raw) ? raw.map(name) : raw === undefined || raw === null ? [] : [name(raw)];
  const note = typeof value['note'] === 'string' && value['note'] ? `（补充：${value['note']}）` : '';
  return (parts.length ? parts.join('、') : '没有') + note;
}

/** 建档视图里的一条考试记录（成绩或安排）：只取页面要显示的字段 */
export interface ExamItem {
  id: string;
  subject: string;
  exam_type: string;
  exam_date: string;
  full_score: number;
  raw_score?: number;
  entered_by_role?: 'self' | 'guardian';  // 库里的录入方：学生本人是 self
  mine?: boolean;
}

type Result<T> = { ok: true; value: T } | { ok: false; status: number };

async function call<T>(account: BffSession, method: string, student: string, sub: string, body?: unknown): Promise<Result<T>> {
  if (!isUuid(student)) return { ok: false, status: 404 };
  const r = await bffFetch(`${bffBaseUrl()}/bff/v0/students/${student}/onboarding${sub}`, {
    method,
    headers: { ...(await bffHeaders(account, method !== 'GET')), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  // 断连、超时、读体中断（内测前整改 P2：原来超时有、异常没接住）：按 503 返回，走调用方已有的失败分支
  if (r === null) return { ok: false, status: 503 };
  if (!r.ok) return { ok: false, status: r.status };
  try { return { ok: true, value: JSON.parse(r.text) as T }; } catch { return { ok: false, status: 502 }; }
}

export const getOnboarding = (account: BffSession, student: string) => call<OnboardingView>(account, 'GET', student, '');
export const putAnswer = (account: BffSession, student: string, field: string, value: unknown, expectedGeneration: number) =>
  call<unknown>(account, 'PUT', student, '/answers', { field_id: field, value, expected_generation: expectedGeneration });
/** 删除一题（迁移 0069）：学生删自己的自述、家长删自己写的观察；代号对不上 409，当前没有值 404 */
export const deleteAnswer = (account: BffSession, student: string, field: string, expectedGeneration: number) =>
  call<unknown>(account, 'POST', student, '/answers/delete', { field_id: field, expected_generation: expectedGeneration });
/** 家长删孩子对一项的回答（迁移 0074）：只给家长，只限对家长可见的 5 项；带读到的代号，对不上 409，已不在 404 */
export const deleteChildAnswer = (account: BffSession, student: string, field: string, expectedGeneration: number) =>
  call<unknown>(account, 'POST', student, '/child-answers/delete', { field_id: field, expected_generation: expectedGeneration });
/** 删除一条考试记录（迁移 0072，成绩或安排）：只能删本人录入的当前记录，别人录的或已删过 404；删后 BFF 通知洞察服务撤回相关判断 */
export const deleteExam = (account: BffSession, student: string, examId: string) =>
  call<unknown>(account, 'POST', student, '/exams/delete', { exam_id: examId });
/** 页面读到的这个字段的代号（隐藏字段 generation）：非负整数才收，否则当成没带（BFF 回 422） */
export function generationFrom(form: FormData): number | null {
  const raw = form.get('generation');
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(raw)) return null;
  return Number(raw);
}
export const putTextbook = (account: BffSession, student: string, subject: string, version: string | null) =>
  call<unknown>(account, 'PUT', student, '/textbooks', { subject, textbook_version: version });
export const postExam = (account: BffSession, student: string, exam: Record<string, unknown>) => call<unknown>(account, 'POST', student, '/exams', exam);
export const postProgress = (account: BffSession, student: string, step: string, status: 'started' | 'completed' | 'skipped') =>
  call<unknown>(account, 'POST', student, '/progress', { step, status });

/** 按步骤把表单转成库里要的取值形状（选项之外的输入一律丢掉，由库再校验一次） */
export function valueFor(step: Step, form: FormData): Record<string, unknown> | null {
  const one = (k: string) => (typeof form.get(k) === 'string' ? (form.get(k) as string) : '');
  if (step.kind === 'single') {
    const v = one('choice');
    if (!step.options.some((o) => o.code === v)) return null;
    return { [step.prop]: step.numeric ? Number(v) : v };
  }
  if (step.kind === 'multi') {
    const picked = form.getAll('choice').filter((v): v is string => typeof v === 'string' && step.options.some((o) => o.code === v));
    if (picked.length < step.min) return null;
    const out: Record<string, unknown> = { [step.prop]: [...new Set(picked)] };
    const note = one('note').trim();
    if (step.note && note) out['note'] = note.slice(0, 200);
    return out;
  }
  if (step.kind === 'text') {
    const t = one('text').trim();
    return t ? { [step.prop]: t.slice(0, 200) } : null;
  }
  return null;
}
