// 点点按钮式问答（specs/t5-tutoring 第四节；playwright.config.ts 的 practice-on 项目：前端开 diandian_qa，今日计划来自合成桩
// scripts/fake-learning-practice.ts 的 /internal/v1/today）。全程真实会话，不调任何模型。
// 覆盖：
//   - 今天先做什么：第一项与今日页跨科列表的第一项相同，“去做”去同一个地方；没有理由照实说；没有安排时说没有；
//   - 平台怎么用：只列当前打开的功能；一次只展开一条；
//   - 文字只来自 copy.ts；页面没有桩故意带上的内部字段；浏览器只请求本前端；不写浏览器存储；axe 无违规。
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ALL_SHELL_COPY, DIANDIAN_FAQ, DIANDIAN_QA as C, TODAY_ORCH } from '../src/shell/copy.ts';
import { loginStudent, PRACTICE_BASE } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';
const P2 = '59000000-0000-4000-8000-0000000000c2';
const INTERNAL = ['p_mastery', 'evidence_id', 'verify_self_report', 'rationale_code', '0.42', '0.77', 'MATH.SYN'];

async function openPanel(page: Page, student: string): Promise<void> {
  await loginStudent(page, student);
  await page.goto(`/s/${student}/today`);
  await page.getByTestId('diandian').locator('summary').click();
}

async function check(page: Page): Promise<void> {
  const offenders = await page.evaluate((copy) => {
    const known = new Set(copy);
    const out: string[] = [];
    const w = document.createTreeWalker(document.querySelector('[data-testid="diandian-qa"]')!, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').trim();
      if (t !== '' && !n.parentElement!.closest('[data-value], [data-claim-id]') && !known.has(t)) out.push(t);
    }
    return out;
  }, ALL_SHELL_COPY);
  expect(offenders).toEqual([]);
  const html = await page.getByTestId('diandian-qa').innerHTML();
  for (const s of INTERNAL) expect(html, s).not.toContain(s);
  const r = await new AxeBuilder({ page }).include('[data-testid="diandian"]').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

test('今天先做什么：说今日页第一项，“去做”去同一个地方；没有理由照实说；浏览器只请求本前端', async ({ page }) => {
  const off: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(PRACTICE_BASE) && !r.url().startsWith('data:')) off.push(r.url()); });
  await openPanel(page, P1);
  await page.getByTestId('diandian-qa-today').click();
  const first = page.getByTestId('diandian-qa-first');
  await expect(first).toContainText(C.todayLead);
  const row = page.getByTestId('today-orch-item').first();
  await expect(first.locator('.task-kind')).toHaveText((await row.locator('.task-kind').textContent())!);
  await expect(first.locator('[data-value="minutes"]')).toHaveText((await row.locator('[data-value="minutes"]').textContent())!);
  await expect(page.getByTestId('diandian-qa-no-reason')).toHaveText(C.todayNoReason);
  const go = page.getByTestId('diandian-qa-go');
  await expect(go).toHaveAttribute('href', (await row.getByTestId('today-orch-go').getAttribute('href'))!);
  await check(page);
  await go.click();
  await expect(page).toHaveURL(new RegExp(`/s/${P1}/learn/math/retest/`));
  expect(off).toEqual([]);
});

test('今天没有安排：说没有要做的，不出“去做”', async ({ page }) => {
  await openPanel(page, P2);
  await page.getByTestId('diandian-qa-today').click();
  await expect(page.getByTestId('diandian-qa-empty')).toHaveText(TODAY_ORCH.empty);
  await expect(page.getByTestId('diandian-qa-go')).toHaveCount(0);
});

test('平台怎么用：只列打开了的功能，一次展开一条；不写浏览器存储；带题来问照常可用', async ({ page }) => {
  await openPanel(page, P1);
  const stored = () => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  const before = await stored();
  const howto = page.getByTestId('diandian-qa-howto');
  await howto.click();
  await expect(howto).toHaveAttribute('aria-expanded', 'true');
  const rows = page.getByTestId('diandian-qa-list').locator('li');
  // 这一套没开信任界面：“为什么”“我不同意”两条不出现
  const ids = DIANDIAN_FAQ.map((f) => f.id).filter((id) => id !== 'why' && id !== 'dispute');
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-faq')))).toEqual(ids);
  const answer = (id: string) => page.locator(`[data-faq="${id}"] p`);
  await page.locator('[data-faq="hint"] button').click();
  await expect(answer('hint')).toHaveText(DIANDIAN_FAQ.find((f) => f.id === 'hint')!.a);
  await page.locator('[data-faq="who"] button').click();
  await expect(answer('who')).toHaveText(DIANDIAN_FAQ.find((f) => f.id === 'who')!.a);
  await expect(answer('hint')).toHaveCount(0);
  await check(page);
  expect(await stored()).toBe(before);
  await howto.click();
  await expect(page.getByTestId('diandian-qa-list')).toHaveCount(0);
  await expect(page.getByTestId('diandian-entry-text')).toBeVisible();
});
