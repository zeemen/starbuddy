// 建档（SIE-01，specs/sie-01-onboarding/spec.md 设计要点 3）：BFF 只转发到库函数，身份用当前账号（withAccount）。
// 授权与“互不可见”全在库里：insight.onboarding_view 按调用者身份裁剪，写入函数核对学生本人 / 已绑定家长。
// 无权与不存在同样返回 not_found（调用方回 404），取值不合要求返回 invalid（422）。本模块不产生任何判断（规则 11）。
import type { Pool } from 'pg';
import { withAccount } from '../metering/db.ts';
import { isUuid } from '../star-map/query.ts';

export type Outcome<T = null> = { kind: 'ok'; value: T } | { kind: 'not_found' } | { kind: 'invalid' } | { kind: 'conflict' } | { kind: 'too_many' }
  | { kind: 'stale' };

export interface OnboardingView {
  role: 'self' | 'guardian';
  reports: Record<string, unknown>;
  /** 调用者自己那一方各字段的最大代号（迁移 0068）；没写过的字段不出现，提交时按 0 */
  generations: Record<string, number>;
  /** 已录成绩（迁移 0073 起每条带 mine：是调用者本人录入、可由本人删除） */
  exams: Record<string, unknown>[];
  /** 还没出分的考试安排（迁移 0073）：id、学科、类型、日期、满分、录入方、mine */
  exam_plans: Record<string, unknown>[];
  textbooks: Record<string, string | null>;
  progress: { step: string; status: string }[];
  /** 只在家长视图出现（迁移 0074）：孩子对名单内 5 项自述的当前回答，只含对家长可见的（生效之后填的或改过的）；与家长自己的回答分开 */
  child_reports?: Record<string, ChildAnswer>;
}

/** 孩子的一条自述回答（insight.child_self_reports）：值、代号（家长逐条删时带回）、填写时间；不含填写人 */
export interface ChildAnswer { value: Record<string, unknown>; generation: number; answered_at: string }

export interface ExamInput {
  subject: string;
  exam_type: string;
  exam_date: string;
  full_score: number;
  raw_score: number;
  rank_band?: string | null;
  scope_note?: string | null;
  difficulty_note?: string | null;
}

// 42501：无权（与不存在同样处理）；22023 / 23514 / 22P02 / 22007 / 22008 / 23502 / 22003：取值不合要求
const INVALID_CODES = new Set(['22023', '23514', '22P02', '22007', '22008', '23502', '22003']);

async function run<T>(pool: Pool, account: string, student: string, fn: (c: import('pg').PoolClient) => Promise<T>): Promise<Outcome<T>> {
  if (!isUuid(student) || !isUuid(account)) return { kind: 'not_found' };
  try {
    return { kind: 'ok', value: await withAccount(pool, account, fn) };
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (code === '42501') return { kind: 'not_found' };
    if (INVALID_CODES.has(code)) return { kind: 'invalid' };
    // 23505：同一字段并发提交撞上“当前行唯一”（库里已按字段加锁，这里兜底）→ 409；54000：写入量超上限 → 429
    if (code === '23505') return { kind: 'conflict' };
    if (code === '54000') return { kind: 'too_many' };
    // 55000 STALE_GENERATION：带的代号不是当前最大代号（迁移 0068）→ 409，调用方重新读取后再提交
    if (code === '55000' && (e as Error).message === 'STALE_GENERATION') return { kind: 'stale' };
    // P0002 NOTHING_TO_DELETE：逐条删除时这一题当前没有值（没写过或已删过，迁移 0069）→ 与不存在同样 404
    if (code === 'P0002' && (e as Error).message === 'NOTHING_TO_DELETE') return { kind: 'not_found' };
    throw e;
  }
}

export async function getOnboarding(pool: Pool, account: string, student: string): Promise<Outcome<OnboardingView>> {
  const r = await run(pool, account, student, async (c) => {
    await c.query('SET TRANSACTION READ ONLY');
    const { rows } = await c.query<{ v: OnboardingView | null }>('SELECT insight.onboarding_view($1) AS v', [student]);
    const v = rows[0]?.v ?? null;
    // 家长另读孩子对名单内 5 项的回答（迁移 0074，库里按绑定授权、按生效时间过滤）；学生视图不带这一项
    if (v?.role === 'guardian') {
      const c2 = await c.query<{ c: Record<string, ChildAnswer> }>('SELECT insight.child_self_reports($1) AS c', [student]);
      v.child_reports = c2.rows[0]?.c ?? {};
    }
    return v;
  });
  if (r.kind !== 'ok') return r;
  return r.value === null ? { kind: 'not_found' } : { kind: 'ok', value: r.value };
}

/** 提交一题：按调用者身份写学生自述或家长观察（身份由库判断，BFF 不看请求自报） */
export async function submitAnswer(pool: Pool, account: string, student: string, fieldId: string, value: unknown,
  expectedGeneration: unknown): Promise<Outcome> {
  if (typeof fieldId !== 'string' || !/^[a-z]+\.g[1-9]\.[a-z0-9_]{2,48}$/.test(fieldId) || value === null || typeof value !== 'object' || Array.isArray(value)
      || typeof expectedGeneration !== 'number' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || expectedGeneration > 2147483647) {
    return { kind: 'invalid' };
  }
  const r = await run(pool, account, student, async (c) => {
    const { rows } = await c.query<{ v: OnboardingView | null }>('SELECT insight.onboarding_view($1) AS v', [student]);
    const role = rows[0]?.v?.role;
    if (!role) return false;
    const fn = role === 'self' ? 'insight.submit_self_report' : 'insight.submit_guardian_report';
    await c.query(`SELECT ${fn}($1, $2, $3::jsonb, $4::integer)`, [student, fieldId, JSON.stringify(value), expectedGeneration]);
    return true;
  });
  if (r.kind !== 'ok') return r;
  return r.value ? { kind: 'ok', value: null } : { kind: 'not_found' };
}

/** 逐条删除的参数（学生删自己的、家长删自己的或孩子的共用）：字段代号格式、代号是非负整数 */
function deleteArgsOk(fieldId: unknown, expectedGeneration: unknown): fieldId is string {
  return typeof fieldId === 'string' && /^[a-z]+\.g[1-9]\.[a-z0-9_]{2,48}$/.test(fieldId)
    && !(typeof expectedGeneration !== 'number' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || expectedGeneration > 2147483647);
}

/** 删除一题（迁移 0069）：学生删自己的自述，家长删自己写的观察（身份由库判断）；历史全删，只留墓碑，代号加一 */
export async function deleteAnswer(pool: Pool, account: string, student: string, fieldId: unknown, expectedGeneration: unknown): Promise<Outcome> {
  if (!deleteArgsOk(fieldId, expectedGeneration)) return { kind: 'invalid' };
  const r = await run(pool, account, student, async (c) => {
    const { rows } = await c.query<{ v: OnboardingView | null }>('SELECT insight.onboarding_view($1) AS v', [student]);
    const role = rows[0]?.v?.role;
    if (!role) return false;
    const fn = role === 'self' ? 'insight.delete_self_report' : 'insight.delete_guardian_report';
    await c.query(`SELECT ${fn}($1, $2, $3::integer)`, [student, fieldId, expectedGeneration]);
    return true;
  });
  if (r.kind !== 'ok') return r;
  return r.value ? { kind: 'ok', value: null } : { kind: 'not_found' };
}

/** 家长删孩子的一条自述回答（迁移 0074）：只限名单内、对家长可见的当前回答（库里核对），学生本人照样能删、能重填。
 *  只给家长：学生会话走这里一律 404（学生删自己的走 deleteAnswer）。名单外的字段、看不到或没有值的回答都 404，代号对不上 409 */
export async function deleteChildAnswer(pool: Pool, account: string, student: string, fieldId: unknown, expectedGeneration: unknown): Promise<Outcome> {
  if (!deleteArgsOk(fieldId, expectedGeneration)) return { kind: 'invalid' };
  const r = await run(pool, account, student, async (c) => {
    const { rows } = await c.query<{ v: OnboardingView | null }>('SELECT insight.onboarding_view($1) AS v', [student]);
    if (rows[0]?.v?.role !== 'guardian') return false;
    await c.query('SELECT insight.delete_self_report($1, $2, $3::integer)', [student, fieldId, expectedGeneration]);
    return true;
  });
  if (r.kind !== 'ok') return r;
  return r.value ? { kind: 'ok', value: null } : { kind: 'not_found' };
}

/** 删除一条考试记录（迁移 0072，成绩或安排）：只能删调用者本人录入的当前记录（身份与归属由库判断），物理删除；
 *  删安排时对应成绩解除关联，预测与对账随之删除。成功时回调用者身份，供调用方通知洞察服务撤回以它为对象的判断 */
export async function deleteExam(pool: Pool, account: string, student: string, examId: unknown): Promise<Outcome<'self' | 'guardian'>> {
  if (typeof examId !== 'string' || !isUuid(examId)) return { kind: 'invalid' };
  const r = await run(pool, account, student, async (c) => {
    const { rows } = await c.query<{ v: OnboardingView | null }>('SELECT insight.onboarding_view($1) AS v', [student]);
    const role = rows[0]?.v?.role;
    if (!role) return null;
    await c.query('SELECT insight.delete_exam_record($1, $2::uuid)', [student, examId]);
    return role;
  });
  if (r.kind !== 'ok') return r;
  return r.value ? { kind: 'ok', value: r.value } : { kind: 'not_found' };
}

export async function submitExam(pool: Pool, account: string, student: string, e: ExamInput): Promise<Outcome> {
  const r = await run(pool, account, student, (c) => c.query(
    'SELECT insight.submit_exam_record($1, $2::platform.subject, $3, $4::date, $5, $6, $7, $8, $9)',
    [student, e.subject, e.exam_type, e.exam_date, e.full_score, e.raw_score, e.rank_band ?? null, e.scope_note ?? null, e.difficulty_note ?? null]));
  return r.kind === 'ok' ? { kind: 'ok', value: null } : r;
}

export async function setTextbook(pool: Pool, account: string, student: string, subject: string, version: string | null): Promise<Outcome> {
  const r = await run(pool, account, student, (c) => c.query('SELECT platform.set_subject_textbook($1, $2::platform.subject, $3)',
    [student, subject, version]));
  return r.kind === 'ok' ? { kind: 'ok', value: null } : r;
}

export async function recordStep(pool: Pool, account: string, student: string, step: string, status: string): Promise<Outcome> {
  const r = await run(pool, account, student, (c) => c.query('SELECT insight.record_onboarding_step($1, $2, $3)', [student, step, status]));
  return r.kind === 'ok' ? { kind: 'ok', value: null } : r;
}
