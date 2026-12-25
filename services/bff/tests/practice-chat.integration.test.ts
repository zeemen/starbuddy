// 讲题对话（specs/t5-tutoring 第三节，BFF）的集成测试：一次性 Postgres（真实会话、RLS、meter_reserve / meter_settle / meter_release）
// + 本进程里的 BFF + 可编程的假学习服务（按 practice-internal.v0.yaml 的 chat 形状）。
// 覆盖（计量 [NEEDS-HUMAN]，规则 4 的幂等测试）：
//   - 每条预留 ai_active_time 1 分钟（method teach），用同一个 usage_id 与幂等键调学习服务；老师的话结算，固定的话与确定失败释放，结果未知不动；
//   - 原样重发与并发：一笔预留、结算一次；同一条换一句话 409 CHAT_OUT_OF_SYNC，不调学习服务；释放后重发换新键重新预留；
//   - 历史只来自封存的串：最近 3 轮；换票据、换学生、过期 422；每张票据最多 10 条；
//   - 本人、学科、过期、宵禁、额度都在调学习服务之前；开关关闭时路由不注册、取题不带 chat。
// 全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { P } from '../src/http/problems.ts';
import { usageIdFor } from '../src/metering/uuid.ts';
import { CHAT_HISTORY_TTL_MS, CHAT_LIMIT } from '../src/practice/chat.ts';
import type { PracticeLearning, PracticeOutcome } from '../src/practice/learning-client.ts';
import { atBeijing, counters, createFamily, HAS_DB, setupHarness, type Harness } from './harness.ts';
import { callAs, startShell, type ShellHarness } from './shell-harness.ts';

const TTL_MS = 60 * 60_000;
type Outcome = PracticeOutcome<unknown>;
type Body = Parameters<PracticeLearning['chat']>[2];
interface Kid { id: string; account: string }
const reply = (text: string, status = 'reply'): Outcome => ({ kind: 'ok', status: 200, replayed: false, body: { status, text } });
const failure = (status: number, code: string): Outcome => ({ kind: 'failure', status, problem: { code, retryable: false } });

describe('讲题对话（BFF：封存历史、条数、AI 资源计量）', { skip: HAS_DB ? false : '没有 PGHOST' }, () => {
  let h: Harness;
  let shell: ShellHarness;
  let off: ShellHarness;
  let clock = Date.now();
  let ttl = TTL_MS;
  const notes: string[] = [];
  const logs: string[] = [];
  const sent: { student: string; subject: string; body: Body }[] = [];
  let impl: ((b: Body) => Outcome | Promise<Outcome>) | null = null;

  const unused = async () => { throw new Error('这个文件不测'); };
  const learning: PracticeLearning = {
    queue: unused, hint: unused, answer: unused,
    async next(student, subject, entry) {
      return { kind: 'ok', status: 200, replayed: false, body: {
        status: 'ready', entry_id: entry, round: 1, item_ref: `${subject}:SYN-CHAT-01`, item: { format: 'fill', stem: '（合成）解方程' }, chat: true,
        ticket: `pt1.${Buffer.from(JSON.stringify({ student, n: randomUUID() })).toString('base64url')}.c2ln`, expires_at: new Date(clock + ttl).toISOString() } };
    },
    async chat(student, subject, body) {
      sent.push({ student, subject, body: structuredClone(body) as Body });
      return impl ? impl(body) : reply(`（合成）回第 ${body.history.length / 2 + 1} 句`);
    },
  };

  const kid = async (source: 'trial' | 'pilot_virtual' = 'pilot_virtual'): Promise<Kid> => (await createFamily(h, { source })).students[0]!;
  const ticketFor = async (s: Kid, subject = 'math', base = shell): Promise<string> => {
    const r = await callAs(base.base, 'POST', `/students/${s.id}/practice/${subject}/entries/${randomUUID()}/next`, await base.sessionFor(s.account));
    assert.equal(r.status, 200, r.text);
    return r.body.ticket as string;
  };
  const say = async (s: Kid, ticket: string, message: string, history?: string, subject = 'math', as = s.account) =>
    callAs(shell.base, 'POST', `/students/${s.id}/practice/${subject}/chat`, await shell.sessionFor(as), { ticket, message, ...(history === undefined ? {} : { history }) });
  const reservations = async (s: Kid) => (await h.su.query(
    `SELECT idempotency_key AS key, usage_id::text AS usage, resource_type AS resource, source_method AS method, state::text AS state,
            reserved_qty::int AS reserved, settled_qty::int AS settled
       FROM platform.usage_reservation WHERE student_id = $1 ORDER BY reserved_at, usage_id`, [s.id])).rows as
    { key: string; usage: string; resource: string; method: string; state: string; reserved: number; settled: number | null }[];
  const states = async (s: Kid) => (await reservations(s)).map((r) => r.state).sort();

  before(async () => {
    h = await setupHarness();
    const options = { enabled: true, learning, retryDelaysMs: [1, 1], note: (e: string) => notes.push(e) };
    shell = await startShell(h.bff, h.su, { log: (l) => logs.push(JSON.stringify(l)), now: () => new Date(clock), practice: { ...options, chat: true } });
    off = await startShell(h.bff, h.su, { log: () => {}, now: () => new Date(clock), practice: options });
  });
  beforeEach(() => { impl = null; ttl = TTL_MS; });
  after(async () => {
    await off?.close();
    await shell?.close();
    await h?.close();
  });

  test('一问一答：预留 1 分钟（teach）→ 同一个 usage_id 与键调学习服务 → 结算；响应只有四个字段；第二句带上封存的历史、换新键', async () => {
    const s = await kid();
    const ticket = await ticketFor(s);
    const a = await say(s, ticket, '（合成）为什么要移项');
    assert.equal(a.status, 200, a.text);
    assert.deepEqual(Object.keys(a.body).sort(), ['history', 'remaining', 'status', 'text']);
    assert.deepEqual([a.body.status, a.body.text, a.body.remaining], ['reply', '（合成）回第 1 句', CHAT_LIMIT - 1]);
    const [r1] = await reservations(s);
    assert.deepEqual([r1!.resource, r1!.method, r1!.state, r1!.reserved, r1!.settled], ['ai_active_time', 'teach', 'settled', 1, 1]);
    const b1 = sent.at(-1)!;
    assert.deepEqual([b1.student, b1.subject], [s.id, 'aya']);
    assert.deepEqual(Object.keys(b1.body).sort(), ['answer_key', 'history', 'idempotency_key', 'message', 'ticket', 'usage_id']);
    assert.deepEqual([b1.body.message, b1.body.history], ['（合成）为什么要移项', []]);
    assert.match(b1.body.ticket, /^pt1\./);
    assert.deepEqual([b1.body.idempotency_key, b1.body.usage_id], [r1!.key, r1!.usage]);
    assert.equal(b1.body.usage_id, usageIdFor(b1.body.idempotency_key));
    assert.notEqual(b1.body.answer_key, b1.body.idempotency_key);

    const b = await say(s, ticket, '（合成）那下一步呢', a.body.history);
    assert.equal(b.status, 200, b.text);
    assert.equal(b.body.remaining, CHAT_LIMIT - 2);
    const b2 = sent.at(-1)!.body;
    assert.deepEqual(b2.history, [{ role: 'student', text: '（合成）为什么要移项' }, { role: 'tutor', text: '（合成）回第 1 句' }]);
    assert.equal(b2.answer_key, b1.body.answer_key, '票据的键不变');
    assert.notEqual(b2.idempotency_key, b1.body.idempotency_key);
    assert.deepEqual(await states(s), ['settled', 'settled']);
    assert.equal((await counters(h, s.id, 'ai_active_time')).settled, 2);
    assert.ok(!logs.join('\n').includes('移项') && !logs.join('\n').includes('回第'), '日志里没有对话');
  });

  test('幂等（规则 4）：原样重发与并发只有一笔预留、结算一次；同一条换一句话 409 CHAT_OUT_OF_SYNC，不调学习服务、不动原预留', async () => {
    const s = await kid();
    const ticket = await ticketFor(s);
    const all = await Promise.all([0, 1, 2].map(() => say(s, ticket, '（合成）第一句')));
    assert.deepEqual(all.map((x) => x.status), [200, 200, 200], all.map((x) => x.text).join('\n'));
    assert.equal((await say(s, ticket, '（合成）第一句')).status, 200);
    assert.deepEqual(await states(s), ['settled']);
    assert.equal((await counters(h, s.id, 'ai_active_time')).settled, 1);
    const n = sent.length;
    const other = await say(s, ticket, '（合成）丢掉历史从头再说');
    assert.deepEqual([other.status, other.body.code], [409, 'CHAT_OUT_OF_SYNC']);
    assert.equal(sent.length, n);
    assert.deepEqual(await states(s), ['settled']);
    assert.equal((await say(s, ticket, '（合成）第二句', all[0]!.body.history)).status, 200, '接着最近一轮照常');
  });

  test('固定的话：释放、照样算一条；没答好的那轮进历史，用不了与转介的不进；重发换新键重新预留', async () => {
    const s = await kid();
    const ticket = await ticketFor(s);
    impl = () => reply('（合成）没答好', 'blocked');
    const a = await say(s, ticket, '（合成）一');
    assert.deepEqual([a.status, a.body.status, a.body.text, a.body.remaining], [200, 'blocked', '（合成）没答好', 9]);
    impl = () => reply('（合成）用不了', 'unavailable');
    const b = await say(s, ticket, '（合成）二', a.body.history);
    assert.deepEqual([b.body.status, b.body.remaining], ['unavailable', 8]);
    impl = () => reply('（合成）找大人', 'referral');
    const c = await say(s, ticket, '（合成）三', b.body.history);
    assert.deepEqual([c.body.status, c.body.remaining], ['referral', 7]);
    assert.deepEqual(await states(s), ['released', 'released', 'released']);
    assert.deepEqual(await counters(h, s.id, 'ai_active_time').then((x) => [x.reserved, x.settled]), [0, 0], '一分钟也没扣');
    impl = null;
    assert.equal((await say(s, ticket, '（合成）四', c.body.history)).status, 200);
    assert.deepEqual(sent.at(-1)!.body.history, [{ role: 'student', text: '（合成）一' }, { role: 'tutor', text: '（合成）没答好' }]);
    const again = await say(s, ticket, '（合成）一');
    assert.equal(again.body.status, 'reply');
    assert.notEqual(sent.at(-1)!.body.idempotency_key, sent.at(-2)!.body.idempotency_key);
    assert.deepEqual(await states(s), ['released', 'released', 'released', 'settled', 'settled']);
  });

  test('学习服务确定失败与不合约定的应答：释放，再说一句重新预留；结果未知：不结算不释放，原样重发找回同一笔再结算', async () => {
    const s = await kid();
    const ticket = await ticketFor(s);
    for (const [o, status, code] of [[failure(409, 'HINT_FIRST'), 409, 'HINT_FIRST'], [failure(409, 'CHAT_NOT_ALLOWED'), 409, 'CHAT_NOT_ALLOWED'],
                                     [failure(422, 'CHAT_NOT_SUPPORTED'), 503, 'PRACTICE_UNAVAILABLE'],
                                     [{ kind: 'unknown', reason: '501 CHAT_UNAVAILABLE' }, 503, 'PRACTICE_UNAVAILABLE'],
                                     [reply('（合成）坏\u202e字符'), 503, 'UPSTREAM_UNAVAILABLE']] as [Outcome, number, string][]) {
      impl = () => o;
      const n = sent.length;
      const r = await say(s, ticket, '（合成）一');
      assert.deepEqual([r.status, r.body.code], [status, code], r.text);
      assert.equal(sent.length, n + 1, '确定的结果不重试');
    }
    assert.deepEqual(await states(s), Array(5).fill('released'));
    impl = () => ({ kind: 'unknown', reason: '503 UPSTREAM_UNAVAILABLE' });
    const u = await say(s, ticket, '（合成）一');
    assert.deepEqual([u.status, u.body.code], [503, 'UPSTREAM_UNAVAILABLE']);
    const key = sent.at(-1)!.body.idempotency_key;
    assert.deepEqual([...new Set(sent.slice(-3).map((x) => x.body.idempotency_key))], [key], '重试用同一个键');
    assert.deepEqual((await states(s)).filter((x) => x !== 'released'), ['reserved']);
    impl = null;
    assert.equal((await say(s, ticket, '（合成）一')).status, 200);
    assert.equal(sent.at(-1)!.body.idempotency_key, key);
    assert.deepEqual((await states(s)).filter((x) => x !== 'released'), ['settled']);
    assert.equal((await counters(h, s.id, 'ai_active_time')).settled, 1);
  });

  test('条数：每张票据 10 条，历史只带最近 3 轮；说满 409 CHAT_LIMIT，不预留；换一张票据重新算', async () => {
    const s = await kid();
    const ticket = await ticketFor(s);
    let history: string | undefined;
    for (let i = 1; i <= CHAT_LIMIT; i++) {
      const r = await say(s, ticket, `（合成）第 ${i} 句`, history);
      assert.deepEqual([r.status, r.body.remaining], [200, CHAT_LIMIT - i], r.text);
      history = r.body.history as string;
    }
    assert.deepEqual(sent.at(-1)!.body.history.filter((x) => x.role === 'student').map((x) => x.text), ['（合成）第 7 句', '（合成）第 8 句', '（合成）第 9 句']);
    const n = sent.length;
    const over = await say(s, ticket, '（合成）第 11 句', history);
    assert.deepEqual([over.status, over.body.code], [409, 'CHAT_LIMIT']);
    assert.equal(sent.length, n);
    assert.equal((await reservations(s)).length, CHAT_LIMIT);
    assert.equal((await say(s, await ticketFor(s), '（合成）新票据')).body.remaining, CHAT_LIMIT - 1);
  });

  test('本地拒绝都不预留、不调学习服务：请求体、票据、别的学科、别人的票据、历史、过期、越权', async () => {
    const s = await kid();
    const s2 = await kid();
    const ticket = await ticketFor(s);
    const first = await say(s, ticket, '（合成）一');
    const history = first.body.history as string;
    const n = sent.length;
    const code = async (r: ReturnType<typeof say>) => { const x = await r; return [x.status, x.body.code]; };
    assert.deepEqual(await code(say(s, ticket, ' ')), [422, 'INVALID']);
    assert.deepEqual(await code(say(s, `sbp1.${'A'.repeat(64)}`, '1')), [422, 'TICKET_INVALID']);
    assert.deepEqual(await code(say(s, ticket, '1', undefined, 'politics')), [422, 'TICKET_INVALID']);
    assert.deepEqual(await code(say(s2, ticket, '1')), [422, 'TICKET_INVALID'], '别人的票据');
    assert.equal((await say(s, ticket, '1', undefined, 'physics')).text, P.NOT_FOUND);
    assert.equal((await say(s, ticket, '1', undefined, 'math', s2.account)).text, P.NOT_FOUND, '别人的会话');
    assert.equal((await say(s, `sbp1.${'A'.repeat(64)}`, '1', undefined, 'math', s2.account)).text, P.NOT_FOUND, '先核对本人，再看票据');
    assert.deepEqual(await code(say(s, await ticketFor(s), '1', history)), [422, 'CHAT_HISTORY_INVALID'], '别的票据的历史');
    assert.deepEqual(await code(say(s, ticket, '1', `${history.slice(0, -2)}AA`)), [422, 'CHAT_HISTORY_INVALID']);
    clock += TTL_MS;
    assert.deepEqual(await code(say(s, ticket, '1')), [410, 'TICKET_EXPIRED']);
    clock -= TTL_MS;
    ttl = 3 * CHAT_HISTORY_TTL_MS;
    const long = await ticketFor(s);
    const old = (await say(s, long, '（合成）一')).body.history as string;
    clock += CHAT_HISTORY_TTL_MS;
    assert.deepEqual(await code(say(s, long, '1', old)), [422, 'CHAT_HISTORY_INVALID'], '历史过期');
    clock -= CHAT_HISTORY_TTL_MS;
    assert.equal(sent.length, n + 1);
    assert.equal((await reservations(s)).length, 2);
  });

  test('额度与宵禁：留存态 402 retained_no_ai，宵禁 402 curfew：不调学习服务', async () => {
    const r = await kid('trial');
    await h.su.query(`UPDATE platform.subscription SET status = 'ended' WHERE student_id = $1`, [r.id]);
    const n = sent.length;
    const x = await say(r, await ticketFor(r), '（合成）一');
    assert.deepEqual([x.status, x.body.reason], [402, 'retained_no_ai']);
    const s = await kid();
    const ticket = await ticketFor(s);
    const pending = await ticketFor(s);
    impl = () => ({ kind: 'unknown', reason: '503 BUSY' });
    assert.equal((await say(s, pending, '（合成）没等到回话')).status, 503);
    impl = null;
    const m = sent.length;
    const day = h.clockMs();
    try {
      await h.setClock(atBeijing(23, 30));
      for (const [t, text] of [[ticket, '（合成）一'], [pending, '（合成）没等到回话']] as const) {
        const c = await say(s, t, text);
        assert.deepEqual([c.status, c.body.reason], [402, 'curfew'], '预留过的那句宵禁里也不续');
      }
    } finally {
      await h.setClock(day);
    }
    assert.deepEqual([n + 3, sent.length], [m, m]);
    assert.deepEqual([(await reservations(r)).length, (await reservations(s)).length], [0, 1]);
  });

  test('开关：打开时取题带 chat；关闭时取题不带、对话路由不注册', async () => {
    const s = await kid();
    const next = async (b: ShellHarness) => callAs(b.base, 'POST', `/students/${s.id}/practice/math/entries/${randomUUID()}/next`, await b.sessionFor(s.account));
    assert.equal((await next(shell)).body.chat, true);
    const n = await next(off);
    assert.equal(n.status, 200);
    assert.ok(!('chat' in n.body));
    const r = await callAs(off.base, 'POST', `/students/${s.id}/practice/math/chat`, await off.sessionFor(s.account), { ticket: n.body.ticket, message: '1' });
    assert.equal(r.text, P.NOT_FOUND);
  });
});
