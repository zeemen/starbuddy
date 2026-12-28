// 准入分页的变异（specs/review-admission-paging）：把 review.ts 改坏放进临时目录，断言 tests/review-admission-paging.test.ts 失败；
// 先跑一次不改的对照组，必须通过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = fileURLToPath(new URL('..', import.meta.url));
// 临时目录里相对引用找不到，换成绝对地址
const SRC = readFileSync(`${WEB}src/lib/review.ts`, 'utf8')
  .replace(/from '(\.\.?\/[^']+)'/g, (_, p: string) => `from '${new URL(p, pathToFileURL(`${WEB}src/lib/review.ts`)).href}'`);

function run(src: string): number {
  const dir = mkdtempSync(join(tmpdir(), 'review-paging-mut.'));
  try {
    writeFileSync(join(dir, 'review.ts'), src);
    const r = spawnSync(process.execPath, ['--no-warnings', '--test', '--test-reporter=dot', `${WEB}tests/review-admission-paging.test.ts`], {
      cwd: WEB, encoding: 'utf8', timeout: 120_000,
      env: { PATH: process.env['PATH'] ?? '', NODE_ENV: 'test', REVIEW_PAGING_SRC: join(dir, 'review.ts') },
    });
    return r.status ?? -1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MUTATIONS: [string, string, string][] = [
  ['页切片差一', 'hit.slice((page - 1) * ADMISSION_PAGE_SIZE, page * ADMISSION_PAGE_SIZE)', 'hit.slice((page - 1) * ADMISSION_PAGE_SIZE, page * ADMISSION_PAGE_SIZE - 1)'],
  ['超出末页不收回', 'const page = Math.min(f.item_page, pages);', 'const page = f.item_page;'],
  ['翻页丢准入状态', "if (f.admission) q.set('admission', f.admission);", ''],
  ['翻页丢编号', "if (f.item_q) q.set('item_q', f.item_q);", ''],
  ['分批不截断', 'pending.slice(0, ADMISSION_APPLY_MAX)', 'pending.slice()'],
  ['一起签漏掉已签待执行的判断', "x.admission === 'pending_review' && !waiting.has(x.item_id)", "x.admission === 'pending_review'"],
  ['一起签带上来源待核的题', "x.admission === 'pending_review' && !waiting", "x.admission !== 'admitted' && !waiting"],
  ['一起签不查重复', 'new Set(out.map((x) => x.item_id)).size === out.length', 'true'],
  ['一起签不查摘要格式', '|| !isDigest(expected_digest)) return null', ') return null'],
  ['上限与后端不一致', 'ADMISSION_APPLY_MAX = 200', 'ADMISSION_APPLY_MAX = 100'],
];

test('对照组：不改时通过', () => {
  assert.equal(run(SRC), 0);
});

for (const [name, from, to] of MUTATIONS) {
  test(`变异被发现：${name}`, () => {
    assert.equal(SRC.split(from).length, 2, `变异原文不存在或不唯一：${from}`);
    assert.equal(run(SRC.replace(from, to)), 1, `${name}：没有被 review-admission-paging.test.ts 发现`);
  });
}
