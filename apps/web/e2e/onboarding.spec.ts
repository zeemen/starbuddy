// 建档端到端（SIE-01 验收）：学生版、家长版各走三条路径（全答、全跳过、返回改答案）；两方互不可见；别家看不到；
// 进度表记录齐全、统计函数给出完成率与时长。合成家庭来自 db/seeds/dev/star-map-synthetic.sql（S1、S2 与家长 gS，无关家长 gO）；
// 4-H H2 起全程真实会话（e2e/session.ts：短信捕获桩登录家长、家长打开学生模式）。
// 用例之间有先后（答案与进度累积），按顺序执行。
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { loginGuardian, openAs } from './session.ts';

// 身份：学生用档案 ID（家长为其打开学生模式），家长用号码代号（4-H H2 起全程真实会话）
const ACC = { S1: '5a000000-0000-4000-8000-0000000000c1', S2: '5a000000-0000-4000-8000-0000000000c2', gS: 'gS', gO: 'gO' } as const;
const STU = { S1: '5a000000-0000-4000-8000-0000000000c1', S2: '5a000000-0000-4000-8000-0000000000c2' };

/** 以迁移执行者身份核对库里的结果（只读查询；一次性测试库） */
function sql(q: string): string {
  return execFileSync('psql', ['-X', '-At', '-c', q], { encoding: 'utf8' }).trim();
}

async function as(page: Page, who: string, student: string) {
  const res = await openAs(page, who, `/onboarding/${student}`);
  expect(res?.status()).toBe(200);
  await expect(page.getByTestId('onboarding')).toBeVisible();
}

// 点按钮后等到页面离开当前这一步再返回（下一步、完成、跳过同一做法）：不等跳转就点下一个按钮，会点到旧页面上的按钮，
// 同一步重复提交、少翻一页（偶发失败：“下一步”后紧接“跳过”只翻了一页，2026-12-13 复现）。完成后整块换成完成页，也算离开
const leave = async (page: Page, button: RegExp | string) => {
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', /.+/);  // “开始”之后的跳转也要先等完
  const step = (await page.getByTestId('onboarding').getAttribute('data-step')) ?? '';
  await page.getByRole('button', { name: button }).click();
  await expect(page.locator(`[data-testid="onboarding"][data-step="${step}"]`)).toHaveCount(0);
};
const next = (page: Page) => leave(page, /下一步|完成/);
/** 只点“下一步”、不等跳转：用于预期留在本页的提交（空答案提示、页面过期提示） */
const submitStay = (page: Page) => page.getByRole('button', { name: /下一步|完成/ }).click();
const skip = (page: Page) => leave(page, '跳过');
/** 前端路由跳转后标题异步写入：先等标题非空再扫，否则偶发 document-title（同 trust-on.spec.ts 的 axe） */
const axe = async (page: Page) => {
  await expect(page).toHaveTitle(/\S/);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => v.id)).toEqual([]);
};

test.describe.configure({ mode: 'serial' });

test('学生版全答：7 页走完，自述、教材、成绩都写进去', async ({ page }) => {
  const t0 = Date.now();
  await as(page, ACC.S1, STU.S1);
  const res = await page.goto(`/onboarding/${STU.S1}`);
  expect(res?.headers()['cache-control'] ?? '').toContain('no-store');
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-role', 'self');
  await page.getByRole('button', { name: '开始' }).click();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'focus_subject');
  await axe(page);
  await page.getByLabel('数学').check(); await next(page);
  await page.getByLabel(/目标/).fill('合成：期末数学提高十分'); await next(page);
  await page.getByLabel('每周约 5 小时').check(); await next(page);
  await page.getByLabel('先讲再练').check(); await next(page);
  await page.getByLabel('审题出错').check(); await page.getByLabel('时间不够').check(); await next(page);
  await page.getByLabel('数学', { exact: true }).selectOption('suke-2024'); await page.getByLabel('道法').selectOption('unknown'); await next(page);
  await page.getByLabel('日期').fill('2026-11-10'); await page.getByLabel('得分').fill('95'); await next(page);
  await expect(page.getByTestId('done')).toBeVisible();
  console.log(`学生版全答用时（自动化，不代表真人）：${Date.now() - t0} ms`);
  expect(sql(`SELECT count(*) FROM insight.self_report WHERE student_id = '${STU.S1}' AND superseded_at IS NULL`)).toBe('5');
  expect(sql(`SELECT count(*) FROM platform.student_subject_textbook WHERE student_id = '${STU.S1}'`)).toBe('2');
  expect(sql(`SELECT raw_score || '/' || full_score || '/' || entered_by_role FROM insight.exam_record WHERE student_id = '${STU.S1}'`)).toBe('95.0/100.0/self');
  expect(sql(`SELECT string_agg(status, ',' ORDER BY id) FROM insight.onboarding_progress WHERE student_id = '${STU.S1}' AND step = 'onboarding'`))
    .toBe('started,completed');
});

test('学生版返回改答案：旧答案保留为历史，页面显示新答案', async ({ page }) => {
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=3`);
  await expect(page.getByLabel('每周约 5 小时')).toBeChecked();  // 显示自己上次的答案
  await page.getByRole('link', { name: '上一步' }).click();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'goal');
  await expect(page.getByLabel(/目标/)).toHaveValue('合成：期末数学提高十分');
  await page.getByLabel(/目标/).fill('合成：先把函数学扎实'); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  expect(sql(`SELECT count(*) || ':' || count(*) FILTER (WHERE superseded_at IS NULL) FROM insight.self_report
               WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'`)).toBe('2:1');
  // 空答案提交：本页提示，不前进、不写入
  await page.goto(`/onboarding/${STU.S1}?step=2`);
  await page.getByLabel(/目标/).fill('');
  await submitStay(page);
  await expect(page.getByTestId('error')).toBeVisible();
});

test('两个页面同时改同一题（迁移 0068 代号）：后提交的旧页面被拒，不覆盖，提示后显示最新答案', async ({ page }) => {
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=2`);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'goal');
  // 同一会话的另一个页面（另一台设备的同一账号同理）先改并提交
  const other = await page.context().newPage();
  await other.goto(`/onboarding/${STU.S1}?step=2`);
  await other.getByLabel(/目标/).fill('合成：另一页先改的目标');
  await other.getByRole('button', { name: /下一步|完成/ }).click();
  await expect(other.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  await other.close();
  const before = sql(`SELECT count(*) FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'`);
  // 旧页面还拿着改之前的代号：提交被拒，回到本步提示，库里不多一行
  await page.getByLabel(/目标/).fill('合成：旧页面的目标');
  await submitStay(page);
  await expect(page.getByTestId('stale')).toBeVisible();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'goal');
  await expect(page.getByLabel(/目标/)).toHaveValue('合成：另一页先改的目标');
  expect(sql(`SELECT count(*) FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'`)).toBe(before);
  // 看过最新答案后再提交：带的是新代号，可以写
  await page.getByLabel(/目标/).fill('合成：确认后的目标'); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  expect(sql(`SELECT value->>'text' FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'
               AND superseded_at IS NULL`)).toBe('合成：确认后的目标');
});

test('删掉一题的答案（迁移 0069）：旧页面删不掉别处改过的答案；删完只留墓碑，可以重新填', async ({ page }) => {
  const goal = `SELECT count(*) || ':' || count(*) FILTER (WHERE value IS NULL) FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'`;
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=2`);
  await expect(page.getByTestId('delete-answer')).toBeVisible();
  // 另一个页面先改：旧页面带着旧代号删，被拒，答案还在
  const other = await page.context().newPage();
  await other.goto(`/onboarding/${STU.S1}?step=2`);
  await other.getByLabel(/目标/).fill('合成：删除前另一页改的目标');
  await other.getByRole('button', { name: /下一步|完成/ }).click();
  await expect(other.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  await other.close();
  await page.getByTestId('delete-answer').click();
  await expect(page.getByTestId('stale')).toBeVisible();
  await expect(page.getByLabel(/目标/)).toHaveValue('合成：删除前另一页改的目标');
  // 看过最新答案后再删：删掉，留在本步，输入框空了，按钮不再出现；库里这个字段只剩一条墓碑
  await page.getByTestId('delete-answer').click();
  await expect(page.getByTestId('deleted')).toBeVisible();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'goal');
  await expect(page.getByLabel(/目标/)).toHaveValue('');
  await expect(page.getByTestId('delete-answer')).toHaveCount(0);
  expect(sql(goal)).toBe('1:1');
  // 重新填：带墓碑的代号，可以写
  await page.getByLabel(/目标/).fill('合成：删后重填的目标'); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  expect(sql(goal)).toBe('2:1');
});

test('家长版：对 S1 填不同的可用时间；两方互不可见', async ({ page }) => {
  await as(page, ACC.gS, STU.S1);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-role', 'guardian');
  await page.getByRole('button', { name: '开始' }).click();
  await page.getByLabel('每周约 2 小时').check(); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'devices');
  // 家长的各步骤页没有学生写的目标（孩子对 5 项的回答只在建档首页单独列出，见下一条用例）
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await page.goto(`/onboarding/${STU.S1}?step=${n}`);
    expect(await page.content()).not.toContain('先把函数学扎实');
    expect(await page.content()).not.toContain('确认后的目标');
    expect(await page.content()).not.toContain('删后重填的目标');
  }
  // 两边的“每周可用时间”各存各的
  expect(sql(`SELECT (SELECT value->>'minutes' FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'outer.g1.weekly_available_time' AND superseded_at IS NULL)
               || '/' || (SELECT value->>'minutes' FROM insight.guardian_report WHERE student_id = '${STU.S1}' AND field_id = 'outer.g1.weekly_available_time' AND superseded_at IS NULL)`))
    .toBe('300/120');
  // 学生回到“时间”这一页，看到的是自己的 5 小时，不是家长的 2 小时
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=3`);
  await expect(page.getByLabel('每周约 5 小时')).toBeChecked();
  await expect(page.getByLabel('每周约 2 小时')).not.toBeChecked();
});

test('孩子的 5 项回答（迁移 0074 / 0075）：学生端提示家长能看到；家长端单独列出、标明孩子填的，能删，删后孩子那边也没有', async ({ page }) => {
  // 学生端：首页说明这几题家长能看到；对应题目上有标记，名单外的题（middle.g6）没有
  await as(page, ACC.S1, STU.S1);
  await expect(page.getByTestId('visibility-note')).toContainText('家长能看到，也能删掉');
  for (const [n, marked] of [[1, true], [2, true], [3, true], [4, false], [5, false], [6, false]] as const) {
    await page.goto(`/onboarding/${STU.S1}?step=${n}`);
    await expect(page.getByTestId('guardian-visible')).toHaveCount(marked ? 1 : 0);
  }
  // 家长端首页：“孩子填的”单独一节，与家长自己的回答分开；名单外的回答（先讲再练）不出现
  await as(page, ACC.gS, STU.S1);
  const box = page.getByTestId('child-answers');
  await expect(box.getByTestId('child-answer')).toHaveCount(3);
  await expect(box.locator('[data-field="through.g9.focus_subject"]')).toContainText('数学');
  await expect(box.locator('[data-field="through.g9.near_term_goal"]')).toContainText('合成：删后重填的目标');
  await expect(box.locator('[data-field="outer.g1.weekly_available_time"]')).toContainText('每周约 5 小时');
  await expect(box.locator('[data-field="outer.g1.weekly_available_time"]')).toContainText('孩子填的');
  expect(await page.content()).not.toContain('先讲再练');
  await axe(page);
  // 删掉孩子的目标：只留一条墓碑，填写人记删除它的家长
  await box.locator('[data-field="through.g9.near_term_goal"]').getByTestId('delete-child-answer').click();
  await expect(page.getByTestId('child-deleted')).toBeVisible();
  await expect(page.getByTestId('child-answer')).toHaveCount(2);
  expect(sql(`SELECT count(*) || ':' || bool_and(value IS NULL) || ':' || bool_and(respondent_account_id = '5a000000-0000-4000-8000-0000000000a1')
               FROM insight.self_report WHERE student_id = '${STU.S1}' AND field_id = 'through.g9.near_term_goal'`)).toBe('1:true:true');
  // 孩子那边也没有了，可以重新填，重填后家长又能看到
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=2`);
  await expect(page.getByLabel(/目标/)).toHaveValue('');
  await page.getByLabel(/目标/).fill('合成：家长删后孩子重填的目标'); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'time');
  await as(page, ACC.gS, STU.S1);
  await expect(page.locator('[data-field="through.g9.near_term_goal"]')).toContainText('合成：家长删后孩子重填的目标');
});

test('家长版全答：S1 的其余 9 页填完（含排名区间；家长观察原文填两项、跳过两项）；返回改答案保留旧行', async ({ page }) => {
  await as(page, ACC.gS, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=2`);
  await expect(page.getByRole('button', { name: '跳过' })).toBeVisible();
  await expect(page.getByRole('link', { name: '上一步' })).toBeVisible();
  await page.getByLabel('平板').check(); await next(page);
  await page.getByLabel('数学', { exact: true }).check(); await next(page);
  await page.getByLabel('经常').check(); await next(page);
  // 家长观察原文（迁移 0076）：两项填写，两项跳过；输入框下有不写身心情况与学校老师名字的提示
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'routine');
  await expect(page.getByTestId('note-hint')).toContainText('不要写孩子的身体、心理情况');
  await page.getByLabel(/作息和学习安排/).fill('合成：工作日放学后先写作业'); await next(page);
  await page.getByLabel(/几点睡、几点起/).fill('合成：十点前睡，六点半起'); await next(page);
  await skip(page); await skip(page);
  await page.getByLabel('语文', { exact: true }).selectOption('bubian-2024'); await next(page);
  await page.getByLabel('日期').fill('2026-11-12'); await page.getByLabel('得分').fill('88');
  await page.getByLabel(/大致排名/).selectOption('top30'); await next(page);
  await expect(page.getByTestId('done')).toBeVisible();
  expect(sql(`SELECT raw_score || '/' || entered_by_role || '/' || rank_band FROM insight.exam_record WHERE student_id = '${STU.S1}' AND entered_by_role = 'guardian'`))
    .toBe('88.0/guardian/top30');
  expect(sql(`SELECT string_agg(field_id || '=' || (value->>'text'), ';' ORDER BY field_id) FROM insight.guardian_report
               WHERE student_id = '${STU.S1}' AND field_id LIKE 'outer.g8.%' AND field_id <> 'outer.g8.cooperation_capacity' AND superseded_at IS NULL`))
    .toBe('outer.g8.sleep_schedule=合成：十点前睡，六点半起;outer.g8.study_routine=合成：工作日放学后先写作业');
  // 返回改“校外补习”：从第 4 页点上一步回到第 3 页，看到自己上次的答案，改成英语
  await page.goto(`/onboarding/${STU.S1}?step=4`);
  await expect(page.getByLabel('经常')).toBeChecked();
  await page.getByRole('link', { name: '上一步' }).click();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'tutoring');
  await expect(page.getByLabel('数学', { exact: true })).toBeChecked();
  await page.getByLabel('数学', { exact: true }).uncheck(); await page.getByLabel('英语').check(); await next(page);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'cooperation');
  expect(sql(`SELECT count(*) || ':' || (SELECT value->>'subjects' FROM insight.guardian_report WHERE student_id = '${STU.S1}'
               AND field_id = 'outer.g1.tutoring' AND superseded_at IS NULL) FROM insight.guardian_report
               WHERE student_id = '${STU.S1}' AND field_id = 'outer.g1.tutoring'`)).toBe('2:["echo"]');
  // 学生看不到家长录的成绩与排名区间
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=7`);
  expect(await page.content()).not.toContain('top30');
  await expect(page.getByLabel(/大致排名/)).toHaveCount(0);
});

test('删掉考试记录（迁移 0072 / 0073）：考试一步列出已录的；只有本人录的能删；删完库里没有这条', async ({ page }) => {
  const rec = (role: string) => sql(`SELECT id FROM insight.exam_record WHERE student_id = '${STU.S1}' AND entered_by_role = '${role}' AND superseded_at IS NULL`);
  const mine = rec('guardian');
  const child = rec('self');
  expect(mine).toMatch(/^[0-9a-f-]{36}$/);
  expect(child).toMatch(/^[0-9a-f-]{36}$/);
  // 家长：看到自己录的（能删）与孩子录的（标“孩子录的”，没有删除按钮）
  await as(page, ACC.gS, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=10`);
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'exam');
  const list = page.getByTestId('exam-record');
  await expect(list).toHaveCount(2);
  await expect(page.locator(`[data-exam-id="${mine}"]`)).toHaveAttribute('data-mine', 'true');
  await expect(page.locator(`[data-exam-id="${child}"]`)).toHaveAttribute('data-mine', 'false');
  await expect(page.locator(`[data-exam-id="${child}"]`)).toContainText('孩子录的');
  await expect(page.locator(`[data-exam-id="${child}"]`).getByTestId('delete-exam')).toHaveCount(0);
  // 另一个页面先删掉同一条：旧页面再点删除，提示已不在，不报错
  const other = await page.context().newPage();
  await other.goto(`/onboarding/${STU.S1}?step=10`);
  await other.locator(`[data-exam-id="${mine}"]`).getByTestId('delete-exam').click();
  await expect(other.getByTestId('exam-deleted')).toBeVisible();
  await expect(other.getByTestId('onboarding')).toHaveAttribute('data-step', 'exam');
  await expect(other.locator(`[data-exam-id="${mine}"]`)).toHaveCount(0);
  await other.close();
  expect(sql(`SELECT count(*) FROM insight.exam_record WHERE id = '${mine}'`)).toBe('0');
  await page.locator(`[data-exam-id="${mine}"]`).getByTestId('delete-exam').click();
  await expect(page.getByTestId('exam-gone')).toBeVisible();
  // 学生：只看到自己录的，能删；家长录的看不到
  await as(page, ACC.S1, STU.S1);
  await page.goto(`/onboarding/${STU.S1}?step=7`);
  await expect(page.getByTestId('exam-record')).toHaveCount(1);
  await page.locator(`[data-exam-id="${child}"]`).getByTestId('delete-exam').click();
  await expect(page.getByTestId('exam-deleted')).toBeVisible();
  await expect(page.getByTestId('exam-records')).toHaveCount(0);
  expect(sql(`SELECT count(*) FROM insight.exam_record WHERE student_id = '${STU.S1}'`)).toBe('0');
});

test('家长观察（迁移 0076）：首页列出自己填的四项，可进那一步删；家校沟通首页随时可填、可删、过期页面不覆盖；孩子看不到', async ({ page }) => {
  await as(page, ACC.gS, STU.S1);
  await expect(page.getByTestId('guardian-note')).toHaveCount(4);
  await expect(page.locator('[data-testid="guardian-note"][data-step="routine"]')).toContainText('合成：工作日放学后先写作业');
  await expect(page.locator('[data-testid="guardian-note"][data-step="accompany"]')).toContainText('没填');
  // 改或删：点进那一步，删掉这一项
  await page.locator('[data-testid="guardian-note"][data-step="sleep"]').getByRole('link').click();
  await expect(page.getByTestId('onboarding')).toHaveAttribute('data-step', 'sleep');
  await page.getByTestId('delete-answer').click();
  await expect(page.getByTestId('deleted')).toBeVisible();
  expect(sql(`SELECT count(*) FROM insight.guardian_report WHERE student_id = '${STU.S1}' AND field_id = 'outer.g8.sleep_schedule' AND value IS NOT NULL`)).toBe('0');
  // 家校沟通：首页保存，再读出来
  await page.goto(`/onboarding/${STU.S1}`);
  const box = () => page.getByLabel(/最近和学校、老师沟通得怎么样/);
  await box().fill('合成：每月家长会都参加');
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByTestId('school-saved')).toBeVisible();
  await expect(box()).toHaveValue('合成：每月家长会都参加');
  expect(sql(`SELECT value->>'text' FROM insight.guardian_report WHERE student_id = '${STU.S1}' AND field_id = 'outer.g8.school_communication' AND superseded_at IS NULL`))
    .toBe('合成：每月家长会都参加');
  // 另一个页面先改过：旧页面再保存，提示刚改过，不覆盖
  const other = await page.context().newPage();
  await other.goto(`/onboarding/${STU.S1}`);
  await other.getByLabel(/最近和学校、老师沟通得怎么样/).fill('合成：另一页改的');
  await other.getByRole('button', { name: '保存' }).click();
  await expect(other.getByTestId('school-saved')).toBeVisible();
  await other.close();
  await box().fill('合成：旧页面');
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByTestId('school-stale')).toBeVisible();
  await expect(box()).toHaveValue('合成：另一页改的');
  // 删掉；空的不保存
  await page.getByTestId('delete-school-note').click();
  await expect(page.getByTestId('school-deleted')).toBeVisible();
  await expect(page.getByTestId('delete-school-note')).toHaveCount(0);
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByTestId('school-error')).toBeVisible();
  expect(sql(`SELECT count(*) FROM insight.guardian_report WHERE student_id = '${STU.S1}' AND field_id = 'outer.g8.school_communication' AND value IS NOT NULL`)).toBe('0');
  await axe(page);
  // 孩子看不到家长观察：首页没有这两节，页面里也没有家长写的原文
  await as(page, ACC.S1, STU.S1);
  await expect(page.getByTestId('guardian-notes')).toHaveCount(0);
  await expect(page.getByTestId('school-note')).toHaveCount(0);
  expect(await page.content()).not.toContain('合成：工作日放学后先写作业');
});

test('家长版全跳过：S2 的 10 页都跳过也能完成，不写任何答案', async ({ page }) => {
  await as(page, ACC.gS, STU.S2);
  await page.getByRole('button', { name: '开始' }).click();
  for (let i = 0; i < 10; i++) await skip(page);
  await expect(page.getByTestId('done')).toBeVisible();
  expect(sql(`SELECT count(*) FROM insight.guardian_report WHERE student_id = '${STU.S2}'`)).toBe('0');
  expect(sql(`SELECT count(*) FROM insight.onboarding_progress WHERE student_id = '${STU.S2}' AND status = 'skipped'`)).toBe('10');
});

test('学生版全跳过（S2）；别家家长看不到；统计按最小人数门槛只出开始人数', async ({ page }) => {
  await as(page, ACC.S2, STU.S2);
  await page.getByRole('button', { name: '开始' }).click();
  for (let i = 0; i < 7; i++) await skip(page);
  await expect(page.getByTestId('done')).toBeVisible();
  await loginGuardian(page, 'gO');
  expect((await page.goto(`/onboarding/${STU.S1}`))?.status()).toBe(404);
  // 不足 5 人：只给开始人数，完成数不出（最小人数门槛）
  expect(sql(`SELECT respondent_role || ':' || started || ':' || coalesce(completed::text, '-') FROM insight.onboarding_stats(now() - interval '1 day', now() + interval '1 day') ORDER BY 1`))
    .toBe('guardian:2:-\nself:2:-');
});
