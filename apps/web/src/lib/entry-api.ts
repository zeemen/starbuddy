// 点点课堂外入口（specs/diandian-entry-intent PR 4）的 BFF 客户端（接口 services/bff/openapi/entry.v0.yaml）：只在服务端调用
// （server action），浏览器不直连 BFF，前端也不直连学习服务。全文件只有一处 fetch。
// 先过前端开关（src/entry/features.ts）：开关关时不发任何请求，直接按 404 返回。
// 前端不判断授权、不选科目：科目由 BFF 按在读学科给；返回值再由 src/entry/view.ts 按白名单挑字段。
import { entryIntentEnabled } from '../entry/features.ts';
import { bffBaseUrl, bffHeaders, type BffSession } from './bff.ts';
import { isUuid } from './star-map.ts';

/** reason：402 时 BFF 给的原因编码（curfew） */
export type EntryApi = { ok: true; value: unknown } | { ok: false; status: number; code: string; reason: string | null };

const OFF = { ok: false, status: 404, code: 'NOT_FOUND', reason: null } as const;
/** 学习服务等模型最多 10 秒，BFF 到学习服务 15 秒：这里多留余量 */
const TIMEOUT_MS = 20_000;
/** 留转介记录：不调模型，用不了那么久；浏览器里 server action 排队执行，拖久了会挡住学生接着问题 */
const REFERRAL_TIMEOUT_MS = 5_000;

/** 学生带题来问的原文转 BFF 判意图（不扣次；原文不落库、不进日志） */
export const postEntryIntent = (s: BffSession, student: string, text: string): Promise<EntryApi> => post(s, student, 'intent', { text });
/** 学生点了“不是题目，想找人说说”：留一条转介记录；没有请求体 */
export const postEntryReferral = (s: BffSession, student: string): Promise<EntryApi> => post(s, student, 'referral');

async function post(s: BffSession, student: string, what: 'intent' | 'referral', body?: { text: string }): Promise<EntryApi> {
  if (!entryIntentEnabled()) return OFF;
  if (!isUuid(student)) return OFF;
  let r: Response;
  try {
    r = await fetch(`${bffBaseUrl()}/bff/v0/students/${student}/entry/${what}`, {
      method: 'POST', headers: { ...(await bffHeaders(s, true)), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(what === 'intent' ? TIMEOUT_MS : REFERRAL_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 503, code: 'UNAVAILABLE', reason: null };
  }
  let json: unknown = null;
  try { json = JSON.parse(await r.text()); } catch { /* 非 JSON：按错误处理 */ }
  if (r.ok) return { ok: true, value: json };
  const field = (k: string): string | null => json && typeof json === 'object' && typeof (json as Record<string, unknown>)[k] === 'string'
    ? (json as Record<string, string>)[k]! : null;
  return { ok: false, status: r.status, code: field('code') ?? 'INTERNAL', reason: field('reason') };
}
