// 道法简答进再练与复测（specs/zhixing-practice-subjective PR 2，BFF）的集成测试：一次性 Postgres（真实会话、RLS、platform.meter_reserve /
// meter_settle / meter_release、usage_reservation、practice_log）+ 本进程里的 BFF + 可编程的假学习服务（按 practice-internal / retest-internal
// v0 的响应形状；简答题面带 max_length，作答结果待复核、条目 waiting / pending_review）。
// 覆盖（计量 [NEEDS-HUMAN]，规则 4 的幂等测试）：
//   - 题面 text 与 max_length 转给前端、封进票据；条目与作答结果转出 waiting_reason；
//   - 简答作答预留 ai_active_time 1 分钟（method grade）、用同一个 usage_id 与幂等键调学习服务、成功后结算；不按题库自练计次；
//   - 同一张票据重试 / 并发：只有一笔预留、只结算一次；换作答 409 TICKET_USED，不调学习服务、不动原预留；
//   - 学习服务确定失败 → 释放；结果未知 → 不结算不释放，同一张票据重试找回同一笔预留再结算；已释放的键重试只转学习服务（409 KEY_SEALED）；
//   - 超过票据里的上限 422 INVALID、作答形状不对 422 INVALID_ANSWER：都不预留、不调学习服务；
//   - 留存态 402 retained_no_ai、单日上限 402 daily_cap_reached、宵禁 402 curfew：不调学习服务、不计次；
//   - 客观题照旧计次、不预留；
//   - 复测：预检在预留之前（预检不过不预留），预留、结算、释放同一口径；宵禁中已预留过的票据只找回原结果。
// 全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { meteringFingerprint } from '../src/metering/fingerprint.ts';
import { reserve } from '../src/metering/meter.ts';
import { usageIdFor } from '../src/metering/uuid.ts';
import type { PracticeLearning, PracticeOutcome } from '../src/practice/learning-client.ts';
import type { RetestLearning } from '../src/retest/learning-client.ts';
import { atBeijing, counters, createFamily, HAS_DB, setupHarness, type Harness } from './harness.ts';
import { callAs, startShell, type ShellHarness } from './shell-harness.ts';

const NODE = 'ZX.SYN.SUBJ.A';
const TTL_MS = 60 * 60_000;
const MAX = 300;
type Outcome = PracticeOutcome<unknown>;
interface Sent { op: string; student: string; subject: string; body?: Record<string, unknown> }

const learningTicket = (prefix: 'pt1' | 'rt1', student: string) =>
  `${prefix}.${Buffer.from(JSON.stringify({ student, subject: 'zhixing', item_id: 'zhixing:SYNP-0101', node_id: NODE })).toString('base64url')}.c2ln`;
const TEXT_ITEM = { format: 'text', stem: '（合成）请简述规则的作用。', max_length: MAX };
const CHOICE_ITEM = { format: 'single', stem: '（合成）1 + 1 = ?', options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }] };

describe('道法简答进再练与复测（BFF：票据 text、作答校验、AI 资源计量）', { skip: HAS_DB ? false : '没有 PGHOST' }, () => {
  let h: Harness;
  let shell: ShellHarness;
  let clock = Date.now();
  const notes: string[] = [];
  const sent: Sent[] = [];
  const entryOf = new Map<string, string>();
  /** 假学习服务的幂等记录：键 → （作答、结果）；同键不同作答 409 IDEMPOTENCY_CONFLICT（与学习服务一致） */
  const results = new Map<string, { answer: string; result: unknown }>();
  let item: Record<string, unknown> = TEXT_ITEM;
  let answerImpl: ((student: string, body: Record<string, unknown>) => Outcome | null) | null = null;
  let checkImpl: (() => Outcome) | null = null;

  /** 默认的判分：简答待复核，条目等复核（与学习服务 PR 1 的返回形状一致）；客观题做对闭环 */
  function grade(domain: 'practice' | 'retest', student: string, body: Record<string, unknown>): Outcome {
    const custom = answerImpl?.(student, body);
    if (custom) return custom;
    const key = String(body['idempotency_key']);
    const answer = JSON.stringify(body['answer']);
    const seen = results.get(key);
    if (seen && seen.answer !== answer) return { kind: 'failure', status: 409, problem: { code: 'IDEMPOTENCY_CONFLICT', retryable: false } };
    if (!seen) {
      const text = 'text' in (body['answer'] as Record<string, unknown>);
      const entry = domain === 'practice'
        ? (text ? { entry_id: entryOf.get(student), status: 'waiting', round: 1, next_round_at: null, waiting_reason: 'pending_review' }
          : { entry_id: entryOf.get(student), status: 'closed', round: 1, next_round_at: null })
        : (text ? { entry_id: entryOf.get(student), status: 'waiting', waiting_reason: 'pending_review' } : { entry_id: entryOf.get(student), status: 'done' });
      results.set(key, { answer, result: { verdict: 'needs_review', ...(text ? { pending_review: true } : {}), entry,
                                           evidence_ids: [randomUUID()], confidence: 0.5, attempt_id: randomUUID() } });
    }
    return { kind: 'ok', status: 200, body: results.get(key)!.result, replayed: seen !== undefined };
  }

  const practice: PracticeLearning = {
    async hint() { throw new Error('这个文件不测提示'); },
    async chat() { throw new Error('这个文件不测讲题对话'); },
    async queue(student, subject) {
      sent.push({ op: 'p.queue', student, subject });
      return { kind: 'ok', status: 200, replayed: false, body: { subject, entries: [
        { entry_id: entryOf.get(student) ?? randomUUID(), node_id: NODE, cognitive_level: 'apply', source: 'wrong', status: 'waiting', round: 1,
          max_rounds: 3, next_round_at: null, empty_reason: null, waiting_reason: 'pending_review', same_family_only: false },
        { entry_id: randomUUID(), node_id: NODE, cognitive_level: 'apply', source: 'wrong', status: 'waiting', round: 2, max_rounds: 3,
          next_round_at: new Date(clock + TTL_MS).toISOString(), empty_reason: null, waiting_reason: 'round_delay' }] } };
    },
    async next(student, subject, entry) {
      sent.push({ op: 'p.next', student, subject });
      return { kind: 'ok', status: 200, replayed: false, body: { status: 'ready', entry_id: entry, round: 1, item_ref: 'zhixing:SYNP-0101', item,
                                                                 ticket: learningTicket('pt1', student), expires_at: new Date(clock + TTL_MS).toISOString() } };
    },
    async answer(student, subject, body) {
      sent.push({ op: 'p.answer', student, subject, body: { ...body } });
      return grade('practice', student, body as unknown as Record<string, unknown>);
    },
  };
  const retest: RetestLearning = {
    async queue(student, subject) {
      sent.push({ op: 'r.queue', student, subject });
      return { kind: 'ok', status: 200, replayed: false, body: { subject, entries: [
        { entry_id: entryOf.get(student) ?? randomUUID(), node_id: NODE, cognitive_level: 'apply', kind: 'retest', status: 'waiting',
          waiting_reason: 'pending_review', empty_reason: null, reason: 'hint_followup' }] } };
    },
    async next(student, subject, entry) {
      sent.push({ op: 'r.next', student, subject });
      return { kind: 'ok', status: 200, replayed: false, body: { status: 'ready', entry_id: entry, kind: 'retest', item_ref: 'zhixing:SYNP-0101', item,
                                                                 ticket: learningTicket('rt1', student), expires_at: new Date(clock + TTL_MS).toISOString() } };
    },
    async answer(student, subject, body) {
      sent.push({ op: 'r.answer', student, subject, body: { ...body } });
      return grade('retest', student, body as unknown as Record<string, unknown>);
    },
    async check(student, subject) {
      sent.push({ op: 'r.check', student, subject });
      return checkImpl ? checkImpl() : { kind: 'ok', status: 200, replayed: false, body: { status: 'ok' } };
    },
    async replay(student, subject, body) {
      sent.push({ op: 'r.replay', student, subject, body: { ...body } });
      const seen = results.get(body.idempotency_key);
      return seen ? { kind: 'ok', status: 200, body: seen.result, replayed: true }
        : { kind: 'failure', status: 404, problem: { code: 'REPLAY_NOT_FOUND', retryable: false } };
    },
  };

  const ops = (op: string) => sent.filter((s) => s.op === op).length;
  const lastBody = (op: string) => sent.filter((s) => s.op === op).at(-1)!.body!;
  const path = (domain: 'practice' | 'retest', student: string, tail = '', subject = 'politics') => `/students/${student}/${domain}/${subject}${tail}`;
  const sess = (account: string) => shell.sessionFor(account);
  const practiceLog = async (student: string): Promise<number> =>
    (await h.su.query('SELECT count(*)::int AS n FROM platform.practice_log WHERE student_id = $1', [student])).rows[0].n;
  const reservations = async (student: string) => (await h.su.query(
    `SELECT idempotency_key AS key, usage_id::text AS usage, resource_type AS resource, source_method AS method, state::text AS state,
            reserved_qty::int AS reserved, settled_qty::int AS settled
       FROM platform.usage_reservation WHERE student_id = $1 ORDER BY reserved_at`, [student])).rows as
    { key: string; usage: string; resource: string; method: string; state: string; reserved: number; settled: number | null }[];

  async function kid(source: 'trial' | 'pilot_virtual' = 'pilot_virtual'): Promise<{ id: string; account: string }> {
    const f = await createFamily(h, { source });
    const s = f.students[0]!;
    entryOf.set(s.id, randomUUID());
    return s;
  }
  async function ticketFor(domain: 'practice' | 'retest', s: { id: string; account: string }, subject = 'politics') {
    const r = await callAs(shell.base, 'POST', path(domain, s.id, `/entries/${entryOf.get(s.id)!}/next`, subject), await sess(s.account));
    assert.equal(r.status, 200, r.text);
    return r;
  }
  const answer = async (domain: 'practice' | 'retest', s: { id: string; account: string }, ticket: string, a: unknown, subject = 'politics') =>
    callAs(shell.base, 'POST', path(domain, s.id, '/answer', subject), await sess(s.account), { ticket, answer: a });

  before(async () => {
    h = await setupHarness();
    shell = await startShell(h.bff, h.su, {
      log: () => {}, now: () => new Date(clock),
      practice: { enabled: true, learning: practice, retryDelaysMs: [1, 1], note: (e) => notes.push(e) },
      retest: { enabled: true, learning: retest, retryDelaysMs: [1, 1], note: (e) => notes.push(e) },
    });
  });
  after(async () => {
    await shell?.close();
    await h?.close();
  });

  test('题面与条目：简答题面带 max_length 转给前端（题目引用、学习服务票据不转）；条目与作答结果转出 waiting_reason', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    for (const domain of ['practice', 'retest'] as const) {
      const n = await ticketFor(domain, s);
      assert.deepEqual(n.body.item, TEXT_ITEM);
      for (const banned of ['SYNP-0101', 'pt1.', 'rt1.', s.id]) assert.ok(!n.text.includes(banned), banned);
      const q = await callAs(shell.base, 'GET', path(domain, s.id), await sess(s.account));
      assert.equal(q.status, 200, q.text);
      assert.equal(q.body.entries[0].status, 'waiting');
      assert.equal(q.body.entries[0].waiting_reason, 'pending_review');
      if (domain === 'practice') assert.equal(q.body.entries[1].waiting_reason, 'round_delay');
    }
  });

  test('简答作答（再练）：预留 ai_active_time 1 分钟（grade）→ 同一个 usage_id 与幂等键调学习服务 → 结算 1；不按题库自练计次；结果只转白名单', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const before = await counters(h, s.id, 'ai_active_time');
    const { body } = await ticketFor('practice', s);
    const r = await answer('practice', s, body.ticket, { text: '（合成）规则保障秩序。' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { verdict: 'needs_review', pending_review: true,
                               entry: { entry_id: entryOf.get(s.id), status: 'waiting', round: 1, next_round_at: null, waiting_reason: 'pending_review' } });
    assert.equal(r.headers.get('idempotent-replayed'), 'false');
    const rows = await reservations(s.id);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.deepEqual({ resource: row!.resource, method: row!.method, state: row!.state, reserved: row!.reserved, settled: row!.settled },
                     { resource: 'ai_active_time', method: 'grade', state: 'settled', reserved: 1, settled: 1 });
    const sentBody = lastBody('p.answer');
    assert.equal(sentBody['idempotency_key'], row!.key);
    assert.equal(sentBody['usage_id'], usageIdFor(row!.key));
    assert.equal(sentBody['usage_id'], row!.usage);
    assert.deepEqual(sentBody['answer'], { text: '（合成）规则保障秩序。' }, '作答原样转（不改写首尾空白）');
    assert.equal(await practiceLog(s.id), 0, '简答不按题库自练计次');
    const after = await counters(h, s.id, 'ai_active_time');
    assert.deepEqual({ reserved: after.reserved - before.reserved, settled: after.settled - before.settled }, { reserved: 0, settled: 1 });
  });

  test('幂等（规则 4）：同一张票据重试与并发只有一笔预留、只结算一次；换作答 409 TICKET_USED，不调学习服务、不动原预留', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const { body } = await ticketFor('practice', s);
    const a = { text: '（合成）作答一' };
    const all = await Promise.all([0, 1, 2].map(() => answer('practice', s, body.ticket, a)));
    assert.deepEqual(all.map((x) => x.status), [200, 200, 200], all.map((x) => x.text).join('\n'));
    const n0 = notes.length;
    const again = await answer('practice', s, body.ticket, a);
    assert.equal(again.status, 200);
    assert.deepEqual(notes.slice(n0).filter((e) => e.startsWith('practice_ai_')), ['practice_ai_existing_settled'], '已结算的重试不再结算');
    assert.equal(again.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(again.body, all[0]!.body);
    let rows = await reservations(s.id);
    assert.equal(rows.length, 1, '同一张票据只预留一次');
    assert.deepEqual([rows[0]!.state, rows[0]!.settled], ['settled', 1]);
    assert.equal((await counters(h, s.id, 'ai_active_time')).settled, 1, '只结算一次');
    const calls = ops('p.answer');
    const other = await answer('practice', s, body.ticket, { text: '（合成）换了作答' });
    assert.equal(other.status, 409, other.text);
    assert.equal(other.body.code, 'TICKET_USED');
    assert.equal(ops('p.answer'), calls, '换作答在预留时就挡住，不调学习服务');
    rows = await reservations(s.id);
    assert.deepEqual([rows.length, rows[0]!.state, rows[0]!.settled], [1, 'settled', 1]);
  });

  test('学习服务确定失败 → 释放；同一张票据再答不再预留，只转学习服务（没有有效预留 409 KEY_SEALED）', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const { body } = await ticketFor('practice', s);
    answerImpl = () => ({ kind: 'failure', status: 409, problem: { code: 'PRACTICE_NOT_DUE', retryable: false } });
    try {
      const r = await answer('practice', s, body.ticket, { text: '（合成）作答' });
      assert.equal(r.status, 409, r.text);
      assert.equal(r.body.code, 'PRACTICE_NOT_DUE');
      let rows = await reservations(s.id);
      assert.deepEqual([rows.length, rows[0]!.state], [1, 'released']);
      assert.equal((await counters(h, s.id, 'ai_active_time')).reserved, 0);
      answerImpl = () => ({ kind: 'failure', status: 409, problem: { code: 'IDEMPOTENCY_KEY_SEALED', retryable: false } });
      const calls = ops('p.answer');
      const n0 = notes.length;
      const again = await answer('practice', s, body.ticket, { text: '（合成）作答' });
      assert.deepEqual(notes.slice(n0).filter((e) => e.startsWith('practice_ai_')), ['practice_ai_existing_released'], '已释放的不再释放');
      assert.equal(again.status, 409, again.text);
      assert.equal(again.body.code, 'KEY_SEALED');
      assert.equal(ops('p.answer'), calls + 1);
      rows = await reservations(s.id);
      assert.deepEqual([rows.length, rows[0]!.state], [1, 'released'], '不再预留，已释放的不动');
      assert.ok(notes.includes('practice_ai_released') && notes.includes('practice_ai_existing_released'));
    } finally {
      answerImpl = null;
    }
  });

  test('结果未知 → 不结算不释放；同一张票据重试找回同一笔预留、成功后结算；返回形状不对（已执行）不释放', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const { body } = await ticketFor('practice', s);
    answerImpl = () => ({ kind: 'unknown', reason: '503 BUSY' });
    try {
      const r = await answer('practice', s, body.ticket, { text: '（合成）作答' });
      assert.equal(r.status, 503, r.text);
      assert.equal(r.body.code, 'UPSTREAM_UNAVAILABLE');
      assert.deepEqual((await reservations(s.id)).map((x) => x.state), ['reserved']);
    } finally {
      answerImpl = null;
    }
    const ok = await answer('practice', s, body.ticket, { text: '（合成）作答' });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual((await reservations(s.id)).map((x) => [x.state, x.settled]), [['settled', 1]]);
    assert.ok(notes.includes('practice_ai_existing_reserved'));

    const s2 = await kid();
    const t2 = (await ticketFor('practice', s2)).body.ticket;
    answerImpl = () => ({ kind: 'ok', status: 200, replayed: false, body: { verdict: 'mastered', entry: {} } });
    try {
      const bad = await answer('practice', s2, t2, { text: '（合成）作答' });
      assert.equal(bad.status, 503, bad.text);
      assert.deepEqual((await reservations(s2.id)).map((x) => x.state), ['reserved'], '学习服务已执行：不释放，也不结算（留给同票据重试或过期任务）');
    } finally {
      answerImpl = null;
    }
  });

  test('作答校验（计量之前）：超过票据里的 max_length 422 INVALID、正好到上限可以；简答给 choice 422 INVALID_ANSWER；都不预留、不调学习服务', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const { body } = await ticketFor('practice', s);
    const calls = ops('p.answer');
    const long = await answer('practice', s, body.ticket, { text: '字'.repeat(MAX + 1) });
    assert.equal(long.status, 422, long.text);
    assert.equal(long.body.code, 'INVALID');
    const choice = await answer('practice', s, body.ticket, { choice: ['A'] });
    assert.equal(choice.status, 422, choice.text);
    assert.equal(choice.body.code, 'INVALID_ANSWER');
    const sure = await callAs(shell.base, 'POST', path('practice', s.id, '/answer', 'politics'), await sess(s.account),
                              { ticket: body.ticket, answer: { text: '（合成）作答' }, self_report: 'unsure' });
    assert.equal(sure.status, 422, sure.text);  // 简答不问把握度（specs/practice-unsure）：计量之前拒绝
    assert.equal(sure.body.code, 'INVALID_ANSWER');
    const blank = await answer('practice', s, body.ticket, { text: ' \n ' });
    assert.equal(blank.status, 422, blank.text);
    assert.equal(ops('p.answer'), calls);
    assert.equal((await reservations(s.id)).length, 0);
    const exact = await answer('practice', s, body.ticket, { text: '字'.repeat(MAX) });
    assert.equal(exact.status, 200, exact.text);
    // 填空（客观题）仍按 200 字：超了与原来同一个 422 INVALID
    item = { format: 'fill', stem: '（合成）填空' };
    const fill = await ticketFor('practice', s);
    const f = await answer('practice', s, fill.body.ticket, { text: 'x'.repeat(201) });
    assert.equal(f.status, 422, f.text);
    assert.equal(f.body.code, 'INVALID');
    item = TEXT_ITEM;
  });

  test('票据过期（本地）：没预留过 410、不预留；预留过（上一次结果未知）照样转学习服务找回原结果', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const t1 = (await ticketFor('practice', s)).body.ticket;
    const t2 = (await ticketFor('practice', s)).body.ticket;
    answerImpl = () => ({ kind: 'unknown', reason: 'timeout' });
    try {
      assert.equal((await answer('practice', s, t2, { text: '（合成）作答' })).status, 503);
    } finally {
      answerImpl = null;
    }
    clock += TTL_MS + 60_000;
    try {
      const x = await answer('practice', s, t1, { text: '（合成）作答' });
      assert.equal(x.status, 410, x.text);
      const y = await answer('practice', s, t2, { text: '（合成）作答' });
      assert.equal(y.status, 200, y.text);
      assert.deepEqual((await reservations(s.id)).map((r) => r.state), ['settled'], '过期票据没有新增预留');
    } finally {
      clock -= TTL_MS + 60_000;
    }
  });

  test('额度：留存态 402 retained_no_ai；单日上限 402 daily_cap_reached；宵禁 402 curfew：不调学习服务、不计次', async () => {
    item = TEXT_ITEM;
    const r = await kid('trial');
    await h.su.query(`UPDATE platform.subscription SET status = 'ended' WHERE student_id = $1`, [r.id]);
    let calls = ops('p.answer');
    const t = (await ticketFor('practice', r)).body.ticket;
    const x = await answer('practice', r, t, { text: '（合成）作答' });
    assert.equal(x.status, 402, x.text);
    assert.deepEqual({ code: x.body.code, reason: x.body.reason }, { code: 'QUOTA_UNAVAILABLE', reason: 'retained_no_ai' });
    assert.equal(ops('p.answer'), calls);
    assert.equal(await practiceLog(r.id), 0);

    const s = await kid();
    for (let i = 0; i < 6; i++) {
      const k = randomUUID();
      const out = await reserve(h.bff, s.account, { studentId: s.id, resourceType: 'ai_active_time', idempotencyKey: k,
                                                    requestFingerprint: meteringFingerprint('grade', { k }), quantity: 30, sourceMethod: 'grade' });
      assert.equal(out.outcome, 'reserved');
    }
    const t2 = (await ticketFor('practice', s)).body.ticket;
    calls = ops('p.answer');
    const cap = await answer('practice', s, t2, { text: '（合成）作答' });
    assert.equal(cap.status, 402, cap.text);
    assert.equal(cap.body.reason, 'daily_cap_reached');
    assert.equal(ops('p.answer'), calls);

    const c = await kid();
    const t3 = (await ticketFor('practice', c)).body.ticket;
    const day = h.clockMs();
    try {
      await h.setClock(atBeijing(23, 30));
      const cf = await answer('practice', c, t3, { text: '（合成）作答' });
      assert.equal(cf.status, 402, cf.text);
      assert.equal(cf.body.reason, 'curfew');
      assert.equal(ops('p.answer'), calls);
      assert.equal((await reservations(c.id)).length, 0);
    } finally {
      await h.setClock(day);
    }
  });

  test('客观题照旧：按题库自练计次，不预留 AI 资源；数学不受影响', async () => {
    const s = await kid();
    item = CHOICE_ITEM;
    try {
      for (const subject of ['politics', 'math']) {
        const t = (await ticketFor('practice', s, subject)).body.ticket;
        const r = await answer('practice', s, t, { choice: ['B'] }, subject);
        assert.equal(r.status, 200, r.text);
      }
      assert.equal(await practiceLog(s.id), 2);
      assert.equal((await reservations(s.id)).length, 0);
    } finally {
      item = TEXT_ITEM;
    }
  });

  test('复测：预检在预留之前（不过不预留）；简答预留、结算同一口径；确定失败释放；同票据重试不重复', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const t = (await ticketFor('retest', s)).body.ticket;
    const c0 = ops('r.check');
    const long = await answer('retest', s, t, { text: '字'.repeat(MAX + 1) });
    assert.equal(long.status, 422, long.text);
    assert.equal(long.body.code, 'INVALID');
    assert.equal(ops('r.check'), c0, '超长在预检与预留之前就拒绝');
    assert.equal((await reservations(s.id)).length, 0);
    checkImpl = () => ({ kind: 'failure', status: 409, problem: { code: 'RETEST_NOT_DUE', retryable: false } });
    try {
      const x = await answer('retest', s, t, { text: '（合成）作答' });
      assert.equal(x.status, 409, x.text);
      assert.equal((await reservations(s.id)).length, 0, '预检不过不预留');
    } finally {
      checkImpl = null;
    }
    const ok = await answer('retest', s, t, { text: '（合成）作答' });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body, { verdict: 'needs_review', pending_review: true,
                                entry: { entry_id: entryOf.get(s.id), status: 'waiting', waiting_reason: 'pending_review' } });
    const body = lastBody('r.answer');
    const rows = await reservations(s.id);
    assert.deepEqual(rows.map((r) => [r.resource, r.method, r.state, r.settled]), [['ai_active_time', 'grade', 'settled', 1]]);
    assert.equal(body['usage_id'], rows[0]!.usage);
    assert.equal(body['idempotency_key'], rows[0]!.key);
    const checks = ops('r.check');
    const again = await answer('retest', s, t, { text: '（合成）作答' });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('idempotent-replayed'), 'true');
    assert.equal(ops('r.check'), checks, '已预留过的键不再预检');
    assert.equal((await reservations(s.id)).length, 1);
    assert.equal(await practiceLog(s.id), 0);
    const other = await answer('retest', s, t, { text: '（合成）换了' });
    assert.equal(other.body.code, 'TICKET_USED');

    const s2 = await kid();
    const t2 = (await ticketFor('retest', s2)).body.ticket;
    answerImpl = () => ({ kind: 'failure', status: 410, problem: { code: 'TICKET_EXPIRED', retryable: false } });
    try {
      const gone = await answer('retest', s2, t2, { text: '（合成）作答' });
      assert.equal(gone.status, 410, gone.text);
      assert.deepEqual((await reservations(s2.id)).map((r) => r.state), ['released']);
    } finally {
      answerImpl = null;
    }
  });

  test('复测宵禁：已预留过的票据只找回原结果（不再预留、不调作答）；没预留过 402 curfew', async () => {
    item = TEXT_ITEM;
    const s = await kid();
    const t = (await ticketFor('retest', s)).body.ticket;
    const fresh = (await ticketFor('retest', s)).body.ticket;
    assert.equal((await answer('retest', s, t, { text: '（合成）作答' })).status, 200);
    const day = h.clockMs();
    try {
      await h.setClock(atBeijing(23, 30));
      const calls = ops('r.answer');
      const rp = await answer('retest', s, t, { text: '（合成）作答' });
      assert.equal(rp.status, 200, rp.text);
      assert.equal(rp.headers.get('idempotent-replayed'), 'true');
      assert.equal(ops('r.answer'), calls);
      const cf = await answer('retest', s, fresh, { text: '（合成）作答' });
      assert.equal(cf.status, 402, cf.text);
      assert.equal(cf.body.reason, 'curfew');
      assert.equal((await reservations(s.id)).length, 1);
    } finally {
      await h.setClock(day);
    }
  });
});
