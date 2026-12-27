// 审核台转介跟进页（specs/t6-referral-record PR 2）端到端：没有开关，在开关全关的一套（trust-off）里跑。
// 合成数据在用例开头经 psql 写进一次性测试库（合成教研 teacher.rf；学生用首份报告种子的 R1）。
// 别的用例也会写转介记录，所以只核对自己的两行，不核对总数。
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const RF = '6e06e2e0-0000-4000-8000-0000000000e1';
const OTHER = '6e06e2e0-0000-4000-8000-0000000000e2';
const R1 = '5c000000-0000-4000-8000-0000000000c1';
const N1 = '6e06e2e0-0000-4000-8000-000000000401';
const N2 = '6e06e2e0-0000-4000-8000-000000000402';
const SECRET = Buffer.from('6e'.repeat(20), 'hex');
const PASSWORD = 'synthetic-teacher-rf';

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

async function hydrated(page: Page): Promise<void> {
  await expect(page.locator('form.review-form:not([data-hydrated])')).toHaveCount(0);
}

async function axe(page: Page): Promise<void> {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => v.id)).toEqual([]);
}

test('转介跟进：没权限只看汇总；领取后才有学生 ID；别人接手后不能标记；标记后离开列表', async ({ page }) => {
  test.setTimeout(90_000);
  psql(`
    INSERT INTO platform.account (id, kind) VALUES ('${RF}', 'staff'), ('${OTHER}', 'staff');
    SELECT platform.staff_enroll('${RF}', 'teacher.rf', '${PASSWORD}', '\\x${SECRET.toString('hex')}'::bytea);
    INSERT INTO platform.referral_notice (id, student_id, source, first_at, last_at, times) VALUES
      ('${N1}', '${R1}', 'practice_chat', '2026-03-01T08:00:00Z', '2026-03-01T09:00:00Z', 2),
      ('${N2}', '${R1}', 'entry', '2026-03-02T08:00:00Z', '2026-03-02T08:00:00Z', 1);`);
  await page.goto('/review/login');
  await hydrated(page);
  await page.getByLabel('登录名').fill('teacher.rf');
  await page.getByLabel('口令').fill(PASSWORD);
  await page.getByLabel('6 位码').fill(totp(Math.floor(Date.now() / 30_000)));
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/review$/);

  // 没有跟进权限：首页与跟进页有汇总，没有列表与学生指针
  await expect(page.getByTestId('referral-overview')).toContainText('条转介记录没跟进完');
  await page.getByRole('link', { name: '去跟进' }).click();
  await expect(page.getByTestId('referral-refused')).toHaveText('没有转介跟进权限（由数据库管理员授予）');
  await expect(page.getByTestId('referral-list')).toHaveCount(0);
  await axe(page);

  // DBA 授权后：列表最早的在前；只有不透明指针，页面（含内嵌数据）里没有学生 ID
  psql(`INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES ('${RF}', 'referral_followup', 'synthetic-dba')`);
  await page.reload();
  await hydrated(page);
  const row = (id: string) => page.locator(`tr[data-referral="${id}"]`);
  await expect(row(N1)).toHaveAttribute('data-state', 'open');
  await expect(row(N1)).toContainText('讲题对话');
  await expect(row(N2)).toContainText('点点入口');
  expect(await page.content()).not.toContain(R1);
  await expect(page.getByTestId(`referral-resolve-${N1}`)).toHaveCount(0);
  await axe(page);

  // 领取：显示学生 ID，出现标记表单；ID 不进地址栏，刷新后不保留
  await page.getByTestId(`referral-take-${N1}`).getByRole('button').click();
  await expect(row(N1).getByTestId('referral-student')).toHaveText(R1);
  await expect(row(N1)).toHaveAttribute('data-state', 'mine');
  expect(page.url()).not.toContain(R1);
  await axe(page);

  // 监护人手机号（specs/referral-contact）：领取时不带；点了才显示，记一条查看；刷新后不保留
  const phone = psql(`SELECT c.phone_e164 FROM platform.guardian_student_link l JOIN platform.account_contact c ON c.account_id = l.guardian_account_id
                       WHERE l.student_id = '${R1}' AND l.status = 'active' ORDER BY l.created_at, l.id LIMIT 1`);
  expect(phone).toMatch(/^\+999/);
  expect(await page.content()).not.toContain(phone);
  await expect(page.getByTestId(`referral-contact-${N2}`)).toHaveCount(0);
  await page.getByTestId(`referral-contact-${N1}`).getByRole('button').click();
  await expect(row(N1).getByTestId('referral-phone').first()).toHaveText(phone);
  expect(page.url()).not.toContain(phone.slice(1));
  expect(psql(`SELECT jsonb_array_length(contact_views) || '|' || (contact_views -> 0 ->> 'by') FROM platform.referral_notice WHERE id = '${N1}'`)).toBe(`1|${RF}`);
  await axe(page);
  await page.reload();
  await hydrated(page);
  expect(await page.content()).not.toContain(phone);
  await expect(row(N1)).toHaveAttribute('data-state', 'mine');
  expect(await page.content()).not.toContain(R1);

  // 页面开着时被别人接手：标记被拒，错误显示在这一行
  psql(`UPDATE platform.referral_notice SET taken_by = '${OTHER}' WHERE id = '${N1}'`);
  const form = page.getByTestId(`referral-resolve-${N1}`);
  await form.getByLabel('结果').selectOption('guardian_contacted');
  await form.getByRole('button', { name: '标记结果' }).click();
  await expect(form.getByRole('status')).toHaveText('不能标记：先领取才能标记结果');

  // 接手回来，标记后离开列表，页面级提示写明是哪一条
  await page.reload();
  await hydrated(page);
  await expect(row(N1)).toHaveAttribute('data-state', 'taken');
  await page.getByTestId(`referral-take-${N1}`).getByRole('button', { name: /接手/ }).click();
  await expect(row(N1)).toHaveAttribute('data-state', 'mine');
  await form.getByLabel('结果').selectOption('guardian_contacted');
  await form.getByRole('button', { name: '标记结果' }).click();
  await expect(row(N1)).toHaveCount(0);
  await expect(page.getByTestId('worklist-notice')).toContainText('讲题对话');
  await expect(page.getByTestId('worklist-notice')).toContainText('已标记跟进结果');
  await expect(row(N2)).toBeVisible();
  expect(psql(`SELECT outcome || '|' || taken_by FROM platform.referral_notice WHERE id = '${N1}'`)).toBe(`guardian_contacted|${RF}`);
});
