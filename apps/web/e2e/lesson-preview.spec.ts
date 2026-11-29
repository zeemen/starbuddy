// 讲评课草稿预览页端到端（specs/lesson-preview-dev 验收）：选一份合成草稿文件 → 好课可播放、坏课显示错误码 →
// 用正式页面的播放组件逐步播放，字幕与讲解权对齐 → 指着一步或元素提问，有答疑显示那句台词、没有给兜底 → 不连 BFF、不写浏览器存储；axe 无违规。
// 预览页只在测试构建里存在（scripts/e2e.sh），生产构建里没有（tests/build-output.test.ts）。全部合成数据。
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { LESSON, STAGE_ASK } from '../src/shell/copy.ts';

const board = (page: Page) => page.locator('svg[data-stage-layout]');
const caption = (page: Page) => page.locator('[data-stage-caption]');
const axe = async (page: Page) =>
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations.map((v) => v.id)).toEqual([]);

const ANSWER = '（合成答疑）因为这样写清楚。';
const lesson = (id: string, say2 = 'l2') => ({
  lesson_id: id, lesson_version: '0.1.0', skill_node: 'aya:syn-node',
  dsl: {
    dsl_version: '0.3.0', title: '（合成）预览讲评课', canvas: { width: 960, height: 440 }, roles: ['teacher', 'buddy'], narrated: true,
    steps: [
      { id: 's1', say: 'l1', actions: [{ type: 'speaker', role: 'teacher' }, { type: 'write_text', id: 't1', x: 40, y: 64, text: '（合成）第一行' }] },
      { id: 's2', say: say2, actions: [{ type: 'speaker', role: 'buddy' }] },
    ],
  },
  script: {
    dsl_version: '0.3.0',
    lines: [
      { id: 'l1', role: 'teacher', text: '（合成台词）先看第一行。' },
      { id: 'l2', role: 'buddy', text: '（合成台词）我也来看看。' },
      { id: 'a1', role: 'teacher', text: ANSWER },
    ],
    answers: [{ step: 's1', intent: 'why_step', line: 'a1' }],
  },
});
const file = (doc: unknown) => ({ name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });

test('预览页：选草稿 → 列表 → 播放 → 提问；只用本机来源，不发 POST、不出站、不写存储', async ({ page, baseURL }) => {
  const off: string[] = [];
  const posts: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(baseURL!) && !r.url().startsWith('data:')) off.push(r.url());
    if (r.method() !== 'GET') posts.push(`${r.method()} ${r.url()}`);
  });
  const res = await page.goto('/dev/lesson-preview');
  expect(res?.status()).toBe(200);
  expect(res?.headers()['cache-control'] ?? '').toContain('no-store');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('讲评课草稿预览');

  // 整份不合格：格式不对
  await page.locator('[data-lesson-preview-file]').setInputFiles(file({ format: 'aya-lesson-pack/2', lessons: [] }));
  await expect(page.locator('[data-lesson-preview-error]')).toHaveAttribute('data-lesson-preview-error', 'format');

  // 一节好课、一节坏课（第 2 步指向不存在的台词）
  await page.locator('[data-lesson-preview-file]').setInputFiles(file({ format: 'aya-lesson-pack/1', lessons: [lesson('syn.preview.ok'), lesson('syn.preview.bad', 'l9')] }));
  await expect(page.locator('[data-lesson-preview-row="syn.preview.ok@0.1.0"]')).toHaveAttribute('data-lesson-preview-status', 'ok');
  await expect(page.locator('[data-lesson-preview-row="syn.preview.bad@0.1.0"]')).toHaveAttribute('data-lesson-preview-status', 'invalid');
  await expect(page.locator('[data-lesson-preview-row="syn.preview.bad@0.1.0"] [data-lesson-preview-errors]')).not.toBeEmpty();
  await expect(page.locator('[data-lesson-preview-pick="syn.preview.bad@0.1.0"]')).toHaveCount(0);
  await axe(page);

  // 选好课：正式页面的播放组件，点“开始”打开
  await page.locator('[data-lesson-preview-pick="syn.preview.ok@0.1.0"]').click();
  await expect(page.locator('[data-lesson-start]')).toHaveText(LESSON.start);
  await page.locator('[data-lesson-start]').click();
  await expect(page.locator('[data-lesson-root="play"]')).toBeVisible();
  await page.locator('[data-stage-action="next"]').click();
  await expect(caption(page)).toHaveText('（合成台词）先看第一行。');
  await expect(caption(page)).toHaveAttribute('data-stage-caption-role', 'teacher');
  await expect(board(page).locator('[data-anchor="teacher"]')).toHaveAttribute('data-speaking', 'true');
  await expect(board(page).locator('[data-el="t1"]')).toHaveText('（合成）第一行');

  // 指着这一步问“为什么”：取到预制答疑
  await page.locator('[data-stage-ask-step]').click();
  await page.locator('[data-stage-ask-intent="why_step"]').click();
  await expect(page.locator('[data-lesson-answer]')).toHaveText(ANSWER);

  // 第 2 步点点讲；指着这一步问“为什么”：没有答疑，给兜底与“再讲一遍”
  await page.locator('[data-stage-action="next"]').click();
  await expect(caption(page)).toHaveAttribute('data-stage-caption-role', 'buddy');
  await page.locator('[data-stage-ask-step]').click();
  await page.locator('[data-stage-ask-intent="why_step"]').click();
  await expect(page.locator('[data-stage-ask-fallback]')).toContainText(STAGE_ASK.no_answer);
  // 指着第 1 步写的元素问“为什么”：回放到写它的那一步，取到同一句
  await board(page).locator('[data-ask="element:t1"]').click();
  await page.locator('[data-stage-ask-intent="why_step"]').click();
  await expect(page.locator('[data-lesson-answer]')).toHaveText(ANSWER);
  await axe(page);

  expect(off).toEqual([]);
  expect(posts).toEqual([]);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).toBe('{}{}');
});
