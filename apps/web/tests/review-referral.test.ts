// 转介跟进（specs/t6-referral-record PR 2）：汇总的一句话、结果码、页面源码里的可见范围。真实行为见 e2e/review-referral.spec.ts。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { REFERRAL_CONTACT_LABEL, REFERRAL_OUTCOMES, REFERRAL_OUTCOME_LABEL, isReferralOutcome, referralSummary } from '../src/lib/review.ts';

const o = (open: number, untaken: number, followers: number) => ({ open, untaken, followers, oldest_at: open ? '2031-03-01T08:00:00+00:00' : null });

test('汇总：没人领取或没有指定跟进人时提醒；都领取了不提醒', () => {
  assert.deepEqual(referralSummary(o(0, 0, 1)), { warn: false, text: '没有待跟进的转介记录。' });
  assert.equal(referralSummary(o(2, 0, 1)).warn, false);
  assert.equal(referralSummary(o(2, 1, 1)).warn, true);
  assert.match(referralSummary(o(2, 1, 1)).text, /^有 2 条转介记录没跟进完，其中 1 条没人领取，最早一条是 2031\/3\/1 16:00:00。$/);
  for (const n of [0, 2]) {   // 没有指定跟进人：有没有记录都要说
    assert.equal(referralSummary(o(n, 0, 0)).warn, true);
    assert.match(referralSummary(o(n, 0, 0)).text, /还没有指定跟进人/);
  }
});

test('跟进结果只有三种，文字里没有对学生状态的说法', () => {
  assert.deepEqual([...REFERRAL_OUTCOMES], ['guardian_contacted', 'other_channel', 'false_alarm']);
  assert.ok(!isReferralOutcome('depressed') && !isReferralOutcome(''));
  const src = ['page.tsx', 'TakeForm.tsx', 'ContactForm.tsx', 'ReferralOverviewLine.tsx'].map((f) => readFileSync(new URL(`../src/app/review/referrals/${f}`, import.meta.url), 'utf8')).join('\n')
    + Object.values(REFERRAL_OUTCOME_LABEL).join('\n');
  assert.doesNotMatch(src, /心理|情绪|抑郁|焦虑|自杀|自残|风险|危机|高危/);
});

test('学生 ID 只在领取的结果里显示；首页有汇总，导航有入口', () => {
  const read = (f: string) => readFileSync(new URL(`../src/app/review/${f}`, import.meta.url), 'utf8');
  assert.doesNotMatch(read('referrals/page.tsx'), /student_id/);
  assert.match(read('referrals/TakeForm.tsx'), /state\.student_id/);
  assert.match(read('page.tsx'), /<ReferralOverviewLine staff=\{staff\} link \/>/);
  assert.match(read('layout.tsx'), /<a href="\/review\/referrals">转介跟进<\/a>/);
});

test('监护人手机号（specs/referral-contact）：只在当前领取人那一行、只在点过之后的结果里；领取本身不带手机号', () => {
  const read = (f: string) => readFileSync(new URL(`../src/app/review/${f}`, import.meta.url), 'utf8');
  assert.match(read('referrals/page.tsx'), /\{x\.mine \? <ContactForm id=\{x\.id\} label=\{label\} \/> : null\}/);
  assert.doesNotMatch(read('referrals/page.tsx') + read('referrals/TakeForm.tsx'), /phones/);
  assert.doesNotMatch(read('referrals/ContactForm.tsx'), /localStorage|sessionStorage|href=/);
  for (const c of ['contact_shown', 'RULE_VIOLATION', 'REFERRAL_UNAVAILABLE', 'FORBIDDEN', 'NOT_FOUND', 'INTERNAL']) assert.ok(REFERRAL_CONTACT_LABEL[c], c);
});
