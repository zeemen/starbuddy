'use client';
// 领取一条转介记录并显示学生 ID（specs/t6-referral-record 第二节第 4 条）：学生 ID 只在这次 server action 的结果里，
// 不随页面加载、不进地址栏；刷新后不保留，要再看就再点一次（库里记下看过的人）。领取后同一行多出“标记结果”，这个组件留在原位，ID 还在。
import { useActionState, useEffect, useState } from 'react';
import { REFERRAL_RESULT_LABEL } from '../../../lib/review.ts';
import { takeReferralAction, type ReferralTakeState } from '../actions.ts';

export function TakeForm({ id, taken, mine, label }: { id: string; taken: boolean; mine: boolean; label: string }) {
  const [state, formAction, pending] = useActionState<ReferralTakeState | null, FormData>(takeReferralAction, null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const ok = !!state?.student_id;
  const text = state ? (Object.hasOwn(REFERRAL_RESULT_LABEL, state.code) ? REFERRAL_RESULT_LABEL[state.code] : REFERRAL_RESULT_LABEL['INTERNAL']) : '';
  return (
    <form action={formAction} className="review-form" data-testid={`referral-take-${id}`} aria-busy={pending} data-hydrated={hydrated ? 'true' : undefined}>
      <input type="hidden" name="referral" value={id} />
      <button type="submit" aria-label={`${mine ? '再看学生 ID' : taken ? '接手并查看学生 ID' : '领取并查看学生 ID'}（${label}）`}>
        {mine ? '再看学生 ID' : taken ? '接手并查看学生 ID' : '领取并查看学生 ID'}
      </button>
      <p role="status" className={state && !ok ? 'review-result error' : 'review-result'} data-code={state?.code ?? ''}>
        {text}{state?.detail ? `：${state.detail}` : ''}
        {ok ? <>。学生 ID：<code data-testid="referral-student">{state.student_id}</code></> : null}
      </p>
    </form>
  );
}
