// 错题再练学生端页面（specs/practice-loop-stage1 PR 4；playwright.config.ts 的 practice-on 项目：前端开 practice，第五个 BFF 开 practice，
// 学习服务是合成桩 scripts/fake-learning-practice.ts；合成家庭 HP 见 db/seeds/dev/practice-synthetic.sql）。全程真实会话（短信捕获桩读码）。
// 覆盖：错 → 取题 → 作答 → 闭环；再练做错 → 下一轮（结果未知后用同一张票据再提交）；待复核只显示“等待复核”；409、410、503、无候选；
// 宵禁 402（取题；列表不挡）；没有权益 402（作答）；家长看不到入口、BFF 对家长 403；学生本人看兄妹 404。
// 每页都核对：
//   - axe（wcag2a / wcag2aa）无违规；浏览器只请求本前端；
//   - 再练区域里的每个文本节点，要么是 copy.ts 的文案，要么在 data-value（数字、日期、节点编号）、
//     data-item-text（BFF 转来的合成题面）里；
//   - 页面上没有桩故意带上的内部字段（题目引用、空原因编码、复测与同族标记）与票据，也没有“粗心”等评价词；
//     整页过 dom-leak.ts 的内部编码核对（文本节点与 data-* 属性）。
// 视觉回归（@visual，只由 make web-visual 运行）：列表与作答页各一张，基线在 __screenshots__/practice.spec.ts/（首次提交要有视觉负责人签字）。
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ALL_SHELL_COPY, PRACTICE, PRACTICE_CHAT, PRACTICE_CHAT_ERROR, PRACTICE_ERROR, PRACTICE_PENDING_REVIEW_WAIT, PRACTICE_SELF_REPORT, PRACTICE_SOURCE, PRACTICE_VERDICT, PROCESS_STATUS, REFERRAL_NOTICE } from '../src/shell/copy.ts';
import { expectNoDomLeak } from './dom-leak.ts';
import { checkHeaders, checkHtml } from './headers-check.ts';
import { targets } from './crawl-pages.ts';
import { cookieSession, fakeLearningRequests, loginGuardian, loginStudent, PRACTICE_BASE, PRACTICE_BFF } from './session.ts';

const P1 = '59000000-0000-4000-8000-0000000000c1';
const P2 = '59000000-0000-4000-8000-0000000000c2';
const P3 = '59000000-0000-4000-8000-0000000000c3';
const E = (n: string) => `59000000-0000-4000-8000-000000000${n}`;
const list = (s: string, subject = 'math') => `/s/${s}/learn/${subject}/practice`;
const item = (s: string, entry: string) => `${list(s)}/${entry}`;
const INTERNAL = ['aya:item-SYN', 'source_item_ref', 'item_ref', 'retest_due', 'same_family_only', 'empty_reason', 'no_admitted_candidate',
                  'all_excluded', 'usage_id', 'idempotency_key', 'evidence_id', 'p_mastery', 'error_attribution'];

const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};

/** 再练区域的每个文本节点：文案、data-value（数字、日期、节点编号）、data-item-text（题面）或学生自己在简答框里写的字（textarea），别的一律算违规；没有内部字段与评价词 */
async function onlyCopy(page: Page): Promise<void> {
  const offenders = await page.evaluate((copy) => {
    const known = new Set(copy);
    const out: string[] = [];
    const root = document.querySelector('[data-practice-root]');
    if (!root) return ['（没有再练区域）'];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').trim();
      const el = n.parentElement;
      if (t === '' || !el || el.closest('[data-value], [data-item-text], textarea, script, style')) continue;
      if (!known.has(t)) out.push(t);
    }
    return out;
  }, ALL_SHELL_COPY);
  expect(offenders).toEqual([]);
  const html = await page.content();
  for (const leak of INTERNAL) expect(html, leak).not.toContain(leak);
  expect(html).not.toMatch(/粗心|马虎|薄弱|不认真|掌握度/);
  expect(html, '票据不进 DOM').not.toMatch(/\b(sbp1|pt1)\.[A-Za-z0-9_-]{16,}/);
  await expectNoDomLeak(page, { forbidden: INTERNAL });  // 整页的文本节点与 data-* 属性：没有内部编码，data-* 只放行登记过的取值
}

function watchOrigin(page: Page): string[] {
  const off: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(PRACTICE_BASE) && !r.url().startsWith('data:')) off.push(r.url()); });
  return off;
}

const row = (page: Page, entry: string) => page.locator(`tr[data-entry-id="${entry}"]`);
const itemSection = (page: Page) => page.getByTestId('practice-item');

test('学生本人：科目页有入口 → 列表只陈述再练状态 → 取题 → 做对 → 条目闭环（列表随之更新）', async ({ page }) => {
  const off = watchOrigin(page);
  const stubBefore = fakeLearningRequests();
  await loginStudent(page, P1);
  await page.goto(`/s/${P1}/learn/math`);
  await expect(page.getByTestId('practice-entry')).toHaveText(PRACTICE.entry);
  await page.getByTestId('practice-entry').click();
  await expect(page).toHaveURL(new RegExp(`${list(P1)}$`));
  const rows = page.locator('[data-testid="practice-entries"] tbody tr');
  await expect(rows).toHaveCount(11);
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-entry-status'))))
    .toEqual(['due', 'waiting', 'closed', 'exhausted', 'unavailable', 'due', 'due', 'due', 'due', 'due', 'due']);
  await expect(page.getByTestId('practice-start')).toHaveCount(7);  // 只有 due 的条目有“再练一道同类题”
  await expect(row(page, E('102')).locator('[data-value="next-round-at"]')).toHaveText('2026-12-01 10:00');
  // 条目来源只以文案占位出现（不放进 DOM 属性）：按 entry_id 定位这一行，看第一格
  await expect(row(page, E('106')).locator('td').first()).toHaveText(PRACTICE_SOURCE['hint_followup']!);
  await expect(row(page, E('101')).locator('td').first()).toHaveText(PRACTICE_SOURCE['wrong']!);
  await expect(page.locator('[data-entry-source]')).toHaveCount(0);
  // 桩的请求记录确实在写（practice-off.spec.ts 据此核对开关关时 0 个请求）：列表至少调了一次 queue
  expect(fakeLearningRequests()).toBeGreaterThan(stubBefore);
  await onlyCopy(page);
  await axe(page);

  await row(page, E('101')).getByTestId('practice-start').click();
  await expect(page).toHaveURL(new RegExp(`${item(P1, E('101'))}$`));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(page.getByTestId('practice-stem')).toContainText('【合成题面】');
  await onlyCopy(page);
  await axe(page);
  await page.getByRole('radio', { name: /乙/ }).check();
  await page.getByTestId('practice-submit').click();
  const result = page.getByTestId('practice-result');
  await expect(result).toHaveAttribute('data-verdict', 'correct');
  await expect(result).toHaveAttribute('data-entry-status', 'closed');
  await expect(page.getByTestId('practice-verdict')).toHaveText(PRACTICE_VERDICT['correct']!);
  // 判分后题目与自己选的都还在（只读），并能接着练下一条（specs/practice-keep-item）
  const answered = page.getByTestId('practice-answered');
  await expect(page.getByTestId('practice-answered-stem')).toContainText('【合成题面】');
  await expect(answered.locator('li')).toHaveCount(4);
  await expect(page.getByTestId('practice-answered-chosen')).toHaveCount(1);
  await expect(answered.locator('li').nth(1)).toContainText(PRACTICE.chosen);
  await expect(answered.locator('input, textarea, button')).toHaveCount(0);
  await expect(page.getByTestId('practice-following')).toHaveText(PRACTICE.following);
  await expect(page.getByTestId('practice-following')).toHaveAttribute('href', item(P1, E('106')));  // 102–105 都不能练
  await expect(page.getByTestId('practice-all-done')).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), '手机宽度没有横向滚动').toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId('practice-following').click();
  await expect(page).toHaveURL(new RegExp(`${item(P1, E('106'))}$`));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');

  await page.getByTestId('practice-back-to-list').click();
  await expect(row(page, E('101'))).toHaveAttribute('data-entry-status', 'closed');
  await expect(row(page, E('101')).getByTestId('practice-start')).toHaveCount(0);
  // 闭环之后再取这一条：BFF 409 PRACTICE_NOT_DUE → “这一条现在不能再练”
  await page.goto(item(P1, E('101')));
  await expect(itemSection(page)).toHaveAttribute('data-error', 'not_due');
  await expect(page.getByTestId('practice-stopped')).toHaveText(PRACTICE_ERROR['not_due']!);
  expect(off).toEqual([]);
});


/** 手机宽度（specs/practice-retest-list-polish）：没有横向滚动；每行一张卡片（tr 是块级），每格前的列名就是表头那一条文案 */
async function cardLayout(page: Page, table: string, labels: readonly string[]): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, '没有横向滚动').toBeLessThanOrEqual(0);
  const got = await page.locator(`[data-testid="${table}"] tbody tr`).first().evaluate((tr) => ({
    display: getComputedStyle(tr).display,
    labels: Array.from(tr.querySelectorAll('td')).map((td) => getComputedStyle(td, '::before').content.replace(/^"|"$/g, '')),
    header: getComputedStyle(tr.closest('table')!.querySelector('thead')!).position,
  }));
  expect(got.display).toBe('block');
  expect(got.labels).toEqual([...labels]);
  expect(got.header, '表头视觉隐藏（留给读屏软件）').toBe('absolute');
}

test('知识点名与手机卡片排列：已发布地图里的节点显示名称（编号不进页面），其余显示编号；390 宽按卡片排列、无横向滚动、无障碍不退化', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(list(P1));
  // 102、103 的节点在合成数学地图 0.9.0（已发布）里：显示名称；101 不在任何地图里：显示编号
  await expect(row(page, E('102')).locator('[data-value="node-name"]')).toHaveText('（合成）知识点 002');
  await expect(row(page, E('103')).locator('[data-value="node-name"]')).toHaveText('（合成）知识点 003');
  await expect(row(page, E('102')).locator('[data-value="node"]')).toHaveCount(0);
  expect(await page.content(), '有名称的条目，编号不进页面').not.toContain('MATH.SV1A.T1.N002');
  await expect(row(page, E('101')).locator('[data-value="node"]')).toHaveText('MATH.SYN.P1.N1');
  await expect(row(page, E('101')).locator('[data-value="node-name"]')).toHaveCount(0);
  const desktop = await row(page, E('101')).evaluate((tr) => getComputedStyle(tr).display);
  expect(desktop, '桌面仍是表格排列').toBe('table-row');
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(list(P1));
    await cardLayout(page, 'practice-entries', [PRACTICE.colSource, PRACTICE.colNode, PRACTICE.colLevel, PRACTICE.colStatus, PRACTICE.colRound]);
  }
  await onlyCopy(page);
  await axe(page);
});

test('交题前自报把握度（specs/practice-unsure）：可以不选；没把握做对 → 这一条留着、可以再练；再练一道不选 → 闭环；简答不问', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('10d')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  const ask = page.getByTestId('practice-self-report');
  await expect(ask.getByRole('radio')).toHaveCount(3);
  await expect(ask.getByRole('radio', { checked: true })).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);
  await page.getByRole('radio', { name: /乙/ }).check();
  await ask.getByRole('radio', { name: PRACTICE_SELF_REPORT.unsure }).check();
  await page.getByTestId('practice-submit').click();
  const result = page.getByTestId('practice-result');
  await expect(result).toHaveAttribute('data-verdict', 'correct');
  await expect(result).toHaveAttribute('data-entry-status', 'due');
  await expect(page.getByTestId('practice-kept-unsure')).toHaveText(PRACTICE.keptUnsure);
  await onlyCopy(page);
  await axe(page);
  await page.getByTestId('practice-another').click();
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(ask.getByRole('radio', { checked: true }), '换题后不带上一题的选择').toHaveCount(0);
  await page.getByRole('radio', { name: /乙/ }).check();
  await page.getByTestId('practice-submit').click();
  await expect(result).toHaveAttribute('data-entry-status', 'closed');
  await expect(page.getByTestId('practice-kept-unsure')).toHaveCount(0);
});

test('再练做错：结果未知时作答控件禁用，用同一张票据原样再提交首次作答 → 判错，条目等下一轮（显示开放时间）', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('10b')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  const input = page.getByLabel(/答案/);
  await input.fill('41');
  await page.getByRole('radio', { name: PRACTICE_SELF_REPORT.guessed }).check();  // 和作答一起进首次提交的快照
  await page.getByTestId('practice-submit').click();
  // 桩前 4 次 503：BFF 自己重试后回 UPSTREAM_UNAVAILABLE（已计一次）；页面留着票据，按钮变成“再提交一次”
  await expect(itemSection(page)).toHaveAttribute('data-error', 'retry', { timeout: 20_000 });
  await expect(page.getByTestId('practice-status')).toHaveText(PRACTICE_ERROR['retry']!);
  await expect(page.getByTestId('practice-submit')).toHaveText(PRACTICE.retry);
  // 作答控件禁用、保留原答案：改不了作答（同一张票据换了作答会被判“已用”）
  await expect(input).toBeDisabled();
  await expect(input).toHaveValue('41');
  await expect(page.getByRole('radio', { name: PRACTICE_SELF_REPORT.guessed })).toBeDisabled();
  await expect(page.getByRole('radio', { name: PRACTICE_SELF_REPORT.guessed })).toBeChecked();
  await expect(page.getByTestId('practice-submit')).toBeEnabled();
  await axe(page);
  // 再提交原样发首次作答（桩对同一个键换了作答回 409 IDEMPOTENCY_CONFLICT，那样就到不了下面的判错）
  await page.getByTestId('practice-submit').click();
  const result = page.getByTestId('practice-result');
  await expect(result).toHaveAttribute('data-verdict', 'incorrect');
  await expect(result).toHaveAttribute('data-entry-status', 'waiting');
  await expect(page.getByTestId('practice-verdict')).toHaveText(PRACTICE_VERDICT['incorrect']!);
  await expect(page.getByTestId('practice-after').locator('[data-value="next-round-at"]')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await expect(page.getByTestId('practice-answered-mine')).toHaveText('41');  // 判了分的那份首次作答
  await onlyCopy(page);
  await page.getByTestId('practice-back-to-list').click();
  await expect(row(page, E('10b'))).toHaveAttribute('data-entry-status', 'waiting');
  await expect(row(page, E('10b')).locator('[data-value="round"]')).toHaveText('2');
});

test('待复核：只显示“等待复核”，不显示判分结论；条目仍可再练', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('106')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await page.getByLabel(/答案/).fill('合成作答');
  await page.getByTestId('practice-submit').click();
  const result = page.getByTestId('practice-result');
  await expect(result).toHaveAttribute('data-pending-review', 'true');
  await expect(result).toHaveAttribute('data-verdict', '');
  await expect(page.getByTestId('practice-verdict')).toHaveText(PRACTICE.pendingReview);
  await expect(result).not.toContainText(PRACTICE_VERDICT['correct']!);
  await expect(page.getByTestId('practice-another')).toBeVisible();
  await onlyCopy(page);
  await axe(page);
});

test('再练提示（specs/t5-tutoring）：能要提示的题才有按钮；点一次给下一级，公式排成文字；没有给的那一级先自己试；没有更多时按钮消失；重新打开从头重看', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('108')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(page.getByTestId('practice-hint'), '这道题没有提示').toHaveCount(0);
  await page.goto(item(P1, E('106')));
  const ask = page.getByTestId('practice-hint');
  const got = page.getByTestId('practice-hint-list').locator('li');
  const note = page.getByTestId('practice-hint-note');
  await expect(ask).toHaveText(PRACTICE.hint);
  await expect(got).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);
  await ask.click();
  await expect(got).toHaveText(['【合成提示】先看 x²+1 里的 x。']);
  await expect(ask).toHaveText(PRACTICE.hintMore);
  await onlyCopy(page);
  await axe(page);
  await ask.click();
  await expect(note).toHaveText(PRACTICE.hintWithheld);
  await expect(got).toHaveCount(1);
  await ask.click();
  await expect(got).toHaveText(['【合成提示】先看 x²+1 里的 x。', '【合成提示】再把两边同时减 (1)/(2)。']);
  await expect(note).toHaveText('');
  await ask.click();
  await expect(note).toHaveText(PRACTICE.hintEnd);
  await expect(ask).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);
  await page.getByLabel(/答案/).fill('1');
  await page.getByTestId('practice-submit').click();
  await expect(page.getByTestId('practice-result')).toHaveAttribute('data-pending-review', 'true');
  await expect(page.getByTestId('practice-hints'), '作答之后不再有提示').toHaveCount(0);
  await page.goto(item(P1, E('106')));
  await page.getByTestId('practice-hint').click();
  await expect(got).toHaveCount(1);
});

test('讲题对话（specs/t5-tutoring 第三节）：看完提示才有；一直写着是 AI；一问一答、历史一轮轮带回；没收到时锁住原样再发；做错之后接着聊', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('106')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(page.getByTestId('practice-chat'), '这道题不能聊').toHaveCount(0);
  await page.goto(item(P1, E('10c')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(page.getByTestId('practice-chat'), '提示还没看完').toHaveCount(0);
  await page.getByTestId('practice-hint').click();
  await expect(page.getByTestId('practice-hint-list').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('practice-chat'), '还能再要一级').toHaveCount(0);
  await page.getByTestId('practice-hint').click();
  const chat = page.getByTestId('practice-chat');
  await expect(chat.getByTestId('practice-chat-ai')).toHaveText(PRACTICE_CHAT.disclosure);
  await expect(chat).toContainText(PRACTICE_CHAT.counts);
  const input = page.getByTestId('practice-chat-input');
  const send = page.getByTestId('practice-chat-send');
  const said = page.getByTestId('practice-chat-list').locator('li');
  await expect(send, '空的不能发').toBeDisabled();
  await onlyCopy(page);
  await axe(page);
  await input.fill('（合成）我不知道第一步做什么');
  await send.click();
  await expect(said).toHaveCount(1);
  await expect(said.first()).toContainText('（合成）我不知道第一步做什么');
  await expect(said.first()).toContainText('【合成回话】第 1 轮，先看 x² 这一项。');
  await expect(input).toHaveValue('');
  await expect(chat.locator('[data-value="chat-remaining"]')).toHaveText('9');
  await expect(chat.getByTestId('practice-chat-ai'), '说过话之后仍写着是 AI').toBeVisible();
  // 引老师的一句话（specs/tutor-quote）：只进输入框，不自动发；可以取消；发出去的是学生自己的话，断线时一起锁住
  const pick = page.getByTestId('practice-chat-pick');
  const quoted = page.getByTestId('practice-chat-quote');
  await expect(pick).toHaveText([PRACTICE_CHAT.pick]);
  await pick.click();
  await expect(quoted).toContainText(`${PRACTICE_CHAT.quoted}【合成回话】第 1 轮，先看 x² 这一项。`);
  await expect(input).toBeFocused();
  await expect(said, '没有自动发').toHaveCount(1);
  await expect(send, '只引一句、不写别的也能发').toBeEnabled();
  await onlyCopy(page);
  await axe(page);
  await page.getByTestId('practice-chat-unpick').click();
  await expect(quoted).toHaveCount(0);
  await expect(send).toBeDisabled();
  await pick.click();
  // 桩前 4 次 503：锁住这句话，原样再发一次就收到
  await input.fill('（合成）SYN-DROP');
  await send.click();
  await expect(page.getByTestId('practice-chat-note')).toHaveText(PRACTICE_CHAT_ERROR.retry, { timeout: 20_000 });
  await expect(input).toBeDisabled();
  await expect(input).toHaveValue('（合成）SYN-DROP');
  await expect(send).toHaveText(PRACTICE_CHAT.resend);
  await expect(quoted).toHaveCount(1);
  await expect(pick).toBeDisabled();
  await onlyCopy(page);
  await axe(page);
  await send.click();
  await expect(said).toHaveCount(2);
  await expect(said.nth(1)).toContainText(`${PRACTICE_CHAT.quoted}【合成回话】第 1 轮`);
  await expect(quoted, '发出去之后清掉').toHaveCount(0);
  await expect(pick, '只有最近一段能引').toHaveCount(1);
  await expect(said.nth(1)).toContainText('【合成回话】第 2 轮');
  await expect(input).toBeEnabled();
  await input.fill('（合成）SYN-BLOCK');
  await send.click();
  await expect(said.nth(2)).toContainText('【合成固定话】换个问法。');
  await onlyCopy(page);
  await axe(page);
  // 做错之后：同一段对话接着聊，不再写“不算独立做对”
  await page.getByRole('radio', { name: /A/ }).check();
  await page.getByTestId('practice-submit').click();
  await expect(page.getByTestId('practice-result')).toHaveAttribute('data-verdict', 'incorrect');
  await expect(said, '作答前聊的还在').toHaveCount(3);
  await expect(page.getByTestId('practice-answered-stem'), '接着聊的时候看得到题目').toBeVisible();
  await expect(chat).not.toContainText(PRACTICE_CHAT.counts);
  await input.fill('（合成）那该怎么想');
  await send.click();
  await expect(said).toHaveCount(4);
  await expect(chat.locator('[data-value="chat-remaining"]')).toHaveText('6');
  // 转介：话术下面说明会留记录；别的回话没有这行
  await expect(page.getByTestId('practice-chat-referral-notice')).toHaveCount(0);
  await input.fill('（合成）SYN-FEEL');
  await send.click();
  await expect(said.nth(4)).toContainText('【合成转介】去找你信任的大人。');
  await expect(said.nth(4).getByTestId('practice-chat-referral-notice')).toHaveText(REFERRAL_NOTICE.after);
  await expect(page.getByTestId('practice-chat-referral-notice')).toHaveCount(1);
  await onlyCopy(page);
  await axe(page);
});

test('作答被闸门拒：提交按钮按 retry-after 冷却，冷却完由学生再点，用同一张票据提交成功（specs/retry-after-cooldown）', async ({ page }) => {
  // 第五个 BFF 的闸门测试配置：每科每生同时 1 个、retry-after 1 秒（scripts/e2e.sh）。桩对填空作答 SLOW-SYN 晚 5 秒才答：
  // 第一页占着本学生在数学的唯一名额，第二页的作答被 BFF 拒（503 SUBJECT_BUSY，不到桩）
  await loginStudent(page, P1);
  const other = await page.context().newPage();
  await page.goto(item(P1, E('106')));
  await other.goto(item(P1, E('106')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(itemSection(other)).toHaveAttribute('data-phase', 'item');
  await page.getByLabel(/答案/).fill('SLOW-SYN');
  await other.getByLabel(/答案/).fill('合成作答');
  const answers = () => fakeLearningRequests('/internal/v1/practice/answer');  // 只数作答：第一页判分后还会读一次列表
  const before = answers();
  await page.getByTestId('practice-submit').click();
  // 等待时的动作级过程状态（specs/process-status）：状态行换成“正在提交”，不出现服务端内部阶段
  const waiting = page.getByTestId('practice-status').getByTestId('process-status');
  await expect(waiting).toHaveAttribute('data-stage', 'submitting');
  await expect(waiting).toContainText(PROCESS_STATUS.submitting);
  await expect.poll(() => answers(), { message: '第一页的作答已到桩（占着名额）' }).toBeGreaterThan(before);
  const atStub = answers();
  const btn = other.getByTestId('practice-submit');
  await btn.click();
  await expect(itemSection(other)).toHaveAttribute('data-error', 'rate_limited');
  const t0 = Date.now();
  await expect(btn).toHaveAttribute('data-cooldown', 'on');
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveText(PRACTICE.retry);
  await expect(other.getByTestId('practice-status')).toHaveText(PRACTICE_ERROR['rate_limited']!);
  await expect(other.getByLabel(/答案/)).toBeDisabled();  // 留着票据，原样重发首次作答
  await btn.click({ force: true });                        // 冷却中点了也不发请求
  await onlyCopy(other);
  await axe(other);
  await expect(btn).toHaveAttribute('data-cooldown', 'off', { timeout: 5_000 });
  expect(Date.now() - t0, '按 retry-after（1 秒）冷却').toBeGreaterThanOrEqual(700);
  await expect(btn).toBeEnabled();
  // 第一页还在等（桩 5 秒才答）：超过 3 秒显示已等待的秒数（读屏不播报，aria-hidden），文本节点仍全是文案或 data-value
  await expect(page.getByTestId('process-waited')).toBeVisible({ timeout: 5_000 });
  await expect(page.getByTestId('process-waited')).toHaveAttribute('aria-hidden', 'true');
  expect(Number(await page.locator('[data-value="waited-sec"]').innerText())).toBeGreaterThanOrEqual(3);
  await onlyCopy(page);
  await expect(page.getByTestId('practice-result')).toHaveAttribute('data-pending-review', 'true', { timeout: 10_000 });
  await expect(page.getByTestId('process-status')).toHaveCount(0);  // 有结果后状态行恢复
  expect(answers(), '被拒与冷却中的点击都没到桩').toBe(atStub);
  await btn.click();                                       // 冷却结束不自动重发：学生自己点
  await expect(other.getByTestId('practice-result')).toHaveAttribute('data-pending-review', 'true');
  await other.close();
});

test('409、410、503 与无候选：各自的提示；过期票据要换一道题', async ({ page }) => {
  await loginStudent(page, P1);
  // 409：出题之后条目变了（学习服务拒绝）
  await page.goto(item(P1, E('107')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await page.getByRole('checkbox', { name: /甲/ }).check();
  await page.getByRole('checkbox', { name: /丙/ }).check();
  await page.getByTestId('practice-submit').click();
  await expect(itemSection(page)).toHaveAttribute('data-error', 'not_due');
  await expect(page.getByTestId('practice-stopped')).toHaveText(PRACTICE_ERROR['not_due']!);
  await axe(page);
  // 410：票据快过期（BFF 本地判过期，不计次）→ 换一道题
  await page.goto(item(P1, E('108')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await page.getByRole('radio', { name: /甲/ }).check();
  await page.getByTestId('practice-submit').click();
  await expect(itemSection(page)).toHaveAttribute('data-error', 'expired');
  await expect(page.getByTestId('practice-status')).toHaveText(PRACTICE_ERROR['expired']!);
  await expect(page.getByTestId('practice-new-item')).toHaveText(PRACTICE.newItem);
  await axe(page);
  await page.getByTestId('practice-new-item').click();
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(itemSection(page)).toHaveAttribute('data-error', '');
  // 503：学习服务没配题面等确定失败
  await page.goto(item(P1, E('109')));
  await expect(itemSection(page)).toHaveAttribute('data-error', 'unavailable');
  await expect(page.getByTestId('practice-stopped')).toHaveText(PRACTICE_ERROR['unavailable']!);
  // 无候选：200 unavailable（空原因编码不上页面）
  await page.goto(item(P1, E('10a')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'empty');
  await expect(page.getByTestId('practice-empty')).toHaveText(PRACTICE.itemUnavailable);
  await onlyCopy(page);
  await axe(page);
});

test('宵禁：列表照常显示；取题 402 curfew（页面“现在是休息时间”）；BFF 取题 402，不调学习服务（作答的宵禁由 BFF 集成测试覆盖）', async ({ page }) => {
  await loginStudent(page, P2);
  await page.goto(list(P2));
  await expect(page.getByTestId('practice-start')).toHaveCount(1);
  await page.getByTestId('practice-start').click();
  await expect(itemSection(page)).toHaveAttribute('data-error', 'curfew');
  await expect(page.getByTestId('practice-stopped')).toHaveText(PRACTICE_ERROR['curfew']!);
  await onlyCopy(page);
  await axe(page);
  const s = await cookieSession(page);
  const r = await fetch(`${PRACTICE_BFF}/bff/v0/students/${P2}/practice/math/entries/${E('201')}/next`, {
    method: 'POST', headers: { 'x-sb-session': s.token, 'x-csrf-token': s.csrf, origin: PRACTICE_BASE },
  });
  expect(r.status).toBe(402);
  expect(await r.json()).toMatchObject({ code: 'QUOTA_UNAVAILABLE', reason: 'curfew' });
});

test('没有权益：能取题，作答 402 no_entitlement（不调学习服务），页面提示需要家长开通', async ({ page }) => {
  await loginStudent(page, P3);
  await page.goto(item(P3, E('301')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await page.getByRole('radio', { name: /乙/ }).check();
  await page.getByTestId('practice-submit').click();
  await expect(itemSection(page)).toHaveAttribute('data-error', 'no_entitlement');
  await expect(page.getByTestId('practice-stopped')).toHaveText(PRACTICE_ERROR['no_entitlement']!);
  await axe(page);
});

test('授权：家长端没有入口，打开学生地址转到家长那一侧；BFF 对家长 403；学生本人看兄妹 404', async ({ page }) => {
  await loginGuardian(page, 'gP');
  for (const p of ['/family', `/family/${P1}`]) {
    await page.goto(p);
    await expect(page.locator('a[href*="/practice"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="practice-entry"]')).toHaveCount(0);
  }
  await page.goto(list(P1));
  expect(new URL(page.url()).pathname).toBe(`/family/${P1}`);
  await expect(page.locator('a[href*="/practice"]')).toHaveCount(0);
  let s = await cookieSession(page);
  const g = await fetch(`${PRACTICE_BFF}/bff/v0/students/${P1}/practice/math`, { headers: { 'x-sb-session': s.token } });
  expect(g.status).toBe(403);

  await loginStudent(page, P1);
  expect((await page.goto(list(P2)))?.status()).toBe(404);
  expect((await page.goto(item(P2, E('201'))))?.status()).toBe(404);
  s = await cookieSession(page);
  const r = await fetch(`${PRACTICE_BFF}/bff/v0/students/${P2}/practice/math`, { headers: { 'x-sb-session': s.token } });
  expect(r.status).toBe(404);
  // 语文不在再练范围：前端 404；道法有入口，列表是两条简答条目（specs/zhixing-practice-subjective，作答流程见下一条用例）
  expect((await page.goto(list(P1, 'chinese')))?.status()).toBe(404);
  await page.goto(`/s/${P1}/learn/politics`);
  await expect(page.getByTestId('practice-entry')).toBeVisible();
  await page.goto(list(P1, 'politics'));
  await expect(page.locator('[data-testid="practice-entries"] tbody tr')).toHaveCount(2);
  await axe(page);
});

test('道法简答（specs/zhixing-practice-subjective）：列表“等复核”不显示下一轮时间 → 多行输入（字数与上限）→ 只显示“等待复核”，条目变等复核', async ({ page }) => {
  const off = watchOrigin(page);
  await loginStudent(page, P1);
  await page.goto(list(P1, 'politics'));
  const waiting = row(page, E('1d2'));
  await expect(waiting).toHaveAttribute('data-entry-status', 'waiting');
  await expect(waiting).toHaveAttribute('data-pending-review', 'true');
  await expect(waiting.getByText(PRACTICE_PENDING_REVIEW_WAIT.status, { exact: true })).toBeVisible();
  await expect(waiting.locator('[data-value="next-round-at"]')).toHaveCount(0);
  await expect(waiting.getByTestId('practice-start')).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);

  await row(page, E('1d1')).getByTestId('practice-start').click();
  await expect(page).toHaveURL(new RegExp(`${list(P1, 'politics')}/${E('1d1')}$`));
  const sec = itemSection(page);
  await expect(sec).toHaveAttribute('data-phase', 'item');
  await expect(sec.locator('form')).toHaveAttribute('data-format', 'text');
  await expect(sec.getByTestId('practice-stem').locator('p')).toHaveCount(2);  // 材料与设问两段
  const box = sec.getByLabel(PRACTICE.textLabel);
  await expect(box).toHaveAttribute('maxlength', '300');
  const count = sec.locator('[data-value="text-count"]');
  await expect(sec.getByTestId('practice-self-report'), '简答不问把握度').toHaveCount(0);
  await expect(count).toHaveText('0 / 300');
  await sec.getByTestId('practice-submit').click();
  await expect(sec.getByTestId('practice-status')).toHaveText(PRACTICE.needAnswer);  // 空文本不提交
  await box.fill('（合成）作答');
  await expect(count).toHaveText('6 / 300');
  await onlyCopy(page);
  await axe(page);

  await sec.getByTestId('practice-submit').click();
  const result = sec.getByTestId('practice-result');
  await expect(result).toHaveAttribute('data-pending-review', 'true');
  await expect(result).toHaveAttribute('data-verdict', '');
  await expect(result).toHaveAttribute('data-entry-status', 'waiting');
  await expect(sec.getByTestId('practice-verdict')).toHaveText(PRACTICE.pendingReview);
  await expect(sec.getByTestId('practice-after')).toHaveText(PRACTICE_PENDING_REVIEW_WAIT.after);
  await expect(sec.getByTestId('practice-another')).toHaveCount(0);  // 等复核期间不出新题
  await expect(sec.getByTestId('practice-answered-stem').locator('p')).toHaveCount(2);
  await expect(sec.getByTestId('practice-answered-mine')).toHaveText('（合成）作答');
  await expect(sec.getByTestId('practice-all-done')).toHaveText(PRACTICE.allDone);  // 道法另一条也在等复核
  await expect(sec.getByTestId('practice-following')).toHaveCount(0);
  await onlyCopy(page);
  await axe(page);

  await page.goto(list(P1, 'politics'));
  await expect(row(page, E('1d1'))).toHaveAttribute('data-pending-review', 'true');
  await expect(page.getByTestId('practice-start')).toHaveCount(0);
  expect(off).toEqual([]);
});

test('安全头：再练两页的 CSP、no-store 等与壳内其他页面一致', async ({ page }) => {
  await loginStudent(page, P1);
  for (const t of targets('student', P1, false, false, true).filter((x) => x.path.includes('/practice'))) {
    const res = await page.goto(t.path);
    expect(res!.status(), t.path).toBe(t.status);
    checkHtml(await res!.text(), checkHeaders(res!.headers(), t.path), t.path);
  }
});

test('@visual 错题再练 列表（light）', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(list(P1));
  await expect(page.locator('[data-testid="practice-entries"] tbody tr')).toHaveCount(11);
  await expect(page).toHaveScreenshot('practice-list-light.png', { fullPage: true });
});

test('@visual 错题再练 作答页（light）', async ({ page }) => {
  await loginStudent(page, P1);
  await page.goto(item(P1, E('101')));
  await expect(itemSection(page)).toHaveAttribute('data-phase', 'item');
  await expect(page).toHaveScreenshot('practice-item-light.png', { fullPage: true });
});
