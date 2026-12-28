// 内容版本页的题目准入（specs/review-admission-paging）：分页、按状态与编号筛选、签字与执行，以及待执行超过 200 条时分批执行。
// 合成数据在本用例开头经 psql 写进一次性测试库（两个道法合成内容版本：60 题一个；201 题一个，每题已签“改为已拒绝”待执行；
// 合成教研 teacher.p1），与 review.spec.ts、review-kge06.spec.ts 互不干扰。
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const P1 = '5ad0e2e0-0000-4000-8000-0000000000e1';
const CV60 = '5ad0e2e0-0000-4000-8000-0000000002a0';
const CV201 = '5ad0e2e0-0000-4000-8000-0000000002a1';
const SECRET = Buffer.from('5a'.repeat(20), 'hex');
const PASSWORD = 'synthetic-teacher-p1';

function psql(sql: string): string {
  return execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
}

function seed(): void {
  psql(`
    INSERT INTO platform.account (id, kind) VALUES ('${P1}', 'staff');
    SELECT platform.staff_enroll('${P1}', 'teacher.p1', '${PASSWORD}', '\\x${SECRET.toString('hex')}'::bytea);
    INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version) VALUES
      ('${CV60}', 'synth-adm-a', 2031, 8, 'syn-adm', 'zhixing', '0.1.0'), ('${CV201}', 'synth-adm-b', 2031, 8, 'syn-adm', 'zhixing', '0.1.0');
    INSERT INTO platform.skill_node (subject, local_id, curriculum_version_id, label_code) VALUES
      ('zhixing', 'SYN-ADM-A', '${CV60}', 'syn-adm-a'), ('zhixing', 'SYN-ADM-A2', '${CV60}', 'syn-adm-a2'), ('zhixing', 'SYN-ADM-B', '${CV201}', 'syn-adm-b');
    INSERT INTO platform.item (subject, item_id, curriculum_version_id, skill_local_id, admission)
      SELECT 'zhixing', 'SYN-ADM-A-' || lpad(n::text, 3, '0'), '${CV60}'::uuid, 'SYN-ADM-A',
             (CASE WHEN n <= 57 THEN 'pending_review' ELSE 'source_unverified' END)::platform.admission FROM generate_series(1, 60) n;
    INSERT INTO platform.item (subject, item_id, curriculum_version_id, skill_local_id, admission)
      SELECT 'zhixing', 'SYN-ADM-B-' || lpad(n::text, 3, '0'), '${CV201}'::uuid, 'SYN-ADM-B', 'pending_review' FROM generate_series(1, 201) n;
    SELECT set_config('app.account_id', '${P1}', true);
    SELECT count(platform.sign_admission('zhixing', i.item_id, 'rejected', 'approved', NULL, NULL, NULL, NULL,
                                         platform.item_admission_digest('zhixing', i.item_id), NULL))
      FROM platform.item i WHERE i.curriculum_version_id = '${CV201}';`);
}

function totp(step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', SECRET).update(msg).digest();
  const o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// 筛选是普通 GET 表单，没有水合标记，不算在内
async function hydrated(page: Page): Promise<void> {
  await expect(page.locator('form.review-form:not([method="get"]):not([data-hydrated])')).toHaveCount(0);
}

const rejected = (cv: string) =>
  psql(`SELECT count(*) FROM platform.item WHERE curriculum_version_id = '${cv}' AND admission = 'rejected'`).trim();

test('准入表单分页与筛选；第 2 页签字后仍在第 2 页，执行后状态更新；超过 200 条分批执行', async ({ page }) => {
  seed();
  await page.goto('/review/login');
  await hydrated(page);
  await page.getByLabel('登录名').fill('teacher.p1');
  await page.getByLabel('口令').fill(PASSWORD);
  await page.getByLabel('6 位码').fill(totp(Math.floor(Date.now() / 30_000)));
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/review$/);

  const forms = page.locator('details[data-item]');
  await page.goto(`/review/content/${CV60}`);
  await expect(page.getByTestId('admission-page')).toHaveText('第 1 / 2 页，共 60 题');
  await expect(forms).toHaveCount(50);
  // 差异表不分页：60 题的新增都在
  await expect(page.getByTestId('cv-changes').locator('tr[data-object="item"]')).toHaveCount(60);
  // 差异表比页面宽：滚动区有角色与名称（引用表格标题），键盘能聚焦、能横向滚动（specs/table-scroll-focus）
  const region = page.getByRole('region', { name: '与上一已发布版本相比的变化' });
  await expect(region).toHaveAttribute('tabindex', '0');
  await region.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

  await page.getByRole('link', { name: '下一页' }).click();
  await expect(page).toHaveURL(/item_page=2#h-cv-admission$/);
  await expect(forms).toHaveCount(10);
  await hydrated(page);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  // 在第 2 页签一道题、执行：仍在第 2 页，状态更新
  const last = page.locator('details[data-item="SYN-ADM-A-060"]');
  await last.locator('summary').click();
  await last.getByLabel('目标准入').selectOption('rejected');
  await last.getByRole('button', { name: '批准这项准入变化' }).click();
  await expect(page.getByTestId('admission-pending')).toContainText('待执行的准入变化 1 条');
  await expect(page.getByTestId('admission-page')).toHaveText('第 2 / 2 页，共 60 题');
  await page.getByRole('button', { name: '执行这些准入变化' }).click();
  await expect(last.locator('summary')).toContainText('已拒绝');
  await expect(page).toHaveURL(/item_page=2/);
  await expect(forms).toHaveCount(10);

  // 筛选：换条件回到第 1 页；翻页保留条件；没有符合的有提示，可清除
  const filter = page.getByTestId('admission-filter');
  await filter.getByLabel('准入状态').selectOption('pending_review');
  await filter.getByRole('button', { name: '筛选' }).click();
  await expect(page.getByTestId('admission-page')).toHaveText('第 1 / 2 页，共 57 题');
  await page.getByRole('link', { name: '下一页' }).click();
  await expect(page.getByTestId('admission-page')).toHaveText('第 2 / 2 页，共 57 题');
  await expect(filter.getByLabel('准入状态')).toHaveValue('pending_review');
  await filter.getByLabel('题目编号包含').fill('adm-a-06');
  await filter.getByRole('button', { name: '筛选' }).click();
  await expect(page.getByTestId('admission-empty')).toBeVisible();
  await filter.getByRole('link', { name: '清除筛选' }).click();
  await expect(page.getByTestId('admission-page')).toHaveText('第 1 / 2 页，共 60 题');

  // 一起签准入（specs/math-content-opening 第八节）：第 2 页的 7 题。有一题登记在打开页面后变了 → 整批不签，写明是哪一题，勾选与填写都留着
  await filter.getByLabel('准入状态').selectOption('pending_review');
  await filter.getByRole('button', { name: '筛选' }).click();
  await page.getByRole('link', { name: '下一页' }).click();
  await expect(page.getByTestId('admission-page')).toHaveText('第 2 / 2 页，共 57 题');
  await hydrated(page);
  psql(`UPDATE platform.item SET skill_local_id = 'SYN-ADM-A2' WHERE item_id = 'SYN-ADM-A-053'`);
  const batch = page.getByTestId('admission-batch');
  await expect(batch.getByRole('button')).toBeDisabled();
  await batch.getByLabel('全选本页 7 题').check();
  await batch.getByLabel('来源记录编号').fill('SYN-SRC-BATCH');
  await batch.getByLabel('来源类型').selectOption({ label: '改编' });
  await batch.getByLabel('学科审核等级').selectOption('Q2');
  await batch.getByLabel('这些题有授权，或无需授权').check();
  await batch.getByLabel('勾选的题我都逐题核对过题干、答案和提示').check();
  await batch.getByRole('button', { name: '批准勾选的 7 题为已准入' }).click();
  await expect(batch.getByRole('status')).toContainText('SYN-ADM-A-053：');
  await expect(batch.getByRole('status')).toContainText('整批都没有签');
  await expect(page.getByText('没有待执行的准入变化')).toBeVisible();
  await expect(batch.getByLabel('来源记录编号')).toHaveValue('SYN-SRC-BATCH');
  await expect(batch.getByLabel('SYN-ADM-A-053')).toBeChecked();
  // 去掉那一题再签：6 条待执行，表单里只剩没签的那一题；执行后生效
  await batch.getByLabel('SYN-ADM-A-053').uncheck();
  await batch.getByRole('button', { name: '批准勾选的 6 题为已准入' }).click();
  await expect(page.getByTestId('admission-pending')).toContainText('待执行的准入变化 6 条');
  await expect(batch.getByRole('status')).toHaveText('已签字');
  await expect(batch.locator('.batch-items li')).toHaveCount(1);
  await page.getByRole('button', { name: '执行这些准入变化' }).click();
  await expect(page.getByText('没有待执行的准入变化')).toBeVisible();
  expect(psql(`SELECT count(*), count(DISTINCT signer), min(source_type), min(license_status) FROM platform.release_record
                WHERE curriculum_version_id = '${CV60}' AND action = 'review' AND to_admission = 'admitted'`).trim()).toBe('6|1|adapted|cleared');
  expect(psql(`SELECT count(*) FROM platform.item WHERE curriculum_version_id = '${CV60}' AND admission = 'admitted'`).trim()).toBe('6');

  // 201 条待执行：第一批 200 条，第二批 1 条
  await page.goto(`/review/content/${CV201}`);
  await hydrated(page);
  const pending = page.getByTestId('admission-pending');
  await expect(pending).toContainText('201 条，本次执行前 200 条');
  await expect(page.getByTestId('admission-apply').locator('li[data-review]')).toHaveCount(200);
  await page.getByRole('button', { name: '执行这些准入变化' }).click();
  await expect(pending).toContainText('待执行的准入变化 1 条（');
  expect(rejected(CV201)).toBe('200');
  await page.getByRole('button', { name: '执行这些准入变化' }).click();
  await expect(page.getByText('没有待执行的准入变化')).toBeVisible();
  expect(rejected(CV201)).toBe('201');
});
