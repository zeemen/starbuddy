// 自适应诊断的学生端接口（SIE-02a，specs/sie-02a-math-diagnosis/spec.md 设计要点 1、5）。接口定义 openapi/diagnosis.v0.yaml。
// 学科：数学（aya）与道法（zhixing，specs/zhixing-diagnosis-session PR 2）。开始请求带学科；其余入口按会话上记的学科（库里读，经 RLS）。
// 两科同一套计量口径（diagnosis_full，额度按学生计、两科共用）、同一套宵禁、闸门与幂等；未结束会话按（学生、学科）各一个（迁移 0027）。
// 作答文本上限按学科：数学填空 200 字，道法简答 4000 字（与学习服务、知行适配器同一上限）。
//
// 只认学生本人：家长、其他学生、学生不存在一律 403（与 2-L 事件接口同一套错误码）；未登录 401 在 server.ts。
// 返回给前端的只有题面、步骤序号、题型、进度与会话状态：不含答案、题号、节点、选题理由、对错（规则 3、11）。
//
// 计量（规则 4，沿用 0009 / 0015 的计量函数，不改规则；安全审查 B1）：
//   - 开始：以学生身份预留 diagnosis_full（method = diagnose，幂等键 = 请求的幂等键，usage_id 由键派生），再请学习服务建会话；
//     学习服务确定拒绝 → 释放；结果未知 → 同一请求重试，仍不确定就不结算、不释放（留给过期任务）；
//   - 第一道题判分成功 → 立即结算（预留有效期 10 分钟，远短于一次诊断；之后放弃也不退）；之后每次作答再结算一次是幂等的；
//   - 已有未结束的会话（暂停后续做）：不预留，直接续做同一个会话（不另占额度）；续做当场到上限结束也结算（S10）；
//   - 放弃：只有还没有任何已作答的题时才释放；答过题的放弃按已结算处理（再结算一次，幂等）。
//     例外（迁移 0049，用户 2026-10-08 确认）：会话中途届别被改、学习服务回 409 SESSION_INCONSISTENT（reason = grade_changed，带 session_id）
//     时，前端“重新开始”放弃这个会话，学习服务在会话上记下 abandon_reason = grade_changed；这类放弃不论答没答过题都退回额度
//     （platform.meter_refund_grade_changed，库里按会话上的原因再核对，同一笔只退一次）。
//   - 第一道题在预留过期（开始后 10 分钟）之后才交：按现有规则“宁可少扣”不结算（lessons 待人确认 #3：有效期调长或按段计量）。
// 宵禁（安全审查 B2）：续做、取题、探针、作答入口以学生本人调计量只读函数 platform.meter_guard_status（迁移 0030，
//   4-H H3；读取在共享的 src/metering/curfew.ts），取它的 in_curfew：与 meter_reserve 同一个函数、同一个计量时钟（meter_now），BFF 不再自算宵禁（SIE-02a lessons #15）；
//   宵禁中先请学习服务把会话置为暂停，再回 402 reason = curfew。
// 探针：BFF 以学生身份调 2-L 的 insight.record_confidence_probe，幂等键由（会话、序号）派生（安全审查 S3：并发提交只写一行，
//   后到的内容不同时 23505，按派生键请学习服务找回同一条），把探针记到步骤；
// 作答落库后按 2-L 的 insight.link_probe_attempt 关联（尽力而为：时间窗外、已关联时不影响作答）。
// 分学科并发闸门（PLT-16 第一步，src/gate/subject-gate.ts；开关关时 deps.gate 为空，直接执行原来的代码）：学科按开始请求或会话的学科。
//   开始：本人核对之后、续做与预留之前取名额；取当前题：会话归属核对之后包住转发；探针、作答：宵禁检查之后包住转发。
//   排队与拒绝判断只在计量之前（被拒回 503 SUBJECT_BUSY：本次请求没有新增计量；之前已预留的用同一请求重试不再计），
//   已入闸请求持有名额直到处理结束（含失败、抛错，在 finally 里释放）；同一幂等键已预留过的开始（重放）绕过闸门；暂停、放弃不经闸门。
//   学习服务调用（含重试）另有整体总时限 DIAG_RETRY_BUDGET_MS（与再练对齐）。
import type { Pool } from 'pg';
import { busyHeaders, withSubjectSlot, type GateObserve, type SubjectGate } from '../gate/subject-gate.ts';
import { P } from '../http/problems.ts';
import { withAccount } from '../metering/db.ts';
import { inCurfew } from '../metering/curfew.ts';
import { meteringFingerprint } from '../metering/fingerprint.ts';
import { refundGradeChanged, release, reserve, settle } from '../metering/meter.ts';
import { usageIdFor, uuidv5 } from '../metering/uuid.ts';
import { isUuid } from '../star-map/query.ts';
import { pickRich } from '../item-rich.ts';
import type { DiagnosisLearning, DiagOutcome, SessionView } from './learning-client.ts';

export interface DiagnosisDeps {
  pool: Pool;
  learning: DiagnosisLearning;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: number[];
  /** 计量与关联的旁路记录（测试断言用）；只收事件名 */
  note?: (event: string) => void;
  /** 学习服务调用（含重试）的整体总时限，缺省 DIAG_RETRY_BUDGET_MS；单调时钟（测试注入） */
  retryBudgetMs?: number;
  monotonic?: () => number;
  /** 分学科并发闸门（PLT-16；开关关时为空）、访问日志的记录入口（ctx.note：只记学科码与闸门结果）、请求方断开的信号 */
  gate?: SubjectGate;
  observe?: GateObserve;
  signal?: AbortSignal | undefined;
}

export interface Reply { status: number; body: unknown; headers?: Record<string, string> }

const problem = (status: number, code: string, title: string, extra: Record<string, unknown> = {}): Reply =>
  ({ status, body: { type: `/problems/${code.toLowerCase()}`, title, status, code, ...extra } });
/**
 * 不是本人、学生或会话不存在、库端无权（42501）、学习服务 404：一律与其他路由逐字节相同的 404（specs/not-self-404，T26；
 * 原来是 403）。不区分“不存在”与“不是你”
 */
export const NOT_FOUND: Reply = { status: 404, body: JSON.parse(P.NOT_FOUND) as unknown };
const INVALID = problem(422, 'INVALID', 'invalid request');
const KEY_REUSED = problem(409, 'IDEMPOTENCY_KEY_REUSED', 'idempotency key reused with different content');
const UNAVAILABLE = problem(503, 'UPSTREAM_UNAVAILABLE', 'diagnosis service unavailable, retry with the same request');
/** 闸门被拒（PLT-16）：与 src/http/problems.ts 的 SUBJECT_BUSY 逐字节相同（单测核对），带 retry-after */
export const subjectBusy = (retryAfterSec: number): Reply =>
  ({ status: 503, body: JSON.parse(P.SUBJECT_BUSY) as unknown, headers: busyHeaders(retryAfterSec) });

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const CHOICE_KEY = /^[A-Z]$/;
export const PREDICTIONS = ['yes', 'no', 'unsure'] as const;
/** 作答文本的上限：解析时按最宽的（道法简答 4000 字），核对会话归属后按会话的学科再收紧（数学填空 200 字） */
export const DIAGNOSIS_SUBJECTS = ['aya', 'zhixing'] as const;
export type DiagnosisSubject = (typeof DIAGNOSIS_SUBJECTS)[number];
export const MAX_TEXT: Readonly<Record<DiagnosisSubject, number>> = { aya: 200, zhixing: 4000 };
const MAX_ANY_TEXT = Math.max(...Object.values(MAX_TEXT));
const isSubject = (v: unknown): v is DiagnosisSubject => (DIAGNOSIS_SUBJECTS as readonly unknown[]).includes(v);
const MAX_WORK = 20000;

const exactKeys = (o: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every((k) => k in o) && Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
const isKey = (v: unknown): v is string => typeof v === 'string' && UUID_V4.test(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

// ---------- 请求体 ----------
export interface StartInput { subject: DiagnosisSubject; idempotency_key: string }
export interface ProbeInput { seq: number; prediction: (typeof PREDICTIONS)[number]; asked_at: string; idempotency_key: string }
export interface AnswerInput { seq: number; answer: { text: string } | { choice: string[] }; work?: string; elapsed_sec: number;
                               idempotency_key: string }
export interface PauseInput { seq: number | null; step_elapsed_sec: number | null; idempotency_key: string }

export function parseStart(b: Record<string, unknown>): StartInput | null {
  const subject = b['subject'];
  if (!exactKeys(b, ['subject', 'idempotency_key']) || !isSubject(subject) || !isKey(b['idempotency_key'])) return null;
  return { subject, idempotency_key: b['idempotency_key'] };
}

export function parseProbe(b: Record<string, unknown>): ProbeInput | null {
  if (!exactKeys(b, ['seq', 'prediction', 'asked_at', 'idempotency_key'])) return null;
  const { seq, prediction, asked_at: asked, idempotency_key: key } = b;
  if (!isInt(seq, 1, 100) || !(PREDICTIONS as readonly unknown[]).includes(prediction) || !isKey(key)) return null;
  if (typeof asked !== 'string' || !RFC3339.test(asked) || !Number.isFinite(Date.parse(asked))) return null;
  return { seq, prediction: prediction as ProbeInput['prediction'], asked_at: asked, idempotency_key: key };
}

function parseAnswerValue(a: unknown): AnswerInput['answer'] | null {
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return null;
  const o = a as Record<string, unknown>;
  if (exactKeys(o, ['text'])) {
    const t = o['text'];
    return typeof t === 'string' && t.trim() !== '' && t.length <= MAX_ANY_TEXT ? { text: t } : null;
  }
  if (exactKeys(o, ['choice'])) {
    const c = o['choice'];
    if (!Array.isArray(c) || c.length < 1 || c.length > 8 || !c.every((k) => typeof k === 'string' && CHOICE_KEY.test(k))) return null;
    return new Set(c).size === c.length ? { choice: c as string[] } : null;
  }
  return null;
}

export function parseAnswer(b: Record<string, unknown>): AnswerInput | null {
  if (!exactKeys(b, ['seq', 'answer', 'elapsed_sec', 'idempotency_key'], ['work'])) return null;
  const answer = parseAnswerValue(b['answer']);
  const work = b['work'];
  if (!answer || !isInt(b['seq'], 1, 100) || !isInt(b['elapsed_sec'], 0, 7200) || !isKey(b['idempotency_key'])) return null;
  if (work !== undefined && (typeof work !== 'string' || work.trim() === '' || work.length > MAX_WORK)) return null;
  return { seq: b['seq'], answer, elapsed_sec: b['elapsed_sec'], idempotency_key: b['idempotency_key'],
           ...(typeof work === 'string' ? { work } : {}) };
}

export function parsePause(b: Record<string, unknown>): PauseInput | null {
  if (!exactKeys(b, ['idempotency_key'], ['seq', 'step_elapsed_sec']) || !isKey(b['idempotency_key'])) return null;
  const seq = b['seq'] === undefined ? null : b['seq'];
  const el = b['step_elapsed_sec'] === undefined ? null : b['step_elapsed_sec'];
  if ((seq !== null && !isInt(seq, 1, 100)) || (el !== null && !isInt(el, 0, 7200))) return null;
  return { seq: seq as number | null, step_elapsed_sec: el as number | null, idempotency_key: b['idempotency_key'] };
}

export function parseAbandon(b: Record<string, unknown>): string | null {
  return exactKeys(b, ['idempotency_key']) && isKey(b['idempotency_key']) ? b['idempotency_key'] : null;
}

// ---------- 身份与归属 ----------
async function isSelf(pool: Pool, account: string, student: string): Promise<boolean> {
  if (!isUuid(account) || !isUuid(student)) return false;
  return withAccount(pool, account, async (c) =>
    (await c.query<{ ok: boolean }>('SELECT platform.is_self_student($1::uuid) AS ok', [student])).rows[0]!.ok === true);
}

/**
 * 会话归属与学科：经 0027 的 RLS（只有学生本人读得到自己的会话）；读不到与不存在一样处理（null）。
 * 返回会话上记的学科（闸门槽位、作答上限按它）；不是诊断支持的学科也按不存在处理
 */
async function ownedSessionSubject(pool: Pool, account: string, student: string, session: string): Promise<DiagnosisSubject | null> {
  if (!isUuid(session) || !(await isSelf(pool, account, student))) return null;
  return withAccount(pool, account, async (c) => {
    const { rows } = await c.query<{ subject: string }>(
      'SELECT subject::text AS subject FROM platform.diagnosis_session WHERE id = $1::uuid AND student_id = $2::uuid', [session, student]);
    const s = rows[0]?.subject;
    return isSubject(s) ? s : null;
  });
}

/** 这个学生这一科未结束的会话（迁移 0027：按学生、学科唯一）；另一科的未结束会话不影响 */
async function openSessionId(pool: Pool, account: string, student: string, subject: DiagnosisSubject): Promise<string | null> {
  return withAccount(pool, account, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `SELECT id FROM platform.diagnosis_session WHERE student_id = $1::uuid AND subject = $2::platform.subject AND status IN ('active', 'paused')`,
      [student, subject]);
    return rows[0]?.id ?? null;
  });
}

// ---------- 宵禁（安全审查 B2） ----------
// 宵禁判断（计量只读函数 meter_guard_status 的 in_curfew）在 src/metering/curfew.ts，与错题再练共用；'forbidden'（看不到这个学生）在这里回 404。

export const CURFEW = problem(402, 'QUOTA_UNAVAILABLE', 'not available during curfew hours', { reason: 'curfew' });

/** 宵禁中：先请学习服务把会话置为暂停（尽力而为），再回 402 curfew；不在宵禁回 null */
async function curfewGate(deps: DiagnosisDeps, account: string, student: string, session: string | null): Promise<Reply | null> {
  const curfew = await inCurfew(deps.pool, account, student);
  if (curfew === 'forbidden') return NOT_FOUND;
  if (!curfew) return null;
  if (session !== null) {
    const p = await withRetry(deps, () => deps.learning.pause(student, session, null, null));
    deps.note?.(p.kind === 'ok' ? 'curfew_paused' : `curfew_pause_${p.kind}`);
  }
  return CURFEW;
}

// ---------- 学习服务调用：结果未知时同一请求重试 ----------
const DEFAULT_DELAYS = [300, 1000, 2000];
/** 学习服务调用（含重试）的整体总时限，与错题再练的 RETRY_BUDGET_MS 对齐（PLT-16 审查建议：名额不会被无限重试长期占住） */
export const DIAG_RETRY_BUDGET_MS = 45_000;
export async function withRetry<T>(deps: Pick<DiagnosisDeps, 'sleep' | 'retryDelaysMs' | 'retryBudgetMs' | 'monotonic' | 'note'>,
                                   fn: () => Promise<DiagOutcome<T>>): Promise<DiagOutcome<T>> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const mono = deps.monotonic ?? (() => performance.now());
  const budget = deps.retryBudgetMs ?? DIAG_RETRY_BUDGET_MS;
  const start = mono();
  let out = await fn();
  for (const d of deps.retryDelaysMs ?? DEFAULT_DELAYS) {
    if (out.kind !== 'unknown') break;
    if (mono() - start + d >= budget) {  // 总时限：等完这一下就超了，不再重试（结果仍未知，调用方照原样处理）
      deps.note?.('learning_retry_budget_exhausted');
      break;
    }
    await sleep(d);
    out = await fn();
  }
  return out;
}

/**
 * 学习服务的确定失败映射到学生端：会话 / 步骤 / 状态类冲突原样给出编码（不带明细）；其余 422。
 * 会话中途届别被改（409 SESSION_INCONSISTENT、reason = grade_changed，迁移 0049）：透传 reason 与 session_id，前端据此“重新开始”
 * （放弃这个会话再开新的，因届别变化放弃的退回额度）。session_id 只在等于本次请求所针对的、已核对归属的会话时透传
 * （expected：续做时是该学生未结束的会话，其余入口是路径里已核对归属的会话），否则只给编码。
 */
function fromFailure(p: { status: number; problem: { code?: string; session_id?: unknown; reason?: unknown } }, expected: string | null): Reply {
  const code = p.problem.code ?? '';
  if (p.status === 404) return NOT_FOUND;
  if (p.status === 501) return problem(503, 'DIAGNOSIS_UNAVAILABLE', 'diagnosis is not available');
  if (p.status === 409 && code === 'SESSION_INCONSISTENT' && p.problem.reason === 'grade_changed'
      && expected !== null && p.problem.session_id === expected) {
    return problem(409, code, 'the grade at session start changed; start again', { reason: 'grade_changed', session_id: expected });
  }
  if (p.status === 409 && ['STEP_NOT_CURRENT', 'INVALID_STATE', 'SESSION_INCONSISTENT'].includes(code)) {
    return problem(409, code, 'the session has moved on; fetch the current step');
  }
  if (p.status === 409 && code === 'ANSWER_CONFLICT') return problem(409, code, 'this step was already answered with a different answer');
  if (p.status === 409) return KEY_REUSED;
  if (code === 'NO_TARGETS') return problem(422, 'NO_TARGETS', 'no diagnosis available for this grade yet');
  return INVALID;
}

const replayHeader = (replayed: boolean) => ({ 'idempotent-replayed': replayed ? 'true' : 'false' });

async function settleQuietly(deps: DiagnosisDeps, account: string, usage: string): Promise<void> {
  // 会话结束才结算；预留已过期或已释放时不结算（宁可少扣，同 meteredCall）
  const s = await settle(deps.pool, account, usage, 1);
  deps.note?.(s.outcome === 'settled' ? (s.idempotent ? 'settle_replayed' : 'settled') : `settle_${s.state}`);
}

async function refundQuietly(deps: DiagnosisDeps, account: string, usage: string): Promise<void> {
  const r = await refundGradeChanged(deps.pool, account, usage);
  deps.note?.(r.outcome === 'refunded' ? (r.idempotent ? 'refund_replayed' : 'refunded')
    : r.outcome === 'released' ? (r.idempotent ? 'release_replayed' : 'released') : `refund_${r.reason ?? r.state}`);
}

async function releaseQuietly(deps: DiagnosisDeps, account: string, usage: string, reason: string): Promise<void> {
  const r = await release(deps.pool, account, usage, reason);
  deps.note?.(r.outcome === 'released' ? (r.idempotent ? 'release_replayed' : 'released') : `release_${r.state}`);
}

// ---------- 开始 / 续做 ----------
export async function startDiagnosis(deps: DiagnosisDeps, account: string, student: string, input: StartInput): Promise<Reply> {
  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;
  // 闸门：续做与预留之前（被拒的请求本次没有预留）；同一幂等键已经预留过（结果未知后的重放）绕过闸门，不再被拒
  const replay = deps.gate !== undefined && (await keyReserved(deps.pool, account, usageIdFor(input.idempotency_key)));
  return withSubjectSlot(deps.gate, slot(deps, input.subject, student, replay), subjectBusy, () => startAdmitted(deps, account, student, input));
}

/** 闸门的请求描述（学生 ID 只作进程内每生上限的计数键） */
const slot = (deps: DiagnosisDeps, subject: string, student: string, bypass = false) =>
  ({ subject, student, signal: deps.signal, observe: deps.observe, bypass });

/** 这个幂等键是否已经有预留（RLS：学生本人读得到自己的预留；只读 usage_id 一列） */
async function keyReserved(pool: Pool, account: string, usage: string): Promise<boolean> {
  return withAccount(pool, account, async (c) =>
    (await c.query('SELECT 1 FROM platform.usage_reservation WHERE usage_id = $1::uuid', [usage])).rowCount === 1);
}

async function startAdmitted(deps: DiagnosisDeps, account: string, student: string, input: StartInput): Promise<Reply> {
  const key = input.idempotency_key;
  const usage = usageIdFor(key);
  const open = await openSessionId(deps.pool, account, student, input.subject);
  if (open !== null) {
    // 续做：宵禁中不续做（会话置为暂停）；同一个会话，不预留（之前开始时已占过额度）
    const blocked = await curfewGate(deps, account, student, open);  // 宵禁：续做
    if (blocked) return blocked;
    const r = await withRetry(deps, () => deps.learning.start(student, input.subject, usage, key));
    if (r.kind === 'unknown') return UNAVAILABLE;
    if (r.kind === 'failure') return fromFailure(r, open);
    if (r.body.status === 'finished') await settleQuietly(deps, account, r.body.usage_id);  // 续做当场到上限结束也结算（S10）
    return { status: 200, body: { session_id: r.body.session_id, status: r.body.status }, headers: replayHeader(r.replayed) };
  }
  const fingerprint = meteringFingerprint('diagnose', { context: { subject: input.subject, student_ref: student }, mode: 'adaptive_session' });
  const res = await reserve(deps.pool, account, { studentId: student, resourceType: 'diagnosis_full', idempotencyKey: key,
                                                   requestFingerprint: fingerprint, quantity: 1, sourceMethod: 'diagnose' });
  switch (res.outcome) {
    case 'conflict':
      return KEY_REUSED;
    case 'insufficient': case 'no_entitlement': case 'daily_cap_reached': case 'curfew': case 'curfew_soon':
    case 'retained_no_ai': case 'dedup_in_progress':
      return problem(402, 'QUOTA_UNAVAILABLE', 'no diagnosis quota available right now', { reason: res.outcome });
  }
  if (res.outcome === 'existing' && res.state === 'released') return problem(409, 'KEY_FAILED_PREVIOUSLY', 'start again with a new key');
  if (res.outcome === 'existing' && res.state === 'expired') return problem(409, 'KEY_EXPIRED', 'start again with a new key');
  const holding = res.outcome === 'reserved' || res.outcome === 'dedup' || (res.outcome === 'existing' && res.state === 'reserved');
  deps.note?.(res.outcome === 'existing' ? `reserve_existing_${res.state}` : 'reserved');
  const r = await withRetry(deps, () => deps.learning.start(student, input.subject, usage, key));
  if (r.kind === 'unknown') return UNAVAILABLE;  // 不释放：结果未知，同一个键重试会找回同一笔预留与同一个会话
  if (r.kind === 'failure') {
    if (holding) await releaseQuietly(deps, account, usage, 'upstream_rejected');
    return fromFailure(r, null);
  }
  if (holding && r.body.usage_id !== usage) {
    await releaseQuietly(deps, account, usage, 'session_already_open');  // 并发开始：续做了已有会话，这笔不用
  } else if (r.body.status === 'finished') {
    await settleQuietly(deps, account, usage);
  }
  return { status: r.body.created ? 201 : 200, body: { session_id: r.body.session_id, status: r.body.status },
           headers: replayHeader(r.replayed) };
}

// ---------- 当前题 ----------
export function publicView(v: SessionView): Record<string, unknown> {
  // PLT-12：学习服务开了 LEARNING_PRESENT_ITEM_SOURCE=adapter 时题面多带 rich（受限富文本）。按白名单重建后才转；
  // 重建不过（多余字段、HTML 标签、危险公式命令等）就丢掉 rich，前端只显示纯文字题面（React 按文本转义）
  const rich = v.step === null || v.step.item.rich === undefined ? null
    : pickRich(v.step.item.rich, (v.step.item.options ?? []).map((o) => o.key));
  const step = v.step === null ? null : {
    seq: v.step.seq, kind: v.step.kind, probe_recorded: v.step.probe_recorded, step_elapsed_sec: v.step.step_elapsed_sec,
    item: { format: v.step.item.format, stem: v.step.item.stem,
            ...(v.step.item.options ? { options: v.step.item.options.map((o) => ({ key: o.key, text: o.text })) } : {}),
            // 道法简答（format = text）：作答字数上限，前端据此限制输入
            ...(v.step.item.format === 'text' && v.step.item.max_length !== undefined ? { max_length: v.step.item.max_length } : {}),
            ...(rich ? { rich } : {}) },
  };
  return { session_id: v.session_id, status: v.status, elapsed_sec: v.elapsed_sec, time_budget_sec: v.time_budget_sec,
           item_count: v.item_count, item_limit: v.item_limit, process_tasks: v.process_tasks === true, step };
}

/**
 * 会话结束的计量：结束 → 结算；放弃 → 没答过题才释放，答过题按已结算处理（再结算一次是幂等的）。
 * 因届别变化放弃（学习服务返回 abandon_reason = grade_changed，迁移 0049）：不论答没答过题都退回额度
 * （platform.meter_refund_grade_changed：未结算的释放、已结算的加回；只认会话上记下的原因，同一笔只退一次）。
 * 取当前题时的会话视图也带放弃原因（退回审查 S5）：放弃那一次的退回没做成（结果未知、进程中断）时，前端再取当前题会补调（幂等）。
 * 库里拒绝退回（超出每个额度周期 1 次的上限、余量为 0 等）时不退，放弃照常成功
 */
async function settleIfDone(deps: DiagnosisDeps, account: string,
                            v: { status: string; usage_id: string; item_count: number; abandon_reason?: string | null }): Promise<void> {
  if (v.status === 'finished') await settleQuietly(deps, account, v.usage_id);
  if (v.status === 'abandoned' && v.abandon_reason === 'grade_changed') {
    await refundQuietly(deps, account, v.usage_id);
    return;
  }
  if (v.status === 'abandoned') {
    if (v.item_count > 0) await settleQuietly(deps, account, v.usage_id);
    else await releaseQuietly(deps, account, v.usage_id, 'abandoned');
  }
}

export async function currentStep(deps: DiagnosisDeps, account: string, student: string, session: string): Promise<Reply> {
  const subject = await ownedSessionSubject(deps.pool, account, student, session);
  if (subject === null) return NOT_FOUND;
  // 闸门：包住转发（结算在名额内、闸门之后）
  return withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => currentAdmitted(deps, account, student, session));
}

async function currentAdmitted(deps: DiagnosisDeps, account: string, student: string, session: string): Promise<Reply> {
  const r = await withRetry(deps, () => deps.learning.current(student, session));
  if (r.kind === 'unknown') return UNAVAILABLE;
  if (r.kind === 'failure') return fromFailure(r, session);
  if (r.body.status === 'active') {
    const blocked = await curfewGate(deps, account, student, session);  // 宵禁：取题
    if (blocked) return blocked;
  }
  await settleIfDone(deps, account, r.body);
  return { status: 200, body: publicView(r.body) };
}

// ---------- 探针 ----------
/** 探针的幂等键由（会话、序号）派生：同一步只可能有一条探针（安全审查 S3） */
export const DIAG_PROBE_NAMESPACE = '6c2f9d4e-1b7a-4e53-8f0c-2a9d5e7b3c61';
export const probeKeyFor = (session: string, seq: number): string => uuidv5(DIAG_PROBE_NAMESPACE, `${session}|${seq}`);

export async function submitProbe(deps: DiagnosisDeps, account: string, student: string, session: string, input: ProbeInput): Promise<Reply> {
  const subject = await ownedSessionSubject(deps.pool, account, student, session);
  if (subject === null) return NOT_FOUND;
  const blocked = await curfewGate(deps, account, student, session);  // 宵禁：探针
  if (blocked) return blocked;
  // 闸门：宵禁检查之后包住转发
  return withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => probeAdmitted(deps, account, student, session, input));
}

async function probeAdmitted(deps: DiagnosisDeps, account: string, student: string, session: string, input: ProbeInput): Promise<Reply> {
  const cur = await withRetry(deps, () => deps.learning.current(student, session));
  if (cur.kind === 'unknown') return UNAVAILABLE;
  if (cur.kind === 'failure') return fromFailure(cur, session);
  const step = cur.body.step;
  if (cur.body.status !== 'active' || step === null || step.seq !== input.seq) {
    return problem(409, 'STEP_NOT_CURRENT', 'the session has moved on; fetch the current step');
  }
  // 这一步已经记过探针：只认第一次的预测（不再写新的探针行）
  if (step.probe_recorded) return { status: 200, body: { status: 'ok' }, headers: replayHeader(true) };
  const probeKey = probeKeyFor(session, input.seq);
  let ref: { probe_id: string } | { probe_key: string };
  try {
    ref = { probe_id: await withAccount(deps.pool, account, async (c) => (await c.query<{ id: string }>(
      'SELECT id FROM insight.record_confidence_probe($1, $2::platform.subject, $3, $4, $5::timestamptz, $6::uuid)',
      [student, step.subject, step.item_id, input.prediction, input.asked_at, probeKey])).rows[0]!.id) };
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (code === '42501') return NOT_FOUND;
    // 同一步已有一条探针（并发提交或上一次没记到步骤上）：不另写，按派生键请学习服务记那一条（只认第一次的预测）
    if (code === '23505') ref = { probe_key: probeKey };
    else if (code === '54000') return problem(429, 'TOO_MANY', 'too many writes');
    else if (['22023', '23514', '22P02', '22007', '22008'].includes(code)) return INVALID;
    else throw e;
  }
  const r = await withRetry(deps, () => deps.learning.probe(student, session, input.seq, ref));
  if (r.kind === 'unknown') return UNAVAILABLE;
  if (r.kind === 'failure') return fromFailure(r, session);
  return { status: 200, body: { status: 'ok' }, headers: replayHeader(r.replayed) };
}

// ---------- 作答 ----------
export async function submitAnswer(deps: DiagnosisDeps, account: string, student: string, session: string, input: AnswerInput): Promise<Reply> {
  const subject = await ownedSessionSubject(deps.pool, account, student, session);
  if (subject === null) return NOT_FOUND;
  // 作答文本按会话的学科收紧（数学填空 200 字）：超了与请求体不合法一样回 422，不调学习服务、不经宵禁与闸门
  if ('text' in input.answer && input.answer.text.length > MAX_TEXT[subject]) return INVALID;
  const blocked = await curfewGate(deps, account, student, session);  // 宵禁：作答
  if (blocked) return blocked;
  // 闸门：宵禁检查之后包住转发（判分后的结算在名额内、闸门之后）
  return withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => answerAdmitted(deps, account, student, session, input));
}

async function answerAdmitted(deps: DiagnosisDeps, account: string, student: string, session: string, input: AnswerInput): Promise<Reply> {
  const r = await withRetry(deps, () => deps.learning.answer(student, session, {
    seq: input.seq, answer: input.answer, elapsed_sec: input.elapsed_sec, idempotency_key: input.idempotency_key,
    ...(input.work !== undefined ? { work: input.work } : {}) }));
  if (r.kind === 'unknown') return UNAVAILABLE;
  if (r.kind === 'failure') return fromFailure(r, session);
  if (r.body.probe_id) {
    try {
      await withAccount(deps.pool, account, (c) =>
        c.query('SELECT insight.link_probe_attempt($1, $2::uuid, $3::uuid)', [student, r.body.probe_id, r.body.attempt_id]));
      deps.note?.('probe_linked');
    } catch (e) {
      // 尽力而为：探针写入 2 小时后才作答（暂停跨天）等时间窗外的情况不关联，不影响作答（lessons）
      deps.note?.(`probe_link_failed_${(e as { code?: string }).code ?? 'unknown'}`);
    }
  }
  // 第一道题判分成功即结算（之后放弃不退；再结算是幂等的）：不等会话结束，免得预留先过期（安全审查 B1）
  await settleQuietly(deps, account, r.body.usage_id);
  return { status: 200, body: { status: r.body.status }, headers: replayHeader(r.replayed) };
}

// ---------- 暂停 / 放弃 ----------
export async function pauseSession(deps: DiagnosisDeps, account: string, student: string, session: string, input: PauseInput): Promise<Reply> {
  if ((await ownedSessionSubject(deps.pool, account, student, session)) === null) return NOT_FOUND;
  const r = await withRetry(deps, () => deps.learning.pause(student, session, input.seq, input.step_elapsed_sec));
  if (r.kind === 'unknown') return UNAVAILABLE;
  if (r.kind === 'failure') return fromFailure(r, session);
  return { status: 200, body: { status: r.body.status }, headers: replayHeader(r.replayed) };
}

export async function abandonSession(deps: DiagnosisDeps, account: string, student: string, session: string): Promise<Reply> {
  if ((await ownedSessionSubject(deps.pool, account, student, session)) === null) return NOT_FOUND;
  const r = await withRetry(deps, () => deps.learning.abandon(student, session));
  if (r.kind === 'unknown') return UNAVAILABLE;
  if (r.kind === 'failure') return fromFailure(r, session);
  // 普通放弃：没答过题才释放，答过题不退；因届别变化放弃（abandon_reason = grade_changed）：退回额度（库函数按会话上的原因再核对）
  await settleIfDone(deps, account, r.body);
  return { status: 200, body: { status: r.body.status }, headers: replayHeader(r.replayed) };
}
