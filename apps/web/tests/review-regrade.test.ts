// 审核台改判（specs/review-regrade PR 3）的前端：结案码下拉不列“需要改判”、改判表单只在原文读出来之后显示、
// 总分与结论的格式校验、改判记录的显示、提示语。组件级渲染用 react-dom/server（同 tests/review-answer.test.ts）。
// 全部是合成数据（规则 8）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';
import {
  isRegradeVerdict, parseRegradeScore, QUEUE_RESULT_LABEL, REGRADE_RESOLUTION_CODE, REGRADE_RESULT_LABEL, REGRADE_VERDICTS, RESULT_LABEL,
  VERDICT_LABEL, type TaskRegrade,
} from '../src/lib/review.ts';

register('./tsx-loader.mjs', import.meta.url);
const { renderToStaticMarkup } = await import('react-dom/server');
const { createElement } = await import('react');
const { RegradeRecord } = await import('../src/app/review/queue/[id]/RegradeRecord.tsx');

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8');
const RECORD: TaskRegrade = {
  verdict: 'partial', score_total: 7.5, max_total: 10, reason_code: 'rubric_misapplied', created_at: '2026-10-15T10:00:00+00:00',
  by_me: true, applied: false,
};
const render = (r: TaskRegrade, reasons: { code: string; label: string }[] | null): string =>
  renderToStaticMarkup(createElement(RegradeRecord, { r, reasons }) as Parameters<typeof renderToStaticMarkup>[0]);

test('改判结论只有三值；总分只收非负、最多两位小数的数', () => {
  assert.deepEqual([...REGRADE_VERDICTS], ['correct', 'partial', 'incorrect']);
  for (const v of REGRADE_VERDICTS) assert.ok(isRegradeVerdict(v) && VERDICT_LABEL[v], v);
  for (const v of ['needs_review', 'not_applicable', '', 'Correct', null, 1]) assert.ok(!isRegradeVerdict(v), String(v));
  assert.equal(parseRegradeScore('0'), 0);
  assert.equal(parseRegradeScore('10'), 10);
  assert.equal(parseRegradeScore(' 7.5 '), 7.5);
  assert.equal(parseRegradeScore('3.25'), 3.25);
  for (const s of ['', '-1', '1e3', '01', '3.125', 'NaN', 'Infinity', '10000', '1,5', '.5', '5.']) {
    assert.equal(parseRegradeScore(s), null, s);
  }
});

test('结案码下拉不列“需要改判”，普通结案的 server action 也先挡', () => {
  assert.equal(REGRADE_RESOLUTION_CODE, 'regrade_required');
  const page = read('../src/app/review/queue/[id]/page.tsx');
  assert.ok(page.includes("c.applies_to.includes(t.source_kind) && c.code !== REGRADE_RESOLUTION_CODE"));
  const actions = read('../src/app/review/actions.ts');
  const resolve = actions.slice(actions.indexOf('export async function resolveTaskAction'), actions.indexOf('export async function regradeTaskAction'));
  assert.ok(resolve.includes('code === REGRADE_RESOLUTION_CODE) return INVALID'));
});

test('改判表单在作答原文面板里，原文读出来之后才显示；表单字段与满分来自原判分', () => {
  const panel = read('../src/app/review/queue/[id]/AnswerPanel.tsx');
  assert.ok(panel.includes('{state?.answer ? children : null}'));
  const page = read('../src/app/review/queue/[id]/page.tsx');
  assert.ok(page.includes('<AnswerPanel task={t.id}>{regradeSlot(t, reasons)}</AnswerPanel>'));
  const form = page.slice(page.indexOf('function RegradeForm'), page.indexOf('function regradeSlot'));
  for (const s of ['action={regradeTaskAction}', 'name="verdict"', 'name="score_total"', 'name="reason_code"', '满分 {g.max_total}',
    'name="task" value={t.id}']) {
    assert.ok(form.includes(s), s);
  }
  // 含申诉、原判分已被取代、原因码读不到：不给表单，给说明
  const slot = page.slice(page.indexOf('function regradeSlot'), page.indexOf('function Actions'));
  assert.ok(slot.includes("t.reasons.includes('student_appeal')") && slot.includes('t.source.superseded') && slot.includes('reasons === null'));
  assert.ok(!/dangerouslySetInnerHTML/.test(page));
});

test('改判 server action：只核格式，调改判接口，成功后刷新任务页', () => {
  const actions = read('../src/app/review/actions.ts');
  const fn = actions.slice(actions.indexOf('export async function regradeTaskAction'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  for (const s of ['isTaskId(task)', 'isRegradeVerdict(verdict)', 'score === null', 'isResolutionCode(reason)',
    "regradeTask(who, task, { verdict, score_total: score, reason_code: reason })", "'resolved', task)"]) {
    assert.ok(body.includes(s), s);
  }
  assert.ok(!/console\./.test(body));
});

test('改判记录：结构化字段、原因码显示白名单标签、是否已写出', () => {
  const html = render(RECORD, [{ code: 'rubric_misapplied', label: 'Rubric 用错' }]);
  assert.ok(html.includes('改判为：部分正确') && html.includes('总分 7.5 / 10') && html.includes('原因 Rubric 用错'), html);
  assert.ok(html.includes('<code>rubric_misapplied</code>') && html.includes('由我改判') && html.includes('待学习服务写出'), html);
  assert.ok(html.includes('data-applied="false"'));
  const other = render({ ...RECORD, verdict: 'correct', score_total: 10, by_me: false, applied: true }, null);
  assert.ok(other.includes('改判为：正确') && other.includes('由他人改判') && other.includes('改判后的判分已写出'), other);
  assert.ok(other.includes('原因 rubric_misapplied'), '原因码列表读不到时显示码本身');
  assert.ok(!/student|staff_account/.test(html + other));
});

test('提示语：0066 未执行有提示；改判成功说明判分由学习服务写出；参数不合说明结论与总分的规则', () => {
  assert.ok(RESULT_LABEL['REGRADE_UNAVAILABLE']!.includes('0066'));
  assert.equal(REGRADE_RESULT_LABEL['REGRADE_UNAVAILABLE'], RESULT_LABEL['REGRADE_UNAVAILABLE']);
  assert.ok(REGRADE_RESULT_LABEL['resolved']!.includes('学习服务'));
  assert.ok(REGRADE_RESULT_LABEL['INVALID_PARAMETER']!.includes('正确须满分'));
  assert.equal(REGRADE_RESULT_LABEL['FORBIDDEN'], QUEUE_RESULT_LABEL['FORBIDDEN']);
});
