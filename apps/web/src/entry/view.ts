// 点点课堂外入口的纯函数（specs/diandian-entry-intent PR 4）：BFF 决定的白名单、错误归类、两个选项各去哪里。
// 不连网、不读会话，单测在 tests/entry.test.ts。
//
// 去哪里（2026-12-07 用户确认“先按科目跳”）：前端还没有按知识点进入的页面，模型给的知识点暂不使用（BFF 照转，这里丢掉）。
//   - 要提示 → 该科再练页（再练开关打开且该科有再练入口时）；否则该科科目页；
//   - 好好学 → 该科科目页（讲评课列表与诊断入口）；
//   - 没有科目（选择卡上模型没给科目）→ 科目选择页（/learn）。
// 按知识点直达另起任务（要补学习服务与 BFF 接口）。
import { isPracticeSubject } from '../practice/features.ts';

export const MAX_TEXT_CHARS = 500;
export const ENTRY_SUBJECTS = ['math', 'chinese', 'politics'] as const;
export type EntrySubject = (typeof ENTRY_SUBJECTS)[number];
const DECISIONS = ['route', 'choose', 'close', 'referral', 'back_to_study'] as const;
export type Decision = (typeof DECISIONS)[number];
export type Choice = 'hint' | 'learn';

export interface DecisionView { decision: Decision; intent: Choice | null; subject: EntrySubject | null }

export type UiError = 'login' | 'not_found' | 'curfew' | 'no_subjects' | 'busy' | 'invalid' | 'unavailable';

const isSubject = (s: unknown): s is EntrySubject => typeof s === 'string' && (ENTRY_SUBJECTS as readonly string[]).includes(s);

/** 只挑决定、意图与科目（知识点不进浏览器）；形状不对按 null（调用方当学习服务不可用，出选择卡） */
export function pickDecision(v: unknown): DecisionView | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const { decision, intent, subject } = o;
  if (!(DECISIONS as readonly unknown[]).includes(decision)) return null;
  if (subject !== null && !isSubject(subject)) return null;
  if (decision === 'route') {
    if ((intent !== 'hint' && intent !== 'learn') || subject === null) return null;
    return { decision, intent, subject };
  }
  if (intent !== null) return null;
  if (decision === 'choose') return { decision, intent: null, subject };
  return subject === null ? { decision: decision as Decision, intent: null, subject: null } : null;
}

/** BFF 的错误归类：学习服务不可用、结果未知都按“出选择卡”处理（规格第三节：路由失败落到选择卡） */
export function uiError(r: { status: number; code: string; reason: string | null }): UiError {
  if (r.status === 401) return 'login';
  if (r.status === 404 || r.status === 403) return 'not_found';
  if (r.status === 402 && r.reason === 'curfew') return 'curfew';
  if (r.status === 409 && r.code === 'ENTRY_NO_SUBJECTS') return 'no_subjects';
  if (r.status === 429) return 'busy';
  if (r.status === 422) return 'invalid';
  return 'unavailable';
}

/** 两个选项各去哪里（按科目；没有科目时去科目选择页） */
export function targets(student: string, subject: EntrySubject | null, practiceOn: boolean): Record<Choice, string> {
  const base = `/s/${student}/learn`;
  if (subject === null) return { hint: base, learn: base };
  return {
    hint: practiceOn && isPracticeSubject(subject) ? `${base}/${subject}/practice` : `${base}/${subject}`,
    learn: `${base}/${subject}`,
  };
}

/** 原文校验（与 BFF 同口径：去掉首尾空白后非空，按码点不超过 500 字） */
export const textOk = (t: unknown): t is string => typeof t === 'string' && t.trim() !== '' && [...t].length <= MAX_TEXT_CHARS;
