// 学生端诊断入口与正式做题页（数学 specs/diagnosis-student-entry、道法 specs/zhixing-diagnosis-session PR 3；practice-on 项目：
// 这一套前端另开 STARBUDDY_DIAGNOSIS_UI=diagnosis）。这一套 BFF 的学习服务是合成桩：数学诊断接口一律 501，所以数学只核对入口、页面、
// 授权与安全头；诊断全流程（探针、暂停续做、结束页）用同一个组件、同一份 src/diagnosis/ops.ts，由 e2e/diagnosis.spec.ts 在真实学习服务的
// 一套上经开发演示页核对。道法：桩只给 P1 演一个道法会话（一道合成简答，作答一道即结束，剧本见 scripts/fake-learning-practice.ts），
// 这里核对入口、开始（BFF 真实预留 diagnosis_full）、探针可跳过、材料与设问分段、多行作答框与字数、作答后结算、页面不露内部字段。
// 合成学生 P3（没有任何订阅）：开始诊断时 BFF 预留得到 no_entitlement → 页面显示“现在还不能开始”，不建会话、不占额度、不调学习服务。
// 合成数据见 db/seeds/dev/practice-synthetic.sql（家长 gP，孩子 P1–P3）。
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { DIAGNOSIS_COPY, DIAGNOSIS_ENTRY_COPY, DIAGNOSIS_POLITICS_COPY } from '../src/diagnosis/copy.ts';
import { PROBE_COPY } from '../src/probe/copy.ts';
import { checkHeaders, checkHtml } from './headers-check.ts';
import { loginGuardian, loginStudent } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';
const P3 = '59000000-0000-4000-8000-0000000000c3';
const page_ = (s: string, subject = 'math') => `/s/${s}/learn/${subject}/diagnosis`;
const sql = (q: string) => execFileSync('psql', ['-X', '-At', '-c', q], { encoding: 'utf8' }).trim();
const rows = (s: string) => sql(`SELECT (SELECT count(*) FROM platform.diagnosis_session WHERE student_id = '${s}') || ':'
  || (SELECT count(*) FROM platform.usage_reservation WHERE student_id = '${s}' AND resource_type = 'diagnosis_full')`);
const axe = async (page: Page) =>
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations.map((v) => v.id)).toEqual([]);

test('学生本人：数学科目页有入口（语文没有）；点进去是诊断页，开始不了时只说“现在还不能开始”，不建会话、不占额度', async ({ page }) => {
  const before = rows(P3);
  await loginStudent(page, P3);
  await page.goto(`/s/${P3}/learn/chinese`);
  await expect(page.getByTestId('subject-page')).toBeVisible();
  await expect(page.getByTestId('diagnosis-entry')).toHaveCount(0);
  await page.goto(`/s/${P3}/learn/math`);
  const entry = page.getByTestId('diagnosis-entry');
  await expect(entry).toHaveText(DIAGNOSIS_ENTRY_COPY.entry);
  await expect(entry).toHaveAttribute('href', page_(P3));
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`${page_(P3)}$`));
  await expect(page.getByTestId('diagnosis-student-page')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(DIAGNOSIS_COPY.heading);
  await expect(page.getByTestId('diagnosis')).toHaveAttribute('data-phase', 'unavailable');
  await expect(page.getByText(DIAGNOSIS_COPY.unavailable)).toBeVisible();
  expect(rows(P3), '没有权益：不建会话、不占额度').toBe(before);
  await axe(page);
  await page.getByTestId('diagnosis-back').click();
  await expect(page).toHaveURL(new RegExp(`/s/${P3}/learn/math$`));
});

test('安全头：诊断页的 CSP、no-store 等与壳内其他页面一致', async ({ page }) => {
  await loginStudent(page, P3);
  const res = await page.goto(page_(P3));
  expect(res!.status()).toBe(200);
  checkHtml(await res!.text(), checkHeaders(res!.headers(), page_(P3)), page_(P3));
});

test('授权：不是数学、道法 404；学生看兄妹 404；家长打开学生地址转到家长那一侧，家长端没有入口', async ({ page }) => {
  await loginStudent(page, P3);
  for (const subject of ['chinese', 'english', 'aya', 'zhixing']) expect((await page.goto(page_(P3, subject)))?.status(), subject).toBe(404);
  expect((await page.goto(page_(P1, 'politics')))?.status()).toBe(404);
  expect((await page.goto(page_(P1)))?.status()).toBe(404);
  await loginGuardian(page, 'gP');
  await page.goto(page_(P3));
  expect(new URL(page.url()).pathname).toBe(`/family/${P3}`);
  for (const p of ['/family', `/family/${P3}`]) {
    await page.goto(p);
    await expect(page.locator('a[href*="/diagnosis"]')).toHaveCount(0);
  }
});

// ---------- 道法（specs/zhixing-diagnosis-session PR 3） ----------
const zx = (st: string) => sql(`SELECT count(*) || ':' || count(*) FILTER (WHERE status = 'finished') FROM platform.diagnosis_session
  WHERE student_id = '${st}' AND subject = 'zhixing'`);
const settled = (st: string) => Number(sql(`SELECT count(*) FROM platform.usage_reservation
  WHERE student_id = '${st}' AND resource_type = 'diagnosis_full' AND state = 'settled'`));

test('道法：科目页有入口；开始（预留额度）→ 探针可跳过 → 材料与设问分段、多行作答框显示字数上限 → 作答一道 → 结束页中性、已结算', async ({ page }) => {
  const [sessions, finished] = zx(P1).split(':').map(Number);
  const settledBefore = settled(P1);
  await loginStudent(page, P1);
  await page.goto(`/s/${P1}/learn/politics`);
  await expect(page.getByTestId('subject-page')).toBeVisible();
  const entry = page.getByTestId('diagnosis-entry');
  await expect(entry).toHaveText(DIAGNOSIS_POLITICS_COPY.entry);
  await expect(entry).toHaveAttribute('href', page_(P1, 'politics'));
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`${page_(P1, 'politics')}$`));
  await expect(page.getByTestId('diagnosis-student-page')).toHaveAttribute('data-subject', 'politics');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(DIAGNOSIS_POLITICS_COPY.heading);
  const d = page.getByTestId('diagnosis');
  // 道法也问“能做对吗”（lessons 待人确认 #5 按默认），可跳过
  await expect(d).toHaveAttribute('data-phase', 'probe');
  await expect(d.getByText(DIAGNOSIS_POLITICS_COPY.intro)).toBeVisible();
  await axe(page);
  await d.getByRole('button', { name: PROBE_COPY.skip }).click();
  await expect(d).toHaveAttribute('data-phase', 'item');
  const stem = page.getByTestId('diagnosis-stem');
  await expect(stem.locator('p')).toHaveText(['【合成材料】某合成社区开展志愿服务活动。', '【合成设问】结合材料，说说参与这类活动的意义。']);
  const box = page.getByLabel(DIAGNOSIS_POLITICS_COPY.textLabel);
  await expect(box).toHaveJSProperty('tagName', 'TEXTAREA');
  await expect(box).toHaveAttribute('maxlength', '4000');
  const count = page.getByTestId('diagnosis-text-count');
  await expect(count).toHaveText(DIAGNOSIS_POLITICS_COPY.textCount(0, 4000));
  await axe(page);
  // 空白不提交
  await box.fill('   ');
  await d.getByRole('button', { name: DIAGNOSIS_COPY.submit }).click();
  await expect(d.getByRole('status')).toHaveText(DIAGNOSIS_COPY.needAnswer);
  const answer = '合成作答：参与志愿服务\n能增强社会责任感。';
  await box.fill(answer);
  await expect(count).toHaveText(DIAGNOSIS_POLITICS_COPY.textCount(answer.length, 4000));
  await d.getByRole('button', { name: DIAGNOSIS_COPY.submit }).click();
  await expect(d).toHaveAttribute('data-phase', 'finished');
  await expect(page.getByTestId('diagnosis-finished')).toHaveText(DIAGNOSIS_COPY.endedNeutral);
  expect(zx(P1), '新建一个道法会话，作答一道后结束').toBe(`${sessions! + 1}:${finished! + 1}`);
  expect(settled(P1), '作答成功即结算（预留一次、结算一次）').toBe(settledBefore + 1);
  // 页面不露内部字段（题号、计量 ID、会话状态机）
  const html = await page.content();
  for (const s of ['zx-syn-e2e-1', 'usage_id', 'awaiting_answer', 'item_id']) expect(html, s).not.toContain(s);
  await axe(page);
});

test('道法：没有权益（P3）开始不了，只说“现在还不能开始”，不建会话、不占额度', async ({ page }) => {
  const before = rows(P3);
  await loginStudent(page, P3);
  await page.goto(page_(P3, 'politics'));
  await expect(page.getByTestId('diagnosis')).toHaveAttribute('data-phase', 'unavailable');
  await expect(page.getByText(DIAGNOSIS_COPY.unavailable)).toBeVisible();
  expect(rows(P3)).toBe(before);
});
