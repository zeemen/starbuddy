'use server';
// 点点“今天先做什么”的 server action（specs/t5-tutoring 第四节）：读今日计划（与今日页同一个 BFF 接口），回渲染好的回答。
// 先过开关，再做双重提交核对（actionSession）与本人核对（/me：家长会话、别的学生一律按“暂时无法获取”，不发今日计划请求）。
// 不写任何东西，不调模型，不记“问过什么”。
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { actionSession, pageSession } from '../lib/session.ts';
import { fetchToday } from '../lib/shell-api.ts';
import { isUuid } from '../lib/star-map.ts';
import { todayOrchEnabled } from '../shell/today-orch.ts';
import { diandianQaEnabled } from './qa-features.ts';
import { TodayAnswer } from './TodayAnswer.tsx';

export async function todayAnswerAction(csrf: string, student: string): Promise<ReactNode> {
  if (!diandianQaEnabled() || typeof student !== 'string' || !isUuid(student)) return null;
  const none = <TodayAnswer today={null} studentId={student} orch />;
  const s = await actionSession(csrf);
  if (!s) return none;
  const ps = await pageSession();
  if (!ps || ps.me.account_kind !== 'student' || ps.me.student_id !== student) return none;
  const r = await fetchToday(s, student);
  if (!r.ok && r.status === 401) redirect('/login');
  return <TodayAnswer today={r.ok ? r.value : null} studentId={student} orch={todayOrchEnabled()} />;
}
