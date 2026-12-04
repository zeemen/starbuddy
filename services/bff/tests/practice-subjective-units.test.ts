// 道法简答进再练与复测（specs/zhixing-practice-subjective PR 2，BFF）的纯函数：票据的 text 与 max_length、作答长度与形状、
// 题面白名单、waiting_reason、计量指纹。不连库。全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  answerFits, answerTooLong, MAX_FILL, parseAnswer, pickAnswer, pickEntry, readItem, readReady, SUBJECTIVE_MINUTES, SUBJECTIVE_RESOURCE,
  subjectiveFingerprint, ticketShape, WAITING_REASONS,
} from '../src/practice/service.ts';
import { pickRetestAnswer, pickRetestEntry, readRetestReady, WAITING_REASONS as RETEST_WAITING } from '../src/retest/service.ts';
import { MAX_SEALED, MAX_TEXT_LENGTH, openTicket, sealTicket, type TicketContent } from '../src/practice/ticket.ts';

const S = randomUUID();
const text = (o: Partial<TicketContent> = {}): TicketContent => ({
  ticket: `pt1.${'x'.repeat(40)}.c2ln`, subject: 'zhixing', entryId: randomUUID(), expiresAt: '2026-10-05T10:00:00Z', format: 'text',
  optionKeys: [], maxLength: 300, ...o,
});

test('票据：简答带 max_length 封进去、解开一致；客观题不带这一项（封装内容与原来相同）', () => {
  const key = randomBytes(32);
  for (const domain of ['practice', 'retest'] as const) {
    const c = text();
    const sealed = sealTicket(key, S, c, domain);
    assert.ok(sealed.length <= MAX_SEALED);
    const { idempotencyKey: _k, ...rest } = openTicket(key, S, sealed, domain)!;
    assert.deepEqual(rest, c);
  }
  const big = sealTicket(key, S, text({ ticket: `pt1.${'x'.repeat(1016)}`, maxLength: MAX_TEXT_LENGTH }));
  assert.ok(big.length <= MAX_SEALED, String(big.length));
  const single: TicketContent = { ...text(), format: 'single', optionKeys: ['A', 'B'] };
  delete single.maxLength;
  const o = openTicket(key, S, sealTicket(key, S, single))!;
  assert.equal('maxLength' in o, false);
});

test('票据：简答没有上限、上限越界、带选项键，或客观题带上限，封装时就拒绝；解开时同样核对', () => {
  const key = randomBytes(32);
  const noMax = text();
  delete noMax.maxLength;
  for (const bad of [noMax, text({ maxLength: 0 }), text({ maxLength: MAX_TEXT_LENGTH + 1 }), text({ maxLength: 1.5 }), text({ optionKeys: ['A'] }),
                     { ...text(), format: 'fill' as const }, { ...text(), format: 'single' as const, optionKeys: ['A'] }]) {
    assert.throws(() => sealTicket(key, S, bad), TypeError, JSON.stringify(bad).slice(0, 80));
  }
});

/** 绕过 sealTicket 的核对直接加密一份载荷（模拟密钥泄露前的旧格式或篡改后重新加密的内容），看 openTicket 自己的核对 */
function sealRaw(key: Buffer, student: string, payload: Record<string, unknown>): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`starbuddy-practice-ticket:v1:${student}`, 'utf8'));
  const ct = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return `sbp1.${Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64url')}`;
}

test('票据（解开时）：简答缺上限、上限越界或不是整数、带选项键，客观题带上限，一律解不开', () => {
  const key = randomBytes(32);
  const base = { t: 'pt1.x', s: 'zhixing', e: randomUUID(), x: '2026-10-05T10:00:00Z', f: 'text', k: [], m: 300, i: randomUUID() };
  assert.equal(openTicket(key, S, sealRaw(key, S, base))!.maxLength, 300, '对照：合格的能解开');
  const { m: _m, ...noMax } = base;
  for (const bad of [noMax, { ...base, m: 0 }, { ...base, m: MAX_TEXT_LENGTH + 1 }, { ...base, m: 2.5 }, { ...base, m: '300' }, { ...base, k: ['A'] },
                     { ...base, f: 'single', k: ['A'] }, { ...base, f: 'fill', k: [] }]) {
    assert.equal(openTicket(key, S, sealRaw(key, S, bad)), null, JSON.stringify(bad));
  }
  const { m: _m2, ...single } = { ...base, f: 'single', k: ['A', 'B'] };
  assert.equal(openTicket(key, S, sealRaw(key, S, single))!.format, 'single', '对照：客观题不带上限能解开');
});

test('作答长度：解析时按最宽的 4000；打开票据后填空按 200、简答按票据的 max_length（UTF-16 码元，不比学习服务宽）', () => {
  const ok = { ticket: `sbp1.${'A'.repeat(64)}` };
  assert.ok(parseAnswer({ ...ok, answer: { text: 'x'.repeat(MAX_TEXT_LENGTH) } }));
  assert.equal(parseAnswer({ ...ok, answer: { text: 'x'.repeat(MAX_TEXT_LENGTH + 1) } }), null);
  assert.equal(MAX_FILL, 200);
  const fill = { format: 'fill' as const };
  assert.ok(!answerTooLong(fill, { text: 'x'.repeat(200) }));
  assert.ok(answerTooLong(fill, { text: 'x'.repeat(201) }));
  const t = { format: 'text' as const, maxLength: 300 };
  assert.ok(!answerTooLong(t, { text: '字'.repeat(300) }));
  assert.ok(answerTooLong(t, { text: '字'.repeat(301) }));
  assert.ok(answerTooLong(t, { text: '😀'.repeat(151) }), '扩展区字符按两个码元计：不会放过学习服务会拒的作答');
  assert.ok(!answerTooLong(t, { choice: ['A'] }));
  assert.ok(answerTooLong({ format: 'text' }, { text: 'x' }), '没有上限的简答一律算超长（不该出现）');
  assert.ok(answerFits('text', [], { text: '1' }));
  assert.ok(!answerFits('text', [], { choice: ['A'] }));
});

test('题面白名单：简答必须带 1–4000 的 max_length、不能有选项；客观题不转 max_length；再练与复测同一份', () => {
  const t = { format: 'text', stem: '（合成）简述', max_length: 300 };
  assert.deepEqual(readItem(t), t);
  assert.deepEqual(ticketShape(readItem(t)!), { format: 'text', optionKeys: [], maxLength: 300 });
  for (const bad of [{ ...t, max_length: undefined }, { ...t, max_length: 0 }, { ...t, max_length: 4001 }, { ...t, max_length: '300' },
                     { ...t, options: [{ key: 'A', text: '1' }] }, { ...t, format: 'essay' }]) {
    assert.equal(readItem(bad as Record<string, unknown>), null, JSON.stringify(bad));
  }
  const single = { format: 'single', stem: '（合成）', options: [{ key: 'A', text: '1' }], max_length: 300 };
  assert.deepEqual(readItem(single), { format: 'single', stem: '（合成）', options: [{ key: 'A', text: '1' }] }, '客观题的 max_length 不转');
  assert.deepEqual(ticketShape(readItem(single)!), { format: 'single', optionKeys: ['A'] });
  const e = randomUUID();
  const base = { entry_id: e, ticket: 'pt1.x', expires_at: '2026-10-05T10:00:00Z', item: t, item_ref: 'zhixing:SYNP-0101' };
  assert.deepEqual(readReady({ ...base, round: 1 }, e)!.item, t);
  assert.deepEqual(readRetestReady({ ...base, kind: 'retest' }, e)!.item, t);
});

test('waiting_reason：只在 waiting 时转、只认枚举；再练 round_delay / pending_review，复测只有 pending_review；缺省时不出现', () => {
  assert.deepEqual([...WAITING_REASONS], ['round_delay', 'pending_review']);
  assert.deepEqual([...RETEST_WAITING], ['pending_review']);
  const entry = (o: Record<string, unknown>) => ({
    entry_id: randomUUID(), node_id: 'ZX.SYN', cognitive_level: 'apply', source: 'wrong', status: 'waiting', round: 1, max_rounds: 3,
    next_round_at: null, empty_reason: null, ...o });
  assert.equal(pickEntry(entry({ waiting_reason: 'pending_review' }))!['waiting_reason'], 'pending_review');
  assert.equal(pickEntry(entry({ waiting_reason: 'round_delay' }))!['waiting_reason'], 'round_delay');
  assert.equal('waiting_reason' in pickEntry(entry({}))!, false);
  for (const bad of [{ waiting_reason: 'teacher' }, { waiting_reason: null }, { status: 'due', waiting_reason: 'pending_review' }]) {
    assert.equal(pickEntry(entry(bad)), null, JSON.stringify(bad));
  }
  const id = randomUUID();
  const ans = { verdict: 'needs_review', pending_review: true, entry: { entry_id: id, status: 'waiting', round: 1, next_round_at: null, waiting_reason: 'pending_review' } };
  assert.deepEqual(pickAnswer(ans), ans);
  assert.equal(pickAnswer({ ...ans, entry: { ...ans.entry, status: 'closed' } }), null);
  const r = { entry_id: id, node_id: 'ZX.SYN', cognitive_level: 'apply', kind: 'retest', status: 'waiting', waiting_reason: 'pending_review' };
  assert.deepEqual(pickRetestEntry(r), r);
  assert.equal(pickRetestEntry({ ...r, waiting_reason: 'round_delay' }), null);
  assert.equal(pickRetestEntry({ ...r, status: 'due' }), null);
  assert.deepEqual(pickRetestAnswer({ verdict: 'needs_review', pending_review: true, entry: { entry_id: id, status: 'waiting', waiting_reason: 'pending_review' } }),
                   { verdict: 'needs_review', pending_review: true, entry: { entry_id: id, status: 'waiting', waiting_reason: 'pending_review' } });
  assert.deepEqual(pickRetestAnswer({ verdict: 'correct', entry: { entry_id: id, status: 'waiting' } }), { verdict: 'correct', entry: { entry_id: id, status: 'waiting' } });
});

test('计量：资源、数量由 BFF 定（ai_active_time，每次 1 分钟）；指纹含用途、学科、条目、票据与作答', () => {
  assert.equal(SUBJECTIVE_RESOURCE, 'ai_active_time');
  assert.equal(SUBJECTIVE_MINUTES, 1);
  const t = { entryId: randomUUID(), ticket: 'pt1.x' };
  const a = { text: '（合成）作答' };
  const fp = subjectiveFingerprint('practice', 'zhixing', t, a);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(subjectiveFingerprint('practice', 'zhixing', { ...t }, { ...a }), fp, '同一请求同一指纹');
  for (const other of [subjectiveFingerprint('retest', 'zhixing', t, a), subjectiveFingerprint('practice', 'aya', t, a),
                       subjectiveFingerprint('practice', 'zhixing', { ...t, entryId: randomUUID() }, a),
                       subjectiveFingerprint('practice', 'zhixing', { ...t, ticket: 'pt1.y' }, a),
                       subjectiveFingerprint('practice', 'zhixing', t, { text: '（合成）另一个作答' })]) {
    assert.notEqual(other, fp);
  }
});
