// 错题再练的视图挑选与错误映射（纯函数，单测在 tests/practice.test.ts）。
// BFF 已按白名单只转条目状态、轮次、节点与层次、题面、判分结论与条目新状态；这里再按同一份白名单挑一遍（防止以后多给了什么被原样带进页面）：
// 不渲染掌握、置信度、证据 ID、错因、题目引用、复测标记、同族限定标记、空原因编码（规则 3、11）。
// 任何一条形状不对，整页按“暂时无法获取”处理（不挑着显示一部分）；唯一的例外是知识节点编号：不合前端口径时只隐藏这一行的编号（node_id 置 null），
// 其余照常显示（编号只是给人看的标签，不参与任何判断）。
import type { PracticeApi } from '../lib/practice-api.ts';
import { mathRuns, pickRich, type RichInline, type RichItem } from '../lib/rich-item.ts';
import { MAX_TEXT_ANSWER } from '../diagnosis/limits.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 公共知识层的节点编号（与 BFF 今日计划同一口径）；不合的不显示 */
export const NODE_ID = /^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}$/;
const TICKET = /^sbp1\.[A-Za-z0-9_-]+$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

export const ENTRY_STATUSES = ['due', 'waiting', 'closed', 'exhausted', 'unavailable'] as const;
export const AFTER_STATUSES = ['due', 'waiting', 'closed', 'exhausted'] as const;
export const LEVELS = ['know', 'understand', 'apply', 'synthesize'] as const;
export const SOURCES = ['wrong', 'hint_followup'] as const;
export const VERDICTS = ['correct', 'incorrect', 'partial', 'needs_review', 'not_applicable'] as const;
/** 条目为什么在等（只在 status = waiting 时出现，specs/zhixing-practice-subjective）：下一轮时间没到，或简答作答在等复核 */
export const WAITING_REASONS = ['round_delay', 'pending_review'] as const;
export const FORMATS = ['single', 'multi', 'fill', 'text'] as const;

/** 交题前自报的把握度（与 BFF、platform.attempt.self_report 同一组取值，specs/practice-unsure） */
export const SELF_REPORTS = ['confident', 'unsure', 'guessed'] as const;
export type SelfReport = (typeof SELF_REPORTS)[number];

export const HINT_STATUSES = ['given', 'withheld', 'none'] as const;
export const MAX_HINT_LEVEL = 3;

export const CHAT_STATUSES = ['reply', 'blocked', 'unavailable', 'referral'] as const;
/** 学生一句的上限（按字符计，与 BFF 同一口径） */
export const MAX_CHAT_MESSAGE = 200;
export const CHAT_HISTORY = /^sbc1\.[A-Za-z0-9_-]{1,11995}$/;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];
export type AfterStatus = (typeof AFTER_STATUSES)[number];
export type WaitingReason = (typeof WAITING_REASONS)[number];

export interface EntryView {
  /** 不合 NODE_ID 时为 null：页面只隐藏这一行的编号。node_name：已发布地图的节点名（BFF 给，拿不到为 null，页面退回显示编号） */
  entry_id: string; node_id: string | null; node_name: string | null; cognitive_level: (typeof LEVELS)[number]; source: (typeof SOURCES)[number]; status: EntryStatus;
  round: number; max_rounds: number; next_round_at: string | null;
  /** 只在 status = waiting 时可能有；没有时为 null（页面按原来的“下一轮还没开始”显示） */
  waiting_reason: WaitingReason | null;
}
/**
 * rich：PLT-12 受限富文本题面（只在学习服务开了 present_item 题面来源时有；src/lib/rich-item.ts）。
 * format = text：道法简答（specs/zhixing-practice-subjective），max_length 是作答字数上限（1–4000），只在 text 题出现，没有选项
 */
export interface ItemView { format: (typeof FORMATS)[number]; stem: string; options?: { key: string; text: string }[]; max_length?: number; rich?: RichItem }
/** hints：这道题能不能要提示；chat：这道题能不能和老师对话（BFF 给 true 时才有入口） */
export interface ReadyView { entry_id: string; round: number; item: ItemView; ticket: string; hints: boolean; chat: boolean }
/** 对话的一轮：老师的话（或一句固定的话）按 $…$ 切好；remaining 还能说几句；history 是 BFF 封装的不透明串，下一句原样带回 */
export interface ChatView { status: (typeof CHAT_STATUSES)[number]; runs: RichInline[]; remaining: number; history: string }
/** 一级提示：runs 是原文按 $…$ 切成的文字与公式，没有给时为 null；next：还能要的下一级，没有就是 null */
export interface HintView { status: (typeof HINT_STATUSES)[number]; level: number; next: number | null; runs: RichInline[] | null }
export interface AnswerView {
  /** 待复核时为 null：页面只显示“等待复核”，不显示结论 */
  verdict: Exclude<(typeof VERDICTS)[number], 'needs_review'> | null;
  pending_review: boolean;
  entry: { entry_id: string; status: AfterStatus; round: number; next_round_at: string | null; waiting_reason: WaitingReason | null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1000;
const isTime = (v: unknown): v is string => typeof v === 'string' && RFC3339.test(v) && Number.isFinite(Date.parse(v));
const oneOf = <T extends string>(xs: readonly T[], v: unknown): v is T => typeof v === 'string' && (xs as readonly string[]).includes(v);
const isMaxLength = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_TEXT_ANSWER;

/**
 * waiting_reason（与 BFF 同一口径）：缺省为 null；给了就必须在允许的枚举里且 status = waiting，否则这一条不合格（返回 undefined，调用方整条作废）。
 * allowed：再练是 round_delay / pending_review，复测只有 pending_review
 */
export function pickWaitingReason<T extends string>(v: unknown, status: unknown, allowed: readonly T[]): T | null | undefined {
  if (v === undefined) return null;
  return status === 'waiting' && oneOf(allowed, v) ? v : undefined;
}

/** 知识点名（specs/practice-retest-list-polish）：1–100 个字符、不含控制字符才用；否则当作没有（只影响这一行显示编号，不影响整页） */
export function pickNodeName(v: unknown): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= 100 && !/[\u0000-\u001f\u007f]/.test(v) ? v : null;
}

function pickEntry(e: unknown): EntryView | null {
  if (!isRecord(e)) return null;
  const { entry_id, node_id, node_name, cognitive_level, source, status, round, max_rounds, next_round_at } = e;
  const waiting_reason = pickWaitingReason(e['waiting_reason'], status, WAITING_REASONS);
  if (typeof entry_id !== 'string' || !UUID.test(entry_id)
      || !oneOf(LEVELS, cognitive_level) || !oneOf(SOURCES, source) || !oneOf(ENTRY_STATUSES, status) || !isInt(round) || !isInt(max_rounds)
      || (next_round_at !== null && !isTime(next_round_at)) || waiting_reason === undefined) {
    return null;
  }
  const node = typeof node_id === 'string' && NODE_ID.test(node_id) ? node_id : null;
  return { entry_id, node_id: node, node_name: node ? pickNodeName(node_name) : null, cognitive_level, source, status, round, max_rounds,
           next_round_at: next_round_at as string | null, waiting_reason };
}

/** 列表：每条只取这些字段；empty_reason 等编码不上页面 */
export function pickQueue(raw: unknown): EntryView[] | null {
  if (!isRecord(raw) || !Array.isArray(raw['entries']) || raw['entries'].length > 200) return null;
  const out = raw['entries'].map(pickEntry);
  return out.every((e): e is EntryView => e !== null) ? out : null;
}

/** 做完这一条之后接着练哪一条：按列表顺序取它后面第一条能练的，后面没有就从头找；都没有为 null（specs/practice-keep-item） */
export function followingEntry(entries: readonly EntryView[], entry: string): string | null {
  const at = entries.findIndex((e) => e.entry_id === entry);
  const open = [...entries.slice(at + 1), ...entries.slice(0, at + 1)].filter((e) => e.status === 'due' && e.entry_id !== entry);
  return open[0]?.entry_id ?? null;
}

/** 考试安排的学科（产品命名空间）→ 再练的学科码；没有再练的学科不在表里（specs/exam-scope-practice） */
export const EXAM_PRACTICE_SUBJECT: Readonly<Record<string, 'math' | 'politics' | undefined>> = { aya: 'math', zhixing: 'politics' };

/** 考试范围里的再练条目：知识点编号在范围里、现在能练的在前，下一轮还没开始或等复核的在后；做完的、没有题的不列 */
export function entriesInScope(entries: readonly EntryView[], nodeIds: readonly string[]): EntryView[] {
  const scope = new Set(nodeIds);
  const inScope = entries.filter((e) => e.node_id !== null && scope.has(e.node_id));
  return [...inScope.filter((e) => e.status === 'due'), ...inScope.filter((e) => e.status === 'waiting')];
}

export type NextView = { kind: 'ready'; ready: ReadyView } | { kind: 'empty' };

/**
 * 题面（再练与复测共用一份，与 BFF 的 readItem 同一口径）：只取 format、stem、options、max_length、rich。
 * 选择题必须有选项、填空与简答不能有；简答必须带 1–4000 的 max_length，其余题型的 max_length 不转。不合格返回 null（整题作废）
 */
export function pickItem(item: unknown): ItemView | null {
  if (!isRecord(item)) return null;
  const { format, stem, options } = item;
  if (!oneOf(FORMATS, format) || typeof stem !== 'string' || stem === '' || stem.length > 4000) return null;
  let opts: { key: string; text: string }[] | undefined;
  if (options !== undefined) {
    if (!Array.isArray(options) || options.length > 26
        || !options.every((o) => isRecord(o) && typeof o['key'] === 'string' && /^[A-Za-z0-9]{1,8}$/.test(o['key']) && typeof o['text'] === 'string')) {
      return null;
    }
    opts = options.map((o) => ({ key: (o as { key: string }).key, text: (o as { text: string }).text }));
  }
  const free = format === 'fill' || format === 'text';
  if (free !== (opts === undefined || opts.length === 0)) return null;
  if (format === 'text' && !isMaxLength(item['max_length'])) return null;
  // PLT-12：富文本题面按白名单重建；不合格就丢掉 rich，退回纯文字题面照常出题（与 BFF、诊断同一口径，审查建议 10）
  let rich: RichItem | undefined;
  if (item['rich'] !== undefined) {
    rich = pickRich(item['rich'], (opts ?? []).map((o) => o.key)) ?? undefined;
  }
  return { format, stem, ...(opts && opts.length > 0 ? { options: opts } : {}),
           ...(format === 'text' ? { max_length: item['max_length'] as number } : {}), ...(rich ? { rich } : {}) };
}

/** 取题：一道题（pickItem 挑过的题面）与不透明票据，或这一轮不可用（空原因编码不上页面） */
export function pickNext(raw: unknown, entry: string): NextView | null {
  if (!isRecord(raw)) return null;
  if (raw['status'] === 'unavailable') return { kind: 'empty' };
  if (raw['status'] !== 'ready') return null;
  const { entry_id, round, ticket } = raw;
  if (entry_id !== entry || !isInt(round) || typeof ticket !== 'string' || ticket.length > 2400 || !TICKET.test(ticket)) return null;
  const item = pickItem(raw['item']);
  return item ? { kind: 'ready', ready: { entry_id: entry, round, ticket, item, hints: raw['hints'] === true, chat: raw['chat'] === true } } : null;
}

/** 提示：等级必须是要的那一级；given 才有原文，其余状态带了原文就整条不要（与 BFF 同一口径） */
export function pickHint(raw: unknown, level: number): HintView | null {
  if (!isRecord(raw) || !oneOf(HINT_STATUSES, raw['status']) || raw['level'] !== level) return null;
  const { status, text, next_level } = raw;
  if (next_level !== null && (next_level !== level + 1 || next_level > MAX_HINT_LEVEL || status === 'none')) return null;
  if (status !== 'given') return text === undefined ? { status, level, next: next_level, runs: null } : null;
  if (typeof text !== 'string' || text.trim() === '' || text.length > 4000) return null;
  return { status, level, next: next_level, runs: mathRuns(text) };
}

/** 对话回话：状态、文字、剩余条数与历史缺一或不合格，整条不要 */
export function pickChat(raw: unknown): ChatView | null {
  if (!isRecord(raw) || !oneOf(CHAT_STATUSES, raw['status'])) return null;
  const { status, text, remaining, history } = raw;
  if (typeof text !== 'string' || text.trim() === '' || [...text].length > 400) return null;
  if (typeof remaining !== 'number' || !Number.isInteger(remaining) || remaining < 0 || remaining > 9) return null;
  if (typeof history !== 'string' || !CHAT_HISTORY.test(history)) return null;
  return { status, runs: mathRuns(text), remaining, history };
}

/** 老师的一段话按句末标点拆开（公式不拆），拼回去与原文逐字相同；供学生点其中一句“这句没看懂”（specs/tutor-quote） */
export function replySentences(runs: readonly RichInline[]): RichInline[][] {
  const out: RichInline[][] = [[]];
  for (const r of runs) {
    if (r.type !== 'text') {
      const last = out.at(-1)!.at(-1);
      if (last?.type === 'text' && /[。？！；][」”）]*\s*$/.test(last.text)) out.push([]);  // 上一句在公式前就说完了
      out.at(-1)!.push(r);
      continue;
    }
    const parts = r.text.split(/(?<=[。？！；][」”）]*)(?![。？！；」”），、])/);
    parts.forEach((text, i) => {
      if (i > 0) out.push([]);
      if (text !== '') out.at(-1)!.push({ type: 'text', text });
    });
  }
  return out.filter((s) => s.length > 0);
}

/** 发出去的一条消息：引了老师的话就放在最前面（公式照原来的 $…$ 写），后面接学生自己写的，可以不写 */
export function chatMessage(prefix: string, quote: readonly RichInline[] | null, typed: string): string {
  if (quote === null) return typed.trim();
  const said = quote.map((r) => (r.type === 'math' ? `$${r.latex}$` : r.type === 'text' ? r.text : '')).join('').trim();
  return `${prefix}${said}\n${typed.trim()}`.trim();
}

/** 学生自己还能写几个字：整条消息不超过 MAX_CHAT_MESSAGE（引用与换行也算） */
export const chatRoom = (prefix: string, quote: readonly RichInline[] | null): number =>
  quote === null ? MAX_CHAT_MESSAGE : Math.max(0, MAX_CHAT_MESSAGE - [...chatMessage(prefix, quote, '')].length - 1);

/** 作答结果：判分结论（契约枚举）与条目新状态；待复核（pending_review 或 needs_review）时不给结论 */
export function pickAnswer(raw: unknown, entry: string): AnswerView | null {
  if (!isRecord(raw) || !oneOf(VERDICTS, raw['verdict']) || !isRecord(raw['entry'])) return null;
  if (raw['pending_review'] !== undefined && raw['pending_review'] !== true) return null;
  const { entry_id, status, round, next_round_at } = raw['entry'];
  const waiting_reason = pickWaitingReason(raw['entry']['waiting_reason'], status, WAITING_REASONS);
  if (entry_id !== entry || !oneOf(AFTER_STATUSES, status) || !isInt(round) || (next_round_at !== null && !isTime(next_round_at))
      || waiting_reason === undefined) return null;
  const pending = raw['pending_review'] === true || raw['verdict'] === 'needs_review';
  const verdict = pending ? null : (raw['verdict'] as AnswerView['verdict']);
  return { verdict, pending_review: pending, entry: { entry_id, status, round, next_round_at: next_round_at as string | null, waiting_reason } };
}

/** 页面上的错误编码（PRACTICE_ERROR 的键）；not_found 页面按“没有找到”，login 去登录页 */
export type UiError =
  | 'curfew' | 'no_entitlement' | 'daily_limit_reached' | 'not_due' | 'ticket_used' | 'expired' | 'invalid_answer' | 'retry' | 'rate_limited'
  | 'unavailable' | 'not_found' | 'login';

/**
 * BFF 的失败 → 页面错误编码（services/bff/openapi/practice.v0.yaml）：
 *   402（宵禁、没有权益、今天的自练次数用完）、409（条目不开、票据已用）、410（票据过期）、422（作答形状不对、票据无效）、
 *   429（作答时被限流：请求没进 BFF 的处理，票据还能用；稍等之后用同一张票据、原样的作答再提交一次）、
 *   503（UPSTREAM_UNAVAILABLE / 断连：作答时结果未知，用同一张票据再提交一次，BFF 不再计次；PRACTICE_UNAVAILABLE：确定失败；
 *   SUBJECT_BUSY：分学科并发闸门满了，本次没有新增计量；作答时按 429 同样处理（留票据、原样重发），取题时按“稍后再试”）。
 */
export function uiError(r: Extract<PracticeApi<unknown>, { ok: false }>, op: 'next' | 'answer' | 'hint' | 'chat'): UiError {
  const { status, code, reason } = r;
  if (status === 401) return 'login';
  if (status === 404) return 'not_found';
  if (status === 402) return reason === 'curfew' || reason === 'no_entitlement' || reason === 'daily_limit_reached' ? reason : 'unavailable';
  if (status === 409 && code === 'PRACTICE_NOT_DUE') return 'not_due';
  if (status === 409 && (code === 'TICKET_USED' || code === 'KEY_SEALED')) return 'ticket_used';
  if (status === 410) return 'expired';
  if (status === 422 && code === 'TICKET_INVALID') return 'ticket_used';
  if (status === 422 && code === 'INVALID_ANSWER') return 'invalid_answer';
  // PLT-16 分学科并发闸门：这一科暂时满了（本次请求没有新增计量）。作答按限流处理：留着票据、原样重发首次作答
  // （之前若有一次结果未知的提交已计次，同一张票据重试绕过闸门、不再计次）；取题沿用“暂时无法完成，请稍后再试”。不另加文案
  if (status === 503 && code === 'SUBJECT_BUSY') return op === 'answer' ? 'rate_limited' : 'unavailable';
  if (op === 'answer' && status === 503 && (code === 'UPSTREAM_UNAVAILABLE' || code === 'UNAVAILABLE')) return 'retry';
  if (op === 'answer' && status === 429) return 'rate_limited';
  return 'unavailable';
}

/**
 * 对话的失败 → 页面编码（PRACTICE_CHAT_ERROR 的键）：
 *   retry：结果未知、被限流或这一科正忙。之前那次可能已经收下，所以这句话锁住，原样再发（BFF 找回同一笔预留，不重复扣时长）；
 *   curfew 与票据、条目的问题沿用 uiError；其余是这段对话自己的结束原因。
 */
export type ChatError = 'retry' | 'quota' | 'hint_first' | 'limit' | 'broken' | 'unavailable';
export function chatError(r: Extract<PracticeApi<unknown>, { ok: false }>): ChatError | UiError {
  const { status, code, reason } = r;
  if (code === 'CHAT_LIMIT') return 'limit';
  if (code === 'CHAT_OUT_OF_SYNC' || code === 'CHAT_HISTORY_INVALID') return 'broken';
  if (code === 'HINT_FIRST') return 'hint_first';
  if (status === 402 && reason !== 'curfew') return 'quota';
  if (status === 429 || (status === 503 && (code === 'UPSTREAM_UNAVAILABLE' || code === 'UNAVAILABLE' || code === 'SUBJECT_BUSY'))) return 'retry';
  return uiError(r, 'chat');
}

/** 这张票据还能不能再用：结果未知（retry）、被限流（rate_limited）与作答形状不对（invalid_answer）留着票据；其余要换一道题或回列表 */
export const keepsTicket = (e: UiError): boolean => e === 'retry' || e === 'rate_limited' || e === 'invalid_answer';
/**
 * 再提交时必须原样发首次提交的作答快照（作答控件禁用）：幂等键在票据里，同一张票据换了作答会被 BFF 判 TICKET_USED。
 * 限流时分不清之前有没有一次结果未知的提交，按同样处理。
 */
export const resubmitsSnapshot = (e: UiError): boolean => e === 'retry' || e === 'rate_limited';
/** 需要换一道题（重新取题）的错误 */
export const needsNewItem = (e: UiError): boolean => e === 'ticket_used' || e === 'expired';

/** 要提示时遇到这些，这道题就做不下去了：交给外层显示；其余只算“这一级没拿到”，不影响作答 */
export const stopsItem = (e: UiError): boolean => needsNewItem(e) || e === 'not_due' || e === 'curfew' || e === 'not_found';

/** 北京时间 YYYY-MM-DD HH:mm（下一轮开放时间；放在 data-value 元素里，不拼进文案） */
export function shanghaiMinute(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
}
