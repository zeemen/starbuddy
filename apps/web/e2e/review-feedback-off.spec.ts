// 内部测试运营的审核台页面，开关关着（trust-off 这一套前端，STARBUDDY_INTERNAL_TEST 显式为空）：404，在读会话之前判断，不需要登录。
// 审核台后端的同名开关是开着的（各套共用），所以这里核对的是前端自己的开关。打开时见 review-feedback.spec.ts 与 review-exits.spec.ts。
import { expect, test } from '@playwright/test';

test('开关关着：反馈页与退出状态页 404', async ({ page }) => {
  expect((await page.goto('/review/feedback'))?.status()).toBe(404);
  expect((await page.goto('/review/internal-test'))?.status()).toBe(404);
});
