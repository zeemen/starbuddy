// 审核台内部测试问题反馈页（LT-06，specs/review-feedback-e2e）端到端：开关打开的前端（report-on 这一套，STARBUDDY_INTERNAL_TEST 打开）
// 连 scripts/e2e.sh 起的审核台后端（REVIEW_CONSOLE_INTERNAL_TEST 打开）。放在 report-on：这一套只跑首份报告演示页，
// 不经过会多出“问题反馈”入口的学生壳与家长孩子页，不动它们的视觉基线。开关关着时的 404 见 review-feedback-off.spec.ts。
// 合成数据在用例开头经 psql 写进一次性测试库（合成教研 teacher.fb 带登录凭据；学生用首份报告种子的 R1）。
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { staffTargets } from './crawl-pages.ts';
import { crawl } from './headers-check.ts';

const FB = '6c06e2e0-0000-4000-8000-0000000000e1';
const R1 = '5c000000-0000-4000-8000-0000000000c1';
const GUARDIAN = '5c000000-0000-4000-8000-0000000000a1';
const F1 = '6c06e2e0-0000-4000-8000-000000000401';   // 学生自述，最早
const F2 = '6c06e2e0-0000-4000-8000-000000000402';   // 家长观察
const F3 = '6c06e2e0-0000-4000-8000-000000000403';   // 员工来源，没有学生，最新
const SECRET = Buffer.from('6c'.repeat(20), 'hex');
const PASSWORD = 'synthetic-teacher-fb';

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

async function login(page: Page): Promise<void> {
  await page.goto('/review/login');
  await hydrated(page);
  await page.getByLabel('登录名').fill('teacher.fb');
  await page.getByLabel('口令').fill(PASSWORD);
  await page.getByLabel('6 位码').fill(totp(Math.floor(Date.now() / 30_000)));
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/review$/);
}

async function axe(page: Page): Promise<void> {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => v.id)).toEqual([]);
}

const stateOf = (id: string) => psql(`SELECT status || '|' || coalesce(status_changed_by::text, '-') FROM platform.feedback WHERE id = '${id}'`);

test('反馈页：筛选、改状态、成功与失败提示、翻页；学生只显示不透明指针', async ({ page }) => {
  const student = psql(`SELECT account_id FROM platform.student_profile WHERE id = '${R1}'`);
  psql(`
    INSERT INTO platform.account (id, kind) VALUES ('${FB}', 'staff');
    SELECT platform.staff_enroll('${FB}', 'teacher.fb', '${PASSWORD}', '\\x${SECRET.toString('hex')}'::bytea);
    INSERT INTO platform.feedback (id, submitter_account_id, student_id, source, category, body, route_template, created_at) VALUES
      ('${F1}', '${student}', '${R1}', 'student_self_report', 'slow', '合成反馈一', '/s/[studentId]/today', '2031-03-01T08:00:00Z'),
      ('${F2}', '${GUARDIAN}', '${R1}', 'guardian_observation', 'display', '合成反馈二', NULL, '2031-03-01T09:00:00Z'),
      ('${F3}', '${FB}', NULL, 'staff', 'suggestion', '合成反馈三', NULL, '2031-03-01T10:00:00Z');`);
  await login(page);
  const rows = page.getByTestId('feedback-list').locator('tbody tr');
  const row = (id: string) => page.locator(`tr[data-feedback="${id}"]`);
  const form = (id: string) => page.getByTestId(`feedback-status-${id}`);
  const notice = page.getByTestId('worklist-notice');
  const change = async (id: string, status: string) => {
    await form(id).getByLabel('状态').selectOption(status);
    await form(id).getByRole('button', { name: '改状态' }).click();
  };

  // 列表：新到旧；来源、分类、内容；学生只有不透明指针，页面（含内嵌数据）里没有学生 ID 与提交者账号
  await page.getByRole('link', { name: '问题反馈' }).click();
  await expect(page).toHaveURL(/\/review\/feedback$/);
  await hydrated(page);
  await expect(rows).toHaveCount(3);
  expect(await rows.evaluateAll((trs) => trs.map((t) => t.getAttribute('data-feedback')))).toEqual([F3, F2, F1]);
  await expect(row(F1)).toContainText('学生自述');
  await expect(row(F1)).toContainText('卡顿或很慢');
  await expect(row(F1)).toContainText('合成反馈一');
  await expect(row(F1)).toContainText('/s/[studentId]/today');
  await expect(row(F1)).toContainText(/it-[0-9a-z]+/);
  await expect(row(F2)).toContainText('家长观察');
  await expect(row(F3)).toContainText('员工');
  await expect(row(F3)).not.toContainText('it-');
  const html = await page.content();
  for (const leak of [R1, student, GUARDIAN]) expect(html).not.toContain(leak);
  await axe(page);
  await crawl(page, staffTargets('review-feedback.spec.ts'));  // 开关打开时的安全头与 CSP（specs/review-csp-crawl）

  // 按“新到”筛选：改成已关闭后这一行离开列表，页面级提示写明是哪一条；库里状态与改的人正确
  await page.getByRole('navigation', { name: '状态' }).getByRole('link', { name: '新到' }).click();
  await expect(page).toHaveURL(/status=new/);
  await hydrated(page);
  await change(F3, 'closed');
  await expect(row(F3)).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(notice).toHaveText('2031/3/1 18:00:00 · 建议：已改状态');
  await expect(notice).toBeInViewport({ ratio: 1 });
  expect(stateOf(F3)).toBe(`closed|${FB}`);
  await axe(page);

  // 失败：提交前这条已从库里删掉——提示在这一条的表单下方，页面级提示不出现，别的条目没有提示
  await page.reload();
  await hydrated(page);
  await expect(notice).toHaveText('');  // 刷新后不留旧提示
  psql(`DELETE FROM platform.feedback WHERE id = '${F2}'`);
  await change(F2, 'triaged');
  await expect(form(F2).getByRole('status')).toHaveAttribute('data-code', 'NOT_FOUND');
  await expect(form(F2).getByRole('status')).toContainText('反馈不存在');
  await expect(notice).toHaveText('');
  await expect(page.locator('form.review-form [role="status"]:not([data-code=""])')).toHaveCount(1);
  expect(stateOf(F1)).toBe('new|-');
  await axe(page);

  // 最后一条也处理掉：列表变空，提示还在
  await page.reload();
  await hydrated(page);
  await expect(rows).toHaveCount(1);
  await change(F1, 'closed');
  await expect(page.getByTestId('feedback-empty')).toBeVisible();
  await expect(notice).toHaveText('2031/3/1 16:00:00 · 卡顿或很慢：已改状态');
  await axe(page);

  // 不筛选时改状态：条目留在列表里，状态更新；行内没有提示，页面级有
  await page.getByRole('navigation', { name: '状态' }).getByRole('link', { name: '全部' }).click();
  await expect(page).not.toHaveURL(/status=/);
  await hydrated(page);
  await expect(rows).toHaveCount(2);
  await change(F1, 'triaged');
  await expect(row(F1)).toHaveAttribute('data-status', 'triaged');
  await expect(notice).toHaveText('2031/3/1 16:00:00 · 卡顿或很慢：已改状态');
  await expect(form(F1).getByRole('status')).toHaveText('');
  expect(stateOf(F1)).toBe(`triaged|${FB}`);

  // 翻页：每页 50 条。补 49 条更早的凑成 51 条，第二页只剩最早的一条，能回到第一页
  psql(`INSERT INTO platform.feedback (submitter_account_id, source, category, body, created_at)
          SELECT '${FB}', 'staff', 'other', '合成反馈翻页' || i, '2031-02-01T00:00:00Z'::timestamptz + i * interval '1 minute' FROM generate_series(1, 49) i`);
  await page.reload();
  await expect(rows).toHaveCount(50);
  await page.getByTestId('feedback-next').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('合成反馈翻页1');
  await expect(page.getByTestId('feedback-next')).toHaveCount(0);
  await page.getByRole('link', { name: '回到第一页' }).click();
  await expect(rows).toHaveCount(50);
});
