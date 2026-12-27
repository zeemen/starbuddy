'use server';
// 点点课堂外入口的 server action（specs/diandian-entry-intent PR 4）：把学生打的原文转 BFF 判意图，回决定与两个选项的去处。
// 先过前端开关（关时按“没有找到”返回，不发请求），再做双重提交核对（客户端组件带回的 CSRF = cookie，actionSession），然后转交 BFF；
// 授权、开通科目、宵禁、限流都在 BFF。客户端只传学生与原文；原文不落库、不进日志。
// 学习服务不可用、结果未知、返回形状不对：一律出不带科目的选择卡（规格第三节：路由失败落到选择卡），两个选项都去科目选择页。
import { redirect } from 'next/navigation';
import { postEntryIntent, postEntryReferral } from '../lib/entry-api.ts';
import { actionSession } from '../lib/session.ts';
import { isUuid } from '../lib/star-map.ts';
import { practiceEnabled } from '../practice/features.ts';
import { entryIntentEnabled } from './features.ts';
import { pickDecision, targets, textOk, uiError, type Choice, type DecisionView, type UiError } from './view.ts';

export type EntryOutcome =
  | { kind: 'decision'; view: DecisionView; hrefs: Record<Choice, string> }
  | { kind: 'error'; error: Exclude<UiError, 'login' | 'unavailable'> };

const fallback = (student: string): EntryOutcome =>
  ({ kind: 'decision', view: { decision: 'choose', intent: null, subject: null }, hrefs: targets(student, null, false) });

export async function entryIntentAction(csrf: string, student: string, text: string): Promise<EntryOutcome> {
  if (!entryIntentEnabled() || typeof student !== 'string' || !isUuid(student)) return { kind: 'error', error: 'not_found' };
  if (!textOk(text)) return { kind: 'error', error: 'invalid' };
  const s = await actionSession(csrf);
  if (!s) return { kind: 'error', error: 'not_found' };
  const r = await postEntryIntent(s, student, text);
  if (!r.ok) {
    const e = uiError(r);
    if (e === 'login') redirect('/login');
    return e === 'unavailable' ? fallback(student) : { kind: 'error', error: e };
  }
  const view = pickDecision(r.value);
  if (!view) return fallback(student);
  return { kind: 'decision', view, hrefs: targets(student, view.subject, practiceEnabled()) };
}

/** 学生点了“不是题目，想找人说说”：只留一条转介记录（specs/diandian-entry-talk）。面板已经显示话术，不看结果，所以什么也不返回 */
export async function entryReferralAction(csrf: string, student: string): Promise<void> {
  if (!entryIntentEnabled() || typeof student !== 'string' || !isUuid(student)) return;
  const s = await actionSession(csrf);
  if (s) await postEntryReferral(s, student);
}
