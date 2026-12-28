// 判分后留着题目与作答、接着练下一条（specs/practice-keep-item）：渲染、选下一条的顺序、问不到时不提。全部合成数据。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';
import { PRACTICE, RETEST } from '../src/shell/copy.ts';
import { followingEntry, type EntryStatus, type EntryView } from '../src/practice/view.ts';

register('./tsx-loader.mjs', import.meta.url);
const { renderToStaticMarkup } = await import('react-dom/server');
const { createElement } = await import('react');
const { AnsweredItem } = await import('../src/practice/AnsweredItem.tsx');

const OPTIONS = [{ key: 'A', text: '【合成选项】甲' }, { key: 'B', text: '【合成选项】乙' }, { key: 'C', text: '【合成选项】丙' }];
const render = (item: unknown, answer: unknown, copy: unknown = PRACTICE): string =>
  renderToStaticMarkup(createElement(AnsweredItem, { item, answer, copy, testId: 'x' } as never));

test('选择题：题面与全部选项都在，只有自己选的带文字标记；没有任何表单控件', () => {
  for (const copy of [PRACTICE, RETEST]) {
    const html = render({ format: 'multi', stem: '【合成题面】', options: OPTIONS }, { choice: ['A', 'C'] }, copy);
    assert.match(html, /【合成题面】/);
    const rows = html.split('<li>').slice(1);
    assert.deepEqual(rows.map((r) => r.includes(copy.chosen)), [true, false, true]);
    assert.ok(!/<(input|textarea|button|form)/.test(html));
    assert.ok(!html.includes(copy.myAnswer));
  }
});

test('填空与简答：显示交上去的原文（转义）；简答题面分段', () => {
  const fill = render({ format: 'fill', stem: '【合成题面】' }, { text: '<b>41</b>' });
  assert.match(fill, new RegExp(PRACTICE.myAnswer));
  assert.match(fill, /data-item-text="answer">&lt;b&gt;41&lt;\/b&gt;</);
  const text = render({ format: 'text', stem: '材料\n设问', max_length: 300 }, { text: '第一行\n第二行' });
  assert.match(text, /<p>材料<\/p><p>设问<\/p>/);
  assert.match(text, /第一行\n第二行/);
});

test('富文本题面：题面与选项按富文本排版，不露出 LaTeX 原文', () => {
  const run = (latex: string) => [{ type: 'math', latex }];
  const html = render({ format: 'single', stem: '【合成】', options: OPTIONS.slice(0, 2),
                        rich: { stem: [{ type: 'paragraph', runs: run('x^2') }],
                                options: [{ key: 'A', content: run('\\dfrac{1}{2}') }, { key: 'B', content: run('y') }] } }, { choice: ['B'] });
  assert.ok(!html.includes('dfrac') && !html.includes('甲'));
  assert.match(html, /x²/);
});

const e = (id: string, status: EntryStatus): EntryView => ({ entry_id: id, node_id: null, node_name: null, cognitive_level: 'apply', source: 'wrong',
  status, round: 1, max_rounds: 3, next_round_at: null, waiting_reason: null });

test('下一条：先往后找能练的，后面没有再从头找；跳过不能练的与自己；都没有为 null', () => {
  const q = [e('a', 'due'), e('b', 'waiting'), e('c', 'closed'), e('d', 'due'), e('e', 'unavailable'), e('f', 'exhausted')];
  assert.equal(followingEntry(q, 'a'), 'd');
  assert.equal(followingEntry(q, 'd'), 'a', '后面没有能练的，从头找');
  assert.equal(followingEntry(q, 'c'), 'd');
  assert.equal(followingEntry(q, '不在列表里'), 'a');
  assert.equal(followingEntry([e('a', 'due'), e('b', 'waiting')], 'a'), null, '自己仍能练也不算下一条');
  assert.equal(followingEntry([], 'a'), null);
});

test('问下一条失败时只回 unknown：不跳登录页、不报错、不说“都练完了”', () => {
  const s = readFileSync(new URL('../src/practice/actions.ts', import.meta.url), 'utf8');
  const fn = /export async function followingPracticeAction[\s\S]*?\n\}/.exec(s)![0];
  assert.ok(!/\berr\(|redirect|uiError/.test(fn));
  assert.equal(fn.match(/kind: 'unknown'/g)?.length, 2);
  const c = readFileSync(new URL('../src/practice/PracticeItem.tsx', import.meta.url), 'utf8');
  assert.match(c, /following\?\.kind === 'none' && result\.entry\.status !== 'due'/, '这一条还能再练时不说都练完了');
});
