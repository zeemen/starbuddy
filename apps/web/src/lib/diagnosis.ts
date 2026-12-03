// 自适应诊断的 BFF 客户端（数学 SIE-02a、道法 specs/zhixing-diagnosis-session；只在服务端调用，浏览器不直连 BFF）。接口见 services/bff/openapi/diagnosis.v0.yaml。
// BFF 只回题面、步骤序号、题型与进度，不回答案、题号、节点、对错；这里再按白名单取一遍字段再交给页面。
import { parseRetryAfter } from './retry-after.ts';
import { bffBaseUrl, bffHeaders, type BffSession } from './bff.ts';
import { pickRich, type RichItem } from './rich-item.ts';
import { isUuid } from './star-map.ts';
import { MAX_TEXT_ANSWER } from '../diagnosis/limits.ts';

export type StepKind = 'adaptive' | 'process' | 'explain';
/**
 * rich：PLT-12 受限富文本题面（只在学习服务开了 present_item 题面来源时有；src/lib/rich-item.ts）。
 * format = text：道法简答（specs/zhixing-diagnosis-session），max_length 是作答字数上限（1–4000），只在 text 题出现
 */
export interface ItemView { format: 'single' | 'multi' | 'fill' | 'text'; stem: string; options?: { key: string; text: string }[];
                            max_length?: number; rich?: RichItem }
export interface DiagnosisStep { seq: number; kind: StepKind; item: ItemView; probe_recorded: boolean; step_elapsed_sec: number }
export interface DiagnosisView {
  session_id: string;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  elapsed_sec: number;
  time_budget_sec: number;
  item_count: number;
  item_limit: number;
  /** 本次是否作答过过程题或讲解题：结束页据此决定说不说“老师会看你的过程”（不是对学生的结论） */
  process_tasks: boolean;
  step: DiagnosisStep | null;
}
export type Answer = { text: string } | { choice: string[] };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isKey = (s: unknown): s is string => typeof s === 'string' && UUID_V4.test(s);

/**
 * reason：402 时 BFF 给的原因编码（例如 curfew = 宵禁时段）；409 SESSION_INCONSISTENT 时 reason = grade_changed 表示会话中途届别被改，
 * sessionId 是要“重新开始”（放弃）的那个会话（迁移 0049）
 */
export type Result<T> = { ok: true; value: T } | { ok: false; status: number; code: string | null; reason?: string | null; sessionId?: string | null;
  /** 响应带合口径的 retry-after 时的秒数（src/lib/retry-after.ts；specs/diagnosis-probe-retry），没有时不出现 */
  retryAfterSec?: number };

/**
 * 作答提交的结果（server action 的返回，组件 Diagnosis.tsx 按它分支）：retryable / retryAfterSec 只在可重试的失败时出现，
 * 组件据此冷却提交按钮（specs/diagnosis-answer-cooldown）
 */
export interface AnswerOutcome { ok: boolean; curfew?: boolean; restart?: string; retryable?: boolean; retryAfterSec?: number | null }

async function call<T>(account: BffSession, student: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Result<T>> {
  if (!isUuid(student)) return { ok: false, status: 404, code: 'NOT_FOUND' };  // 与 BFF 一致（specs/not-self-404）
  let r: Response;
  try {
    r = await fetch(`${bffBaseUrl()}/bff/v0/students/${student}/diagnosis/sessions${path}`, {
      method,
      headers: { ...(await bffHeaders(account, method !== 'GET')), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return { ok: false, status: 503, code: null };
  }
  let parsed: unknown = null;
  try {
    parsed = await r.json();
  } catch {
    /* 非 JSON：按失败处理 */
  }
  if (!r.ok) {
    const field = (k: string): string | null => parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>)[k] === 'string'
      ? (parsed as Record<string, string>)[k]! : null;
    const f = failure(r.status, field('code'), field('reason'), field('session_id'));
    const retryAfterSec = parseRetryAfter(r.headers.get('retry-after'));
    return retryAfterSec === null || f.ok ? f : { ...f, retryAfterSec };
  }
  return { ok: true, value: parsed as T };
}

/** 失败结果：session_id 只在“会话中途届别被改”（409 SESSION_INCONSISTENT、reason = grade_changed）且是 UUID 时保留 */
export function failure(status: number, code: string | null, reason: string | null, sessionId: string | null): Result<never> {
  const restart = status === 409 && code === 'SESSION_INCONSISTENT' && reason === 'grade_changed' && isUuid(sessionId ?? '');
  return { ok: false, status, code, reason, ...(restart ? { sessionId } : {}) };
}

/** 会话中途届别被改：返回要“重新开始”的会话 ID（先放弃它，再开新会话）；其余情况 null */
export const restartSession = (r: Result<unknown>): string | null => (!r.ok && r.sessionId ? r.sessionId : null);

/** 简答作答的字数上限（BFF 只转 1–4000 的整数；不合格就不带，组件按 4000 兜底，BFF 再按会话的学科收紧） */
const isMaxLength = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_TEXT_ANSWER;

/** 只取白名单字段（防止 BFF 以后多给了什么被原样带进页面） */
export function pickView(v: DiagnosisView): DiagnosisView {
  const s = v.step;
  // PLT-12：富文本题面按白名单重建；不合格就不用（只显示纯文字题面）
  const rich = s === null || s.item.rich === undefined ? null : pickRich(s.item.rich, (s.item.options ?? []).map((o) => o.key));
  return {
    session_id: v.session_id, status: v.status, elapsed_sec: v.elapsed_sec, time_budget_sec: v.time_budget_sec,
    item_count: v.item_count, item_limit: v.item_limit, process_tasks: v.process_tasks === true,
    step: s === null ? null : {
      seq: s.seq, kind: s.kind, probe_recorded: s.probe_recorded, step_elapsed_sec: s.step_elapsed_sec,
      item: { format: s.item.format, stem: s.item.stem, ...(s.item.options ? { options: s.item.options.map((o) => ({ key: o.key, text: o.text })) } : {}),
              ...(s.item.format === 'text' && isMaxLength(s.item.max_length) ? { max_length: s.item.max_length } : {}),
              ...(rich ? { rich } : {}) },
    },
  };
}

/** 宵禁时段（BFF 402 reason = curfew）：前端提示“今天先到这里” */
export const isCurfew = (r: Result<unknown>): boolean => !r.ok && r.status === 402 && r.reason === 'curfew';

/** subject：BFF 学科码（aya = 数学、zhixing = 道法；由 src/diagnosis/ops.ts 按前端学科码映射，浏览器不直接给） */
export const startDiagnosis = (account: BffSession, student: string, subject: 'aya' | 'zhixing', key: string) =>
  call<{ session_id: string; status: string }>(account, student, 'POST', '', { subject, idempotency_key: key });

export async function currentDiagnosis(account: BffSession, student: string, session: string): Promise<Result<DiagnosisView>> {
  if (!isUuid(session)) return { ok: false, status: 404, code: 'NOT_FOUND' };
  const r = await call<DiagnosisView>(account, student, 'GET', `/${session}`);
  return r.ok ? { ok: true, value: pickView(r.value) } : r;
}

export const probeDiagnosis = (account: BffSession, student: string, session: string, seq: number, prediction: string, key: string,
  askedAt = new Date()) =>
  call<{ status: string }>(account, student, 'POST', `/${session}/probe`, { seq, prediction, asked_at: askedAt.toISOString(), idempotency_key: key });

export const answerDiagnosis = (account: BffSession, student: string, session: string, seq: number, answer: Answer, work: string | null,
  elapsedSec: number, key: string) =>
  call<{ status: string }>(account, student, 'POST', `/${session}/answer`,
    { seq, answer, elapsed_sec: elapsedSec, idempotency_key: key, ...(work !== null ? { work } : {}) });

/** 放弃（“重新开始”用）：因届别变化放弃的，BFF 退回额度 */
export const abandonDiagnosis = (account: BffSession, student: string, session: string, key: string) =>
  call<{ status: string }>(account, student, 'POST', `/${session}/abandon`, { idempotency_key: key });

export const pauseDiagnosis =(account: BffSession, student: string, session: string, seq: number | null, stepElapsedSec: number, key: string) =>
  call<{ status: string }>(account, student, 'POST', `/${session}/pause`,
    { ...(seq !== null ? { seq, step_elapsed_sec: stepElapsedSec } : {}), idempotency_key: key });
