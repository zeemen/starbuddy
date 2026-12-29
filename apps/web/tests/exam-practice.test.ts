// 考试页上的再练条目（specs/exam-scope-practice）：按范围挑条目、取范围编号、开关关与不在范围的学科不发请求、失败时的显示。全部合成数据。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';
import { EXAM, EXAM_PRACTICE, PRACTICE } from '../src/shell/copy.ts';
import { entriesInScope, EXAM_PRACTICE_SUBJECT, pickQueue } from '../src/practice/view.ts';
import { pickExamScopeNodes } from '../src/trust/view.ts';

register('./tsx-loader.mjs', import.meta.url);
const { renderToStaticMarkup } = await import('react-dom/server');
const { ScopePractice } = await import('../src/practice/ScopePractice.tsx');

const S = '00000000-0000-4000-8000-00000000a001';
const id = (n: number) => `00000000-0000-4000-8000-00000000e00${n}`;
const wire = (n: number, node: string, status: string, over: Record<string, unknown> = {}) => ({
  entry_id: id(n), node_id: node, node_name: `（合成）${node.slice(-2)}`, cognitive_level: 'apply', source: 'wrong', status, round: 1, max_rounds: 3, next_round_at: null, ...over });
const QUEUE = { entries: [wire(1, 'MATH.SYN.N1', 'waiting', { next_round_at: '2026-12-30T10:00:00+08:00' }), wire(2, 'MATH.SYN.N1', 'due'), wire(3, 'MATH.SYN.N2', 'closed'),
                          wire(4, 'MATH.SYN.N2', 'exhausted'), wire(5, 'MATH.SYN.N2', 'unavailable'), wire(6, 'MATH.SYN.N9', 'due'), wire(7, 'math.bad', 'due')] };

test('挑条目：只要范围里的能练与在等的，能练的在前；编号不合口径的不列', () => {
  const got = entriesInScope(pickQueue(QUEUE)!, ['MATH.SYN.N1', 'MATH.SYN.N2', 'math.bad']);
  assert.deepEqual(got.map((e) => e.entry_id), [id(2), id(1)]);
  assert.deepEqual(entriesInScope(pickQueue(QUEUE)!, []), []);
});

test('范围编号：形状不对或看不到时为 null；学科对照只有数学与道法', () => {
  const body = { scope: { subject: 'aya', nodes: [{ id: 'MATH.SYN.N1', name: '甲' }, { id: 'MATH.SYN.GONE', name: null }] } };
  assert.deepEqual(pickExamScopeNodes(body), { subject: 'aya', nodeIds: ['MATH.SYN.N1', 'MATH.SYN.GONE'] });
  for (const bad of [null, { scope: null }, { scope: { subject: 1, nodes: [{ id: 'a', name: 'x' }] } }, { scope: { subject: 'aya', nodes: [{ name: 'x' }] } }]) {
    assert.equal(pickExamScopeNodes(bad), null);
  }
  assert.deepEqual(EXAM_PRACTICE_SUBJECT, { aya: 'math', zhixing: 'politics' });
});

test('渲染：开关关、语文、范围里没有、BFF 没开再练时整栏没有（前两种不发请求）；取不到时写暂时无法获取', async () => {
  const saved = { env: process.env['STARBUDDY_ENV'], p: process.env['STARBUDDY_PRACTICE'], fetch: globalThis.fetch };
  let calls: string[] = [];
  let reply = (): Response => new Response(JSON.stringify(QUEUE), { status: 200 });
  globalThis.fetch = (async (u: string | URL) => { calls.push(String(u)); return reply(); }) as typeof fetch;
  const show = async (subject = 'aya', nodeIds = ['MATH.SYN.N1']): Promise<string> => {
    const el = await ScopePractice({ session: { token: 'a'.repeat(64), csrf: 'b'.repeat(64) }, studentId: S, scope: { subject, nodeIds } } as never);
    return el ? renderToStaticMarkup(el) : '';
  };
  try {
    process.env['STARBUDDY_ENV'] = 'test';
    delete process.env['STARBUDDY_PRACTICE'];
    assert.equal(await show(), '');
    process.env['STARBUDDY_PRACTICE'] = 'practice';
    assert.equal(await show('wenli'), '');
    assert.deepEqual(calls, []);
    const html = await show();
    assert.deepEqual(calls, [`http://127.0.0.1:8787/bff/v0/students/${S}/practice/math`]);
    assert.ok(html.includes(EXAM_PRACTICE.heading) && html.includes(`/s/${S}/learn/math/practice/${id(2)}`));
    assert.equal(html.match(/<a /g)?.length, 1);
    assert.ok(!html.includes('MATH.'), '编号不进页面');
    assert.match(html, /2026-12-30 10:00/);
    assert.equal(await show('aya', ['MATH.SYN.N2']), '');
    reply = () => new Response('{"code":"NOT_FOUND"}', { status: 404 });
    assert.equal(await show(), '');
    reply = () => new Response('{"code":"PRACTICE_UNAVAILABLE"}', { status: 503 });
    assert.ok((await show()).includes(PRACTICE.unavailable));
    reply = () => new Response(JSON.stringify({ entries: [wire(2, 'MATH.SYN.N1', 'due', { node_name: null })] }), { status: 200 });
    calls = [];
    const noName = await show();
    assert.ok(noName.includes(EXAM.scopeAdjusted) && !noName.includes('MATH.'));
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.env === undefined) delete process.env['STARBUDDY_ENV']; else process.env['STARBUDDY_ENV'] = saved.env;
    if (saved.p === undefined) delete process.env['STARBUDDY_PRACTICE']; else process.env['STARBUDDY_PRACTICE'] = saved.p;
  }
});

test('只在学生本人的考试页取：家长那一侧不渲染', () => {
  const s = readFileSync(new URL('../src/trust/ExamPages.tsx', import.meta.url), 'utf8');
  assert.match(s, /const practiceScope = audience === 'student' && sr\.ok \? pickExamScopeNodes\(sr\.value\) : null;/);
  assert.equal(s.match(/<ScopePractice /g)?.length, 1);
});
