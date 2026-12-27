// 点点课堂外入口（specs/diandian-entry-intent PR 4）的单测与静态检查：
//   - 开关：默认关；只在 dev / test 可开；关时 BFF 客户端不发任何请求（按 404 返回），壳仍是原来的占位；
//   - 白名单：只挑决定、意图、科目（知识点不进浏览器）；形状不对一律 null（server action 落到不带科目的选择卡）；
//   - 去处：要提示去再练页（再练开、该科有再练），否则科目页；好好学去科目页；没有科目去科目选择页；
//   - 错误映射：401、404、402 宵禁、409 没有开通科目、422、429、5xx；
//   - 点点不答题：面板只显示固定占位文案，不渲染 BFF 返回的任何文字；文案
//     选择卡问句只有一个问号；转介话术与登记表原文逐字一致；
//   - 原文不进浏览器存储、不进地址栏；BFF 调用只在 src/lib/entry-api.ts 一处 fetch；前端不直连学习服务。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALL_DIANDIAN_ENTRY_COPY, ALL_SHELL_COPY, DIANDIAN_ENTRY, DIANDIAN_ENTRY_ERROR, DIANDIAN_REFERRAL, REFERRAL_NOTICE } from '../src/shell/copy.ts';
import { ENTRY_INTENT_FEATURE, entryIntentEnabled } from '../src/entry/features.ts';
import { MAX_TEXT_CHARS, pickDecision, targets, textOk, uiError } from '../src/entry/view.ts';
import { postEntryIntent } from '../src/lib/entry-api.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string): string => readFileSync(join(WEB, p), 'utf8');
const S = '59000000-0000-4000-8000-0000000000c1';

test('开关：默认关，只认 entry_intent，staging、pilot、生产一律关', () => {
  assert.equal(entryIntentEnabled({}), false);
  assert.equal(entryIntentEnabled({ STARBUDDY_ENV: 'dev', STARBUDDY_ENTRY_INTENT: ENTRY_INTENT_FEATURE }), true);
  assert.equal(entryIntentEnabled({ STARBUDDY_ENV: 'test', STARBUDDY_ENTRY_INTENT: `practice, ${ENTRY_INTENT_FEATURE}` }), true);
  assert.equal(entryIntentEnabled({ STARBUDDY_ENV: 'dev', STARBUDDY_ENTRY_INTENT: 'entry' }), false);
  for (const env of ['staging', 'pilot', 'production', 'prod', '']) {
    assert.equal(entryIntentEnabled({ STARBUDDY_ENV: env, STARBUDDY_ENTRY_INTENT: ENTRY_INTENT_FEATURE }), false, env);
  }
});

test('开关关时 BFF 客户端不发请求，按 404 返回', async () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('不应发请求'); }) as typeof fetch;
  try {
    delete process.env['STARBUDDY_ENTRY_INTENT'];
    const r = await postEntryIntent({ token: 't', csrf: 'c' }, S, '题目');
    assert.deepEqual(r, { ok: false, status: 404, code: 'NOT_FOUND', reason: null });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
    process.env = saved;
  }
});

test('白名单：只挑决定、意图、科目，知识点丢弃', () => {
  assert.deepEqual(pickDecision({ decision: 'route', intent: 'hint', subject: 'math', node_id: 'aya.fn.1' }),
    { decision: 'route', intent: 'hint', subject: 'math' });
  assert.deepEqual(pickDecision({ decision: 'route', intent: 'learn', subject: 'politics', node_id: 'x' }),
    { decision: 'route', intent: 'learn', subject: 'politics' });
  assert.deepEqual(pickDecision({ decision: 'choose', intent: null, subject: 'chinese', node_id: null }),
    { decision: 'choose', intent: null, subject: 'chinese' });
  assert.deepEqual(pickDecision({ decision: 'choose', intent: null, subject: null, node_id: null }),
    { decision: 'choose', intent: null, subject: null });
  for (const d of ['close', 'referral', 'back_to_study'] as const) {
    assert.deepEqual(pickDecision({ decision: d, intent: null, subject: null, node_id: null }), { decision: d, intent: null, subject: null });
  }
  const view = pickDecision({ decision: 'route', intent: 'hint', subject: 'math', node_id: 'n', text: '答案是 3' });
  assert.ok(view && !('text' in view) && !('node_id' in view));
});

test('白名单：形状不对一律 null', () => {
  for (const bad of [
    null, undefined, 'route', [], {},
    { decision: 'answer', intent: null, subject: null },
    { decision: 'route', intent: null, subject: 'math' },
    { decision: 'route', intent: 'hint', subject: null },
    { decision: 'route', intent: 'answer', subject: 'math' },
    { decision: 'route', intent: 'hint', subject: 'english' },
    { decision: 'route', intent: 'hint', subject: 'aya' },
    { decision: 'choose', intent: 'hint', subject: 'math' },
    { decision: 'close', intent: null, subject: 'math' },
    { decision: 'referral', intent: 'learn', subject: null },
    { decision: 'back_to_study', intent: null, subject: 'politics' },
  ]) assert.equal(pickDecision(bad), null, JSON.stringify(bad));
});

test('去处：按科目跳；要提示在再练开且该科有再练时去再练页；没有科目去科目选择页', () => {
  const base = `/s/${S}/learn`;
  assert.deepEqual(targets(S, 'math', true), { hint: `${base}/math/practice`, learn: `${base}/math` });
  assert.deepEqual(targets(S, 'politics', true), { hint: `${base}/politics/practice`, learn: `${base}/politics` });
  assert.deepEqual(targets(S, 'chinese', true), { hint: `${base}/chinese`, learn: `${base}/chinese` });
  assert.deepEqual(targets(S, 'math', false), { hint: `${base}/math`, learn: `${base}/math` });
  assert.deepEqual(targets(S, null, true), { hint: base, learn: base });
});

test('错误映射', () => {
  const e = (status: number, code = 'X', reason: string | null = null) => uiError({ status, code, reason });
  assert.equal(e(401), 'login');
  assert.equal(e(403), 'not_found');
  assert.equal(e(404), 'not_found');
  assert.equal(e(402, 'PAYMENT_REQUIRED', 'curfew'), 'curfew');
  assert.equal(e(402, 'PAYMENT_REQUIRED', 'no_entitlement'), 'unavailable');
  assert.equal(e(409, 'ENTRY_NO_SUBJECTS'), 'no_subjects');
  assert.equal(e(409, 'OTHER'), 'unavailable');
  assert.equal(e(422), 'invalid');
  assert.equal(e(429), 'busy');
  for (const s of [500, 501, 502, 503, 504]) assert.equal(e(s), 'unavailable');
});

test('原文校验与 BFF 同口径：非空白、按码点不超过 500', () => {
  assert.equal(textOk('一道题'), true);
  assert.equal(textOk('  '), false);
  assert.equal(textOk(''), false);
  assert.equal(textOk(42), false);
  assert.equal(textOk('𝑥'.repeat(MAX_TEXT_CHARS)), true);
  assert.equal(textOk('𝑥'.repeat(MAX_TEXT_CHARS + 1)), false);
});

test('文案：已并入壳文案；选择卡只有一个问号；没有答案、对错、难易类词', () => {
  for (const s of [...ALL_DIANDIAN_ENTRY_COPY, DIANDIAN_REFERRAL]) assert.ok(ALL_SHELL_COPY.includes(s), s);
  assert.equal([...DIANDIAN_ENTRY.choose].filter((c) => c === '？' || c === '?').length, 1);
  for (const key of ['hint', 'learn', 'later', 'talk', 'choose', 'back_to_study']) {
    assert.ok((DIANDIAN_ENTRY as Record<string, string>)[key], key);
  }
  for (const s of ALL_DIANDIAN_ENTRY_COPY) {
    for (const w of ['答案', '对了', '错了', '简单', '很难', '容易', '粗心']) assert.ok(!s.includes(w), `${s} 含 ${w}`);
  }
  assert.ok(Object.keys(DIANDIAN_ENTRY_ERROR).every((k) => ['no_subjects', 'curfew', 'busy', 'invalid', 'not_found'].includes(k)));
});

test('转介话术与登记表原文逐字一致', () => {
  const reg = readFileSync(join(WEB, '../../packages/personas/registry.yaml'), 'utf8');
  const m = /persona_id: diandian[\s\S]*?referral:\s*\n\s*text: "([^"]+)"/.exec(reg);
  assert.ok(m, '登记表里找到点点的转介话术');
  assert.equal(DIANDIAN_REFERRAL, m[1]);
});

test('转介会留记录要告诉学生（specs/referral-student-notice）：谁能看到、看不到什么、可能联系家里，两句都说全；按钮每次出现都带着说明', () => {
  for (const s of Object.values(REFERRAL_NOTICE)) {
    for (const w of ['会留一条记录', '负责的老师能看到', '看不到你写了什么', '可能会联系你家里']) assert.ok(s.includes(w), `${s} 缺 ${w}`);
    for (const w of ['保密', '不会告诉', '放心', '情绪', '心理', '风险']) assert.ok(!s.includes(w), `${s} 含 ${w}`);
  }
  const panel = read('src/entry/EntryPanel.tsx');
  assert.equal(panel.match(/\{talkButton\}/g)?.length, panel.match(/\{talkNotice\}/g)?.length, '按钮出现几处，说明就出现几处');
  assert.match(panel, /aria-describedby="diandian-entry-talk-notice"/);
  const chat = read('src/practice/TutorChat.tsx');
  assert.match(chat, /referral: r\.chat\.status === 'referral'/);
});

test('面板不渲染 BFF 返回的文字；原文不进浏览器存储、地址栏；只在 entry-api 一处 fetch；不直连学习服务', () => {
  const panel = read('src/entry/EntryPanel.tsx');
  const action = read('src/entry/actions.ts');
  const api = read('src/lib/entry-api.ts');
  for (const s of [panel, action]) {
    assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|history\.|location\./.test(s));
    assert.ok(!/\bfetch\(/.test(s));
  }
  // 面板里的文字只来自文案常量与科目名（不出现 view 之外的字段）
  assert.ok(!/dangerouslySetInnerHTML/.test(panel));
  assert.ok(!/node_id|reason|\.value\.(?!decision|intent|subject)/.test(panel));
  assert.equal((api.match(/\bfetch\(/g) ?? []).length, 1);
  for (const s of [panel, action, api]) assert.ok(!/internal\/v1|LEARNING_|8788|8789/.test(s));
  assert.match(api, /\/bff\/v0\/students\/\$\{student\}\/entry\/\$\{what\}`/);
  // “不是题目，想找人说说”：先显示话术再留记录，不等结果，失败不报错
  assert.match(panel, /decision: 'referral'[^\n]*\n\s+void entryReferralAction\(csrf, student\)\.catch\(\(\) => \{\}\);/);
});

test('壳：开关关时仍是原来的占位，开时才渲染面板', () => {
  const shell = read('src/shell/StudentShell.tsx');
  assert.match(shell, /const qa = diandianQaEnabled\(\);/);
  assert.match(shell, /\{qa \? <QaPanel [^\n]*\/> : null\}\n\s+\{entryIntentEnabled\(\) \? <EntryPanel csrf=\{csrf\} student=\{studentId\} \/> : qa \? null : <p>\{DIANDIAN\.placeholder\}<\/p>\}/);
});
