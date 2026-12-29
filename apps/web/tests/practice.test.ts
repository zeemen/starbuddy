// 错题再练学生端页面（specs/practice-loop-stage1 PR 4）的单测与静态检查：
//   - 开关：默认关；只在 dev / test 可开；关时 BFF 客户端不发任何请求（按 404 返回），页面与 server action 在读会话之前先过开关；
//   - 不直连学习服务：前端源码里没有学习服务的地址、内部接口路径与令牌；再练的 BFF 调用只在 src/lib/practice-api.ts 的 call 一处 fetch；
//   - 不渲染内部字段：视图只挑白名单字段（题目引用、复测标记、同族限定标记、空原因编码、掌握、置信度、证据 ID、错因一律丢弃）；
//     待复核不给结论；票据只在组件内存，不进 DOM；
//   - 错误映射：402（宵禁、额度）、409、410、422、429、503 → 页面编码；结果未知与限流时原样再发首次作答快照（控件禁用）；
//   - 列表的知识节点编号不合口径只隐藏那一格；学生壳回跳白名单的再练段只在数学、道法之后；
//   - 文案：已并入壳文案（禁语、禁用推断词表、比较营销词表的扫描在 tests/shell.test.ts）；
//     条目来源（“上次没做对”一类）是纯占位、不附提示（lessons 待人确认 9 的默认）；不出现“粗心”、错因、掌握类词；
//   - 家长端不引用再练；入口组件开关关时返回 null。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALL_PRACTICE_COPY, ALL_SHELL_COPY, PRACTICE, PRACTICE_AFTER, PRACTICE_CHAT, PRACTICE_CHAT_ERROR, PRACTICE_ERROR, PRACTICE_LEVEL, PRACTICE_SOURCE, PRACTICE_STATUS, PRACTICE_VERDICT,
} from '../src/shell/copy.ts';
import { isPracticeSubject, PRACTICE_SUBJECTS, practiceEnabled } from '../src/practice/features.ts';
import {
  AFTER_STATUSES, chatError, chatMessage, chatRoom, CHAT_STATUSES, replySentences, ENTRY_STATUSES, pickChat, keepsTicket, LEVELS, needsNewItem, stopsItem, pickAnswer, pickNodeName, pickHint, pickNext, pickQueue, resubmitsSnapshot, shanghaiMinute, uiError, VERDICTS,
  type UiError,
} from '../src/practice/view.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : [p];
});
const src = files(join(WEB, 'src')).map((p) => ({ path: relative(WEB, p), text: readFileSync(p, 'utf8') }));
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');

const S = '00000000-0000-4000-8000-00000000a001';
const E1 = '00000000-0000-4000-8000-00000000e001';
const E2 = '00000000-0000-4000-8000-00000000e002';
const TICKET = `sbp1.${'A'.repeat(40)}`;

const wireEntry = (over: Record<string, unknown> = {}) => ({
  entry_id: E1, node_id: 'MATH.SYN.N1', cognitive_level: 'apply', source: 'wrong', status: 'due', round: 1, max_rounds: 3,
  next_round_at: null, empty_reason: null, ...over,
});

// ---------------------------------------------------------------- 开关

test('开关：默认关；只在 dev / test 可开；staging、pilot、生产一律关；再练学科只有数学与道法', () => {
  assert.equal(practiceEnabled({}), false);
  assert.equal(practiceEnabled({ STARBUDDY_ENV: 'test' }), false);
  assert.equal(practiceEnabled({ STARBUDDY_ENV: 'test', STARBUDDY_PRACTICE: 'practice' }), true);
  assert.equal(practiceEnabled({ STARBUDDY_ENV: 'dev', STARBUDDY_PRACTICE: ' practice ' }), true);
  assert.equal(practiceEnabled({ STARBUDDY_ENV: 'test', STARBUDDY_PRACTICE: 'practise' }), false);
  assert.equal(practiceEnabled({ STARBUDDY_ENV: 'staging', STARBUDDY_PRACTICE: 'practice' }), true);  // LT-01
  for (const env of ['pilot', 'production', '']) {
    assert.equal(practiceEnabled({ STARBUDDY_ENV: env, STARBUDDY_PRACTICE: 'practice' }), false, env);
  }
  assert.deepEqual([...PRACTICE_SUBJECTS], ['math', 'politics']);
  for (const s of ['chinese', 'english', 'aya', '../x', '']) assert.equal(isPracticeSubject(s), false, s);
});

test('开关关时 BFF 客户端不发任何请求（按 404 返回）；打开后只请求 BFF 的再练路由；学生、学科、条目不合格也不发请求', async () => {
  const saved = { env: process.env['STARBUDDY_ENV'], p: process.env['STARBUDDY_PRACTICE'], fetch: globalThis.fetch };
  const calls: string[] = [];
  globalThis.fetch = (async (u: string | URL) => {
    calls.push(String(u));
    return new Response('{"code":"QUOTA_UNAVAILABLE","reason":"curfew"}', { status: 402 });
  }) as typeof fetch;
  const OFF = { ok: false, status: 404, code: 'NOT_FOUND', reason: null };
  try {
    const api = await import('../src/lib/practice-api.ts');
    const s = { token: 'a'.repeat(64), csrf: 'b'.repeat(64) };
    process.env['STARBUDDY_ENV'] = 'test';
    delete process.env['STARBUDDY_PRACTICE'];
    assert.deepEqual(await api.fetchPracticeQueue(s, S, 'math'), OFF);
    assert.deepEqual(await api.nextPracticeItem(s, S, 'math', E1), OFF);
    assert.deepEqual(await api.answerPractice(s, S, 'math', TICKET, { choice: ['A'] }), OFF);
    assert.deepEqual(await api.hintPractice(s, S, 'math', TICKET, 0), OFF);
    assert.deepEqual(await api.chatPractice(s, S, 'math', TICKET, '（合成）', null), OFF);
    process.env['STARBUDDY_ENV'] = 'pilot';
    process.env['STARBUDDY_PRACTICE'] = 'practice';
    assert.deepEqual(await api.fetchPracticeQueue(s, S, 'math'), OFF, 'pilot 以上开关一律关（LT-01 起 staging 可开）');
    process.env['STARBUDDY_ENV'] = 'test';
    assert.deepEqual(await api.fetchPracticeQueue(s, '../admin', 'math'), OFF);
    assert.deepEqual(await api.fetchPracticeQueue(s, S, 'chinese'), OFF);
    assert.deepEqual(await api.nextPracticeItem(s, S, 'math', 'x/../y'), OFF);
    assert.deepEqual(calls, []);
    assert.deepEqual(await api.fetchPracticeQueue(s, S, 'math'), { ok: false, status: 402, code: 'QUOTA_UNAVAILABLE', reason: 'curfew' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0], `http://127.0.0.1:8787/bff/v0/students/${S}/practice/math`);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.env === undefined) delete process.env['STARBUDDY_ENV']; else process.env['STARBUDDY_ENV'] = saved.env;
    if (saved.p === undefined) delete process.env['STARBUDDY_PRACTICE']; else process.env['STARBUDDY_PRACTICE'] = saved.p;
  }
});

test('BFF 客户端：只有 call 一处 fetch，先过开关；作答请求体只有 {ticket, answer} 与学生选了才带的把握度（幂等键、usage_id、purpose、channel 都不由前端给）', () => {
  const api = code(read('src/lib/practice-api.ts'));
  assert.equal(api.match(/fetch\(/g)?.length, 1);
  assert.match(api, /async function call<T>\([^)]*\)[^{]*\{\n\s+if \(!practiceEnabled\(\)\) return OFF;/);
  assert.match(api, /\$\{bffBaseUrl\(\)\}\/bff\/v0\/students\/\$\{student\}\/practice\/\$\{subject\}\$\{tail\}/);
  assert.match(api, /'POST', '\/answer', \{ ticket, answer, \.\.\.\(selfReport === null \? \{\} : \{ self_report: selfReport \}\) \}\)/);
  assert.match(api, /'POST', '\/hint', \{ ticket, level \}\)/);
  assert.match(api, /'POST', '\/chat', \{ ticket, message, \.\.\.\(history === null \? \{\} : \{ history \}\) \}\)/);
  assert.ok(!/idempotency|usage_id|purpose|channel/.test(api));
});

test('不直连学习服务：前端源码没有学习服务的地址、内部接口与令牌；再练路由只在 practice-api 里出现', () => {
  for (const f of src) {
    assert.ok(!/\/internal\/v1|LEARNING_|BFF_LEARNING|learning-client|practice-internal/.test(code(f.text)), f.path);
  }
  // 复测与验证题（specs/retest-delivery-kge05）的 BFF 客户端 src/lib/retest-api.ts 同一写法（路径段是 /retest/），另在 tests/retest.test.ts 核对
  for (const f of src.filter((x) => /\.(tsx?)$/.test(x.path) && x.path !== 'src/lib/practice-api.ts' && x.path !== 'src/lib/retest-api.ts')) {
    assert.ok(!/\/practice\/\$\{subject\}\$\{tail\}|\/entries\/|['"`]\/answer['"`]/.test(code(f.text)), f.path);
  }
  // 再练的组件、页面与 action 不自己发请求，只经 practice-api（服务端）与 server action（客户端组件）
  for (const f of src.filter((x) => x.path.startsWith('src/practice/'))) {
    assert.ok(!/\bfetch\(|XMLHttpRequest|EventSource|WebSocket|lib\/(bff|shell-api|trust-api)\.ts/.test(code(f.text)), f.path);
  }
  assert.match(read('src/practice/PracticeItem.tsx'), /^'use client';/);
  assert.ok(!/practice-api/.test(code(read('src/practice/PracticeItem.tsx'))), '客户端组件不引用服务端客户端');
});

// ---------------------------------------------------------------- 视图：只挑白名单字段

test('列表：每条只取白名单字段，内部字段（原题引用、复测、同族、空原因）与多出来的字段一律丢弃；任何一条不合格整页不给', () => {
  const raw = { subject: 'math', entries: [wireEntry({ source_item_ref: 'aya:item-1', retest_due: true, same_family_only: true, p_mastery: 0.4,
                                                       evidence_ids: ['x'], error_category: 'aya:sign', confidence: 0.9 }),
                                           wireEntry({ entry_id: E2, status: 'waiting', round: 2, next_round_at: '2026-12-01T10:00:00+08:00' }),
                                           wireEntry({ entry_id: E2, status: 'unavailable', empty_reason: 'no_admitted_candidate' })] };
  const out = pickQueue(raw)!;
  assert.equal(out.length, 3);
  for (const e of out) {
    assert.deepEqual(Object.keys(e).sort(), ['cognitive_level', 'entry_id', 'max_rounds', 'next_round_at', 'node_id', 'node_name', 'round', 'source', 'status',
                                          'waiting_reason']);
  }
  assert.ok(!JSON.stringify(out).includes('no_admitted_candidate'));
  for (const bad of [{ status: 'mastered' }, { cognitive_level: 'genius' }, { source: 'careless' }, { round: 0 },
                     { next_round_at: 'tomorrow' }, { entry_id: 'E1' }]) {
    assert.equal(pickQueue({ entries: [wireEntry(), wireEntry(bad)] }), null, JSON.stringify(bad));
  }
  assert.equal(pickQueue({ entries: 'x' }), null);
  assert.deepEqual(pickQueue({ subject: 'math', entries: [] }), []);
});

test('列表：知识节点编号不合前端口径时只隐藏这一行的编号（node_id 置 null），这一行其余字段与别的行照常；页面上这一格不放 data-value', () => {
  for (const node of ['x', 'math.syn.n1', 'MATH', '<b>MATH.SYN</b>', 42, null, undefined]) {
    const out = pickQueue({ entries: [wireEntry(), wireEntry({ entry_id: E2, node_id: node, status: 'waiting', round: 2, next_round_at: '2026-12-01T10:00:00+08:00' })] });
    assert.ok(out, String(node));
    assert.equal(out.length, 2);
    assert.equal(out[0]!.node_id, 'MATH.SYN.N1');
    assert.deepEqual(out[1], { entry_id: E2, node_id: null, node_name: null, cognitive_level: 'apply', source: 'wrong', status: 'waiting', round: 2,
                               max_rounds: 3, next_round_at: '2026-12-01T10:00:00+08:00', waiting_reason: null }, String(node));
  }
  const pages = code(read('src/practice/PracticePages.tsx'));
  assert.match(pages, /\{e\.node_name \? <span data-value="node-name">\{e\.node_name\}<\/span>\s*: e\.node_id \? <span data-value="node">\{e\.node_id\}<\/span> : null\}/);
  assert.ok(!/data-entry-source/.test(pages), '条目来源不另放进 DOM 属性');
});

test('列表：知识点名（specs/practice-retest-list-polish）——有名称用名称；名称不合格（空、过长、含控制字符、不是字符串）或编号不合口径时为 null', () => {
  const one = (o: Record<string, unknown>) => pickQueue({ entries: [wireEntry(o)] })![0]!;
  assert.equal(one({ node_name: '（合成）一次函数的图像' }).node_name, '（合成）一次函数的图像');
  for (const bad of ['', 'x'.repeat(101), '名称\n换行', '\u0000', 42, null, undefined, ['数组']]) {
    const e = one({ node_name: bad });
    assert.equal(e.node_name, null, JSON.stringify(bad));
    assert.equal(e.node_id, 'MATH.SYN.N1', '名称不合格只影响名称，不影响编号与这一行');
  }
  assert.equal(one({ node_id: 'bad node', node_name: '（合成）名称' }).node_name, null, '编号不合口径时名称也不显示');
  assert.equal(pickNodeName('x'.repeat(100)), 'x'.repeat(100));
  // 更早的 BFF 不带 node_name 这个键（接口定义里写明）：缺键当作空，这一行照常
  const { node_name: _drop, ...old } = wireEntry({}) as Record<string, unknown>;
  assert.ok(!('node_name' in old));
  const e = pickQueue({ entries: [old] })![0]!;
  assert.equal(e.node_name, null, '缺键当作空');
  assert.equal(e.node_id, 'MATH.SYN.N1', '其余字段不受影响');
});

test('列表在手机宽度按卡片排列：每格带列名（data-label 取表头同一条文案），显式 role 保住表格语义；样式只在 767px 以下生效', () => {
  for (const [file, cols] of [['src/practice/PracticePages.tsx', ['colSource', 'colNode', 'colLevel', 'colStatus', 'colRound']],
                               ['src/retest/RetestPages.tsx', ['colKind', 'colNode', 'colLevel', 'colStatus']]] as const) {
    const page = code(read(file));
    assert.match(page, /className="trust-table practice-table card-table"[^>]*role="table"/, file);
    assert.match(page, /<thead role="rowgroup">/, file);
    assert.match(page, /<tbody role="rowgroup">/, file);
    const prefix = file.includes('practice') ? 'PRACTICE' : 'RETEST';
    for (const c of cols) {
      assert.match(page, new RegExp(`<th scope="col" role="columnheader">\\{${prefix}\\.${c}\\}</th>`), `${file} 表头 ${c}`);
      assert.match(page, new RegExp(`<td role="cell" data-label=\\{${prefix}\\.${c}\\}>`), `${file} 格子 ${c}`);
    }
    assert.equal((page.match(/<td role="cell" data-label=/g) ?? []).length, cols.length, `${file}：每个格子都带列名`);
  }
  const css = read('src/app/globals.css');
  const narrow = css.slice(css.indexOf('@media (max-width: 767px) {'));
  const block = narrow.slice(0, narrow.indexOf('\n}\n'));
  for (const rule of ['.card-table thead {', '.card-table, .card-table tbody, .card-table tr, .card-table td { display: block;',
                      '.card-table td::before { content: attr(data-label);']) {
    assert.ok(block.includes(rule), `窄屏样式里有 ${rule}`);
  }
  assert.equal(css.replace(block, '').includes('.card-table'), false, '卡片样式只在窄屏生效');
});

test('取题：只取题面（format、stem、options）与票据；题目引用与同族标记丢弃；不可用时不带空原因编码；条目对不上或票据不对整题不给', () => {
  const ready = { status: 'ready', entry_id: E1, round: 1, item_ref: 'aya:item-9', same_family_only: true, expires_at: '2026-10-06T10:00:00Z',
                  item: { format: 'single', stem: '（合成）题干', options: [{ key: 'A', text: '甲', answer: true }, { key: 'B', text: '乙' }], answer: 'A',
                          solution: '（合成）解析' }, ticket: TICKET };
  const v = pickNext(ready, E1)!;
  assert.equal(v.kind, 'ready');
  assert.ok(v.kind === 'ready');
  assert.deepEqual(v.ready, { entry_id: E1, round: 1, ticket: TICKET, hints: false, chat: false, item: { format: 'single', stem: '（合成）题干', options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] } });
  assert.ok(!/item_ref|aya:item|same_family|answer|solution|expires/.test(JSON.stringify(v)));
  assert.deepEqual(pickNext({ status: 'unavailable', empty_reason: 'all_excluded' }, E1), { kind: 'empty' });
  assert.equal((pickNext({ ...ready, hints: true }, E1) as { ready: { hints: boolean } }).ready.hints, true);
  assert.equal((pickNext({ ...ready, hints: 'yes' }, E1) as { ready: { hints: boolean } }).ready.hints, false, '只认 true');
  assert.equal((pickNext({ ...ready, chat: true }, E1) as { ready: { chat: boolean } }).ready.chat, true);
  assert.equal((pickNext({ ...ready, chat: 'yes' }, E1) as { ready: { chat: boolean } }).ready.chat, false, '只认 true');
  assert.equal(pickNext(ready, E2), null);
  assert.equal(pickNext({ ...ready, ticket: 'pt1.raw.learning.ticket' }, E1), null, '学习服务的原票据不该到前端');
  assert.equal(pickNext({ ...ready, item: { format: 'fill', stem: 'x', options: [{ key: 'A', text: '甲' }] } }, E1), null);
  assert.equal(pickNext({ ...ready, item: { format: 'single', stem: 'x' } }, E1), null);
  assert.deepEqual((pickNext({ ...ready, item: { format: 'fill', stem: 'x' } }, E1) as { ready: { item: unknown } }).ready.item, { format: 'fill', stem: 'x' });
});

test('作答结果：只有判分结论与条目新状态；待复核（pending_review 或 needs_review）不给结论；掌握、置信度、证据 ID、错因一律丢弃', () => {
  const entry = { entry_id: E1, status: 'closed', round: 1, next_round_at: null };
  const view = { ...entry, waiting_reason: null };
  const r = pickAnswer({ verdict: 'correct', entry: { ...entry, mastery: 0.9 }, evidence_ids: ['x'], confidence: 0.8, error_category: 'aya:sign',
                         p_mastery: 0.7, explanation: '（合成）' }, E1)!;
  assert.deepEqual(r, { verdict: 'correct', pending_review: false, entry: view });
  assert.deepEqual(pickAnswer({ verdict: 'incorrect', pending_review: true, entry }, E1), { verdict: null, pending_review: true, entry: view });
  assert.deepEqual(pickAnswer({ verdict: 'needs_review', entry }, E1), { verdict: null, pending_review: true, entry: view });
  assert.equal(pickAnswer({ verdict: 'great', entry }, E1), null);
  assert.equal(pickAnswer({ verdict: 'correct', pending_review: false, entry }, E1), null);
  assert.equal(pickAnswer({ verdict: 'correct', entry: { ...entry, status: 'unavailable' } }, E1), null);
  assert.equal(pickAnswer({ verdict: 'correct', entry }, E2), null, '条目对不上');
});

test('对话回话：四种状态都要有文字、剩余条数与历史；缺一或越界整条不要；多出来的字段丢弃', () => {
  const ok = { status: 'reply', text: '先看 $x^2$ 这一项', remaining: 9, history: `sbc1.${'A'.repeat(40)}`, usage_id: 'u' };
  assert.deepEqual(pickChat(ok), { status: 'reply', runs: [{ type: 'text', text: '先看 ' }, { type: 'math', latex: 'x^2' }, { type: 'text', text: ' 这一项' }],
                                   remaining: 9, history: ok.history });
  for (const status of CHAT_STATUSES) assert.equal(pickChat({ ...ok, status })!.status, status);
  assert.equal(pickChat({ ...ok, remaining: 0 })!.remaining, 0);
  assert.ok(pickChat({ ...ok, text: '𠮷'.repeat(400) }), '按字符计');
  for (const bad of [{ status: 'ok' }, { text: '' }, { text: ' ' }, { text: 1 }, { text: '长'.repeat(401) }, { remaining: -1 }, { remaining: 10 }, { remaining: 1.5 },
                     { remaining: '9' }, { history: '' }, { history: 'pt1.AAAA' }, { history: `sbc1.${'A'.repeat(12000)}` }, { history: undefined }]) {
    assert.equal(pickChat({ ...ok, ...bad }), null, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(pickChat(null), null);
});

test('引老师的一句话（specs/tutor-quote）：按句拆、公式不拆、拼回去逐字相同；消息以引用开头，自己写的可以不写；整条不超过上限；只引进输入框，不自动发', () => {
  const t = (text: string) => ({ type: 'text' as const, text });
  const m = { type: 'math' as const, latex: 'x^2' };
  const runs = [t('开口方向由 '), m, t(' 前面的数决定。你写的「先看 3。」，再看哪个数？')];
  const got = replySentences(runs);
  assert.deepEqual(got, [[t('开口方向由 '), m, t(' 前面的数决定。')], [t('你写的「先看 3。」，再看哪个数？')]]);
  assert.deepEqual(replySentences([t('只有一句')]), [[t('只有一句')]]);
  assert.deepEqual(replySentences([t('先看这一项。'), m]), [[t('先看这一项。')], [m]]);
  const q = PRACTICE_CHAT.quoted;
  assert.equal(chatMessage(q, got[0]!, ''), '我没看懂你这句话：开口方向由 $x^2$ 前面的数决定。');
  assert.equal(chatMessage(q, got[0]!, ' 前面没有数 '), '我没看懂你这句话：开口方向由 $x^2$ 前面的数决定。\n前面没有数');
  assert.equal(chatMessage(q, null, ' 不会 '), '不会');
  assert.equal(chatMessage(q, null, ' '), '');
  assert.equal(chatRoom(q, null), 200);
  for (const s of [got[0]!, [t('长'.repeat(120))]]) assert.equal([...chatMessage(q, s, '字'.repeat(chatRoom(q, s)))].length, 200);
  const chat = code(read('src/practice/TutorChat.tsx'));
  assert.match(chat, /quotable: r\.chat\.status === 'reply'/, '固定的话与转介话术不给引');
  assert.match(chat, /type="button" disabled=\{locked \|\| asking \|\| disabled\} aria-describedby=\{`\$\{ids\.input\}-\$\{k\}`\} onClick=\{\(\) => pick\(s\)\}/);
  assert.equal(chat.match(/chatPracticeAction\(/g)?.length, 1, '只有提交表单时才发');
});

test('对话的失败：不知道收下没有的锁住原样再发；宵禁、票据、条目沿用作答的编码；其余各自结束这段对话', () => {
  const e = (status: number, code: string, reason: string | null = null) => chatError({ ok: false, status, code, reason });
  for (const [s, c] of [[503, 'UPSTREAM_UNAVAILABLE'], [503, 'UNAVAILABLE'], [503, 'SUBJECT_BUSY'], [429, 'RATE_LIMITED']] as const) assert.equal(e(s, c), 'retry', c);
  assert.equal(e(503, 'PRACTICE_UNAVAILABLE'), 'unavailable', '确定失败，不要再发');
  assert.equal(e(409, 'CHAT_LIMIT'), 'limit');
  assert.equal(e(409, 'CHAT_OUT_OF_SYNC'), 'broken');
  assert.equal(e(422, 'CHAT_HISTORY_INVALID'), 'broken');
  assert.equal(e(409, 'HINT_FIRST'), 'hint_first');
  assert.equal(e(409, 'CHAT_NOT_ALLOWED'), 'unavailable');
  assert.equal(e(402, 'QUOTA_UNAVAILABLE', 'curfew'), 'curfew');
  assert.equal(e(402, 'QUOTA_UNAVAILABLE', 'daily_limit_reached'), 'quota');
  assert.equal(e(402, 'QUOTA_UNAVAILABLE', 'no_entitlement'), 'quota');
  assert.equal(e(410, 'TICKET_EXPIRED'), 'expired');
  assert.equal(e(409, 'TICKET_USED'), 'ticket_used');
  assert.equal(e(409, 'PRACTICE_NOT_DUE'), 'not_due');
  assert.equal(e(401, 'UNAUTHENTICATED'), 'login');
  assert.equal(e(404, 'NOT_FOUND'), 'not_found');
});

test('对话页面：AI 披露与到上限的两句是登记原文；一直写着是 AI；双方的话按题面处理；票据与历史只在内存；作答前先看完提示、作答后没做对才有', () => {
  const registry = readFileSync(join(WEB, '../../packages/personas/registry.yaml'), 'utf8');
  assert.ok(registry.includes(`disclosure: { text: "${PRACTICE_CHAT.disclosure}", source: "阿鸦 `), '登记表里阿鸦的披露原文');
  const lines = readFileSync(join(WEB, '../../adapters/aya/src/core/chat-check.ts'), 'utf8');
  assert.ok(lines.includes(`limit_before: "${PRACTICE_CHAT.limitBefore}"`));
  assert.ok(lines.includes(`limit_after: "${PRACTICE_CHAT.limitAfter}"`));
  const chat = code(read('src/practice/TutorChat.tsx'));
  assert.match(chat, /<h3 id=\{ids\.heading\}>\{C\.heading\}<\/h3>\n\s+<p className="muted"><span data-testid="practice-chat-ai">\{C\.disclosure\}/);
  assert.match(chat, /data-item-text="chat">\{r\.said\}/);
  assert.match(chat, /data-item-text="chat"><RichRuns runs=\{r\.reply\} \/>/);
  assert.equal(chat.match(/\bticket\b/g)?.length, 3, '参数、类型、传给 action，没有别的用处');
  assert.match(chat, /chatPracticeAction\(csrf, student, subject, ticket, said, history\)/);
  assert.ok(!/\{history\}|dangerouslySetInnerHTML|type="hidden"/.test(chat));
  const item = code(read('src/practice/PracticeItem.tsx'));
  assert.match(item, /ready\?\.chat === true && \(phase === 'item' \? !ready\.hints \|\| hintsDone\s+: phase === 'result' && \(result\?\.verdict === 'incorrect' \|\| result\?\.verdict === 'partial'\)\)/);
  assert.equal(Object.keys(PRACTICE_CHAT_ERROR).join(), 'retry,quota,hint_first,broken,unavailable');
});

test('提示：等级必须是要的那一级；given 才有原文；$…$ 之间是公式，不成对时整段按文字；多出来的字段丢弃', () => {
  const g = { status: 'given', level: 0, next_level: 1, text: '先看 $x^2$ 再看 $a<b$', hint_level_used: 0 };
  assert.deepEqual(pickHint(g, 0), { status: 'given', level: 0, next: 1, runs: [{ type: 'text', text: '先看 ' }, { type: 'math', latex: 'x^2' },
                                                                               { type: 'text', text: ' 再看 ' }, { type: 'math', latex: 'a<b' }] });
  assert.deepEqual(pickHint({ ...g, text: '$\\tan B\\leftrightarrow\\toString$' }, 0)!.runs, [{ type: 'math', latex: 'tan B↔\\toString' }], '只换登记的几个命令');
  assert.deepEqual(pickHint({ ...g, text: '只有一个 $ 号' }, 0)!.runs, [{ type: 'text', text: '只有一个 $ 号' }]);
  assert.deepEqual(pickHint({ status: 'withheld', level: 1, next_level: 2 }, 1), { status: 'withheld', level: 1, next: 2, runs: null });
  assert.deepEqual(pickHint({ status: 'none', level: 3, next_level: null }, 3), { status: 'none', level: 3, next: null, runs: null });
  for (const bad of [{ ...g, level: 1 }, { ...g, next_level: 2 }, { ...g, next_level: undefined }, { ...g, text: '' }, { ...g, text: 1 }, { ...g, status: 'ok' },
                     { ...g, text: 'x'.repeat(4001) }, { status: 'withheld', level: 0, next_level: 1, text: 'x' }, { status: 'none', level: 0, next_level: 1 }, null]) {
    assert.equal(pickHint(bad, 0), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

test('错误映射：402 宵禁与额度、409、410、422、503（作答时结果未知留票据再提交）', () => {
  const f = (status: number, code: string, reason: string | null = null) => ({ ok: false as const, status, code, reason });
  const cases: [ReturnType<typeof f>, 'next' | 'answer' | 'hint', UiError][] = [
    // 要提示：票据已用、过期、条目关闭、宵禁交给外层；其余只算这一级没拿到
    [f(409, 'TICKET_USED'), 'hint', 'ticket_used'], [f(422, 'TICKET_INVALID'), 'hint', 'ticket_used'], [f(410, 'TICKET_EXPIRED'), 'hint', 'expired'],
    [f(409, 'PRACTICE_NOT_DUE'), 'hint', 'not_due'], [f(402, 'QUOTA_UNAVAILABLE', 'curfew'), 'hint', 'curfew'], [f(409, 'HINT_SKIPPED'), 'hint', 'unavailable'],
    [f(503, 'UPSTREAM_UNAVAILABLE'), 'hint', 'unavailable'], [f(503, 'PRACTICE_UNAVAILABLE'), 'hint', 'unavailable'], [f(429, 'TOO_MANY_REQUESTS'), 'hint', 'unavailable'],
    [f(402, 'QUOTA_UNAVAILABLE', 'curfew'), 'next', 'curfew'], [f(402, 'QUOTA_UNAVAILABLE', 'curfew'), 'answer', 'curfew'],
    [f(402, 'QUOTA_UNAVAILABLE', 'no_entitlement'), 'answer', 'no_entitlement'],
    [f(402, 'QUOTA_UNAVAILABLE', 'daily_limit_reached'), 'answer', 'daily_limit_reached'], [f(402, 'QUOTA_UNAVAILABLE', 'bogus'), 'answer', 'unavailable'],
    [f(409, 'PRACTICE_NOT_DUE'), 'next', 'not_due'], [f(409, 'PRACTICE_NOT_DUE'), 'answer', 'not_due'], [f(409, 'TICKET_USED'), 'answer', 'ticket_used'],
    [f(409, 'KEY_SEALED'), 'answer', 'ticket_used'], [f(409, 'IDEMPOTENCY_KEY_REUSED'), 'answer', 'unavailable'],
    [f(410, 'TICKET_EXPIRED'), 'answer', 'expired'], [f(422, 'TICKET_INVALID'), 'answer', 'ticket_used'], [f(422, 'INVALID_ANSWER'), 'answer', 'invalid_answer'],
    [f(422, 'INVALID'), 'answer', 'unavailable'], [f(503, 'UPSTREAM_UNAVAILABLE'), 'answer', 'retry'], [f(503, 'UNAVAILABLE'), 'answer', 'retry'],
    [f(503, 'UPSTREAM_UNAVAILABLE'), 'next', 'unavailable'], [f(503, 'PRACTICE_UNAVAILABLE'), 'answer', 'unavailable'],
    [f(404, 'NOT_FOUND'), 'next', 'not_found'], [f(401, 'UNAUTHENTICATED'), 'answer', 'login'], [f(403, 'FORBIDDEN'), 'next', 'unavailable'],
    [f(429, 'TOO_MANY_REQUESTS'), 'answer', 'rate_limited'], [f(429, 'RATE_LIMITED'), 'answer', 'rate_limited'],
    [f(429, 'TOO_MANY_REQUESTS'), 'next', 'unavailable'],
    // PLT-16：分学科并发闸门被拒：取题沿用“稍后再试”；作答按限流（留票据、原样重发，不丢已计次的票据；不另加文案）
    [f(503, 'SUBJECT_BUSY'), 'next', 'unavailable'], [f(503, 'SUBJECT_BUSY'), 'answer', 'rate_limited'],
  ];
  for (const [r, op, want] of cases) assert.equal(uiError(r, op), want, `${r.status} ${r.code} ${r.reason} ${op}`);
  // [留票据, 换一道题, 原样再发首次作答快照（控件禁用）]
  assert.deepEqual((['retry', 'rate_limited', 'invalid_answer', 'expired', 'ticket_used', 'curfew', 'not_due'] as UiError[])
                     .map((e) => [keepsTicket(e), needsNewItem(e), resubmitsSnapshot(e)]),
                   [[true, false, true], [true, false, true], [true, false, false], [false, true, false], [false, true, false], [false, false, false],
                    [false, false, false]]);
  assert.deepEqual((['ticket_used', 'expired', 'not_due', 'curfew', 'not_found', 'unavailable', 'login'] as UiError[]).map(stopsItem), [true, true, true, true, true, false, false]);
  assert.equal(shanghaiMinute('2026-12-01T02:00:00Z'), '2026-12-01 10:00');
  assert.equal(shanghaiMinute('x'), '');
});

// ---------------------------------------------------------------- 文案

test('再练文案已并入壳文案；编码映射齐全；条目来源只说来自哪里、不说对错（规则 11 待人确认的默认）；不出现评价与错因类词', () => {
  assert.ok(ALL_PRACTICE_COPY.length > 40);
  for (const s of ALL_PRACTICE_COPY) assert.ok(ALL_SHELL_COPY.includes(s), s);
  for (const v of Object.values(PRACTICE_SOURCE)) assert.ok(/^来自/.test(v) && !/错|没做对|不会|没懂/.test(v), v);
  assert.deepEqual(Object.keys(PRACTICE_SOURCE).sort(), ['hint_followup', 'wrong']);
  assert.deepEqual(Object.keys(PRACTICE_STATUS).sort(), [...ENTRY_STATUSES].sort());
  assert.deepEqual(Object.keys(PRACTICE_AFTER).sort(), [...AFTER_STATUSES].sort());
  assert.deepEqual(Object.keys(PRACTICE_LEVEL).sort(), [...LEVELS].sort());
  assert.deepEqual(Object.keys(PRACTICE_VERDICT).sort(), VERDICTS.filter((v) => v !== 'needs_review').sort());
  assert.deepEqual(Object.keys(PRACTICE_ERROR).sort(),
                   ['curfew', 'daily_limit_reached', 'expired', 'invalid_answer', 'no_entitlement', 'not_due', 'rate_limited', 'retry', 'ticket_used',
                    'unavailable']);
  for (const s of ALL_PRACTICE_COPY) {
    assert.ok(!/粗心|马虎|失误|不认真|算错|薄弱|弱项|不够|较差|太差|掌握|错因|星|聪明|笨|天赋|加油|棒|上次没做对/.test(s), s);
    for (const c of ['wrong', 'hint_followup', 'no_admitted_candidate', 'all_excluded', 'same_family', 'retest']) assert.ok(!s.includes(c), `${s} 含编码 ${c}`);
  }
  assert.equal(PRACTICE.pendingReview, '等待复核');
});

// ---------------------------------------------------------------- 页面与组件

test('页面与 action 先过开关（读会话之前）；只认学生本人；入口组件关时返回 null；家长端不引用再练', () => {
  const pages = code(read('src/practice/PracticePages.tsx'));
  assert.match(pages, /export function PracticeLink[^]*?\{\n\s+if \(!practiceEnabled\(\) \|\| !isPracticeSubject\(subject\)\) return null;/);
  for (const fn of ['PracticeListPage', 'PracticeItemPage']) {
    const body = pages.slice(pages.indexOf(`export async function ${fn}`));
    const gate = body.indexOf('if (!practiceEnabled()) notFound();');
    assert.ok(gate > 0 && gate < body.indexOf('await requireOwnStudent(studentId)'), `${fn}：开关闸门要在读会话之前`);
  }
  assert.ok(!/requireStudent\(|requireGuardian\(/.test(pages), '只认学生本人');
  const actions = code(read('src/practice/actions.ts'));
  assert.match(actions, /^'use server';/);
  assert.match(actions, /async function begin\([^)]*\) \{\n\s+if \(!practiceEnabled\(\)\) return null;/);
  assert.ok(actions.indexOf('practiceEnabled()') < actions.indexOf('await actionSession'));
  for (const p of ['s/[studentId]/learn/[subject]/practice/page.tsx', 's/[studentId]/learn/[subject]/practice/[entryId]/page.tsx']) {
    assert.match(read(`src/app/${p}`), /return <(PracticeListPage|PracticeItemPage) /, p);
  }
  assert.match(read('src/app/s/[studentId]/learn/[subject]/page.tsx'), /<PracticeLink studentId=\{studentId\} subject=\{m\.code\} \/>/);
  for (const f of src.filter((x) => x.path.startsWith('src/app/family/') || x.path.startsWith('src/subjects/') || x.path.startsWith('src/shell/'))) {
    assert.ok(!/practice\/|PracticeLink|PRACTICE\.entry/.test(code(f.text).replace(/PRACTICE_[A-Z]+|practice_daily_limit|practice_remaining_today/g, '')), f.path);
  }
});

test('组件里没有中文文案；不渲染判断句、错因与票据；不写浏览器存储；题面与数值放在 data-item-text / data-value 里', () => {
  const tsx = src.filter((f) => f.path.startsWith('src/practice/') && f.path.endsWith('.tsx'));
  assert.equal(tsx.length, 8);  // PracticeItem、PracticePages、把握度 SelfReport、考试页的 ScopePractice、判分后留着的题目 AnsweredItem、提示 HintLadder、对话 TutorChat 与简答输入框 TextAnswer（再练与复测共用）
  for (const f of [...tsx, ...src.filter((x) => x.path.startsWith('src/app/s/[studentId]/learn/[subject]/practice/'))]) {
    assert.deepEqual(code(f.text).match(/[一-鿿]+/g) ?? [], [], f.path);
    assert.ok(!/data-claim-id|error_category|subject_category|mastery|confidence|evidence/.test(code(f.text)), f.path);
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(code(f.text)), f.path);
  }
  const item = code(read('src/practice/PracticeItem.tsx'));
  // 票据只在组件内存：除了交给 HintLadder（它也只传给 action），不写进元素属性或文本
  assert.equal(item.match(/ticket=\{ready\.ticket\}/g)?.length, 2);
  const rest = item.replace(/<HintLadder key=\{ready\.ticket\} csrf=\{csrf\} student=\{student\} subject=\{subject\} ticket=\{ready\.ticket\}/, '')
    .replace(/<TutorChat key=\{ready\.ticket\} csrf=\{csrf\} student=\{student\} subject=\{subject\} ticket=\{ready\.ticket\}/, '');
  assert.ok(!/\{ready\.ticket\}|\{r\.ready\.ticket\}|type="hidden"|name="ticket"/.test(rest), '票据只在组件内存');
  const hints = code(read('src/practice/HintLadder.tsx'));
  assert.deepEqual(hints.match(/\bticket\b/g)?.length, 3, '参数、类型、传给 action，没有别的用处');
  assert.match(hints, /hintPracticeAction\(csrf, student, subject, ticket, level\)/);
  assert.match(hints, /data-item-text="hint"><RichRuns runs=\{h\.runs!\} \/>/);
  assert.match(item, /<ItemStem item=\{item\} testId="practice-stem" \/>/);
  assert.match(item, /result\.pending_review \|\| !result\.verdict \? C\.pendingReview : PRACTICE_VERDICT\[result\.verdict\]/);
  const pages = code(read('src/practice/PracticePages.tsx'));
  assert.ok(!/empty_reason|source_item_ref|retest_due|same_family_only/.test(pages));
});

test('再提交：首次提交时记下作答快照（ref，只在组件内存），结果未知或限流时控件禁用、再提交原样发快照；取新题时清掉快照', () => {
  const item = code(read('src/practice/PracticeItem.tsx'));
  assert.match(item, /const sent = useRef<Answer \| null>\(null\);/);
  assert.match(item, /const answer: Answer \| null = sent\.current\s*\?\?/);
  assert.match(item, /sent\.current = answer;\n\s+setBusy\(true\);/);
  assert.match(item, /if \(!resubmitsSnapshot\(r\.error\)\) sent\.current = null;/);
  assert.match(item, /setPhase\('loading'\);\n\s+sent\.current = null;/);
  assert.match(item, /const locked = error !== null && resubmitsSnapshot\(error\);/);
  assert.match(item, /<input id=\{ids\.answer\}[^>]*disabled=\{locked\}/);
  assert.match(item, /<fieldset className="diagnosis-options" disabled=\{locked\}>/);
});

test('学生壳“知道了”回跳白名单：再练只在数学、道法之后；语文没有再练段', () => {
  const m = /const BACK = (\/.*\/);/.exec(read('src/app/s/[studentId]/actions.ts'))!;
  const back = new Function(`return ${m[1]}`)() as RegExp;
  for (const ok of [`/s/${S}/learn`, `/s/${S}/learn/math`, `/s/${S}/learn/chinese`, `/s/${S}/learn/politics`, `/s/${S}/learn/math/practice`,
                    `/s/${S}/learn/politics/practice`, `/s/${S}/learn/math/practice/${E1}`, `/s/${S}/learn/politics/practice/${E2}`]) {
    assert.ok(back.test(ok), ok);
  }
  for (const bad of [`/s/${S}/learn/chinese/practice`, `/s/${S}/learn/chinese/practice/${E1}`, `/s/${S}/learn/english/practice`,
                     `/s/${S}/learn/math/practice/x`, `/s/${S}/learn/practice`, `/s/${S}/learn/math/practice/${E1}/answer`]) {
    assert.ok(!back.test(bad), bad);
  }
});
