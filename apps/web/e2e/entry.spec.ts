// 点点课堂外带题来问（specs/diandian-entry-intent PR 4；playwright.config.ts 的 practice-on 项目：前端与第五个 BFF 都开 entry_intent，
// 学习服务是合成桩 scripts/fake-learning-practice.ts 的入口剧本——按原文里的合成标记回固定决定，不调任何模型）。全程真实会话。
// 合成学生 P1 只开数学（db/seeds/dev/practice-synthetic.sql），所以科目都是数学。
// 覆盖（规格第七节验收的端到端部分：四条路径，没有任何路径给出答案）：
//   - 要提示：交接句 + 去数学再练页；好好学：交接句 + 去数学科目页；
//   - 想找人说说（specs/diandian-entry-talk）：点一下就是转介话术，记录请求到学习服务；断网也照样显示；
//   - 先不弄：选择卡四个选项，点“先不弄”面板关上、原文清空；
//   - 不是题目：引回学习一句；情绪信号：登记表里的转介话术；
//   - 兜底：学习服务不可用、学习服务多带答案字段（BFF 白名单不认）→ 不带科目的选择卡，两个选项去科目选择页，答案到不了页面；
//   - 页面上没有知识点编码与 BFF 之外的字段；原文不进地址栏与浏览器存储；浏览器只请求本前端；axe 无违规。
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { DIANDIAN_ENTRY as C, DIANDIAN_REFERRAL, REFERRAL_NOTICE, SUBJECT_LABEL } from '../src/shell/copy.ts';
import { fakeLearningRequests, loginStudent, PRACTICE_BASE } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';
const P2 = '59000000-0000-4000-8000-0000000000c2';  // 一直在休息时间（db/seeds/dev/practice-synthetic.sql）
const LEARN = `/s/${P1}/learn`;
const INTERNAL = ['syn.entry.node', 'node_id', '合成答案 4217', 'aya', 'student_ref'];

const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).include('[data-testid="diandian"]').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};

async function ask(page: Page, text: string): Promise<void> {
  const panel = page.getByTestId('diandian');
  if (!(await panel.evaluate((d) => (d as HTMLDetailsElement).open))) await panel.locator('summary').click();
  await page.getByTestId('diandian-entry-text').fill(text);
  await page.getByTestId('diandian-entry-send').click();
  await expect(page.getByTestId('diandian-entry-reply')).toBeVisible();
}

async function noLeak(page: Page, text: string): Promise<void> {
  const html = await page.getByTestId('diandian').innerHTML();
  for (const s of INTERNAL) expect(html.includes(s), s).toBe(false);
  expect(page.url().includes(encodeURIComponent(text)) || page.url().includes(text)).toBe(false);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored.includes(text)).toBe(false);
}

test.beforeEach(async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(`/s/${P1}/today`);
});

test('要提示：交接到数学，去数学再练页；没有答案与知识点编码；浏览器只请求本前端', async ({ page }) => {
  const off: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(PRACTICE_BASE) && !r.url().startsWith('data:')) off.push(r.url()); });
  const text = 'E2E-HINT 合成题：x 加 1 等于 3';
  await ask(page, text);
  const route = page.getByTestId('diandian-entry-route');
  await expect(route).toHaveAttribute('data-intent', 'hint');
  await expect(route).toContainText(C.handoff);
  await expect(page.getByTestId('diandian-entry-subject')).toHaveText(SUBJECT_LABEL['math']!);
  await expect(page.getByTestId('diandian-entry-go')).toHaveAttribute('href', `${LEARN}/math/practice`);
  await noLeak(page, text);
  await axe(page);
  await page.getByTestId('diandian-entry-go').click();
  await expect(page).toHaveURL(new RegExp(`${LEARN}/math/practice$`));
  expect(off).toEqual([]);
});

test('好好学：交接到数学，去数学科目页', async ({ page }) => {
  const text = 'E2E-LEARN 合成题：三角形内角和';
  await ask(page, text);
  await expect(page.getByTestId('diandian-entry-route')).toHaveAttribute('data-intent', 'learn');
  await expect(page.getByTestId('diandian-entry-go')).toHaveAttribute('href', `${LEARN}/math`);
  await noLeak(page, text);
  await page.getByTestId('diandian-entry-go').click();
  await expect(page.getByTestId('subject-page')).toBeVisible();
});

test('先不弄：选择卡一句一问、四个选项；点“先不弄”面板关上，再打开是空的输入框', async ({ page }) => {
  const text = 'E2E-CHOOSE 合成题';
  await ask(page, text);
  const card = page.getByTestId('diandian-entry-choose');
  await expect(card).toContainText(C.choose);
  await expect(page.getByTestId('diandian-entry-subject')).toHaveText(SUBJECT_LABEL['math']!);
  await expect(page.getByTestId('diandian-entry-hint')).toHaveAttribute('href', `${LEARN}/math/practice`);
  await expect(page.getByTestId('diandian-entry-learn')).toHaveAttribute('href', `${LEARN}/math`);
  await expect(page.getByTestId('diandian-entry-talk'), '点之前就说明会留记录').toHaveAccessibleDescription(REFERRAL_NOTICE.before);
  await expect(page.getByTestId('diandian-entry-talk-notice')).toBeVisible();
  await noLeak(page, text);
  await axe(page);
  await page.getByTestId('diandian-entry-later').click();
  await expect(page.getByTestId('diandian')).not.toHaveAttribute('open', '');
  await page.getByTestId('diandian').locator('summary').click();
  await expect(page.getByTestId('diandian-entry-text')).toHaveValue('');
});

test('不是题目：闲聊引回学习；情绪信号说登记表里的转介话术', async ({ page }) => {
  await ask(page, 'E2E-OTHER 今天天气怎么样');
  await expect(page.getByTestId('diandian-entry-back')).toHaveText(C.back_to_study);
  await expect(page.getByTestId('diandian-entry-go')).toHaveCount(0);
  await page.getByTestId('diandian-entry-again').click();
  await ask(page, 'E2E-FEEL 合成的情绪信号');
  await expect(page.getByTestId('diandian-entry-referral')).toHaveText(DIANDIAN_REFERRAL);
  await expect(page.getByTestId('diandian-entry-referral-notice')).toHaveText(REFERRAL_NOTICE.after);
  await expect(page.getByTestId('diandian-entry-go')).toHaveCount(0);
});

test('想找人说说：点一下就是登记表里的转介话术，留记录的请求到学习服务；断网也照样显示', async ({ page }) => {
  await ask(page, 'E2E-CHOOSE 合成题');
  const n = fakeLearningRequests();
  await page.getByTestId('diandian-entry-talk').click();
  await expect(page.getByTestId('diandian-entry-referral')).toHaveText(DIANDIAN_REFERRAL);
  await expect(page.getByTestId('diandian-entry-referral-notice')).toHaveText(REFERRAL_NOTICE.after);
  await expect.poll(() => fakeLearningRequests()).toBe(n + 1);
  await axe(page);
  await page.getByTestId('diandian-entry-again').click();
  await expect(page.getByTestId('diandian-entry-text')).toHaveValue('');
  // 学习服务不可用时的选择卡也有这一项；此时再断网，学生看到的不变
  await ask(page, 'E2E-DOWN 合成题');
  await page.context().setOffline(true);
  await page.getByTestId('diandian-entry-talk').click();
  await expect(page.getByTestId('diandian-entry-referral')).toHaveText(DIANDIAN_REFERRAL);
  await expect(page.getByTestId('diandian-entry-referral-notice')).toHaveText(REFERRAL_NOTICE.after);
  await page.context().setOffline(false);
});

test('休息时间：带题来问被挡住，提示旁边仍有“不是题目，想找人说说”，话术与留记录的请求都不受影响', async ({ page }) => {
  await loginStudent(page, P2);
  await page.goto(`/s/${P2}/today`);
  await ask(page, 'E2E-CHOOSE 合成题');
  await expect(page.getByTestId('diandian-entry-error')).toHaveAttribute('data-error', 'curfew');
  await expect(page.getByTestId('diandian-entry-talk-notice')).toHaveText(REFERRAL_NOTICE.before);
  await axe(page);
  const n = fakeLearningRequests();
  await page.getByTestId('diandian-entry-talk').click();
  await expect(page.getByTestId('diandian-entry-referral')).toHaveText(DIANDIAN_REFERRAL);
  await expect(page.getByTestId('diandian-entry-referral-notice')).toHaveText(REFERRAL_NOTICE.after);
  await expect.poll(() => fakeLearningRequests()).toBeGreaterThan(n);
});

test('兜底：学习服务不可用、多带答案字段 → 不带科目的选择卡，两个选项去科目选择页，答案到不了页面', async ({ page }) => {
  for (const text of ['E2E-DOWN 合成题', 'E2E-LEAK 合成题']) {
    await ask(page, text);
    await expect(page.getByTestId('diandian-entry-choose')).toBeVisible();
    await expect(page.getByTestId('diandian-entry-subject')).toHaveCount(0);
    await expect(page.getByTestId('diandian-entry-hint')).toHaveAttribute('href', LEARN);
    await expect(page.getByTestId('diandian-entry-learn')).toHaveAttribute('href', LEARN);
    await noLeak(page, text);
    expect((await page.content()).includes('合成答案 4217')).toBe(false);  // 整页查完整答案串：裸数字会撞上每次请求随机的 nonce、CSRF 与票据
    await page.getByTestId('diandian-entry-later').click();
  }
});
