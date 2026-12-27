// 点点课堂外入口的意图判断（学生端；specs/diandian-entry-intent PR 3b，[NEEDS-HUMAN]：BFF 路由、计量判断；接口定义 openapi/entry.v0.yaml）。
//
// 学生在课堂外打字带一道题来找点点：BFF 只认学生本人，按 platform.subject_enrollment 取这个学生开通的科目（数学、语文、道德与法治），
// 连同原文转学习服务（/internal/v1/entry/intent，经模型路由 T1 × L2 判意图），把结构化决定按白名单转给前端。
//   - 只认学生本人：家长会话在任何查询之前 403（路由 auth = student）；兄妹、另一户、学生不存在一律同一个 404（specs/not-self-404）；
//   - 没有在读任何可带题来问的科目：409 ENTRY_NO_SUBJECTS，不调学习服务（待人确认，见 lessons）；
//   - 宵禁中 402 curfew，不调学习服务（不花模型成本）。科目在宵禁之前查：开通科目按 RLS 只读得到本人的，
//     核对本人这一步因此有自己的可观测结果（变异“点点入口：不核对学生本人”）；
//   - 不计量（规格第六节第 3 条）：意图判断不扣学生额度、不预留，只记模型成本（学习服务的路由账本与成本护栏）；
//     本文件不导入任何计量函数（route-matrix 的 METER_CALLERS 静态核对）；
//   - 学生原文只在内存里经过：不落库、不进日志（访问日志只记路由模板与学生 ID 的哈希，server.ts）；
//   - 不重试：每次调用都是一次模型调用；结果未知回 503，由前端出选择卡（PR 4）；
//   - 返回只有决定、意图、科目与知识节点编码，没有给学生看的文字（话术由前端按决定取人写人审的占位），不含关于学生的陈述（规则 11）。
import type { Pool } from 'pg';
import { CURFEW, NOT_FOUND } from '../diagnosis/service.ts';
import { P } from '../http/problems.ts';
import { withAccount } from '../metering/db.ts';
import { inCurfew } from '../metering/curfew.ts';
import { isUuid } from '../star-map/query.ts';
import type { EntryLearning, EntryOutcome, IntentBody } from './learning-client.ts';

export interface EntryOptions {
  /** 功能开关 entry_intent（缺省关闭：路由不注册） */
  enabled?: boolean;
  /** 学习服务客户端（开关打开但不配时一律 503 ENTRY_UNAVAILABLE） */
  learning?: EntryLearning;
}

export interface EntryDeps { pool: Pool; learning: EntryLearning }

export interface Reply { status: number; body: unknown }

const problem = (status: number, code: string, title: string, extra: Record<string, unknown> = {}): Reply =>
  ({ status, body: { type: `/problems/${code.toLowerCase()}`, title, status, code, ...extra } });
/** 请求体不合格：与其他路由逐字节相同（P.INVALID；H6 身份注入用例要求未知键一律是这一个 422） */
export const INVALID: Reply = { status: 422, body: JSON.parse(P.INVALID) as unknown };
export const ENTRY_UNAVAILABLE = problem(503, 'ENTRY_UNAVAILABLE', 'diandian entry is not available');
const UNAVAILABLE = problem(503, 'UPSTREAM_UNAVAILABLE', 'entry service unavailable');
const NO_SUBJECTS = problem(409, 'ENTRY_NO_SUBJECTS', 'no subject is open for this student');

/** 学生原文上限（与学习服务 MAX_TEXT_CHARS 一致，按 Unicode 码点数） */
export const MAX_TEXT_CHARS = 500;
/** 可以带题来问的科目（英语搁置），顺序固定：学习服务的产品码 → 前端学科码（platform.subject_catalog，与今日计划、讲评课目录同口径） */
export const ENTRY_SUBJECTS: Readonly<Record<string, string>> = { aya: 'math', wenli: 'chinese', zhixing: 'politics' };
const DECISIONS = ['route', 'choose', 'close', 'referral', 'back_to_study'] as const;
const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export type Decision = (typeof DECISIONS)[number];
export interface DecisionView { decision: Decision; intent: 'hint' | 'learn' | null; subject: string | null; node_id: string | null }

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.every((k) => k in o) && Object.keys(o).every((k) => keys.includes(k));

// ---------- 请求体 ----------
/** 只收原文：不收科目（由平台按开通科目给）、学生 ID、知识点、额度相关字段 */
export function parseIntent(b: Record<string, unknown>): { text: string } | null {
  if (!exactKeys(b, ['text'])) return null;
  const text = b['text'];
  if (typeof text !== 'string' || text.trim() === '' || [...text].length > MAX_TEXT_CHARS) return null;
  return { text };
}

// ---------- 身份与开通科目 ----------
async function isSelf(pool: Pool, account: string, student: string): Promise<boolean> {
  if (!isUuid(account) || !isUuid(student)) return false;
  return withAccount(pool, account, async (c) =>
    (await c.query<{ ok: boolean }>('SELECT platform.is_self_student($1::uuid) AS ok', [student])).rows[0]!.ok === true);
}

/** 在读学科（与今日计划同口径：status = active、目录不是 planned），只取可以带题来问的三科；回学习服务的产品码 */
async function openSubjects(pool: Pool, account: string, student: string): Promise<string[]> {
  const rows = await withAccount(pool, account, async (c) => (await c.query<{ product: string }>(
    `SELECT DISTINCT c.product::text AS product FROM platform.subject_enrollment e
       JOIN platform.subject_catalog c ON c.product = e.subject
      WHERE e.student_id = $1 AND e.status = 'active' AND c.status <> 'planned' AND c.product IN ('aya', 'wenli', 'zhixing')`,
    [student])).rows);
  const got = new Set(rows.map((r) => r.product));
  return Object.keys(ENTRY_SUBJECTS).filter((s) => got.has(s));
}

// ---------- 学习服务响应白名单 ----------
/** 学习服务的决定按白名单重建：形状不对、科目不在这次给的开通科目里、知识点编码不合格，一律当学习服务不可用。
 *  科目换成前端学科码（math / chinese / politics） */
export function pickDecision(b: IntentBody | unknown, subjects: readonly string[]): DecisionView | null {
  if (!isRecord(b) || !exactKeys(b, ['decision', 'intent', 'subject', 'node_id'])) return null;
  const { decision, intent, subject, node_id: node } = b;
  if (!(DECISIONS as readonly unknown[]).includes(decision)) return null;
  const subjectOk = subject === null || (typeof subject === 'string' && subjects.includes(subject));
  const nodeOk = node === null || (typeof node === 'string' && NODE_ID.test(node) && subject !== null);
  if (!subjectOk || !nodeOk) return null;
  if (decision === 'route') {
    if ((intent !== 'hint' && intent !== 'learn') || subject === null || node === null) return null;
  } else if (intent !== null) {
    return null;
  } else if (decision !== 'choose' && (subject !== null || node !== null)) {
    return null;
  }
  return { decision: decision as Decision, intent: intent as DecisionView['intent'], subject: subject === null ? null : ENTRY_SUBJECTS[subject as string]!,
           node_id: node as string | null };
}

// ---------- 意图判断 ----------
const failed = (r: Exclude<EntryOutcome<IntentBody>, { kind: 'ok' }>): Reply => {
  if (r.kind === 'unknown') return r.reason.startsWith('501') ? ENTRY_UNAVAILABLE : UNAVAILABLE;
  return r.status === 404 ? NOT_FOUND : UNAVAILABLE;
};

/** 学生在选择卡上点“不是题目，想找人说说”（specs/diandian-entry-talk）：只留一条转介记录，不收文字、不调模型。
 *  不查宵禁与在读学科：不占时长也不是学习请求，晚上更可能要用。前端不等这个返回就显示转介话术 */
export async function entryReferral(deps: EntryDeps, account: string, student: string): Promise<Reply> {
  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;
  const r = await deps.learning.referral({ student_ref: student });
  if (r.kind !== 'ok') return failed(r);
  const view = pickDecision(r.body, []);
  return view?.decision === 'referral' ? { status: 200, body: view } : UNAVAILABLE;
}

export async function entryIntent(deps: EntryDeps, account: string, student: string, input: { text: string }): Promise<Reply> {
  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;
  const subjects = await openSubjects(deps.pool, account, student);
  if (subjects.length === 0) return NO_SUBJECTS;
  const curfew = await inCurfew(deps.pool, account, student);
  if (curfew === 'forbidden') return NOT_FOUND;
  if (curfew) return CURFEW;
  const r = await deps.learning.intent({ student_ref: student, subjects, text: input.text });
  if (r.kind !== 'ok') return failed(r);
  const view = pickDecision(r.body, subjects);
  return view ? { status: 200, body: view } : UNAVAILABLE;
}
