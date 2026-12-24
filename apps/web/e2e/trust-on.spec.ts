// 冲刺 5-H 信任界面：开关打开的一套（playwright.config.ts 的 trust-on 项目；前端 why / dispute / reconcile / weekly / data_rights，
// 第二个 BFF dispute / reconcile / weekly / data_rights / why；洞察服务是合成桩（GT 的六条判断的解释与异议受理，specs/why-page-e2e），
// 预测与对账卡 BFF 没有契约工具，读取仍 503）。
// 周报：GT 本周的学生版与家长版来自 db/seeds/dev/weekly-synthetic.sql（两条合成判断），第二个 BFF 的对外白名单只列这个合成模板。
// 全程真实会话（短信捕获桩读码），合成家庭 HG（db/seeds/dev/shell-synthetic.sql）：家长 gH，孩子 GT 试用、GR 留存、GP 试点。
// 每页都核对：
//   - axe（wcag2a / wcag2aa）无违规；浏览器只请求本前端；
//   - 信任界面区域里的每个文本节点，要么是 copy.ts 的文案，要么在 data-claim-id（判断句）或
//     data-value（数字、日期、编号）里——关于学生的句子都带 claim_id；
//   - 页面上不出现异议类型、偏差方向的编码原文；整页的文本节点与 data-* 属性过 dom-leak.ts 的内部编码核对
//     （判断状态码、原因码、错因编码、模板键、证据 ID、掌握数值等；data-* 只放行登记过的属性与取值）。
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ALL_SHELL_COPY, CONFIDENCE_BAND, DISPUTE, DISPUTE_WITHDRAW_RESULT, WHY } from '../src/shell/copy.ts';
import { targets } from './crawl-pages.ts';
import { crawlClaimBinding, ledger, weeklyTexts } from './claim-binding.ts';
import { domLeaks, expectNoDomLeak, FORBIDDEN_CODES } from './dom-leak.ts';
import { crawl } from './headers-check.ts';
import { loginGuardian, loginStudent, TRUST_BASE } from './session.ts';

const GT = '5d000000-0000-4000-8000-0000000000c1';
const GR = '5d000000-0000-4000-8000-0000000000c2';
const GP = '5d000000-0000-4000-8000-0000000000c3';
const CLAIM = '00000000-0000-4000-8000-00000000f001';
/** 以迁移执行者身份核对库里的结果（只读查询；一次性测试库）。唯一的写：本人数据权利用例临时给 GP 设出生年月、结束时恢复 */
const sql = (q: string): string => execFileSync('psql', ['-X', '-At', '-c', q], { encoding: 'utf8' }).trim();
/** 原来在这里单列的异议类型、偏差方向、下一步编码：现由 dom-leak.ts 的 FORBIDDEN_CODES 从文案映射的键推出，探针用例核对仍然覆盖 */
const CODES = ['one_off_slip', 'i_know', 'data_error', 'item_type_transfer', 'time_shortage', 'calculation_slip', 'diagnosis_optimistic',
               'verification_scheduled', 'observe_followups', 'open_fact_for_correction'];

const axe = async (page: Page) => {
  // 前端路由跳转后标题异步写入：先等标题非空再扫，否则偶发 document-title（2026-10-07 严格检查复现一次）
  await expect(page).toHaveTitle(/\S/);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};

/**
 * 导出下载时浏览器一侧中途断开（specs/export-browser-cut）：响应头 200 已到，读内容失败（只这一次；真断开时 blob() 就是抛 TypeError）。
 * 此时 BFF 已写完、凭据已作废：立即提示重新生成，不保存残缺文件，也没有未处理的页面错误；重新生成后提示消失，由调用方接着正常下载
 */
async function cutDownloadOnce(page: Page, path: string): Promise<void> {
  const exp = page.getByTestId('export-form');
  const generate = async () => {
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), exp.getByRole('button').click()]);
    await expect(exp).toHaveAttribute('aria-busy', 'false');
    await expect(exp.getByRole('status')).toHaveAttribute('data-code', 'ready');
  };
  const errors: string[] = [];
  const downloads: string[] = [];
  const onError = (e: Error) => errors.push(e.message);
  const onDownload = (d: { suggestedFilename(): string }) => downloads.push(d.suggestedFilename());
  page.on('pageerror', onError);
  page.on('download', onDownload);
  await generate();
  await expect(page.getByTestId('export-gone')).toHaveCount(0);
  await page.evaluate(() => {
    const real = Response.prototype.blob;
    Response.prototype.blob = function () {
      Response.prototype.blob = real;
      return Promise.reject(new TypeError('Failed to fetch'));
    };
  });
  const [r] = await Promise.all([page.waitForResponse((x) => x.url().endsWith(path)), page.getByTestId('download').click()]);
  expect(r.status()).toBe(200);
  await expect(page.getByTestId('export-gone')).toBeVisible();
  expect(errors).toEqual([]);
  expect(downloads).toEqual([]);
  page.off('pageerror', onError);
  page.off('download', onDownload);
  await generate();
  await expect(page.getByTestId('export-gone')).toHaveCount(0);
}

/** 信任界面区域的每个文本节点：文案、判断句（data-claim-id）或数值（data-value），别的一律算违规 */
async function onlyCopyOrClaims(page: Page): Promise<void> {
  const roots = await page.locator('[data-trust-root], [data-trust-nav]').count();
  expect(roots).toBeGreaterThan(0);
  const offenders = await page.evaluate((copy) => {
    const known = new Set(copy);
    const out: string[] = [];
    for (const root of Array.from(document.querySelectorAll('[data-trust-root], [data-trust-nav]'))) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = (n.textContent ?? '').trim();
        const el = n.parentElement;
        if (t === '' || !el || el.closest('[data-claim-id], [data-value], script, style')) continue;
        if (!known.has(t)) out.push(t);
      }
    }
    return out;
  }, ALL_SHELL_COPY);
  expect(offenders).toEqual([]);
  await expectNoDomLeak(page);  // 整页文本节点与 data-* 属性：没有内部编码（含上面 CODES）
}

function watchOrigin(page: Page): string[] {
  const off: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(TRUST_BASE) && !r.url().startsWith('data:')) off.push(r.url()); });
  return off;
}

/** 上海时区的 N 天后（考试日期须在今天起一年内） */
const dayAfter = (n: number): string => new Date(Date.now() + 8 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);

test('学生：入口行、异议状态页、“为什么”（不存在的判断：暂时无法获取，不显示异议按钮）', async ({ page }) => {
  const off = watchOrigin(page);
  await loginStudent(page, GT);
  const nav = page.locator('[data-trust-nav="student"]');
  await expect(nav.locator('[data-trust-link]')).toHaveCount(3);  // 考试、我提出的异议、成长手记
  await expect(nav.locator('[data-trust-link="data_rights"]')).toHaveCount(0);  // 数据权利只给家长
  await onlyCopyOrClaims(page);
  await axe(page);

  await nav.locator('[data-trust-link="dispute"]').click();
  await expect(page).toHaveURL(`/s/${GT}/disputes`);
  await expect(page.getByTestId('disputes-empty')).toBeVisible();
  await onlyCopyOrClaims(page);
  await axe(page);

  await page.goto(`/s/${GT}/why/${CLAIM}`);
  await expect(page.getByTestId('why-page')).toBeVisible();
  await expect(page.locator('[data-unavailable="why"]')).toBeVisible();
  await expect(page.getByTestId('dispute-panel')).toHaveCount(0);
  await expect(page.locator('[data-claim-id]')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await axe(page);
  expect((await page.goto(`/s/${GT}/why/not-a-uuid`))?.status()).toBe(404);
  // 学生侧信任页只给本人：打开别的孩子（同一户的 GP）一律 404
  for (const p of [`/s/${GP}/why/${CLAIM}`, `/s/${GP}/disputes`, `/s/${GP}/exams`]) expect((await page.goto(p))?.status(), p).toBe(404);
  // 下载路由只给已绑定家长：学生会话（带着自己的 CSRF）也是 404
  const csrf = (await page.context().cookies()).find((c) => c.name === 'sb_csrf')?.value ?? '';
  const dl = await page.request.post(`/family/${GT}/data/download`, { form: { csrf, job: CLAIM, download_ref: `dl_${'0'.repeat(64)}` } });
  expect(dl.status()).toBe(404);
  expect(dl.headers()['cache-control']).toBe('no-store');
  // 数据权利页只给家长：学生会话转到自己的“今日”
  await page.goto(`/family/${GT}/data`);
  await expect(page).toHaveURL(`/s/${GT}/today`);
  expect(off).toEqual([]);
});

test('学生：录入考试安排（按名称勾范围）与成绩；预测与对账卡读取通道未接时显示“暂时无法获取”；不合格的输入有提示', async ({ page }) => {
  const off = watchOrigin(page);
  // 考试范围只列在读且有已发布地图的学科（specs/sie-exam-scope）：GT 在合成种子里没在读任何学科，这里临时选数学，用完撤掉
  // （之后的截图用例看 GT 的页面）
  sql(`INSERT INTO platform.subject_enrollment (student_id, subject, status) VALUES ('${GT}', 'aya', 'active') ON CONFLICT DO NOTHING`);
  const extra: string[] = [];  // 库里直接写的考试安排（详情页范围的特殊情况），用完删掉
  try {
  await loginStudent(page, GT);
  await page.locator('[data-trust-link="reconcile"]').click();
  await expect(page).toHaveURL(`/s/${GT}/exams`);
  const form = page.getByTestId('exam-plan-form');
  await expect(form).toHaveAttribute('data-hydrated', 'true');
  await expect(page.locator('#exam-full')).toHaveValue('100');
  // 范围按 领域 → 主题 → 知识点 名称勾选，页面不出现编号（星图 v1 合成数学地图）
  const scope = page.getByTestId('exam-scope');
  await expect(scope.locator('details[data-scope-domain="MATH.SV1A"] > summary')).toHaveText('（合成）领域 A');
  expect(await scope.innerText()).not.toContain('MATH.');
  await onlyCopyOrClaims(page);
  await axe(page);
  // 一个都没勾：提示，不到 BFF
  await page.locator('#exam-date').fill(dayAfter(30));
  await form.getByRole('button').click();
  await expect(form.getByRole('status')).toHaveAttribute('data-code', 'SCOPE_EMPTY');
  // 勾“整个主题”加一个别的主题的知识点：保存后进这场考试的页面，库里存的是展开后的知识点
  await page.locator('#exam-type').selectOption('midterm');
  await page.locator('#exam-date').fill(dayAfter(30));
  await page.locator('#exam-full').fill('100');
  await scope.locator('details[data-scope-domain="MATH.SV1A"] > summary').click();
  await scope.locator('details[data-scope-topic="MATH.SV1A.T1"] > summary').click();
  await page.locator('[id="scope-t-MATH.SV1A.T1"]').check();
  await scope.locator('details[data-scope-domain="MATH.SV1B"] > summary').click();
  await scope.locator('details[data-scope-topic="MATH.SV1B.T1"] > summary').click();
  await page.locator('[id="scope-n-MATH.SV1B.T1.N041"]').check();
  await form.getByRole('button').click();
  await expect(page).toHaveURL(new RegExp(`/s/${GT}/exams/[0-9a-f-]{36}$`));
  const planId = page.url().split('/').pop()!;
  expect(sql(`SELECT array_to_string(scope_node_ids, ' ') FROM insight.exam_record WHERE id = '${planId}'`))
    .toBe([...Array.from({ length: 10 }, (_, i) => `MATH.SV1A.T1.N${String(i + 1).padStart(3, '0')}`), 'MATH.SV1B.T1.N041'].join(' '));
  // 详情页按名称列出范围（迁移 0078）：按存的顺序，不出现编号
  const view = page.getByTestId('exam-scope-view');
  await expect(view.locator('[data-value="node"]'))
    .toHaveText([...Array.from({ length: 10 }, (_, i) => `（合成）知识点 ${String(i + 1).padStart(3, '0')}`), '（合成）知识点 041']);
  expect(await view.innerText()).not.toContain('MATH.');
  await expect(page.locator('[data-unavailable="prediction"]')).toBeVisible();
  await expect(page.locator('[data-unavailable="reconciliation"]')).toBeVisible();
  await expect(page.getByTestId('reconcile-card')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await axe(page);
  const score = page.getByTestId('exam-score-form');
  await expect(score).toHaveAttribute('data-hydrated', 'true');
  await page.locator('#exam-raw').fill('101');  // 超过满分：库函数拒绝
  await score.getByRole('button').click();
  await expect(score.getByRole('status')).toHaveAttribute('data-code', 'INVALID');
  await page.locator('#exam-raw').fill('88');
  await score.getByRole('button').click();
  await expect(score.getByRole('status')).toHaveAttribute('data-code', 'saved');
  // 详情页范围的两种特殊情况（迁移 0078，库里直接写安排）：地图改版后不在地图里的知识点显示“已调整”、不显示编号；
  // 家长录的安排学生看不到范围（整栏不显示，也不说是谁录的；与建档视图同一口径）
  const add = (role: 'self' | 'guardian', who: string, days: number, nodes: string) => sql(
    `WITH x AS (INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids,
                                                 entered_by_role, entered_by_account_id, source_type)
                VALUES ('${GT}', 'aya', 'final', '${dayAfter(days)}', 100, NULL, '${nodes}', '${role}', ${who}, '${role}') RETURNING id)
     SELECT id FROM x`);
  const oldPlan = add('self', `(SELECT account_id FROM platform.student_profile WHERE id = '${GT}')`, 50, '{MATH.SV1A.T1.GONE,MATH.SV1A.T1.N001}');
  extra.push(oldPlan);
  const theirPlan = add('guardian', `(SELECT guardian_account_id FROM platform.guardian_student_link WHERE student_id = '${GT}' AND status = 'active'
                                       ORDER BY guardian_account_id LIMIT 1)`, 51, '{MATH.SV1A.T1.N002}');
  extra.push(theirPlan);
  await page.goto(`/s/${GT}/exams/${oldPlan}`);
  const adjusted = page.getByTestId('exam-scope-view');
  await expect(adjusted.locator('li')).toHaveCount(2);
  await expect(adjusted.locator('[data-adjusted="true"]')).toContainText('（这个知识点已调整）');
  await expect(adjusted.locator('[data-value="node"]')).toHaveText(['（合成）知识点 001']);
  expect(await page.content()).not.toContain('MATH.SV1A.T1.GONE');
  await onlyCopyOrClaims(page);
  await axe(page);
  await page.goto(`/s/${GT}/exams/${theirPlan}`);
  await expect(page.getByTestId('exam-page')).toBeVisible();
  await expect(page.getByTestId('exam-scope-view')).toHaveCount(0);
  // 没在读、或没有已发布地图的学科：提示，不给提交表单
  await page.goto(`/s/${GT}/exams?subject=zhixing`);
  await expect(page.getByTestId('exam-no-map')).toBeVisible();
  await expect(page.getByTestId('exam-plan-form')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await axe(page);
  expect(off).toEqual([]);
  } finally {
    sql(`DELETE FROM platform.subject_enrollment WHERE student_id = '${GT}' AND subject = 'aya'`);
    // 考试记录只追加、受守卫保护：暂停本会话的触发器删掉直接写的两条（只影响这条 psql 命令的会话）
    if (extra.length > 0) {
      sql(`SET session_replication_role = replica; DELETE FROM insight.exam_record WHERE id IN (${extra.map((x) => `'${x}'`).join(', ')})`);
    }
  }
});

test('家长：孩子页入口行；“为什么”、异议状态页、考试页；另一户家长 404', async ({ page }) => {
  const off = watchOrigin(page);
  await loginGuardian(page, 'gH');
  await page.goto(`/family/${GP}`);
  const nav = page.locator('[data-trust-nav="guardian"]');
  await expect(nav.locator('[data-trust-link]')).toHaveCount(4);  // 考试、我提出的异议、本周周报、数据权利
  await onlyCopyOrClaims(page);
  await axe(page);
  await nav.locator('[data-trust-link="dispute"]').click();
  await expect(page.getByTestId('disputes-empty')).toBeVisible();
  await axe(page);
  await page.goto(`/family/${GP}/why/${CLAIM}`);
  await expect(page.locator('[data-unavailable="why"]')).toBeVisible();
  await expect(page.getByTestId('dispute-panel')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await page.goto(`/family/${GP}/exams`);
  const form = page.getByTestId('exam-plan-form');
  await expect(form).toHaveAttribute('data-hydrated', 'true');
  await page.locator('#exam-date').fill(dayAfter(40));
  await expect(page.getByTestId('exam-scope')).toBeVisible();
  await axe(page);
  await page.getByTestId('exam-scope').locator('details[data-scope-domain="MATH.SV1A"] > summary').click();
  await page.getByTestId('exam-scope').locator('details[data-scope-topic="MATH.SV1A.T2"] > summary').click();
  await page.locator('[id="scope-n-MATH.SV1A.T2.N011"]').check();
  await form.getByRole('button').click();
  await expect(page).toHaveURL(new RegExp(`/family/${GP}/exams/[0-9a-f-]{36}$`));
  await expect(page.getByTestId('exam-scope-view').locator('[data-value="node"]')).toHaveText(['（合成）知识点 011']);
  await expect(page.locator('[data-unavailable="prediction"]')).toBeVisible();
  await onlyCopyOrClaims(page);
  await axe(page);
  // 删除这场安排（迁移 0072，本人录的）：回到录入页，库里没有这条
  const planId = page.url().split('/').pop()!;
  const del = page.getByTestId('exam-delete-form');
  await expect(del).toHaveAttribute('data-hydrated', 'true');
  await del.getByRole('button').click();
  await expect(page).toHaveURL(`/family/${GP}/exams`);
  expect(sql(`SELECT count(*) FROM insight.exam_record WHERE id = '${planId}'`)).toBe('0');
  // 已删过的再删：NOT_FOUND 的提示，不报错
  await page.goto(`/family/${GP}/exams/${planId}`);
  const again = page.getByTestId('exam-delete-form');
  await expect(again).toHaveAttribute('data-hydrated', 'true');
  await again.getByRole('button').click();
  await expect(again.getByRole('status')).toHaveAttribute('data-code', 'NOT_FOUND');
  expect(off).toEqual([]);
  // 另一户（gS）打开 HG 的孩子：与不存在同一个 404
  await loginGuardian(page, 'gS');
  for (const p of [`/family/${GR}/data`, `/family/${GR}/disputes`, `/family/${GR}/exams`]) expect((await page.goto(p))?.status(), p).toBe(404);
});

test('家长数据权利：导出（一次性下载、no-store、附件）→ 删除申请 → 二次确认 → 冷静期倒计时 → 冷静期内不能导出 → 撤回 @data-rights', async ({ page }) => {
  const off = watchOrigin(page);
  await loginGuardian(page, 'gH');
  await page.goto(`/family/${GR}`);
  await page.locator('[data-trust-link="data_rights"]').click();
  await expect(page).toHaveURL(`/family/${GR}/data`);
  // 同一个库上可能另有浏览器项目先跑过（STARBUDDY_E2E_BROWSERS）：只要求开始时没有冷静期中的申请
  await expect(page.locator('li[data-state="cooling_off"]')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await axe(page);

  // 导出：生成 → 下载一次（附件、no-store、内容不含凭据）→ 同一凭据再下载：转回本页并提示重新生成
  const exp = page.getByTestId('export-form');
  await expect(exp).toHaveAttribute('data-hydrated', 'true');
  await cutDownloadOnce(page, `/family/${GR}/data/download`);  // 中途断开一次 → 提示 → 重新生成
  const [download, response] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForResponse((r) => r.url().endsWith(`/family/${GR}/data/download`)),
    page.getByTestId('download').click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');  // 附件下载也不让浏览器嗅探类型（H6 安全审查 L3）
  expect(response.headers()['content-disposition']).toMatch(/^attachment; filename="starbuddy-export-[0-9a-f-]{36}\.json"$/);
  const body = await (await download.createReadStream()).toArray();
  const pkg = JSON.parse(Buffer.concat(body).toString('utf8')) as Record<string, unknown>;
  expect(pkg['format']).toBe('starbuddy-export@1');
  expect(pkg['student_id']).toBe(GR);
  expect(JSON.stringify(pkg)).not.toMatch(/dl_[0-9a-f]{64}/);
  expect(await page.content()).not.toMatch(/dl_[0-9a-f]{64}/);  // 凭据不在页面 HTML 里（只在客户端内存）
  const [again] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(`/family/${GR}/data/download`)),
    page.getByTestId('download').click(),
  ]);
  expect(again.status()).toBe(404);
  await expect(page.getByTestId('export-gone')).toBeVisible();
  await axe(page);

  // 删除：申请 → 二次确认（勾选“已了解”）→ 冷静期
  const req = page.getByTestId('erasure-request-form');
  await expect(req).toHaveAttribute('data-hydrated', 'true');
  await req.getByRole('button').click();
  await expect(req.getByRole('status')).toHaveAttribute('data-code', 'requested');
  const confirm = page.getByTestId('erasure-confirm-form');
  await expect(confirm).toBeVisible();
  await axe(page);
  await expect(confirm.getByRole('button')).toBeDisabled();  // 二次确认：不勾选“已了解”不能确认
  await expect(page.locator('input[name="confirm_token"], input[name="download_ref"]')).toHaveCount(0);  // 凭据只在客户端内存
  await confirm.getByRole('checkbox').check();
  await confirm.getByRole('button').click();
  await expect(page.locator('[data-code="confirmed"]')).toBeVisible();
  await page.reload();
  const item = page.locator('[data-testid="erasure-requests"] li[data-state="cooling_off"]');
  await expect(item).toHaveCount(1);
  await expect(item.locator('[data-value="days"]')).toHaveText(/^[67]$/);
  await onlyCopyOrClaims(page);
  await axe(page);

  // 冷静期中不能再导出（BFF 409）
  const exp2 = page.getByTestId('export-form');
  await expect(exp2).toHaveAttribute('data-hydrated', 'true');
  await exp2.getByRole('button').click();
  await expect(exp2.getByRole('status')).toHaveAttribute('data-code', 'STATE_CONFLICT');

  // 撤回
  const cancel = item.locator('form');
  await expect(cancel).toHaveAttribute('data-hydrated', 'true');
  await cancel.getByRole('button').click();
  // 撤回后本页重新取数：这一条变成“已撤回”，撤回按钮随之消失
  await expect(page.locator('[data-testid="erasure-requests"] li[data-state="cooling_off"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-testid="erasure-requests"] li[data-state="cancelled"]')).not.toHaveCount(0);
  await expect(page.getByTestId('erasure-receipt')).toHaveCount(0);  // 回执只在执行后
  await onlyCopyOrClaims(page);
  expect(off).toEqual([]);
});

test('没有 JS 时：导出与删除按钮不可用、不整页提交，页面 HTML 里没有一次性凭据；下载路由只认 POST @data-rights', async ({ page, browser }) => {
  await loginGuardian(page, 'gH');
  for (const m of ['GET', 'PUT', 'DELETE', 'PATCH'] as const) {
    const r = await page.request.fetch(`/family/${GR}/data/download`, { method: m });
    expect(r.status(), m).toBe(404);
    expect(r.headers()['cache-control'], m).toBe('no-store');
  }
  const ctx = await browser.newContext({ javaScriptEnabled: false, baseURL: TRUST_BASE });
  try {
    await ctx.addCookies(await page.context().cookies());
    const p = await ctx.newPage();
    const r = await p.goto(`/family/${GR}/data`);
    expect(r?.status()).toBe(200);
    await expect(p.getByTestId('export-form').getByRole('button')).toBeDisabled();
    await expect(p.getByTestId('erasure-request-form').getByRole('button')).toBeDisabled();
    await expect(p.locator('[data-testid="export-panel"] form, [data-testid="erasure-panel"] form')).toHaveCount(0);
    const html = await p.content();
    expect(html).not.toMatch(/dl_[0-9a-f]{64}/);
    expect(html).not.toMatch(/confirm_token/);
  } finally {
    await ctx.close();
  }
});

test('学生本人“我的数据”（B16 本人入口，开关 self_data_rights）：不满 14 周岁没有入口、页面 404；满 14 周岁后导出（一次性下载）→ 申请删除 → 二次确认 → 家长看到“孩子本人申请”、不能撤回 → 本人撤回 @data-rights', async ({ page, browser }) => {
  const off = watchOrigin(page);
  // 合成种子里的孩子都没有出生年月（按不满 14 周岁）：先核对没有入口、页面与下载路由 404
  await loginStudent(page, GP);
  await expect(page.locator('[data-trust-link="self_data_rights"]')).toHaveCount(0);
  expect((await page.goto(`/s/${GP}/data`))?.status()).toBe(404);
  // 本用例临时给 GP 一个满 14 周岁的出生年月（一次性测试库，结束时恢复为空）
  const before = sql(`SELECT coalesce(birth_year_month::text, '') FROM platform.student_profile WHERE id = '${GP}'`);
  sql(`UPDATE platform.student_profile SET birth_year_month = '2010-01-01' WHERE id = '${GP}'`);
  try {
    await page.goto(`/s/${GP}/today`);
    const link = page.locator('[data-trust-nav="student"] [data-trust-link="self_data_rights"]');
    await expect(link).toHaveCount(1);
    // 别的孩子（同一户的 GT，不满 14 周岁）打不开；本人的页能打开
    expect((await page.goto(`/s/${GT}/data`))?.status()).toBe(404);
    await page.goto(`/s/${GP}/today`);
    await link.click();
    await expect(page).toHaveURL(`/s/${GP}/data`);
    await expect(page.locator('li[data-state="cooling_off"], li[data-state="awaiting_confirm"]')).toHaveCount(0);
    await onlyCopyOrClaims(page);
    await axe(page);

    // 导出：生成 → 下载一次（附件、no-store、nosniff）→ 同一凭据再下载 404，提示重新生成
    const exp = page.getByTestId('export-form');
    await expect(exp).toHaveAttribute('data-hydrated', 'true');
    await cutDownloadOnce(page, `/s/${GP}/data/download`);  // 中途断开一次 → 提示 → 重新生成
    const [download, response] = await Promise.all([
      page.waitForEvent('download'),
      page.waitForResponse((r) => r.url().endsWith(`/s/${GP}/data/download`)),
      page.getByTestId('download').click(),
    ]);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['content-disposition']).toMatch(/^attachment; filename="starbuddy-export-[0-9a-f-]{36}\.json"$/);
    const pkg = JSON.parse(Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8')) as Record<string, unknown>;
    expect(pkg['format']).toBe('starbuddy-export@1');
    expect(pkg['student_id']).toBe(GP);
    expect(JSON.stringify(pkg)).not.toMatch(/dl_[0-9a-f]{64}/);
    expect(await page.content()).not.toMatch(/dl_[0-9a-f]{64}/);
    const [again] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/s/${GP}/data/download`)),
      page.getByTestId('download').click(),
    ]);
    expect(again.status()).toBe(404);
    await expect(page.getByTestId('export-gone')).toBeVisible();
    for (const m of ['GET', 'PUT', 'DELETE'] as const) {
      const r = await page.request.fetch(`/s/${GP}/data/download`, { method: m });
      expect(r.status(), m).toBe(404);
      expect(r.headers()['cache-control'], m).toBe('no-store');
    }

    // 删除：申请 → 二次确认（勾选“已了解”；学生模式是刚由家长打开的，满足“近期”）→ 冷静期
    const req = page.getByTestId('erasure-request-form');
    await expect(req).toHaveAttribute('data-hydrated', 'true');
    await req.getByRole('button').click();
    await expect(req.getByRole('status')).toHaveAttribute('data-code', 'requested');
    const confirm = page.getByTestId('erasure-confirm-form');
    await expect(confirm.getByRole('button')).toBeDisabled();
    await expect(page.locator('input[name="confirm_token"], input[name="download_ref"]')).toHaveCount(0);
    await confirm.getByRole('checkbox').check();
    await confirm.getByRole('button').click();
    await expect(page.locator('[data-code="confirmed"]')).toBeVisible();
    await expect(page.getByTestId('relogin')).toHaveCount(0);  // 学生一侧没有“重新登录”链接
    await page.reload();
    const item = page.locator('[data-testid="erasure-requests"] li[data-state="cooling_off"]');
    await expect(item).toHaveCount(1);
    await expect(item.locator('[data-value="days"]')).toHaveText(/^[67]$/);
    expect(await item.getAttribute('data-initiator')).toBeNull();  // 本人页不标发起人
    await onlyCopyOrClaims(page);
    await axe(page);

    // 家长一侧（另一个浏览器上下文）：看到“孩子本人申请”与状态，没有撤回按钮；再申请删除冲突
    const ctx = await browser.newContext({ baseURL: TRUST_BASE });
    try {
      const g = await ctx.newPage();
      const goff = watchOrigin(g);
      await loginGuardian(g, 'gH');
      await g.goto(`/family/${GP}/data`);
      const mine = g.locator('[data-testid="erasure-requests"] li[data-state="cooling_off"][data-initiator="student"]');
      await expect(mine).toHaveCount(1);
      await expect(mine.getByTestId('erasure-by-student')).toBeVisible();
      await expect(mine.locator('form')).toHaveCount(0);
      const greq = g.getByTestId('erasure-request-form');
      await expect(greq).toHaveAttribute('data-hydrated', 'true');
      await greq.getByRole('button').click();
      await expect(greq.getByRole('status')).toHaveAttribute('data-code', 'STATE_CONFLICT');
      await onlyCopyOrClaims(g);
      await axe(g);
      expect(goff).toEqual([]);
    } finally {
      await ctx.close();
    }

    // 冷静期中本人也不能再导出（BFF 409）；本人撤回
    const exp2 = page.getByTestId('export-form');
    await expect(exp2).toHaveAttribute('data-hydrated', 'true');
    await exp2.getByRole('button').click();
    await expect(exp2.getByRole('status')).toHaveAttribute('data-code', 'STATE_CONFLICT');
    const cancel = item.locator('form');
    await expect(cancel).toHaveAttribute('data-hydrated', 'true');
    await cancel.getByRole('button').click();
    await expect(page.locator('[data-testid="erasure-requests"] li[data-state="cooling_off"]')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('[data-testid="erasure-requests"] li[data-state="cancelled"]')).not.toHaveCount(0);
    await onlyCopyOrClaims(page);
    expect(off).toEqual([]);
  } finally {
    sql(`UPDATE platform.student_profile SET birth_year_month = ${before === '' ? 'NULL' : `'${before}'`} WHERE id = '${GP}'`);
  }
});

const WEEKLY_CLAIMS = ['5d000000-0000-4000-8000-0000000000f1', '5d000000-0000-4000-8000-0000000000f2'];

test('周报：学生“成长手记”与家长周报——每句带 data-claim-id、客观栏标来源；学生端不附置信度说明；另一户与别的孩子 404；没有周报的孩子显示“还没有”', async ({ page }) => {
  const off = watchOrigin(page);
  await loginStudent(page, GT);
  await page.locator('[data-trust-nav="student"] [data-trust-link="weekly"]').click();
  await expect(page).toHaveURL(`/s/${GT}/weekly`);
  const root = page.locator('[data-trust-root="weekly"]');
  await expect(root).toHaveAttribute('data-audience', 'student');
  await expect(root.locator('[data-weekly-section]')).toHaveCount(2);
  await expect(root.locator('[data-weekly-section="lit"] [data-claim-id]')).toHaveAttribute('data-claim-id', WEEKLY_CLAIMS[0]!);
  await expect(root.locator('[data-weekly-section="working_on"] [data-claim-id]')).toHaveAttribute('data-claim-id', WEEKLY_CLAIMS[1]!);
  const ids = await root.locator('[data-claim-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-claim-id')));
  expect(ids).toEqual(WEEKLY_CLAIMS);
  await expect(root.locator('[data-weekly-objective][data-source-type="objective"]')).toBeVisible();
  // 计划完成 / 跳过是学生自己标记的：单独一栏、来源 self（0057）；客观栏里不再有计划计数
  await expect(root.locator('[data-weekly-self-marked][data-source-type="self"] [data-value="count"]')).toHaveCount(2);
  await expect(root.locator('[data-weekly-objective] dl [data-value="count"]')).toHaveCount(0);
  await expect(root.locator('[data-trust-link="why"]')).toHaveCount(2);  // 每句旁一个“为什么”入口（开关 why）
  { const t = await root.innerText(); for (const s of Object.values(CONFIDENCE_BAND)) expect(t).not.toContain(s); }  // 学生端不附置信度说明
  await onlyCopyOrClaims(page);
  await axe(page);
  // 学生侧只给本人：同一户的别的孩子也是 404
  expect((await page.goto(`/s/${GP}/weekly`))?.status()).toBe(404);
  expect(off).toEqual([]);

  await loginGuardian(page, 'gH');
  await page.goto(`/family/${GT}`);
  await page.locator('[data-trust-nav="guardian"] [data-trust-link="weekly"]').click();
  await expect(page).toHaveURL(`/family/${GT}/weekly`);
  const g = page.locator('[data-trust-root="weekly"]');
  await expect(g).toHaveAttribute('data-audience', 'guardian');
  await expect(g.locator('[data-weekly-section]')).toHaveCount(2);
  expect(await g.locator('[data-weekly-section]').evaluateAll((els) => els.map((e) => e.getAttribute('data-weekly-section')))).toEqual(['progress', 'stuck']);
  expect(await g.locator('[data-claim-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-claim-id')))).toEqual(WEEKLY_CLAIMS);
  { const t = await g.innerText(); expect(t).toContain(CONFIDENCE_BAND.strong); expect(t).toContain(CONFIDENCE_BAND.moderate); }  // 家长端附置信度说明
  await onlyCopyOrClaims(page);
  await axe(page);
  // 没有周报的孩子：显示“还没有”，不出现任何判断句
  await page.goto(`/family/${GP}/weekly`);
  await expect(page.getByTestId('weekly-empty')).toBeVisible();
  await expect(page.locator('[data-claim-id]')).toHaveCount(0);
  await onlyCopyOrClaims(page);
  await axe(page);
  expect(off).toEqual([]);
  // 另一户（gS）打开 HG 的孩子：与不存在同一个 404
  await loginGuardian(page, 'gS');
  expect((await page.goto(`/family/${GT}/weekly`))?.status()).toBe(404);
});

test('DOM 编码核对的探针：往页面里注入合成的泄露（编码属性、模板键、掌握数值、证据 ID、节点编号），核对逐个被抓到；data-value 里的节点编号放行', async ({ page }) => {
  for (const c of CODES) expect(FORBIDDEN_CODES).toContain(c);
  await loginStudent(page, GT);
  await page.goto(`/s/${GT}/disputes`);
  await expect(page.getByTestId('disputes-empty')).toBeVisible();
  expect(await domLeaks(page)).toEqual([]);
  await page.evaluate(() => {
    const root = document.querySelector('[data-trust-root]')!;
    const probe = document.createElement('div');
    probe.innerHTML = [
      '<span data-dispute-kind="x">（合成）甲</span>',
      '<span data-dispute-status="refuted">（合成）乙</span>',
      '<span data-testid="dispute-one_off_slip">（合成）丙</span>',
      '<span data-code="verification_scheduled">（合成）丁</span>',
      '<span aria-label="calculation_slip">（合成）戊</span>',
      '<p>（合成）syn.weekly.node_mastery@1</p>',
      '<p>（合成）p_mastery 0.62</p>',
      '<p>（合成）5d000000-0000-4000-8000-00000000e999</p>',
      '<p>（合成）MATH.FUNC.QUAD</p>',
      '<p><span data-value="node">MATH.ALG.EQ</span></p>',
    ].join('');
    root.append(probe);
  });
  const offs = await domLeaks(page, { forbidden: ['algo:syn-probe'] });
  for (const needle of ['未登记的属性：data-dispute-kind', 'data-dispute-status="refuted"', '禁止编码 one_off_slip', 'data-testid="dispute-one_off_slip"',
                        '禁止编码 verification_scheduled', 'aria-label 含禁止编码 calculation_slip', '模板键', '@版本', '禁止编码 p_mastery', '掌握数值',
                        'UUID', '知识节点编号']) {
    expect(offs.some((o) => o.includes(needle)), needle).toBe(true);
  }
  expect(offs.filter((o) => o.includes('MATH.ALG.EQ'))).toEqual([]);  // data-value 里的编号是有意显示的值
});

test('安全头（第二轮 7.6，H6）：开关打开时信任界面的全部页面（学生与家长）都带本次 nonce 的 CSP、no-store、nosniff', async ({ page }) => {
  await loginStudent(page, GT);
  await crawl(page, targets('student', GT, true, true));
  await loginGuardian(page, 'gH');
  await crawl(page, targets('guardian', GT, true, true));
});


// ---------------------------------------------------------------- “为什么”页（specs/why-page-e2e，T21 遗留）
const F = (n: number) => `5d000000-0000-4000-8000-0000000000f${n}`;
const F_TEXT: Record<number, string> = {
  1: '【占位模板·未审核】MATH.FUNC.QUAD.GRAPH｜transfer', 2: '【占位模板·未审核】MATH.FUNC.QUAD.AXIS｜execute',
  3: '【占位模板·未审核】MATH.FUNC.QUAD.ROOTS｜transfer', 4: '【占位模板·未审核】MATH.FUNC.QUAD.VERTEX｜execute',
  5: '【占位模板·未审核】MATH.FUNC.QUAD.SHIFT｜transfer', 6: '【占位模板·未审核】MATH.FUNC.QUAD.DOMAIN｜execute',
};

/** 成立、假设：结论挂在判断上；待验证：只画虚线、不出结论文字；推翻、撤回与读取不可用：暂时无法获取、没有判断、没有异议按钮 */
async function expectWhy(page: Page, side: 's' | 'family', n: number, want: 'solid' | 'dashed' | 'none'): Promise<void> {
  await page.goto(`/${side}/${GT}/why/${F(n)}`);
  await expect(page.getByTestId('why-page')).toBeVisible();
  const html = await page.content();
  if (want === 'none') {
    await expect(page.locator('[data-unavailable="why"]')).toBeVisible();
    await expect(page.locator('[data-claim-id]')).toHaveCount(0);
    await expect(page.getByTestId('dispute-panel')).toHaveCount(0);
    expect(html.includes(F_TEXT[n]!), `f${n} 的句子不出现`).toBe(false);
    return;
  }
  await expect(page.locator('section.why')).toHaveAttribute('data-claim-id', F(n));
  if (want === 'solid') {
    await expect(page.locator(`p.claim-text [data-claim-id="${F(n)}"]`)).toHaveText(F_TEXT[n]!);
  } else {
    await expect(page.locator('p.claim-text')).toHaveCount(0);
    expect(html.includes(F_TEXT[n]!), `待验证 f${n} 的结论文字不出 BFF`).toBe(false);
  }
  await expect(page.getByTestId('why-evidence')).toBeVisible();
  await onlyCopyOrClaims(page);
  await axe(page);
}

test('“为什么”页（T21 遗留，specs/why-page-e2e）：学生看成立、假设、待验证；推翻、撤回、读取不可用一律暂时无法获取；异议提交走到下一步', async ({ page }) => {
  const off = watchOrigin(page);
  await loginStudent(page, GT);
  await expectWhy(page, 's', 1, 'solid');
  await expect(page.locator('[data-confidence]')).toHaveCount(0);  // 学生受众没有置信度分档
  await expect(page.locator('[data-testid^="dispute-"] button')).toHaveCount(3);  // 学生本人三条路
  await expectWhy(page, 's', 2, 'solid');
  await page.getByTestId('dispute-one-off-slip').getByRole('button').click();
  await expect(page.getByTestId('dispute-one-off-slip').locator('[role="status"]')).toHaveAttribute('data-code', 'next-2');
  await page.getByTestId('dispute-i-know').getByRole('button').click();
  await expect(page.getByTestId('dispute-i-know').locator('[role="status"]')).toHaveAttribute('data-code', 'next-1');
  await onlyCopyOrClaims(page);
  await expectWhy(page, 's', 5, 'dashed');
  for (const n of [3, 4, 6]) await expectWhy(page, 's', n, 'none');
  expect(off).toEqual([]);
});

test('“为什么”页（T21 遗留，specs/why-page-e2e）：家长另看置信度分档、只有两条异议路；推翻、撤回、读取不可用同样暂时无法获取', async ({ page }) => {
  const off = watchOrigin(page);
  await loginGuardian(page, 'gH');
  await expectWhy(page, 'family', 1, 'solid');
  await expect(page.locator('[data-confidence="strong"]')).toHaveCount(1);
  await expect(page.locator('[data-testid^="dispute-"] button')).toHaveCount(2);  // 家长没有“只是一次失误”
  await expect(page.getByTestId('dispute-one-off-slip')).toHaveCount(0);
  await page.getByTestId('dispute-data-error').getByRole('button').click();
  await expect(page.getByTestId('dispute-data-error').locator('[role="status"]')).toHaveAttribute('data-code', 'next-3');
  await onlyCopyOrClaims(page);
  await expectWhy(page, 'family', 2, 'solid');
  await expect(page.locator('[data-confidence="few_evidence"]')).toHaveCount(1);
  await expectWhy(page, 'family', 5, 'dashed');
  for (const n of [3, 4, 6]) await expectWhy(page, 'family', n, 'none');
  expect(off).toEqual([]);
});

test('陈述—判断一致性的全站爬取（T21）：学生与家长的全部页面，每个 data-claim-id 都是账本里本人可展示的判断；推翻、撤回与别人的判断不出现；句子都挂在判断上', async ({ page }) => {
  const claims = ledger();
  // 种子里 GT 的四条：f1 成立、f2 假设（周报里显示），f3 已推翻、f4 已撤回（周报快照里还留着句子，读取时必须被挡掉）
  const refuted = '5d000000-0000-4000-8000-0000000000f3';
  const withdrawn = '5d000000-0000-4000-8000-0000000000f4';
  expect(claims.get(refuted)?.status).toBe('refuted');
  expect(claims.get(withdrawn)?.status).toBe('withdrawn');
  expect(claims.get('5d000000-0000-4000-8000-0000000000f5')?.status).toBe('to_verify');  // f5：只靠 BFF 的再核挡掉（RLS 放行待验证）
  // “为什么”页另用真实判断 ID 走一遍（specs/why-page-e2e）：成立 f1、假设 f2、待验证 f5；推翻、撤回的 ID 会出现在地址里，另由上面的用例核对
  const why = (who: 'student' | 'guardian') => [1, 2, 5].map((n) => `/${who === 'student' ? 's' : 'family'}/${GT}/why/${F(n)}`);
  const pages = (who: 'student' | 'guardian') =>
    [...targets(who, GT, true).filter((t) => t.status === 200).map((t) => t.path), ...why(who)];
  await loginStudent(page, GT);
  const seenStudent = await crawlClaimBinding(page, GT, pages('student'), claims, weeklyTexts(GT, 'student'));
  await loginGuardian(page, 'gH');
  const seenGuardian = await crawlClaimBinding(page, GT, pages('guardian'), claims, weeklyTexts(GT, 'guardian'));
  // 阳性对照：确实爬到了带判断的页面（周报的两句），核对不是空转
  for (const seen of [seenStudent, seenGuardian]) expect([...seen].sort()).toEqual(expect.arrayContaining([...WEEKLY_CLAIMS, F(5)]));
});


// ---------------------------------------------------------------- 手机宽度的卡片排列（specs/trust-tables-mobile）
/** 每行每格的文字（列名由 ::before 显示，不在 innerText 里）：桌面与手机宽度下必须逐格相同（规则 11：只改布局，不改陈述） */
const cellTexts = (page: Page, table: string) => page.locator(`[data-testid="${table}"] tbody tr`).evaluateAll((trs) =>
  trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => (td as HTMLElement).innerText.trim())));

async function cardsMatchDesktop(page: Page, path: string, table: string, labels: readonly string[]): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(path);
  const desktop = await cellTexts(page, table);
  expect(desktop.length, `${table} 有行`).toBeGreaterThan(0);
  expect(await page.locator(`[data-testid="${table}"] tbody tr`).first().evaluate((tr) => getComputedStyle(tr).display)).toBe('table-row');
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} 宽无横向滚动`).toBeLessThanOrEqual(0);
    const got = await page.locator(`[data-testid="${table}"] tbody tr`).first().evaluate((tr) => ({
      display: getComputedStyle(tr).display,
      labels: Array.from(tr.querySelectorAll('td')).map((td) => getComputedStyle(td, '::before').content.replace(/^"|"$/g, '')),
    }));
    expect(got.display).toBe('block');
    expect(got.labels).toEqual([...labels]);
    expect(await cellTexts(page, table), `${width} 宽下每格文字与桌面相同`).toEqual(desktop);
  }
  await onlyCopyOrClaims(page);
  await expectNoDomLeak(page);
  await axe(page);
}

test('证据表与异议表：手机宽度按卡片排列、无横向滚动，每格带列名，格子文字与桌面逐格相同（specs/trust-tables-mobile）', async ({ page }) => {
  // 异议列表直接读库（端到端的洞察服务是桩，提交不写库）：给 GT 插两条家长提出的合成异议（一条进行中、一条已处理）。
  // 放在本文件最后：前面的用例断言过异议列表为空
  const D = (n: number) => `5d000000-0000-4000-8000-00000000d0${n}0`;
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', `SET session_replication_role = replica;
    INSERT INTO insight.dispute (id, student_id, claim_id, raised_by, raised_by_role, source_type, kind, status, resolved_at, result_note_code, created_at)
    VALUES ('${D(1)}', '${GT}', '${F(1)}', '5d000000-0000-4000-8000-0000000000a1', 'guardian', 'guardian', 'i_know', 'open', NULL, NULL, now() - interval '2 days'),
           ('${D(2)}', '${GT}', '${F(2)}', '5d000000-0000-4000-8000-0000000000a1', 'guardian', 'guardian', 'i_know', 'rejected',
            now() - interval '1 day', 'no_basis', now() - interval '5 days')
    ON CONFLICT (id) DO NOTHING;`]);
  await loginGuardian(page, 'gH');
  await cardsMatchDesktop(page, `/family/${GT}/why/${F(1)}`, 'why-evidence', [WHY.colTime, WHY.colKind, WHY.colLevel, WHY.colNode]);
  await cardsMatchDesktop(page, `/family/${GT}/disputes`, 'disputes',
    [DISPUTE.colKind, DISPUTE.colStatus, DISPUTE.colCreated, DISPUTE.colResolved, DISPUTE.colClaim, DISPUTE.colAction]);
  await loginStudent(page, GT);
  await cardsMatchDesktop(page, `/s/${GT}/why/${F(1)}`, 'why-evidence', [WHY.colTime, WHY.colKind, WHY.colLevel, WHY.colNode]);
});

test('撤回异议（sie-deletion-generation 3c）：只有进行中的行有撤回按钮；家长撤回自己提出的，结果只显示占位文案；学生看不到家长提出的', async ({ page }) => {
  // 依赖上一个用例插入的两条家长异议（一条进行中、一条已处理）
  await loginGuardian(page, 'gH');
  await page.goto(`/family/${GT}/disputes`);
  const open = page.locator('[data-dispute-status="open"]');
  await expect(open).toHaveCount(1);
  await expect(page.locator('[data-dispute-status="rejected"] [data-testid="dispute-withdraw"]')).toHaveCount(0);
  const form = open.getByTestId('dispute-withdraw');
  await expect(form).toHaveAttribute('data-hydrated', 'true');
  await form.getByRole('button', { name: DISPUTE.withdraw }).click();
  await expect(form.locator('[role="status"]')).toHaveAttribute('data-code', 'withdrawn');
  await expect(form.locator('[role="status"]')).toHaveText(DISPUTE_WITHDRAW_RESULT['withdrawn']!);
  await onlyCopyOrClaims(page);
  await expectNoDomLeak(page);
  await axe(page);
  await loginStudent(page, GT);
  await page.goto(`/s/${GT}/disputes`);
  await expect(page.getByTestId('dispute-withdraw')).toHaveCount(0);
});
