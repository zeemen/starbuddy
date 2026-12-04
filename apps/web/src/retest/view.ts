// 复测与验证题的视图挑选与错误映射（纯函数，单测在 tests/retest.test.ts）。
// BFF 已按白名单只转条目 ID、节点与层次、类别、状态、题面、判分结论与条目新状态；这里再按同一份白名单挑一遍：
// 不渲染掌握、置信度、证据 ID、错因、任务原因、空原因编码、题目引用（规则 3、11）。形状不对整页按“暂时无法获取”处理；
// 唯一的例外是知识节点编号：不合前端口径时只隐藏这一行的编号。题面的挑选与再练同一份（src/practice/view.ts 的 pickNext 口径）。
import type { RetestApi } from '../lib/retest-api.ts';
import { LEVELS, NODE_ID, pickItem, pickNodeName, pickWaitingReason, uiError as practiceUiError, UUID, VERDICTS, type ItemView, type UiError }
  from '../practice/view.ts';

export { UUID };
const TICKET = /^sbr1\.[A-Za-z0-9_-]+$/;

export const KINDS = ['retest', 'verify'] as const;
// waiting：简答作答在等复核（specs/zhixing-practice-subjective；只在学习服务打开简答进再练的学科出现）
export const ENTRY_STATUSES = ['due', 'waiting', 'unavailable'] as const;
export const AFTER_STATUSES = ['due', 'waiting', 'done'] as const;
/** 复测条目只会因为等复核而 waiting（没有“下一轮”） */
export const WAITING_REASONS = ['pending_review'] as const;
type RetestWaitingReason = (typeof WAITING_REASONS)[number];

export interface RetestEntryView {
  entry_id: string; node_id: string | null; node_name: string | null; cognitive_level: (typeof LEVELS)[number]; kind: (typeof KINDS)[number];
  status: (typeof ENTRY_STATUSES)[number]; waiting_reason: RetestWaitingReason | null;
}
export interface RetestReadyView { entry_id: string; kind: (typeof KINDS)[number]; item: ItemView; ticket: string }
export interface RetestAnswerView {
  /** 待复核时为 null：页面只显示“等待复核” */
  verdict: Exclude<(typeof VERDICTS)[number], 'needs_review'> | null;
  pending_review: boolean;
  entry: { entry_id: string; status: (typeof AFTER_STATUSES)[number]; waiting_reason: RetestWaitingReason | null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = <T extends string>(xs: readonly T[], v: unknown): v is T => typeof v === 'string' && (xs as readonly string[]).includes(v);

function pickEntry(e: unknown): RetestEntryView | null {
  if (!isRecord(e)) return null;
  const { entry_id, node_id, node_name, cognitive_level, kind, status } = e;
  const waiting_reason = pickWaitingReason(e['waiting_reason'], status, WAITING_REASONS);
  if (typeof entry_id !== 'string' || !UUID.test(entry_id) || !oneOf(LEVELS, cognitive_level) || !oneOf(KINDS, kind) || !oneOf(ENTRY_STATUSES, status)
      || waiting_reason === undefined) {
    return null;
  }
  const node = typeof node_id === 'string' && NODE_ID.test(node_id) ? node_id : null;
  return { entry_id, node_id: node, node_name: node ? pickNodeName(node_name) : null, cognitive_level, kind, status, waiting_reason };
}

/** 列表：每条只取这些字段 */
export function pickRetestQueue(raw: unknown): RetestEntryView[] | null {
  if (!isRecord(raw) || !Array.isArray(raw['entries']) || raw['entries'].length > 200) return null;
  const out = raw['entries'].map(pickEntry);
  return out.every((e): e is RetestEntryView => e !== null) ? out : null;
}

export type RetestNextView = { kind: 'ready'; ready: RetestReadyView } | { kind: 'empty' };

/** 取题：一道题（题面与再练同一份 pickItem）、类别与不透明票据，或这一条暂时没有题 */
export function pickRetestNext(raw: unknown, entry: string): RetestNextView | null {
  if (!isRecord(raw)) return null;
  if (raw['status'] === 'unavailable') return { kind: 'empty' };
  if (raw['status'] !== 'ready') return null;
  const { entry_id, kind, ticket } = raw;
  if (entry_id !== entry || !oneOf(KINDS, kind) || typeof ticket !== 'string' || ticket.length > 2400 || !TICKET.test(ticket)) return null;
  const item = pickItem(raw['item']);
  return item ? { kind: 'ready', ready: { entry_id: entry, kind, ticket, item } } : null;
}

/** 作答结果：判分结论（契约枚举）与条目新状态（due / waiting / done）；待复核时不给结论 */
export function pickRetestAnswer(raw: unknown, entry: string): RetestAnswerView | null {
  if (!isRecord(raw) || !oneOf(VERDICTS, raw['verdict']) || !isRecord(raw['entry'])) return null;
  if (raw['pending_review'] !== undefined && raw['pending_review'] !== true) return null;
  const { entry_id, status } = raw['entry'];
  const waiting_reason = pickWaitingReason(raw['entry']['waiting_reason'], status, WAITING_REASONS);
  if (entry_id !== entry || !oneOf(AFTER_STATUSES, status) || waiting_reason === undefined) return null;
  const pending = raw['pending_review'] === true || raw['verdict'] === 'needs_review';
  const verdict = pending ? null : (raw['verdict'] as RetestAnswerView['verdict']);
  return { verdict, pending_review: pending, entry: { entry_id, status, waiting_reason } };
}

/** BFF 的失败 → 页面错误编码：与错题再练同一套（RETEST_NOT_DUE 对应再练的 PRACTICE_NOT_DUE） */
export function retestUiError(r: Extract<RetestApi<unknown>, { ok: false }>, op: 'next' | 'answer'): UiError {
  if (r.status === 409 && r.code === 'RETEST_NOT_DUE') return 'not_due';
  return practiceUiError(r, op);
}
