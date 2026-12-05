'use client';
// 查看作答原文（specs/review-answer-view PR 2）：只在本人已领取、尚未结案的判分复核任务上出现（页面按 canViewAnswer 决定）。
// 点了才取：原文只在这次 server action 的结果里，不随页面加载、不进地址栏、不缓存；刷新、放回、结案之后都不保留。
// 每次查看库里都记一行审计（谁、哪条任务、什么时候），旁边写明“本次查看已记录”。
// 改判表单（specs/review-regrade PR 3）由页面作为 children 传进来，原文读出来之后才显示：看过原文才能改判（库函数另行核对）。
import { useActionState, useEffect, useState, type ReactNode } from 'react';
import { ANSWER_RESULT_LABEL } from '../../../../lib/review.ts';
import { viewAnswerAction, type AnswerState } from '../../actions.ts';
import { AnswerText } from './AnswerText.tsx';

export function AnswerPanel({ task, children }: { task: string; children?: ReactNode }) {
  const [state, formAction, pending] = useActionState<AnswerState | null, FormData>(viewAnswerAction, null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const label = state ? (Object.hasOwn(ANSWER_RESULT_LABEL, state.code) ? ANSWER_RESULT_LABEL[state.code] : ANSWER_RESULT_LABEL['INTERNAL']) : '';
  return (
    <section aria-labelledby="h-answer" data-testid="answer-panel">
      <h2 id="h-answer">作答原文</h2>
      <p className="muted">原文只在点按钮时读取，每次查看都会记录（谁、哪条任务、什么时候）；放回、结案或刷新页面后不再显示。</p>
      <form action={formAction} className="review-form" data-testid="view-answer" aria-busy={pending}
        data-hydrated={hydrated ? 'true' : undefined}>
        <input type="hidden" name="task" value={task} />
        <button type="submit">查看作答原文</button>
        <p role="status" className={state && !state.answer ? 'review-result error' : 'review-result'} data-code={state?.code ?? ''}>
          {label}
          {state?.detail ? `：${state.detail}` : ''}
        </p>
      </form>
      {state?.answer ? <AnswerText answer={state.answer} /> : null}
      {state?.answer ? children : null}
    </section>
  );
}
