// 道法简答进再练与复测（specs/zhixing-practice-subjective PR 3，前端）的单测与静态检查：
//   - 题面视图：简答（format = text）必须带 1–4000 的 max_length、没有选项；客观题不转 max_length；再练与复测同一份挑选（pickItem）；
//   - waiting_reason：只在 status = waiting 时认、只认枚举（再练 round_delay / pending_review，复测只有 pending_review）；缺省为 null；
//     复测条目与作答后状态加 waiting；
//   - 组件：简答是多行输入框（TextAnswer），上限取题面的 max_length，显示已写字数与上限（数字在 data-value 里），提交时与填空一样交文本；
//     结果未知或限流后原样重发时输入框锁住；纯文字题面按换行分段；
//   - 等复核的显示：列表与作答结果只用 {{TODO_COPY:practice.pending_review_wait.*}} / {{TODO_COPY:retest.pending_review_wait.*}} 占位，
//     已并入壳文案（禁语、禁用推断词表、比较营销词表的扫描在 tests/shell.test.ts）；等复核时不显示下一轮时间；
//   - server action 的文本上限放宽到 4000（按题型收紧由 BFF 做）。全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_TEXT_ANSWER } from '../src/diagnosis/limits.ts';
import {
  ALL_PRACTICE_COPY, ALL_RETEST_COPY, ALL_SHELL_COPY, PRACTICE, PRACTICE_PENDING_REVIEW_WAIT, RETEST, RETEST_AFTER, RETEST_STATUS,
} from '../src/shell/copy.ts';
import { FORMATS, pickAnswer, pickItem, pickNext, pickQueue, WAITING_REASONS } from '../src/practice/view.ts';
import {
  AFTER_STATUSES as RETEST_AFTER_STATUSES, ENTRY_STATUSES as RETEST_ENTRY_STATUSES, pickRetestAnswer, pickRetestNext, pickRetestQueue,
  WAITING_REASONS as RETEST_WAITING,
} from '../src/retest/view.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const E1 = '00000000-0000-4000-8000-00000000e001';
const TEXT = { format: 'text', stem: '【合成材料】某合成社区开展志愿服务。\n【合成设问】说说这类活动的意义。', max_length: 300 };

test('题面：简答必须带 1–4000 的 max_length、不能有选项；客观题的 max_length 不转；题型只认四种', () => {
  assert.deepEqual([...FORMATS], ['single', 'multi', 'fill', 'text']);
  assert.equal(MAX_TEXT_ANSWER, 4000);
  assert.deepEqual(pickItem({ ...TEXT, item_ref: 'zhixing:SYN-1', rubric: '（合成）' }), TEXT, '只取白名单字段');
  assert.deepEqual(pickItem({ ...TEXT, max_length: 4000 })!.max_length, 4000);
  assert.deepEqual(pickItem({ ...TEXT, options: [] }), TEXT, '空选项数组当作没有');
  for (const bad of [{ ...TEXT, max_length: undefined }, { ...TEXT, max_length: 0 }, { ...TEXT, max_length: 4001 }, { ...TEXT, max_length: 2.5 },
                     { ...TEXT, max_length: '300' }, { ...TEXT, options: [{ key: 'A', text: '（合成）' }] }, { ...TEXT, format: 'essay' },
                     { ...TEXT, stem: '' }]) {
    assert.equal(pickItem(bad), null, JSON.stringify(bad));
  }
  const single = { format: 'single', stem: '（合成）', options: [{ key: 'A', text: '甲' }], max_length: 300 };
  assert.deepEqual(pickItem(single), { format: 'single', stem: '（合成）', options: [{ key: 'A', text: '甲' }] }, '客观题不转 max_length');
  assert.deepEqual(pickItem({ format: 'fill', stem: '（合成）', max_length: 10 }), { format: 'fill', stem: '（合成）' });
  assert.equal(pickItem({ format: 'fill', stem: '（合成）', options: [{ key: 'A', text: '甲' }] }), null);
});

test('取题：再练与复测都收简答题面（同一份 pickItem）；题面不合格整题不给', () => {
  const p = pickNext({ status: 'ready', entry_id: E1, round: 1, ticket: `sbp1.${'A'.repeat(40)}`, item: TEXT, item_ref: 'zhixing:x' }, E1);
  assert.deepEqual(p, { kind: 'ready', ready: { entry_id: E1, round: 1, ticket: `sbp1.${'A'.repeat(40)}`, item: TEXT } });
  const r = pickRetestNext({ status: 'ready', entry_id: E1, kind: 'retest', ticket: `sbr1.${'A'.repeat(40)}`, item: TEXT, reason: 'decay' }, E1);
  assert.deepEqual(r, { kind: 'ready', ready: { entry_id: E1, kind: 'retest', ticket: `sbr1.${'A'.repeat(40)}`, item: TEXT } });
  assert.equal(pickNext({ status: 'ready', entry_id: E1, round: 1, ticket: `sbp1.${'A'.repeat(40)}`, item: { ...TEXT, max_length: 0 } }, E1), null);
  assert.equal(pickRetestNext({ status: 'ready', entry_id: E1, kind: 'retest', ticket: `sbr1.${'A'.repeat(40)}`, item: { ...TEXT, max_length: 0 } }, E1), null);
});

test('waiting_reason（再练）：只在 waiting 时认、只认 round_delay / pending_review；缺省为 null；不合格整条不给', () => {
  assert.deepEqual([...WAITING_REASONS], ['round_delay', 'pending_review']);
  const entry = (o: Record<string, unknown> = {}) => ({ entry_id: E1, node_id: 'ZX.SYN.N1', cognitive_level: 'apply', source: 'wrong', status: 'waiting',
                                                        round: 1, max_rounds: 3, next_round_at: null, ...o });
  assert.equal(pickQueue({ entries: [entry({ waiting_reason: 'pending_review' })] })![0]!.waiting_reason, 'pending_review');
  assert.equal(pickQueue({ entries: [entry({ waiting_reason: 'round_delay' })] })![0]!.waiting_reason, 'round_delay');
  assert.equal(pickQueue({ entries: [entry()] })![0]!.waiting_reason, null);
  for (const bad of [{ waiting_reason: 'teacher' }, { waiting_reason: null }, { status: 'due', waiting_reason: 'pending_review' }]) {
    assert.equal(pickQueue({ entries: [entry(bad)] }), null, JSON.stringify(bad));
  }
  const after = { entry_id: E1, status: 'waiting', round: 1, next_round_at: null, waiting_reason: 'pending_review' };
  assert.deepEqual(pickAnswer({ verdict: 'needs_review', pending_review: true, entry: after }, E1),
                   { verdict: null, pending_review: true, entry: after });
  assert.equal(pickAnswer({ verdict: 'needs_review', pending_review: true, entry: { ...after, status: 'due' } }, E1), null);
  assert.equal(pickAnswer({ verdict: 'needs_review', pending_review: true, entry: { ...after, waiting_reason: 'later' } }, E1), null);
});

test('复测：条目与作答后状态加 waiting，只因等复核（pending_review）；round_delay 与别的值整条不给', () => {
  assert.deepEqual([...RETEST_ENTRY_STATUSES], ['due', 'waiting', 'unavailable']);
  assert.deepEqual([...RETEST_AFTER_STATUSES], ['due', 'waiting', 'done']);
  assert.deepEqual([...RETEST_WAITING], ['pending_review']);
  const entry = (o: Record<string, unknown> = {}) => ({ entry_id: E1, node_id: 'ZX.SYN.N1', cognitive_level: 'apply', kind: 'retest', status: 'waiting',
                                                        waiting_reason: 'pending_review', ...o });
  assert.equal(pickRetestQueue({ entries: [entry()] })![0]!.waiting_reason, 'pending_review');
  assert.equal(pickRetestQueue({ entries: [entry({ waiting_reason: undefined })] })![0]!.waiting_reason, null);
  for (const bad of [{ waiting_reason: 'round_delay' }, { status: 'due' }]) {
    assert.equal(pickRetestQueue({ entries: [entry(bad)] }), null, JSON.stringify(bad));
  }
  const after = { entry_id: E1, status: 'waiting', waiting_reason: 'pending_review' };
  assert.deepEqual(pickRetestAnswer({ verdict: 'needs_review', pending_review: true, entry: after }, E1), { verdict: null, pending_review: true, entry: after });
  assert.equal(pickRetestAnswer({ verdict: 'needs_review', pending_review: true, entry: { ...after, waiting_reason: 'round_delay' } }, E1), null);
});

test('文案：简答输入框与等复核只是 {{TODO_COPY:practice.*}} / {{TODO_COPY:retest.*}} 占位，等复核的键在 pending_review_wait 下，已并入壳文案', () => {
  for (const [k, v] of Object.entries(PRACTICE_PENDING_REVIEW_WAIT)) {
    assert.match(v, new RegExp(`^\\{\\{TODO_COPY:practice\\.pending_review_wait\\.${k}\\}\\} `), k);
    assert.ok(ALL_PRACTICE_COPY.includes(v) && ALL_SHELL_COPY.includes(v), k);
  }
  assert.deepEqual(Object.keys(PRACTICE_PENDING_REVIEW_WAIT).sort(), ['after', 'status']);
  assert.match(RETEST_STATUS['waiting']!, /^\{\{TODO_COPY:retest\.pending_review_wait\.status\}\} /);
  assert.match(RETEST_AFTER['waiting']!, /^\{\{TODO_COPY:retest\.pending_review_wait\.after\}\} /);
  for (const v of [PRACTICE.textLabel, PRACTICE.textCount, RETEST.textLabel, RETEST.textCount, RETEST_STATUS['waiting']!, RETEST_AFTER['waiting']!]) {
    assert.ok(ALL_SHELL_COPY.includes(v), v);
    assert.ok((ALL_PRACTICE_COPY.includes(v) || ALL_RETEST_COPY.includes(v)), v);
  }
  assert.deepEqual(Object.keys(RETEST_STATUS).sort(), [...RETEST_ENTRY_STATUSES].sort());
  assert.deepEqual(Object.keys(RETEST_AFTER).sort(), [...RETEST_AFTER_STATUSES].sort());
});

test('组件：简答用 TextAnswer（上限取题面 max_length、字数在 data-value 里、锁住时禁用），交文本；等复核不显示下一轮时间', () => {
  const ta = code(read('src/practice/TextAnswer.tsx'));
  assert.match(ta, /<textarea id=\{id\} rows=\{8\} value=\{value\} maxLength=\{max\} aria-describedby=\{countId\} disabled=\{disabled\}/);
  assert.match(ta, /<label htmlFor=\{id\}>\{label\}<\/label>/);
  assert.match(ta, /<span data-value="text-count">\{`\$\{value\.length\} \/ \$\{max\}`\}<\/span>/);
  assert.match(ta, /data-item-text="stem">\{stem\.split\('\\n'\)/);
  for (const [p, C] of [['src/practice/PracticeItem.tsx', 'C'], ['src/retest/RetestItem.tsx', 'C']] as const) {
    const s = code(read(p));
    assert.match(s, new RegExp(`<TextAnswer id=\\{ids\\.answer\\} countId=\\{ids\\.count\\} label=\\{${C}\\.textLabel\\} countLabel=\\{${C}\\.textCount\\} value=\\{text\\}`), p);
    assert.match(s, /max=\{item\.max_length \?\? MAX_TEXT_ANSWER\} disabled=\{locked\} onChange=\{setText\}/, p);
    assert.match(s, /ready\.item\.format === 'fill' \|\| ready\.item\.format === 'text' \? \(text\.trim\(\) \? \{ text: text\.trim\(\) \} : null\)/, p);
    assert.match(s, /item\.format === 'text' \? \(\s*<TextStem stem=\{item\.stem\}/, p);
  }
  const item = code(read('src/practice/PracticeItem.tsx'));
  assert.match(item, /result\.entry\.waiting_reason === 'pending_review' \? PRACTICE_PENDING_REVIEW_WAIT\.after : PRACTICE_AFTER\[result\.entry\.status\]/);
  assert.match(item, /result\.entry\.status === 'waiting' && result\.entry\.waiting_reason !== 'pending_review' && result\.entry\.next_round_at/);
  const pages = code(read('src/practice/PracticePages.tsx'));
  assert.match(pages, /e\.waiting_reason === 'pending_review' \? PRACTICE_PENDING_REVIEW_WAIT\.status : PRACTICE_STATUS\[e\.status\]/);
  assert.match(pages, /e\.status === 'waiting' && e\.waiting_reason !== 'pending_review' && e\.next_round_at/);
});

test('server action：作答文本按最宽的 4000 放行（UTF-16 码元），按题型收紧由 BFF 做', () => {
  for (const p of ['src/practice/actions.ts', 'src/retest/actions.ts']) {
    const s = code(read(p));
    assert.match(s, /o\['text'\]\.trim\(\)\.length > 0 && o\['text'\]\.length <= MAX_TEXT_ANSWER;/, p);
    assert.ok(!/o\['text'\]\.length <= 200/.test(s), p);
  }
});
