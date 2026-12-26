// 讲题对话的学生端接口（specs/t5-tutoring 第三节，计量 [NEEDS-HUMAN]）。接口定义 openapi/practice.v0.yaml。
//
// 能不能聊、说什么由学习服务与阿鸦决定；BFF 管三件事：对话历史、条数上限、计量。
// 历史：不落库。每轮把最近 3 轮和已说条数封进 sbc1 历史下发（AES-256-GCM，绑定学生与票据的幂等键，2 小时过期），前端原样带回；
//   改过、过期、换学生、换题都解不开，回 422 CHAT_HISTORY_INVALID。前端自己拼的历史没有入口。
// 条数：每张票据最多 10 条，第几条由历史里的已说条数定，收到任何一句回话（含固定的话）都算一条；说满 409 CHAT_LIMIT。
//   丢掉或回退历史想重来：结算过的那一条幂等键已用过、内容不同，预留冲突，409 CHAT_OUT_OF_SYNC，不会多聊。
// 计量（规则 4）：每条预留 ai_active_time 1 分钟（method = teach），以学生本人身份；usage_id 由幂等键派生。
//   幂等键由“票据的键、第几条、第几次尝试”派生，前端不带。同一条同样的内容重发 → 同一笔预留，学习服务与模型路由按键找回，不重复扣。
//   老师的话（reply）→ 结算；固定的话（没答好、用不了、转介）与确定失败 → 释放；结果未知 → 不结算不释放，原样重发即可。
//   释放过、过期了的那一次尝试不能再用（库里是终态），重发时换下一次尝试的键重新预留。
// 学生的话、老师的话、历史都不进日志；转介那一轮不进历史；学习服务只记“触发过”，不存原话（迁移 0095，specs/t6-referral-record）。
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { withSubjectSlot } from '../gate/subject-gate.ts';
import { withAccount } from '../metering/db.ts';
import { meteringFingerprint } from '../metering/fingerprint.ts';
import { usageIdFor } from '../metering/uuid.ts';
import type { Reply } from '../http/routes.ts';
import { chatProblem as PROBLEM, curfewBlocked, EXPIRY_MARGIN_MS, fromFailure, fromUnknown, gateSlot, HINT_CONTROL, isDeterministic, isSelf, NOT_FOUND,
         PRACTICE_UNAVAILABLE, quota, releaseSubjective, reserveSubjective, settleSubjective, subjectBusy, SUBJECTS, TICKET_EXPIRED, TICKET_INVALID,
         UPSTREAM_UNAVAILABLE, withRetry, type PracticeDeps } from './service.ts';
import { MAX_SEALED, openTicket, SEALED_PREFIX, type OpenedTicket } from './ticket.ts';

export const CHAT_PREFIX = 'sbc1.';
export const CHAT_LIMIT = 10;
/** 学生一句的上限（按字符计，与学习服务同一口径） */
export const MAX_CHAT_MESSAGE = 200;
export const MAX_CHAT_TEXT = 400;
export const CHAT_HISTORY_TTL_MS = 2 * 60 * 60_000;
/** 3 轮、每个字符按最费的编码也放得下；加上票据与这一句仍在请求体上限 16 KB 之内（tests/practice-chat-units.test.ts 核对） */
export const MAX_CHAT_SEALED = 12_000;
const MAX_ROUNDS = 3;
/** 同一条最多换几次键：只有上一次确定失败、或固定的话没送到又重发时才换 */
const MAX_ATTEMPTS = 20;
export const CHAT_STATUSES = ['reply', 'blocked', 'unavailable', 'referral'] as const;
export type ChatStatus = (typeof CHAT_STATUSES)[number];

export interface ChatTurn { role: 'student' | 'tutor'; text: string }
export interface ChatHistory { count: number; turns: ChatTurn[] }
export interface ChatInput { ticket: string; message: string; history?: string }

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const length = (s: string): number => [...s].length;
/** 不成对的代理字符编不进 UTF-8，学习服务会当成内部错误 */
const LONE_SURROGATE = /\p{Surrogate}/u;
/** 控制字符（换行、制表除外）；表情里的零宽连接符照收 */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;

/** 请求体：票据、这一句、上一轮给的历史（第一句没有）。幂等键、usage_id、条数、角色、拼好的历史一律拒收 */
export function parseChat(b: Record<string, unknown>): ChatInput | null {
  if (!Object.keys(b).every((k) => k === 'ticket' || k === 'message' || k === 'history')) return null;
  const { ticket, message, history } = b;
  if (typeof ticket !== 'string' || !ticket.startsWith(SEALED_PREFIX) || ticket.length > MAX_SEALED) return null;
  if (typeof message !== 'string' || message.trim() === '' || length(message) > MAX_CHAT_MESSAGE || LONE_SURROGATE.test(message) || CONTROL.test(message)) return null;
  if (history === undefined) return { ticket, message };
  return typeof history === 'string' && history.startsWith(CHAT_PREFIX) && history.length <= MAX_CHAT_SEALED ? { ticket, message, history } : null;
}

// ---------- 封存的历史 ----------
const aad = (student: string, ticketKey: string) => Buffer.from(`starbuddy-practice-chat:v1:${student}:${ticketKey}`, 'utf8');

export function sealHistory(key: Buffer, student: string, ticketKey: string, h: ChatHistory, now: number): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(student, ticketKey));
  const plain = JSON.stringify({ n: h.count, x: now + CHAT_HISTORY_TTL_MS, h: h.turns.map((t) => t.text) });
  return CHAT_PREFIX + Buffer.concat([iv, c.update(plain, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}

/** 解开历史；伪造、篡改、过期、换学生、换题（票据的键不同）一律 null */
export function openHistory(key: Buffer, student: string, ticketKey: string, sealed: string, now: number): ChatHistory | null {
  const body = sealed.slice(CHAT_PREFIX.length);
  if (!sealed.startsWith(CHAT_PREFIX) || !/^[A-Za-z0-9_-]+$/.test(body)) return null;
  const raw = Buffer.from(body, 'base64url');
  if (raw.length <= 28) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(aad(student, ticketKey));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const v = JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8')) as { n: number; x: number; h: string[] };
    if (now >= v.x) return null;
    return { count: v.n, turns: v.h.map((text, i) => ({ role: i % 2 === 0 ? 'student' : 'tutor', text })) };
  } catch {
    return null;
  }
}

// ---------- 幂等键 ----------
/** 这一条第 attempt 次尝试的键（UUIDv4 形状）：由票据的键派生，前端算不出来 */
export function chatKey(ticketKey: string, count: number, attempt: number): string {
  const b = createHash('sha256').update(`starbuddy-practice-chat:v1|${ticketKey}|${count}|${attempt}`, 'utf8').digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** 第一个还能用的键：释放过、过期了的预留是终态，跳过；全用完（同一条反复确定失败）为 null */
async function pickKey(pool: Pool, account: string, student: string, ticketKey: string, count: number): Promise<string | null> {
  const keys = Array.from({ length: MAX_ATTEMPTS }, (_, a) => chatKey(ticketKey, count, a));
  const { rows } = await withAccount(pool, account, (c) => c.query<{ usage_id: string }>(
    `SELECT usage_id::text FROM platform.usage_reservation WHERE usage_id = ANY($1::uuid[]) AND student_id = $2::uuid AND state IN ('released', 'expired')`,
    [keys.map(usageIdFor), student]));
  const closed = new Set(rows.map((r) => r.usage_id));
  return keys.find((k) => !closed.has(usageIdFor(k))) ?? null;
}

/** 响应白名单：状态与一段文字；多出来的字段不转，形状不对整条不给 */
export function pickChat(v: unknown): { status: ChatStatus; text: string } | null {
  if (!isRecord(v) || !(CHAT_STATUSES as readonly unknown[]).includes(v['status'])) return null;
  const { status, text } = v;
  if (typeof text !== 'string' || text.trim() === '' || length(text) > MAX_CHAT_TEXT || HINT_CONTROL.test(text)) return null;
  return { status: status as ChatStatus, text };
}

export async function practiceChat(deps: PracticeDeps, account: string, student: string, code: string, input: ChatInput): Promise<Reply> {
  const subject = SUBJECTS[code];
  if (subject === undefined) return NOT_FOUND;
  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;
  // 本地能判的拒绝都在预留之前
  const t = openTicket(deps.key, student, input.ticket);
  if (!t || t.subject !== subject) return TICKET_INVALID;
  if (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS) return TICKET_EXPIRED;
  const history = input.history === undefined ? { count: 0, turns: [] } : openHistory(deps.key, student, t.idempotencyKey, input.history, deps.now());
  if (!history) return PROBLEM.HISTORY_INVALID;
  if (history.count >= CHAT_LIMIT) return PROBLEM.LIMIT;
  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：对话（预留之前）
  if (blocked) return blocked;
  return withSubjectSlot(deps.gate, gateSlot(deps, subject, student), subjectBusy, () => admitted(deps, account, student, subject, t, history, input.message));
}

async function admitted(deps: PracticeDeps, account: string, student: string, subject: string, t: OpenedTicket, history: ChatHistory,
                        message: string): Promise<Reply> {
  const key = await pickKey(deps.pool, account, student, t.idempotencyKey, history.count);
  if (key === null) return PRACTICE_UNAVAILABLE;
  const fingerprint = meteringFingerprint('teach', { domain: 'practice_chat', subject, entry_id: t.entryId, ticket: t.ticket, history: history.turns, message });
  const hold = await reserveSubjective(deps, account, student, key, fingerprint, 'chat');
  if (hold.outcome === 'forbidden') return NOT_FOUND;
  if (hold.outcome === 'conflict') return PROBLEM.OUT_OF_SYNC;
  if (hold.outcome === 'quota') return quota(hold.reason);
  const r = await withRetry(deps, (ms) => deps.learning.chat(student, subject, { ticket: t.ticket, answer_key: t.idempotencyKey, message, history: history.turns,
                                                                                  idempotency_key: key, usage_id: hold.usage }, ms));
  const release = async () => { if (hold.holding) await releaseSubjective(deps, account, hold.usage, 'chat'); };
  if (r.kind === 'unknown') {
    if (isDeterministic(r)) await release();  // 没配好、或回答没通过平台核对：学生什么也没拿到，重试也不会变
    return fromUnknown(r);
  }
  if (r.kind === 'failure') {
    await release();
    return fromFailure(r, 'chat');
  }
  const out = pickChat(r.body);
  if (!out) {  // 学习服务应答了却不是约定的形状：不给学生看，也不扣
    await release();
    return UPSTREAM_UNAVAILABLE;
  }
  if (out.status !== 'reply') await release();
  else if (hold.holding) await settleSubjective(deps, account, hold, 'chat');
  // 模型没看到的（用不了）与转介的那一轮不进历史
  const kept = out.status === 'reply' || out.status === 'blocked';
  const turns = kept ? [...history.turns, { role: 'student' as const, text: message }, { role: 'tutor' as const, text: out.text }] : history.turns;
  const count = history.count + 1;
  return { status: 200, body: JSON.stringify({ ...out, remaining: CHAT_LIMIT - count,
    history: sealHistory(deps.key, student, t.idempotencyKey, { count, turns: turns.slice(-2 * MAX_ROUNDS) }, deps.now()) }) };
}
