// 审核台查看作答原文（specs/review-answer-view PR 2）的前端：按钮出现的条件、原文按纯文本显示（含 <script> 的合成作答不被执行，
// 换行保留，不渲染 HTML）、页面加载时不取原文（只有点按钮的 server action 取）。组件级渲染用 react-dom/server
// （同 tests/rich-item.test.ts 的加载方式）。全部是合成数据（规则 8）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';
import { ANSWER_KINDS, ANSWER_KIND_LABEL, ANSWER_RESULT_LABEL, canViewAnswer, RESULT_LABEL, type TaskAnswer } from '../src/lib/review.ts';

register('./tsx-loader.mjs', import.meta.url);
const { renderToStaticMarkup } = await import('react-dom/server');
const { createElement } = await import('react');
const { AnswerText } = await import('../src/app/review/queue/[id]/AnswerText.tsx');

const render = (answer: TaskAnswer): string =>
  renderToStaticMarkup(createElement(AnswerText, { answer }) as Parameters<typeof renderToStaticMarkup>[0]);
const BASE: TaskAnswer = {
  task_id: '5c0e0000-0000-4000-8000-0000000000a3', subject: 'zhixing', item_id: 'SYN-ZX-ITEM-01', answered_at: '2026-10-15T10:00:00+00:00',
  kind: 'response_text', text: null, choice: null,
};
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8');

test('按钮只在本人已领取、尚未结案、来源是判分时出现', () => {
  assert.ok(canViewAnswer({ source_kind: 'grade_result', status: 'in_progress', assigned_to_me: true }));
  assert.ok(!canViewAnswer({ source_kind: 'grade_result', status: 'in_progress', assigned_to_me: false }));
  assert.ok(!canViewAnswer({ source_kind: 'grade_result', status: 'open', assigned_to_me: false }));
  assert.ok(!canViewAnswer({ source_kind: 'grade_result', status: 'resolved', assigned_to_me: true }));
  for (const k of ['skill_observation', 'error_attribution', 'claim', 'diagnosis_step', 'weekly_report'] as const) {
    assert.ok(!canViewAnswer({ source_kind: k, status: 'in_progress', assigned_to_me: true }), k);
  }
});

test('原文按纯文本显示：<script> 与 HTML 被转义、换行保留、不渲染 Markdown', () => {
  const text = '（合成作答）第一行\n<script>alert(1)</script>\n<b>加粗</b> **星号** <img src=x onerror=alert(1)>';
  const html = render({ ...BASE, text });
  assert.ok(!html.includes('<script>') && !html.includes('<b>') && !html.includes('<img'), html);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), html);
  assert.ok(html.includes('**星号**'));
  const pre = /<pre class="answer-text" data-testid="answer-text">([\s\S]*)<\/pre>/.exec(html);
  assert.ok(pre, html);
  assert.equal(pre![1]!.split('\n').length, 3);
  assert.ok(html.includes('SYN-ZX-ITEM-01') && html.includes('文字作答'));
  assert.ok(!/student/.test(html));
});

test('选择题显示所选选项；识别转写按文字显示；空原文不报错', () => {
  const c = render({ ...BASE, kind: 'response_choice', choice: ['A', '<i>C</i>'] });
  assert.ok(c.includes('选了：A、&lt;i&gt;C&lt;/i&gt;') && !c.includes('answer-text'), c);
  assert.ok(render({ ...BASE, kind: 'response_choice', choice: [] }).includes('（没有选）'));
  assert.ok(render({ ...BASE, kind: 'ocr_transcription', text: '（合成）识别' }).includes('拍照识别的文字'));
  assert.ok(render({ ...BASE, text: null }).includes('<pre class="answer-text" data-testid="answer-text"></pre>'));
  for (const k of ANSWER_KINDS) assert.ok(ANSWER_KIND_LABEL[k], k);
});

test('页面加载不取原文：详情页不调 taskAnswer，只有点按钮的 server action 取；组件不用 dangerouslySetInnerHTML', () => {
  const page = read('../src/app/review/queue/[id]/page.tsx');
  assert.ok(!page.includes('taskAnswer') && !page.includes('viewAnswerAction'));
  assert.ok(page.includes('canViewAnswer(t) ? <AnswerPanel task={t.id} />'));
  const panel = read('../src/app/review/queue/[id]/AnswerPanel.tsx');
  assert.ok(panel.startsWith("'use client';") && panel.includes('useActionState') && panel.includes('viewAnswerAction'));
  for (const f of ['../src/app/review/queue/[id]/AnswerPanel.tsx', '../src/app/review/queue/[id]/AnswerText.tsx']) {
    assert.ok(!read(f).includes('dangerouslySetInnerHTML'), f);
  }
  const actions = read('../src/app/review/actions.ts');
  const fn = actions.slice(actions.indexOf('export async function viewAnswerAction'), actions.indexOf('export async function resolveTaskAction'));
  assert.ok(fn.includes('isTaskId(task)') && fn.includes('taskAnswer(who, task)'));
  assert.ok(!/revalidatePath|console\.|redirect\(/.test(fn), '查看原文不 revalidate、不打日志、不跳转（原文不进地址栏）');
});

test('提示语：查看成功写明“本次查看已记录”；0065 未执行有提示；规则类错误说明只能看自己领取的', () => {
  assert.equal(ANSWER_RESULT_LABEL['viewed'], '本次查看已记录');
  assert.ok(RESULT_LABEL['ANSWER_VIEW_UNAVAILABLE'] && ANSWER_RESULT_LABEL['ANSWER_VIEW_UNAVAILABLE']);
  assert.ok(ANSWER_RESULT_LABEL['RULE_VIOLATION']!.includes('自己领取'));
});
