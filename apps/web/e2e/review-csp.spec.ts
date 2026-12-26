// 审核台页面的安全头与 CSP 逐页核对（specs/review-csp-crawl）：合成教研登录后，按 e2e/crawl-pages.ts 的登记逐页打开，核对见 e2e/headers-check.ts。
// 这一套（trust-off）的审核台功能开关全关：不带开关的页面带内容核对，带开关的页面在这里是 404 页；开关打开时由
// review-kge06.spec.ts、review-feedback.spec.ts、review-exits.spec.ts 带内容核对。
// 合成数据在用例开头经 psql 写进一次性测试库（合成教研 teacher.cs、道法内容版本草稿、考情方案草稿、一条复核任务、一条转介记录），编号与地区都是本用例专用，
// 不影响 review.spec.ts。复核任务的原因只写 ocr_low_confidence：review.spec.ts 按 subjective_dimension 筛选后按学生指针找链接，不能多出一条。
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { STAFF_CSP_SPEC, staffOffTargets, staffTargets } from './crawl-pages.ts';
import { crawl } from './headers-check.ts';

const CS = '6d06e2e0-0000-4000-8000-0000000000e1';
const CV = '6d06e2e0-0000-4000-8000-0000000002a0';
const DOC = '6d06e2e0-0000-4000-8000-000000000301';
const SCHEME = '6d06e2e0-0000-4000-8000-000000000302';
const GRADE = '6d06e2e0-0000-4000-8000-000000000401';
const ATTEMPT = '6d06e2e0-0000-4000-8000-000000000402';
const TASK = '6d06e2e0-0000-4000-8000-000000000403';
const MAP = '5f0e0000-0000-4000-8000-0000000001a2';       // 语文合成地图 1.0.1（db/seeds/dev/review-synthetic.sql）
const STUDENT = '5a000000-0000-4000-8000-0000000000c1';   // 星图合成种子的学生 S1（知行在读）
const EVIDENCE = '5a000000-0000-4000-8000-0000000000f2';  // S1 的知行合成证据
const SECRET = Buffer.from('6d'.repeat(20), 'hex');
const PASSWORD = 'synthetic-teacher-cs';

function seed(): void {
  const sql = `BEGIN;
    INSERT INTO platform.account (id, kind) VALUES ('${CS}', 'staff');
    SELECT platform.staff_enroll('${CS}', 'teacher.cs', '${PASSWORD}', '\\x${SECRET.toString('hex')}'::bytea);
    INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES ('${CS}', 'policy_source_admin', 'synthetic-dba'),
      ('${CS}', 'referral_followup', 'synthetic-dba');
    INSERT INTO platform.referral_notice (student_id, source) VALUES ('${STUDENT}', 'entry');
    INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version)
      VALUES ('${CV}', 'synth-csp', 2031, 8, 'syn-csp', 'zhixing', '0.1.0');
    INSERT INTO platform.skill_node (subject, local_id, curriculum_version_id, label_code) VALUES ('zhixing', 'SYN-CSP-01', '${CV}', 'syn-csp-01');
    INSERT INTO platform.item (subject, item_id, curriculum_version_id, skill_local_id, admission) VALUES
      ('zhixing', 'SYN-CSP-I1', '${CV}', 'SYN-CSP-01', 'pending_review'), ('zhixing', 'SYN-CSP-I2', '${CV}', 'SYN-CSP-01', 'source_unverified');
    INSERT INTO platform.attempt (attempt_id, occurred_at, student_id, subject, item_id, response_evidence_id, request_idempotency_key)
      VALUES ('${ATTEMPT}', '2026-10-14 10:00:00+00', '${STUDENT}', 'zhixing', 'SYN-ZX-ITEM-01', '${EVIDENCE}', 'synthetic-review-csp-e2e-0001');
    INSERT INTO platform.grade_result (id, student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total,
        max_total, calibrated, confidence, source_version, model_version, human_review_required, review_reasons, semantics, evidence_ids,
        source_request_id)
      VALUES ('${GRADE}', '${STUDENT}', 'zhixing', '${ATTEMPT}', '2026-10-14 10:00:00+00', 'partial', 'zhixing-synthetic@0.1.0', 1, 2, false, 0.4,
        'rubric:zhixing-synthetic@0.1.0', 'model:fake-a/fake-reasoner@2026-09-01', true, '{subjective_dimension,ocr_low_confidence}', 'formal',
        '{${EVIDENCE}}', gen_random_uuid());
    INSERT INTO platform.grade_dimension (grade_result_id, dimension_id, score, max_score, judged_by, subjective, rule_ref, confidence, evidence_ids)
      VALUES ('${GRADE}', 'p1', 1, 2, 'rubric_model', true, NULL, 0.4, '{${EVIDENCE}}');
    INSERT INTO platform.review_task (id, subject, student_id, source_kind, source_id, reasons)
      VALUES ('${TASK}', 'zhixing', '${STUDENT}', 'grade_result', '${GRADE}', '{ocr_low_confidence}');
    INSERT INTO policy.source_domain (host, issuer, added_by) VALUES ('jyj.synth-csp.example', '合成教育局（安全头核对）', 'staff-e2e');
    SET LOCAL ROLE starbuddy_kge;
    INSERT INTO policy.source_document (id, city, issuer, doc_number, title, published_on, url, applies_from_cohort, last_verified_on)
      VALUES ('${DOC}', 'synth-csp', '合成教育局（安全头核对）', '合成〔2032〕2号', '合成 2033 届方案（非真实数据）', '2032-03-01',
              'https://jyj.synth-csp.example/doc/1', 2033, '2032-09-01');
    INSERT INTO policy.exam_scheme (id, city, cohort, version, source_document_id) VALUES ('${SCHEME}', 'synth-csp', 2033, '1.0.0', '${DOC}');
    INSERT INTO policy.subject_config (scheme_id, subject, scored, full_score, proposition, exam_form, taken_in_grade)
      VALUES ('${SCHEME}', 'chinese', true, 120, 'city', 'closed_book', 9);
    RESET ROLE;
    COMMIT;`;
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
}

/** RFC 6238 的 6 位码（测试方独立实现） */
function totp(step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', SECRET).update(msg).digest();
  const o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function login(page: Page): Promise<void> {
  await page.goto('/review/login');
  await expect(page.locator('form.review-form:not([data-hydrated])')).toHaveCount(0);
  await page.getByLabel('登录名').fill('teacher.cs');
  await page.getByLabel('口令').fill(PASSWORD);
  await page.getByLabel('6 位码').fill(totp(Math.floor(Date.now() / 30_000)));
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/review$/);
}

test('审核台：不带开关的页面带内容核对安全头与 nonce；带开关的页面在开关关着时是 404 页，安全头照样核对', async ({ page }) => {
  test.setTimeout(90_000);
  seed();
  await login(page);
  const ids = { map: MAP, content: CV, scheme: SCHEME, task: TASK };
  await crawl(page, staffTargets(STAFF_CSP_SPEC, ids));
  await crawl(page, staffOffTargets(ids));
  // 页面脚本在 CSP 下照常运行：地图版本页的表单全部水合
  await page.goto(`/review/map-versions/${MAP}`);
  await expect(page.locator('form.review-form').first()).toBeAttached();
  await expect(page.locator('form.review-form:not([data-hydrated])')).toHaveCount(0);
});
