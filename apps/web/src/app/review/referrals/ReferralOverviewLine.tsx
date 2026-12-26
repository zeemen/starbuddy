// 转介记录的一句汇总（specs/t6-referral-record 第二节第 4、7 条）：审核台首页与跟进页都放。只有条数、最早时间与跟进人数，不含学生。
// 没有人领取、没有指定跟进人时用提醒样式；读不到时明说，不当成“没有记录”。
import { REFERRAL_RESULT_LABEL, referralOverview, referralSummary } from '../../../lib/review.ts';

export async function ReferralOverviewLine({ staff, link }: { staff: string; link?: boolean }) {
  const r = await referralOverview(staff);
  if (!r.ok) {
    return (
      <p className="review-result error" data-testid="referral-overview" data-code={r.problem.code}>
        转介记录读不到：{REFERRAL_RESULT_LABEL[r.problem.code] ?? REFERRAL_RESULT_LABEL['INTERNAL']}
      </p>
    );
  }
  const s = referralSummary(r.value);
  return (
    <p className={s.warn ? 'review-result error' : 'muted'} data-testid="referral-overview">
      {s.text}{link && r.value.open > 0 ? <> <a href="/review/referrals">去跟进</a></> : null}
    </p>
  );
}
