// 审核台内部测试退出状态页（LT-06，specs/review-exits-e2e）端到端：与 review-feedback.spec.ts 同一套前端（report-on，
// STARBUDDY_INTERNAL_TEST 打开）和审核台后端。开关关着时的 404 见 review-feedback-off.spec.ts。
// 合成数据在用例里经 psql 写进一次性测试库：合成教研 teacher.ex 带登录凭据，合成档案都是这份用例专用的，不动别的用例的学生。
// 退出记录直接写表，不经 platform.exit_internal_test（那个函数由 db/tests/79zg 核对），这样能造出页面要显示的各种取值。
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { staffTargets } from './crawl-pages.ts';
import { crawl } from './headers-check.ts';

const id = (n: number) => `6c06e3e0-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STAFF = id(1);
const GUARDIAN = id(2);
const HOUSEHOLD = id(3);
const STUDENTS = [id(11), id(12), id(13), id(14)] as const;   // 学生档案
const ACCOUNTS = [id(21), id(22), id(23), id(24)] as const;   // 对应的学生账号
const [A, B, C, D] = STUDENTS;
const SECRET = Buffer.from('6d'.repeat(20), 'hex');
const PASSWORD = 'synthetic-teacher-ex';

function psql(sql: string): string {
  return execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
}

/** RFC 6238 的 6 位码（测试方独立实现） */
function totp(step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', SECRET).update(msg).digest();
  const o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** 不透明学生指针（测试方独立实现，口径见迁移 0059 的 platform.internal_test_ref） */
const ref = (student: string) => `it-${createHash('sha256').update(`starbuddy-internal-test:${student}`).digest('hex').slice(0, 12)}`;

async function login(page: Page): Promise<void> {
  await page.goto('/review/login');
  await expect(page.locator('form.review-form:not([data-hydrated])')).toHaveCount(0);
  await page.getByLabel('登录名').fill('teacher.ex');
  await page.getByLabel('口令').fill(PASSWORD);
  await page.getByLabel('6 位码').fill(totp(Math.floor(Date.now() / 30_000)));
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/review$/);
}

async function axe(page: Page): Promise<void> {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => v.id)).toEqual([]);
}

test('退出状态页：要登录；空列表；各种取值与排序；学生只显示不透明指针；列满时提示', async ({ page }) => {
  // 没登录：跳到登录页
  await page.goto('/review/internal-test');
  await expect(page).toHaveURL(/\/review\/login$/);

  psql(`
    INSERT INTO platform.account (id, kind) VALUES ('${STAFF}', 'staff');
    SELECT platform.staff_enroll('${STAFF}', 'teacher.ex', '${PASSWORD}', '\\x${SECRET.toString('hex')}'::bytea);`);
  await login(page);
  await page.getByRole('link', { name: '退出状态' }).click();
  await expect(page).toHaveURL(/\/review\/internal-test$/);
  await expect(page.getByTestId('exits-empty')).toHaveText('没有退出的档案');
  await expect(page.getByTestId('exits-list')).toHaveCount(0);
  await axe(page);

  // 4 个档案：写入顺序与退出时间的顺序不同。B 的同意没有撤回（页面要能看出“仍有有效同意”）；B、C 各有两个删除请求，取最新的一个
  psql(`
    INSERT INTO platform.account (id, kind) VALUES ('${GUARDIAN}', 'guardian'), ${ACCOUNTS.map((a) => `('${a}', 'student')`).join(', ')};
    INSERT INTO platform.household (id, created_by_account) VALUES ('${HOUSEHOLD}', '${GUARDIAN}');
    INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES
      ${STUDENTS.map((s, i) => `('${s}', '${ACCOUNTS[i]}', '${HOUSEHOLD}', 9, 'nanjing')`).join(', ')};
    INSERT INTO platform.consent_record (student_id, guardian_account_id, consent_type, document_version, decision, decided_at) VALUES
      ('${A}', '${GUARDIAN}', 'privacy_policy', 'privacy-policy@synthetic-0', 'granted', '2031-01-01T00:00:00Z'),
      ('${A}', '${GUARDIAN}', 'privacy_policy', 'privacy-policy@synthetic-0', 'revoked', '2031-03-04T08:00:00Z'),
      ('${B}', '${GUARDIAN}', 'privacy_policy', 'privacy-policy@synthetic-0', 'granted', '2031-01-01T00:00:00Z');
    INSERT INTO platform.internal_test_exit (student_id, requested_by, exited_at, consents_revoked, sessions_revoked) VALUES
      ('${C}', '${GUARDIAN}', '2031-03-02T08:00:00Z', '{privacy_policy}', 1),
      ('${A}', '${GUARDIAN}', '2031-03-04T08:00:00Z', '{guardian_consent_under14,pilot_participation,privacy_policy,voice_processing}', 2),
      ('${D}', '${GUARDIAN}', '2031-03-01T08:00:00Z', '{guardian_consent_under14}', 3),
      ('${B}', '${GUARDIAN}', '2031-03-03T08:00:00Z', '{}', 0);
    INSERT INTO platform.erasure_request (student_id, requested_by, requested_at, status, cancelled_at, cancelled_by, cancel_reason) VALUES
      ('${B}', '${GUARDIAN}', '2031-03-05T00:00:00Z', 'cancelled', '2031-03-05T01:00:00Z', '${GUARDIAN}', 'guardian'),
      ('${C}', '${GUARDIAN}', '2031-03-05T00:00:00Z', 'cancelled', '2031-03-05T01:00:00Z', NULL, 'confirm_expired'),
      ('${C}', '${GUARDIAN}', '2031-03-06T00:00:00Z', 'cancelled', '2031-03-06T01:00:00Z', '${GUARDIAN}', 'guardian');
    INSERT INTO platform.erasure_request (student_id, requested_by, requested_at) VALUES ('${B}', '${GUARDIAN}', '2031-03-06T00:00:00Z');
    INSERT INTO platform.erasure_request (student_id, requested_by, requested_at, status, confirmed_at, cooling_off_until, executed_at, receipt, scopes) VALUES
      ('${D}', '${GUARDIAN}', '2031-03-05T00:00:00Z', 'executed', '2031-03-05T01:00:00Z', '2031-03-12T01:00:00Z', '2031-03-12T02:00:00Z', '{}', '{facts}');
    UPDATE platform.student_profile SET erased_at = '2031-03-12T02:00:00Z' WHERE id = '${D}';`);
  await page.reload();
  const rows = page.getByTestId('exits-list').locator('tbody tr');
  await expect(rows).toHaveCount(4);
  const table = await rows.evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)));
  // 列：学生指针、退出时间（北京时间）、撤回的同意、仍有有效同意、作废的会话、删除请求、已删除；由新到旧
  expect(table).toEqual([
    [ref(A), '2031/3/4 16:00:00', '监护人同意、试点参与、隐私政策、语音处理', '否', '2', '—', '否'],
    [ref(B), '2031/3/3 16:00:00', '—', '是', '0', '冷静期中', '否'],
    [ref(C), '2031/3/2 16:00:00', '隐私政策', '否', '1', '已撤回', '否'],
    [ref(D), '2031/3/1 16:00:00', '监护人同意', '否', '3', '已执行', '是'],
  ]);
  await expect(page.getByTestId('exits-empty')).toHaveCount(0);
  await expect(page.getByTestId('exits-note')).toHaveText('共 4 个档案');

  // 页面（含内嵌数据）里没有学生 ID、学生账号与家长账号
  const html = await page.content();
  for (const leak of [...STUDENTS, ...ACCOUNTS, GUARDIAN, HOUSEHOLD]) expect(html).not.toContain(leak);
  await crawl(page, staffTargets('review-exits.spec.ts'));  // 开关打开时的安全头与 CSP（specs/review-csp-crawl）

  // 表里没有链接或控件：滚动区自己能用键盘聚焦，名称取自表格标题
  await page.getByRole('button', { name: '退出' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('region', { name: '退出内部测试的档案' })).toBeFocused();
  await axe(page);

  // 再加 497 个更早退出的档案，共 501 个：只列最近的 500 个，给出提示，最早的一个不在表里（specs/review-exits-limit）
  psql(`
    INSERT INTO platform.account (id, kind)
      SELECT ('6c06e3e0-0000-4000-a000-' || lpad(i::text, 12, '0'))::uuid, 'student' FROM generate_series(1, 497) i;
    INSERT INTO platform.student_profile (id, account_id, household_id, grade, region)
      SELECT ('6c06e3e0-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, ('6c06e3e0-0000-4000-a000-' || lpad(i::text, 12, '0'))::uuid,
             '${HOUSEHOLD}', 9, 'nanjing' FROM generate_series(1, 497) i;
    INSERT INTO platform.internal_test_exit (student_id, requested_by, exited_at, consents_revoked, sessions_revoked)
      SELECT ('6c06e3e0-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, '${GUARDIAN}',
             '2031-02-01T00:00:00Z'::timestamptz - i * interval '1 minute', '{privacy_policy}', 0 FROM generate_series(1, 497) i;`);
  await page.reload();
  await expect(rows).toHaveCount(500);
  await expect(page.getByTestId('exits-note')).toHaveText(
    '只列出最近退出的 500 个档案，更早退出的可能没有列出。核对删除结果时，请让 DBA 补查其余档案。');
  const early = (n: number) => ref(`6c06e3e0-0000-4000-9000-${String(n).padStart(12, '0')}`);
  await expect(rows.last().locator('td').first()).toHaveText(early(496));
  await expect(page.locator(`tr[data-ref="${early(497)}"]`)).toHaveCount(0);
  await axe(page);
});
