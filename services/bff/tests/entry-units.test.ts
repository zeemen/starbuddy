// 点点课堂外入口意图判断的单元测试（specs/diandian-entry-intent PR 3b）：开关解析、请求体解析、学习服务决定的白名单重建、
// 学习服务客户端的请求形状与响应归类。不连库；身份、宵禁、开通科目与路由在 tests/entry.integration.test.ts。全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { parseEntryIntentFeature } from '../src/entry/features.ts';
import { httpEntryLearning } from '../src/entry/learning-client.ts';
import { MAX_TEXT_CHARS, parseIntent, pickDecision } from '../src/entry/service.ts';

const ALL = ['aya', 'wenli', 'zhixing'];

test('开关：只认 entry_intent，只在 dev / test；staging、pilot、生产设了都拒绝；没设是关', () => {
  assert.equal(parseEntryIntentFeature('test', undefined), false);
  assert.equal(parseEntryIntentFeature('dev', ' '), false);
  assert.equal(parseEntryIntentFeature('test', 'entry_intent'), true);
  assert.equal(parseEntryIntentFeature('dev', ' entry_intent '), true);
  assert.equal(parseEntryIntentFeature('staging', undefined), false);
  assert.throws(() => parseEntryIntentFeature('test', 'entry'), /STARBUDDY_ENTRY_INTENT/);
  for (const env of ['staging', 'pilot', 'production'] as const) assert.throws(() => parseEntryIntentFeature(env, 'entry_intent'), /STARBUDDY_ENTRY_INTENT/);
});

test('请求体：只收原文；全是空白、超长、不是字符串、多键一律不收；上限按 Unicode 码点数', () => {
  assert.deepEqual(parseIntent({ text: '合成题目：3 + 2 = ?' }), { text: '合成题目：3 + 2 = ?' });
  assert.deepEqual(parseIntent({ text: '字'.repeat(MAX_TEXT_CHARS) }), { text: '字'.repeat(MAX_TEXT_CHARS) });
  assert.ok(parseIntent({ text: '😀'.repeat(MAX_TEXT_CHARS) }), '表情占两个 UTF-16 码元，但只算一个字（与学习服务同口径）');
  for (const bad of [{}, { text: '' }, { text: ' \n\t ' }, { text: '字'.repeat(MAX_TEXT_CHARS + 1) }, { text: 1 }, { text: null }, { text: ['a'] },
                     { text: 'a', subjects: ['aya'] }, { text: 'a', student_ref: randomUUID() }, { text: 'a', usage_id: randomUUID() }]) {
    assert.equal(parseIntent(bad as Record<string, unknown>), null, JSON.stringify(bad).slice(0, 60));
  }
});

test('学习服务的决定：按白名单重建，科目换成前端学科码', () => {
  const ok: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ decision: 'route', intent: 'hint', subject: 'aya', node_id: 'MATH.SYN.T1.N1' }, { decision: 'route', intent: 'hint', subject: 'math', node_id: 'MATH.SYN.T1.N1' }],
    [{ decision: 'route', intent: 'learn', subject: 'zhixing', node_id: 'MORAL.SYN.T1.N3' }, { decision: 'route', intent: 'learn', subject: 'politics', node_id: 'MORAL.SYN.T1.N3' }],
    [{ decision: 'choose', intent: null, subject: 'wenli', node_id: 'CHN.SYN.T1.N1' }, { decision: 'choose', intent: null, subject: 'chinese', node_id: 'CHN.SYN.T1.N1' }],
    [{ decision: 'choose', intent: null, subject: 'aya', node_id: null }, { decision: 'choose', intent: null, subject: 'math', node_id: null }],
    [{ decision: 'choose', intent: null, subject: null, node_id: null }, { decision: 'choose', intent: null, subject: null, node_id: null }],
    [{ decision: 'close', intent: null, subject: null, node_id: null }, { decision: 'close', intent: null, subject: null, node_id: null }],
    [{ decision: 'referral', intent: null, subject: null, node_id: null }, { decision: 'referral', intent: null, subject: null, node_id: null }],
    [{ decision: 'back_to_study', intent: null, subject: null, node_id: null }, { decision: 'back_to_study', intent: null, subject: null, node_id: null }],
  ];
  for (const [b, want] of ok) assert.deepEqual(pickDecision(b, ALL), want, JSON.stringify(b));
});

test('学习服务的决定：形状不对、科目不是这次给的、知识点不合格、意图与决定不配，一律不收', () => {
  const route = { decision: 'route', intent: 'hint', subject: 'aya', node_id: 'MATH.SYN.T1.N1' };
  const bad: [Record<string, unknown> | unknown, readonly string[]][] = [
    [null, ALL], ['route', ALL], [[route], ALL],
    [{ ...route, answer: '42' }, ALL],                                   // 多键（不转任何给学生看的文字）
    [{ decision: 'route', intent: 'hint', subject: 'aya' }, ALL],         // 少键
    [{ ...route, decision: 'answer' }, ALL],                               // 不认识的决定
    [{ ...route, subject: 'echo' }, ALL],                                  // 不认识的科目
    [route, ['wenli']],                                                    // 科目不在这次给的开通科目里
    [{ ...route, intent: null }, ALL], [{ ...route, intent: 'later' }, ALL], [{ ...route, node_id: null }, ALL], [{ ...route, subject: null }, ALL],
    [{ ...route, node_id: '' }, ALL], [{ ...route, node_id: 'a'.repeat(65) }, ALL], [{ ...route, node_id: '../x' }, ALL],
    [{ ...route, node_id: 'N1 <script>' }, ALL], [{ ...route, node_id: 7 }, ALL],
    [{ decision: 'choose', intent: 'hint', subject: null, node_id: null }, ALL],      // 选择卡不带意图
    [{ decision: 'choose', intent: null, subject: null, node_id: 'MATH.SYN.T1.N1' }, ALL],  // 有知识点没科目
    [{ decision: 'close', intent: null, subject: 'aya', node_id: null }, ALL],        // 关掉不带科目
    [{ decision: 'referral', intent: null, subject: null, node_id: 'MATH.SYN.T1.N1' }, ALL],
    [{ decision: 'back_to_study', intent: 'learn', subject: null, node_id: null }, ALL],
  ];
  for (const [b, subjects] of bad) assert.equal(pickDecision(b, subjects), null, JSON.stringify(b));
});

test('客户端：POST /internal/v1/entry/intent，Bearer 会话令牌，学生与原文只在请求体；响应按 ok / failure / unknown 归类', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  let reply: () => Response = () => new Response(JSON.stringify({ decision: 'close', intent: null, subject: null, node_id: null }), { status: 200 });
  const fetchImpl = (async (url: string, init: RequestInit) => { seen.push({ url, init }); return reply(); }) as unknown as typeof fetch;
  const c = httpEntryLearning({ baseUrl: 'http://127.0.0.1:8788/', token: 't'.repeat(40), fetchImpl });
  const student = randomUUID();
  const body = { student_ref: student, subjects: ['aya'], text: '合成题目' };
  const ok = await c.intent(body);
  assert.equal(ok.kind, 'ok');
  assert.equal(seen[0]!.url, 'http://127.0.0.1:8788/internal/v1/entry/intent');
  assert.ok(!seen[0]!.url.includes(student));
  assert.equal(seen[0]!.init.method, 'POST');
  assert.equal(seen[0]!.init.redirect, 'error');
  assert.equal((seen[0]!.init.headers as Record<string, string>)['authorization'], `Bearer ${'t'.repeat(40)}`);
  assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), body);
  reply = () => new Response(JSON.stringify({ code: 'NOT_FOUND', retryable: false }), { status: 404 });
  assert.deepEqual(await c.intent(body), { kind: 'failure', status: 404, problem: { code: 'NOT_FOUND', retryable: false } });
  reply = () => new Response(JSON.stringify({ code: 'ENTRY_UNAVAILABLE', retryable: false }), { status: 501 });
  const off = await c.intent(body);
  assert.equal(off.kind, 'unknown');
  assert.ok(off.kind === 'unknown' && off.reason.startsWith('501'));
  reply = () => new Response('not json', { status: 200 });
  assert.equal((await c.intent(body)).kind, 'unknown');
  reply = () => { throw new TypeError('fetch failed'); };
  assert.equal((await c.intent(body)).kind, 'unknown');
  assert.equal((await c.referral({ student_ref: 's' })).kind, 'unknown');
  assert.equal(seen.at(-1)!.url, 'http://127.0.0.1:8788/internal/v1/entry/referral');
});
