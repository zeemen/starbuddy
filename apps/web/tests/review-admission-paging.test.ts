// 内容版本页的题目准入：分页、筛选与分批执行（specs/review-admission-paging）。
// REVIEW_PAGING_SRC：变异测试（review-admission-paging-mutations.test.ts）用，换成改坏的 review.ts。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type * as Review from '../src/lib/review.ts';
import type { ContentItem, ReleaseRecord } from '../src/lib/review.ts';

const at = process.env['REVIEW_PAGING_SRC'];
const { ADMISSION_APPLY_MAX, ADMISSION_PAGE_SIZE, admissionApplyBatch, admissionPage, admissionQuery, parseAdmissionFilter } =
  (await import(at ? pathToFileURL(at).href : '../src/lib/review.ts')) as typeof Review;

const items = (n: number, admission = 'pending_review'): ContentItem[] => Array.from({ length: n }, (_, i) => ({
  item_id: `SYN-PG-${String(i + 1).padStart(3, '0')}`, skill_local_id: null, admission, source_ref: null, source_type: 'unknown',
  license_status: 'unverified', admission_digest: 'a'.repeat(64),
}));
const ids = (xs: readonly { item_id: string | null }[]) => xs.map((x) => x.item_id);

test('页数与切片：0、1、50、51、721 题；各页拼起来恰好是全部题目，顺序不变', () => {
  assert.equal(ADMISSION_PAGE_SIZE, 50);
  for (const [n, pages, last] of [[0, 1, 0], [1, 1, 1], [50, 1, 50], [51, 2, 1], [721, 15, 21]] as const) {
    const all = items(n);
    const got: ContentItem[] = [];
    for (let p = 1; p <= pages; p++) {
      const r = admissionPage(all, { item_page: p });
      assert.deepEqual([r.page, r.pages, r.total], [p, pages, n]);
      assert.equal(r.rows.length, p < pages ? 50 : last);
      got.push(...r.rows);
    }
    assert.deepEqual(ids(got), ids(all));
  }
});

test('页码：不是正整数回第 1 页，超出末页给末页', () => {
  for (const bad of ['0', '-1', '1.5', 'abc', '', '01', '1e3', '9999999']) assert.equal(parseAdmissionFilter({ item_page: bad }).item_page, 1, bad);
  assert.equal(parseAdmissionFilter({ item_page: ['2', '3'] }).item_page, 1);
  assert.equal(parseAdmissionFilter({}).item_page, 1);
  assert.equal(parseAdmissionFilter({ item_page: '2' }).item_page, 2);
  const r = admissionPage(items(60), { item_page: 9 });
  assert.deepEqual([r.page, r.rows.length], [2, 10]);
});

test('筛选：准入状态、编号包含（不分大小写）、两者同时；先筛后分页', () => {
  const all = [...items(60), ...items(3, 'admitted').map((x) => ({ ...x, item_id: `OTHER-${x.item_id}` }))];
  assert.equal(admissionPage(all, { admission: 'admitted', item_page: 1 }).total, 3);
  assert.deepEqual(ids(admissionPage(all, { item_q: 'syn-pg-06', item_page: 1 }).rows), ['SYN-PG-060']);
  assert.equal(admissionPage(all, { item_q: 'PG-001', item_page: 1 }).total, 2);
  assert.deepEqual(ids(admissionPage(all, { admission: 'admitted', item_q: 'PG-001', item_page: 1 }).rows), ['OTHER-SYN-PG-001']);
  assert.deepEqual(admissionPage(all, { admission: 'rejected', item_page: 1 }), { rows: [], total: 0, page: 1, pages: 1 });
  assert.equal(admissionPage(all, { admission: 'pending_review', item_page: 2 }).rows.length, 10);
});

test('筛选参数只认白名单；翻页链接保留筛选条件', () => {
  assert.deepEqual(parseAdmissionFilter({ admission: 'nope', item_q: '<x>' }), { item_page: 1 });
  assert.deepEqual(parseAdmissionFilter({ admission: ['admitted', 'rejected'], item_q: 'a'.repeat(65) }), { item_page: 1 });
  const f = parseAdmissionFilter({ admission: 'admitted', item_q: ' M03_a.b-1 ', item_page: '4' });
  assert.deepEqual(f, { admission: 'admitted', item_q: 'M03_a.b-1', item_page: 4 });
  assert.deepEqual(parseAdmissionFilter(Object.fromEntries(new URLSearchParams(admissionQuery(f)))), f);
  assert.equal(admissionQuery({ item_page: 1 }), '');
});

test('分批执行：200 条一次带完，201 条先带前 200 条；上限与后端一致', () => {
  const pending = (n: number) => items(n).map((x) => ({ id: x.item_id, item_id: x.item_id }) as unknown as ReleaseRecord);
  assert.equal(admissionApplyBatch(pending(200)).length, 200);
  assert.deepEqual(ids(admissionApplyBatch(pending(201))), ids(pending(200)));
  const py = readFileSync(new URL('../../../services/learning/review_console/app.py', import.meta.url), 'utf8');
  const m = py.match(/class AdmissionApplyBody\(_Strict\):\n\s+review_ids: [^\n]*max_length=(\d+)\)/);
  assert.equal(Number(m?.[1]), ADMISSION_APPLY_MAX);
});
