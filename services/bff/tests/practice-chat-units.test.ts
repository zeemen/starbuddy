// 讲题对话 BFF 侧的纯函数（specs/t5-tutoring 第三节）：请求体、封存的历史、幂等键派生、响应白名单、失败映射、开关。不连库，全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { isUuidV4 } from '../src/metering/uuid.ts';
import { CHAT_HISTORY_TTL_MS, chatKey, MAX_CHAT_SEALED, openHistory, parseChat, pickChat, sealHistory, type ChatHistory } from '../src/practice/chat.ts';
import { parsePracticeChatFeature } from '../src/practice/features.ts';
import { fromFailure } from '../src/practice/service.ts';
import { MAX_SEALED, openTicket, sealTicket } from '../src/practice/ticket.ts';

const S = randomUUID();
const TK = randomUUID();
const KEY = randomBytes(32);
const T = Date.parse('2026-12-25T10:00:00Z');
const H: ChatHistory = { count: 1, turns: [{ role: 'student', text: '（合成）为什么要移项' }, { role: 'tutor', text: '（合成）你先看等号两边' }] };
const ticket = `sbp1.${'A'.repeat(64)}`;

test('请求体：只收票据、一句话与上一轮的历史；多余字段、空白、超长、控制字符、坏的代理字符都拒收', () => {
  assert.deepEqual(parseChat({ ticket, message: '为什么' }), { ticket, message: '为什么' });
  assert.deepEqual(parseChat({ ticket, message: '为什么', history: 'sbc1.AAAA' }), { ticket, message: '为什么', history: 'sbc1.AAAA' });
  assert.ok(parseChat({ ticket, message: '𝑥'.repeat(200) }), '按字符计，不按 UTF-16 单元');
  assert.ok(parseChat({ ticket, message: '👨‍👩‍👧 第一行\n第二行' }));
  for (const message of ['', '  \n', '字'.repeat(201), 'a\u0000b', '\ud800', 1, null, undefined]) assert.equal(parseChat({ ticket, message }), null, JSON.stringify(message));
  for (const extra of ['idempotency_key', 'usage_id', 'count', 'role', 'turns', 'student_id']) assert.equal(parseChat({ ticket, message: '1', [extra]: 'x' }), null, extra);
  for (const history of ['sbp1.AAAA', [], [{ role: 'tutor', text: '1' }], null, `sbc1.${'A'.repeat(MAX_CHAT_SEALED)}`]) assert.equal(parseChat({ ticket, message: '1', history }), null);
  for (const t of ['pt1.x', 1, undefined, `sbp1.${'A'.repeat(MAX_SEALED)}`]) assert.equal(parseChat({ ticket: t, message: '1' }), null);
});

test('历史：封装后能解开；换学生、换票据、换密钥、改一个字节、过期都解不开；看不到原文；和票据互相不能冒充', () => {
  const sealed = sealHistory(KEY, S, TK, H, T);
  assert.deepEqual(openHistory(KEY, S, TK, sealed, T), H);
  assert.deepEqual(openHistory(KEY, S, TK, sealed, T + CHAT_HISTORY_TTL_MS - 1), H);
  assert.equal(openHistory(KEY, S, TK, sealed, T + CHAT_HISTORY_TTL_MS), null, '过期');
  assert.equal(openHistory(KEY, randomUUID(), TK, sealed, T), null, '换学生');
  assert.equal(openHistory(KEY, S, randomUUID(), sealed, T), null, '换票据');
  assert.equal(openHistory(randomBytes(32), S, TK, sealed, T), null, '换密钥');
  const raw = Buffer.from(sealed.slice(5), 'base64url');
  assert.ok(!raw.toString('utf8').includes('移项'));
  for (const i of [0, 12, raw.length - 1]) {
    const bad = Buffer.from(raw);
    bad[i]! ^= 1;
    assert.equal(openHistory(KEY, S, TK, `sbc1.${bad.toString('base64url')}`, T), null, `第 ${i} 字节`);
  }
  for (const junk of ['sbc1.', 'sbc1.!!!!', 'sbc1.AAAA', sealed.slice(5)]) assert.equal(openHistory(KEY, S, TK, junk, T), null, junk);
  const t = sealTicket(KEY, S, { ticket: 'pt1.x.y', subject: 'aya', entryId: randomUUID(), expiresAt: '2026-12-25T11:00:00Z', format: 'fill', optionKeys: [] });
  assert.equal(openHistory(KEY, S, TK, `sbc1.${t.slice(5)}`, T), null, '票据不能当历史');
  assert.equal(openTicket(KEY, S, `sbp1.${sealed.slice(5)}`), null, '历史不能当票据');
});

test('最长的历史放得进上限，整个请求体放得进 16 KB', () => {
  // 每个字符按最费的编码：增补平面字符 4 字节
  const turns = Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? { role: 'student' as const, text: '𝑥'.repeat(200) } : { role: 'tutor' as const, text: '𝑥'.repeat(400) }));
  const history = sealHistory(KEY, S, TK, { count: 9, turns }, T);
  assert.ok(history.length <= MAX_CHAT_SEALED, String(history.length));
  const body = JSON.stringify({ ticket: `sbp1.${'A'.repeat(MAX_SEALED - 5)}`, message: '𝑥'.repeat(200), history });
  assert.ok(Buffer.byteLength(body) <= 16 * 1024, String(Buffer.byteLength(body)));
});

test('幂等键：UUIDv4 形状，由票据的键、第几条、第几次尝试派生；三者任一不同键就不同，且不等于票据的键', () => {
  const k = chatKey(TK, 0, 0);
  assert.ok(isUuidV4(k));
  assert.equal(chatKey(TK, 0, 0), k);
  assert.equal(new Set([TK, k, chatKey(TK, 1, 0), chatKey(TK, 0, 1), chatKey(randomUUID(), 0, 0), chatKey(TK, 1, 1), chatKey(TK, 11, 0)]).size, 7);
});

test('响应白名单：只转状态与文字；别的状态、空文字、超长、控制字符整条不给', () => {
  assert.deepEqual(pickChat({ status: 'reply', text: '（合成）先看 $x$', model_version: 'x', evidence_ids: [] }), { status: 'reply', text: '（合成）先看 $x$' });
  for (const status of ['blocked', 'unavailable', 'referral']) assert.deepEqual(pickChat({ status, text: '（合成）' }), { status, text: '（合成）' });
  for (const bad of [null, [], { status: 'given', text: '1' }, { status: 'reply' }, { status: 'reply', text: ' ' }, { status: 'reply', text: '字'.repeat(401) },
                     { status: 'reply', text: 'a\u202eb' }]) assert.equal(pickChat(bad), null, JSON.stringify(bad));
});

test('失败映射：先看提示、不能聊、已作答、不在再练各有各的 409；其余一律 503，不把内部编码漏给前端', () => {
  const m = (status: number, code: string) => {
    const r = fromFailure({ status, problem: { code } }, 'chat');
    return [r.status, (JSON.parse(r.body) as { code: string }).code];
  };
  assert.deepEqual(m(409, 'HINT_FIRST'), [409, 'HINT_FIRST']);
  assert.deepEqual(m(409, 'CHAT_NOT_ALLOWED'), [409, 'CHAT_NOT_ALLOWED']);
  assert.deepEqual(m(409, 'TICKET_USED'), [409, 'TICKET_USED']);
  assert.deepEqual(m(409, 'PRACTICE_NOT_DUE'), [409, 'PRACTICE_NOT_DUE']);
  assert.deepEqual(m(410, 'TICKET_EXPIRED'), [410, 'TICKET_EXPIRED']);
  assert.deepEqual(m(403, 'TICKET_INVALID'), [422, 'TICKET_INVALID']);
  for (const [s, c] of [[422, 'CHAT_NOT_SUPPORTED'], [422, 'CONTENT_NOT_REGISTERED'], [400, 'INVALID_REQUEST'], [409, 'IDEMPOTENCY_CONFLICT']] as const) assert.deepEqual(m(s, c), [503, 'PRACTICE_UNAVAILABLE'], c);
});

test('开关：只在 dev / test，只认 practice_chat，要同时开再练', () => {
  assert.equal(parsePracticeChatFeature('test', undefined, true), false);
  assert.equal(parsePracticeChatFeature('staging', ' ', true), false);
  assert.equal(parsePracticeChatFeature('dev', 'practice_chat', true), true);
  assert.throws(() => parsePracticeChatFeature('test', '1', true), /只认 practice_chat/);
  assert.throws(() => parsePracticeChatFeature('test', 'practice_chat', false), /STARBUDDY_PRACTICE=practice/);
  for (const env of ['staging', 'pilot', 'production'] as const) assert.throws(() => parsePracticeChatFeature(env, 'practice_chat', true), /只在 dev \/ test/);
});
