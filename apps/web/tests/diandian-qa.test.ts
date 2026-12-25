// 点点按钮式问答（specs/t5-tutoring 第四节）的单测与静态检查：
//   - 开关：默认关；只在 dev / test 可开；讲某个功能的问答只在那个功能打开时出现；
//   - 固定问答：15 条，与登记表点点的 faq 逐字相同；过点点口径的禁语扫描（platform 口径与禁用推断词表在 tests/shell.test.ts）；
//   - “今天先做什么”：只引第一项与它已有的理由；判断句带 data-claim-id；没有理由照实说；空、部分缺、取不到、没有跨科列表各有确定的回答；
//   - 不连模型、不直连后端、不写浏览器存储、不记事件。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DIANDIAN_QA_FEATURE, diandianQaEnabled, faqIds } from '../src/entry/qa-features.ts';
import type { OrderedTask, Today } from '../src/lib/shell-api.ts';
import { ALL_DIANDIAN_QA_COPY, ALL_SHELL_COPY, CONTENT_RATIONALE, DIANDIAN_FAQ, DIANDIAN_QA, TODAY_ORCH, TODAY_ORCH_KIND } from '../src/shell/copy.ts';

register('./tsx-loader.mjs', import.meta.url);
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { TodayAnswer } = await import('../src/entry/TodayAnswer.tsx');

const WEB = fileURLToPath(new URL('..', import.meta.url));
const ROOT = join(WEB, '../..');
const read = (p: string): string => readFileSync(join(WEB, p), 'utf8');
const S = '59000000-0000-4000-8000-0000000000c1';
const ENTRY = '59000000-0000-4000-8000-000000000106';
const CLAIM = '59000000-0000-4000-8000-0000000000aa';

test('开关：默认关，只认 diandian_qa，staging、pilot、生产一律关', () => {
  assert.equal(diandianQaEnabled({}), false);
  for (const env of ['dev', 'test']) assert.equal(diandianQaEnabled({ STARBUDDY_ENV: env, STARBUDDY_DIANDIAN_QA: DIANDIAN_QA_FEATURE }), true, env);
  assert.equal(diandianQaEnabled({ STARBUDDY_ENV: 'test', STARBUDDY_DIANDIAN_QA: 'qa' }), false);
  for (const env of ['staging', 'pilot', 'production', '']) {
    assert.equal(diandianQaEnabled({ STARBUDDY_ENV: env, STARBUDDY_DIANDIAN_QA: DIANDIAN_QA_FEATURE }), false, env);
  }
});

test('讲某个功能的问答只在那个功能打开时出现', () => {
  const base = ['start', 'star', 'star_lit', 'rest', 'subjects', 'who'];
  const on = (e: Record<string, string>) => faqIds({ STARBUDDY_ENV: 'test', ...e }).filter((id) => !base.includes(id));
  assert.deepEqual(faqIds({ STARBUDDY_ENV: 'test' }), base);
  assert.deepEqual(on({ STARBUDDY_PRACTICE: 'practice' }), ['practice', 'hint', 'review']);
  assert.deepEqual(on({ STARBUDDY_RETEST_UI: 'retest' }), ['retest', 'review']);
  assert.deepEqual(on({ STARBUDDY_LESSON: 'lesson' }), ['lesson']);
  assert.deepEqual(on({ STARBUDDY_LESSON: 'lesson', STARBUDDY_PRACTICE: 'practice' }), ['practice', 'hint', 'lesson', 'review', 'quota']);
  assert.deepEqual(on({ STARBUDDY_DIAGNOSIS_UI: 'diagnosis' }), ['diagnosis']);
  assert.deepEqual(on({ STARBUDDY_TRUST_UI: 'why' }), ['why']);
  assert.deepEqual(on({ STARBUDDY_TRUST_UI: 'dispute' }), []);   // “我不同意”在“为什么”页里：只开 dispute 时没有路走到
  assert.deepEqual(on({ STARBUDDY_TRUST_UI: 'why,dispute' }), ['why', 'dispute']);
});

test('固定问答 15 条，与登记表点点的 faq 逐字相同；全部并入壳文案', () => {
  const reg = readFileSync(join(ROOT, 'packages/personas/registry.yaml'), 'utf8');
  const persona = /persona_id: diandian[\s\S]*?(?=\n {2}- persona_id:)/.exec(reg)![0];
  const faq = [...persona.matchAll(/^ {6}- \{ id: (\w+), q: "([^"]+)", a: "([^"]+)" \}$/gm)].map(([, id, q, a]) => ({ id, q, a }));
  assert.equal(faq.length, 15);
  assert.deepEqual(DIANDIAN_FAQ.map((f) => ({ ...f })), faq);
  assert.equal(new Set(DIANDIAN_FAQ.map((f) => f.id)).size, 15);
  for (const s of ALL_DIANDIAN_QA_COPY) assert.ok(ALL_SHELL_COPY.includes(s), s);
  for (const f of DIANDIAN_FAQ) assert.ok(!/[？?]/.test(f.a), `${f.id}：回答里不反问`);
});

test('点点口径的禁语扫描通过，扫描确实能命中', () => {
  const probe = '你数学明显比语文强';
  const r = spawnSync('python3', ['-m', 'personas.guard', 'scan', '--persona', 'diandian', '--stdin-json'], {
    cwd: ROOT, input: JSON.stringify([...ALL_DIANDIAN_QA_COPY, probe]), encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(ROOT, 'packages') },
  });
  const out = JSON.parse(r.stdout) as { results: { hits: unknown[] }[] };
  assert.equal(out.results.length, ALL_DIANDIAN_QA_COPY.length + 1);
  assert.ok(out.results.at(-1)!.hits.length > 0, '探针应命中');
  assert.deepEqual(out.results.slice(0, -1).filter((x) => x.hits.length > 0), []);
});

const task = (t: Partial<OrderedTask>): OrderedTask => ({
  subject: 'math', kind: 'practice', node_id: 'MATH.SYN', node_name: '合成知识点', estimated_minutes: 8, source: 'practice', entry_id: ENTRY, rationale: null, ...t });
const render = (today: Today | null, orch = true): string => renderToStaticMarkup(createElement(TodayAnswer, { today, studentId: S, orch }));
const withItems = (items: OrderedTask[], partial = false): Today => ({ student_id: S, subjects: [], ordered: { items, truncated_count: 0, partial } });

test('今天先做什么：只说第一项；判断句带 data-claim-id，内容类理由是固定短句，没有理由照实说', () => {
  const claim = render(withItems([
    task({ rationale: { kind: 'claim', claim_id: CLAIM, text: '合成判断句', confidence_band: 'strong' } }),
    task({ node_name: '第二项', kind: 'verify' }),
  ]));
  assert.match(claim, new RegExp(`<span data-claim-id="${CLAIM}">合成判断句</span>`));
  assert.ok(claim.includes(DIANDIAN_QA.todayLead) && claim.includes('合成知识点') && claim.includes(TODAY_ORCH_KIND['practice']!));
  for (const s of ['第二项', DIANDIAN_QA.todayNoReason, 'strong', 'MATH.SYN']) assert.ok(!claim.includes(s), s);
  const content = render(withItems([task({ rationale: { kind: 'content', code: 'high_exam_weight' } })]));
  assert.ok(content.includes(CONTENT_RATIONALE['high_exam_weight']!) && !content.includes(DIANDIAN_QA.todayNoReason));
  const none = render(withItems([task({})]));
  assert.ok(none.includes(DIANDIAN_QA.todayNoReason) && !none.includes('data-claim-id'));
  assert.match(none, new RegExp(`href="/s/${S}/learn/math"`));
});

test('今天先做什么：空、部分缺、取不到、没有跨科列表都有确定的回答', () => {
  assert.ok(render(withItems([])).includes(TODAY_ORCH.empty));
  const partial = render(withItems([], true));
  assert.ok(partial.includes(TODAY_ORCH.partial) && !partial.includes(TODAY_ORCH.empty), '有来源没取到时不说“没有要做的”');
  assert.ok(render(null).includes(TODAY_ORCH.unavailable));
  assert.ok(render({ student_id: S, subjects: [], ordered: null }).includes(TODAY_ORCH.unavailable));
  for (const html of [render({ student_id: S, subjects: [] }), render(withItems([task({})]), false)]) {
    assert.ok(html.includes(DIANDIAN_QA.todayPage) && html.includes(`href="/s/${S}/today"`) && !html.includes('合成知识点'));
  }
});

test('action 先过开关、CSRF 与本人核对再读今日计划；三个文件不写浏览器存储、不记事件、不直连后端', () => {
  const action = read('src/entry/qa-actions.tsx');
  const at = (s: string) => { const i = action.indexOf(s, action.indexOf('export async function')); assert.ok(i > 0, s); return i; };
  assert.ok(at('diandianQaEnabled()') < at('actionSession(csrf)') && at('actionSession(csrf)') < at('pageSession()'));
  assert.ok(at("ps.me.account_kind !== 'student' || ps.me.student_id !== student") < at('fetchToday(s, student)'));
  for (const p of ['src/entry/qa-actions.tsx', 'src/entry/QaPanel.tsx', 'src/entry/TodayAnswer.tsx']) {
    const code = read(p).replace(/^\/\/.*$/gm, '');
    assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|\bfetch\(|postEvent|internal\/v1|LEARNING_/.test(code), p);
    assert.ok(!/[一-鿿]/.test(code), `${p}：文字只从 copy.ts 取`);
  }
});
