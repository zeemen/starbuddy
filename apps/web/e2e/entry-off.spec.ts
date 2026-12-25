// 点点课堂外入口开关关闭时（trust-off 项目：前端与 BFF 的 STARBUDDY_ENTRY_INTENT 都关；specs/diandian-entry-intent PR 4）：与开关打开前零差异——
// 点点面板仍是原来的占位（没有输入框、选择卡），BFF 的入口路由不注册（与表外路径同一个 404）；这期间合成学习服务桩收到 0 个请求
// （按桩的请求记录前后行数核对；只有一个 worker）。合成学生 P1 见 db/seeds/dev/practice-synthetic.sql。
import { expect, test } from '@playwright/test';
import { DIANDIAN } from '../src/shell/copy.ts';
import { BASE, BFF, cookieSession, fakeLearningRequests, loginStudent } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';

test('点点入口开关关：面板仍是占位、没有输入框；BFF 的入口路由 404；合成学习服务桩收到 0 个请求', async ({ page }) => {
  const before = fakeLearningRequests();
  await loginStudent(page, P1);
  const panel = page.getByTestId('diandian');
  await panel.locator('summary').click();
  await expect(panel).toContainText(DIANDIAN.placeholder);
  await expect(page.getByTestId('diandian-entry')).toHaveCount(0);
  await expect(page.getByTestId('diandian-qa')).toHaveCount(0);  // 按钮式问答是另一个开关（STARBUDDY_DIANDIAN_QA），这套也关
  await expect(panel.locator('textarea, form, input')).toHaveCount(0);
  const s = await cookieSession(page);
  const r = await fetch(`${BFF}/bff/v0/students/${P1}/entry/intent`, {
    method: 'POST', headers: { 'x-sb-session': s.token, 'x-csrf-token': s.csrf, origin: BASE, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'E2E-HINT 合成题' }),
  });
  expect(r.status).toBe(404);
  expect(fakeLearningRequests() - before, '开关关时合成学习服务桩收到的请求数').toBe(0);
});
