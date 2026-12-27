'use client';
// 查看监护人手机号（specs/referral-contact，迁移 0096）：只有当前领取人的那一行有这个按钮。手机号只在这次 server action 的结果里，
// 不随页面加载、不进地址栏；刷新后不保留，要再看就再点一次，每次都由库记下谁在什么时候看过。
import { useActionState, useEffect, useState } from 'react';
import { REFERRAL_CONTACT_LABEL } from '../../../lib/review.ts';
import { referralContactAction, type ReferralContactState } from '../actions.ts';

export function ContactForm({ id, label }: { id: string; label: string }) {
  const [state, formAction, pending] = useActionState<ReferralContactState | null, FormData>(referralContactAction, null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const phones = state?.phones;
  const text = state ? (Object.hasOwn(REFERRAL_CONTACT_LABEL, state.code) ? REFERRAL_CONTACT_LABEL[state.code] : REFERRAL_CONTACT_LABEL['INTERNAL']) : '';
  return (
    <form action={formAction} className="review-form" data-testid={`referral-contact-${id}`} aria-busy={pending} data-hydrated={hydrated ? 'true' : undefined}>
      <input type="hidden" name="referral" value={id} />
      <button type="submit" aria-label={`显示监护人手机号（${label}）`}>显示监护人手机号</button>
      <p role="status" className={state && !phones ? 'review-result error' : 'review-result'} data-code={state?.code ?? ''}>
        {phones && phones.length === 0 ? '这个学生现在没有绑定的监护人，查看已记录' : text}{state?.detail ? `：${state.detail}` : ''}
        {phones && phones.length > 0 ? <>。监护人手机号：{phones.map((p) => <span key={p}><code data-testid="referral-phone">{p}</code> </span>)}</> : null}
      </p>
    </form>
  );
}
