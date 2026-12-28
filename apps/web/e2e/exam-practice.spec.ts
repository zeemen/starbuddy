// 考试页上“范围里可以再练的题”（specs/exam-scope-practice；playwright.config.ts 的 exam-practice-on 项目）：
// 第八个前端同时打开考试与错题再练，连第五套 BFF 与合成学习服务桩；考试安排直接写进一次性测试库（全部合成）。
// 用到的再练条目状态不随别的用例变：107 能练（作答总是 409）、102 等下一轮、103 已闭环、105 没有题。
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ALL_SHELL_COPY, EXAM, EXAM_PRACTICE, PRACTICE, PRACTICE_STATUS } from '../src/shell/copy.ts';
import { expectNoDomLeak } from './dom-leak.ts';
import { EXAM_PRACTICE_BASE, loginGuardian, loginStudent, PRACTICE_BASE } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';
const SELF = '59000000-0000-4000-8000-0000000000b1';
const E107 = '59000000-0000-4000-8000-000000000107';
const sql = (q: string): string => execFileSync('psql', ['-X', '-At', '-c', q], { encoding: 'utf8' }).trim();
const day = (n: number): string => new Date(Date.now() + 8 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
const plan = (days: number, subject: string, nodes: string[]): string => sql(
  `WITH x AS (INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids,
                                               entered_by_role, entered_by_account_id, source_type)
              VALUES ('${P1}', '${subject}', 'final', '${day(days)}', 120, NULL, '{${nodes.join(',')}}', 'self', '${SELF}', 'self') RETURNING id)
   SELECT id FROM x`);

async function clean(page: Page): Promise<void> {
  const offenders = await page.evaluate((copy) => {
    const known = new Set(copy);
    const w = document.createTreeWalker(document.querySelector('[data-trust-root="exam"]')!, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').trim();
      if (t !== '' && !n.parentElement!.closest('[data-value], [data-claim-id], script, style') && !known.has(t)) out.push(t);
    }
    return out;
  }, ALL_SHELL_COPY);
  expect(offenders).toEqual([]);
  expect(await page.content()).not.toMatch(/MATH\.S|薄弱|粗心|掌握度/);
  await expectNoDomLeak(page);
  await expect(page).toHaveTitle(/\S/);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

test('学生考试页：只列范围里现在能练与等下一轮的；能练的点进那一条；范围外、已闭环、没有题的不列；家长的考试页没有这一栏', async ({ page }) => {
  const ids: string[] = [];
  try {
    const exam = plan(20, 'aya', ['MATH.SV1A.T1.N002', 'MATH.SV1A.T1.N003', 'MATH.SYN.P1.N5', 'MATH.SYN.P1.N7']);
    ids.push(exam);
    const none = plan(21, 'aya', ['MATH.SV1A.T1.N003', 'MATH.SV1A.T1.N009']);
    ids.push(none);
    await loginStudent(page, P1);
    await page.goto(`${EXAM_PRACTICE_BASE}/s/${P1}/exams/${exam}`);
    const box = page.getByTestId('exam-practice');
    await expect(box.getByRole('heading')).toHaveText(EXAM_PRACTICE.heading);
    const rows = box.locator('li');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText(EXAM.scopeAdjusted);  // 不在已发布地图里：不显示编号
    await expect(rows.nth(0).getByTestId('exam-practice-start')).toHaveText(PRACTICE.start);
    await expect(rows.nth(1).locator('[data-value="node"]')).toHaveText('（合成）知识点 002');
    await expect(rows.nth(1)).toContainText(PRACTICE_STATUS['waiting']!);
    await expect(rows.nth(1).locator('[data-value="next-round-at"]')).toHaveText('2026-12-01 10:00');
    await expect(rows.nth(1).getByRole('link')).toHaveCount(0);
    await clean(page);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), '手机宽度没有横向滚动').toBeLessThanOrEqual(0);
    // 取题是改变状态的请求，这套 BFF 只认第五个前端的来源：核对链接后到第五个前端打开同一个地址
    const href = `/s/${P1}/learn/math/practice/${E107}`;
    await expect(rows.nth(0).getByTestId('exam-practice-start')).toHaveAttribute('href', href);
    await page.goto(`${PRACTICE_BASE}${href}`);
    await expect(page.getByTestId('practice-item')).toHaveAttribute('data-phase', 'item');
    // 范围里没有能练的、也没有在等的：整栏不显示，不写“没有要练的”
    await page.goto(`${EXAM_PRACTICE_BASE}/s/${P1}/exams/${none}`);
    await expect(page.getByTestId('exam-scope-view')).toBeVisible();
    await expect(box).toHaveCount(0);
    await clean(page);

    await loginGuardian(page, 'gP');
    await page.goto(`${EXAM_PRACTICE_BASE}/family/${P1}/exams/${exam}`);
    await expect(page.getByTestId('exam-scope-view')).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect(page.locator('a[href*="/practice"]')).toHaveCount(0);
  } finally {
    // 考试记录只追加、受守卫保护：暂停本会话的触发器删掉直接写的几条（只影响这条 psql 命令的会话）
    if (ids.length > 0) sql(`SET session_replication_role = replica; DELETE FROM insight.exam_record WHERE id IN (${ids.map((x) => `'${x}'`).join(', ')})`);
  }
});
