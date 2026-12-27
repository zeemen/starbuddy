// 点点课堂外入口意图判断学生端路由的集成测试（specs/diandian-entry-intent PR 3b）：一次性 Postgres（真库：真实会话、RLS、
// platform.is_self_student、platform.subject_enrollment、platform.meter_guard_status）+ 本进程里的 BFF + 可编程的假学习服务
// （按 services/learning/openapi/entry-internal.v0.yaml 的响应形状；学习服务本身在 services/learning/tests/test_entry_intent_api.py）。
// 覆盖：开关关 404、没配学习服务 503；只认学生本人（兄妹、另一户、不存在 404，家长 403，越权不到学习服务）；
// 科目由平台按在读学科给（暂停的不算，前端传不进来），没有在读学科 409；宵禁 402；不计量（没有预留、额度不变）；
// 学习服务的决定按白名单转（科目换成前端学科码），形状不对、结果未知 503 且不重试；限流每分钟 10 次；日志不记学生 ID 与原文。
// 全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { P } from '../src/http/problems.ts';
import type { EntryLearning, EntryOutcome, IntentBody, IntentRequest } from '../src/entry/learning-client.ts';
import { counters, createFamily, HAS_DB, setupHarness, type Harness } from './harness.ts';
import { callAs, startShell, type ShellHarness } from './shell-harness.ts';

const TEXT = '（合成题目）一个数加 3 等于 5，这个数是几？';

describe('点点课堂外入口（BFF 学生端意图判断路由）', { skip: HAS_DB ? false : '没有 PGHOST' }, () => {
  let h: Harness;
  let shell: ShellHarness;
  let off: ShellHarness;
  let bare: ShellHarness;
  const logs: Record<string, unknown>[] = [];
  const seen: IntentRequest[] = [];
  const talked: string[] = [];
  let talk: EntryOutcome<IntentBody> | null = null;
  let impl: ((b: IntentRequest) => EntryOutcome<IntentBody>) | null = null;
  const F = { g: '', S: '', aS: '', S2: '', aS2: '' };
  const O = { g: '', T: '', aT: '' };

  const fake: EntryLearning = {
    async intent(b) {
      seen.push({ ...b, subjects: [...b.subjects] });
      if (impl) return impl(b);
      return { kind: 'ok', status: 200, replayed: false, body: { decision: 'route', intent: 'hint', subject: 'aya', node_id: 'MATH.SYN.T1.N1' } };
    },
    async referral(b) {
      talked.push(b.student_ref);
      return talk ?? { kind: 'ok', status: 200, replayed: false, body: { decision: 'referral', intent: null, subject: null, node_id: null } };
    },
  };
  const ok = (body: IntentBody): EntryOutcome<IntentBody> => ({ kind: 'ok', status: 200, replayed: false, body });

  const sess = (account: string) => shell.sessionFor(account);
  const path = (student: string) => `/students/${student}/entry/intent`;
  const reservations = async (student: string) =>
    (await h.su.query(`SELECT count(*)::int AS n FROM platform.usage_reservation WHERE student_id = $1`, [student])).rows[0].n as number;
  const enroll = (student: string, subject: string, status: string) =>
    h.su.query(`INSERT INTO platform.subject_enrollment (student_id, subject, status) VALUES ($1, $2, $3)`, [student, subject, status]);

  before(async () => {
    h = await setupHarness();
    const common = { log: (l: Record<string, unknown>) => logs.push(l) };
    shell = await startShell(h.bff, h.su, { ...common, entry: { enabled: true, learning: fake } });
    off = await startShell(h.bff, h.su, common);
    bare = await startShell(h.bff, h.su, { ...common, entry: { enabled: true } });
    const f = await createFamily(h, { source: 'pilot_virtual', children: 2 });
    Object.assign(F, { g: f.guardian, S: f.students[0]!.id, aS: f.students[0]!.account, S2: f.students[1]!.id, aS2: f.students[1]!.account });
    const o = await createFamily(h, { source: 'pilot_virtual' });
    Object.assign(O, { g: o.guardian, T: o.students[0]!.id, aT: o.students[0]!.account });
    // S 在读数学、道法，语文暂停；S2 没有在读学科；T 在读语文
    await enroll(F.S, 'aya', 'active');
    await enroll(F.S, 'zhixing', 'active');
    await enroll(F.S, 'wenli', 'paused');
    await enroll(O.T, 'wenli', 'active');
  });

  after(async () => {
    await shell?.close();
    await off?.close();
    await bare?.close();
    await h?.close();
  });

  test('开关关闭：路由不注册，与表外路径逐字节相同的 404；开关打开但没配学习服务：503 ENTRY_UNAVAILABLE', async () => {
    const st = await off.sessionFor(F.aS);
    const outside = await callAs(off.base, 'GET', '/bff/v0/definitely-not-a-route', st);
    const x = await callAs(off.base, 'POST', path(F.S), st, { text: TEXT });
    assert.equal(x.status, 404);
    assert.equal(x.text, outside.text);
    assert.equal(x.text, P.NOT_FOUND);
    const y = await callAs(bare.base, 'POST', path(F.S), await bare.sessionFor(F.aS), { text: TEXT });
    assert.equal(y.status, 503, y.text);
    assert.equal(y.body.code, 'ENTRY_UNAVAILABLE');
    assert.equal(seen.length, 0);
  });

  test('本人：科目按在读学科给（暂停的不算），原文原样转；决定按白名单转，科目换成前端学科码；不计量', async () => {
    const before = await counters(h, F.S, 'mistake_analysis');
    const r = await callAs(shell.base, 'POST', path(F.S), await sess(F.aS), { text: TEXT });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { decision: 'route', intent: 'hint', subject: 'math', node_id: 'MATH.SYN.T1.N1' });
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(seen.at(-1), { student_ref: F.S, subjects: ['aya', 'zhixing'], text: TEXT });
    for (const banned of [TEXT, F.S, 'aya']) assert.ok(!r.text.includes(banned), banned);
    assert.equal(await reservations(F.S), 0, '不预留');
    assert.deepEqual(await counters(h, F.S, 'mistake_analysis'), before, '额度不变');
  });

  test('其余决定原样转（选择卡带前端学科码；关掉、转介、引回学习不带科目）', async () => {
    const cases: [IntentBody, Record<string, unknown>][] = [
      [{ decision: 'choose', intent: null, subject: 'zhixing', node_id: null }, { decision: 'choose', intent: null, subject: 'politics', node_id: null }],
      [{ decision: 'choose', intent: null, subject: null, node_id: null }, { decision: 'choose', intent: null, subject: null, node_id: null }],
      [{ decision: 'close', intent: null, subject: null, node_id: null }, { decision: 'close', intent: null, subject: null, node_id: null }],
      [{ decision: 'referral', intent: null, subject: null, node_id: null }, { decision: 'referral', intent: null, subject: null, node_id: null }],
      [{ decision: 'back_to_study', intent: null, subject: null, node_id: null }, { decision: 'back_to_study', intent: null, subject: null, node_id: null }],
    ];
    try {
      for (const [upstream, want] of cases) {
        impl = () => ok(upstream);
        const r = await callAs(shell.base, 'POST', path(F.S), await sess(F.aS), { text: TEXT });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body, want);
      }
    } finally {
      impl = null;
    }
  });

  test('只认学生本人：家长 403；兄妹、另一户、不存在 404；越权请求不到学习服务', async () => {
    const n = seen.length;
    const g = await callAs(shell.base, 'POST', path(F.S), await sess(F.g), { text: TEXT });
    assert.equal(g.status, 403, g.text);
    for (const [account, student] of [[F.aS2, F.S], [O.aT, F.S], [F.aS, O.T], [F.aS, randomUUID()]] as const) {
      const r = await callAs(shell.base, 'POST', path(student), await sess(account), { text: TEXT });
      assert.equal(r.status, 404, `${account} → ${student}`);
      assert.equal(r.text, P.NOT_FOUND);
    }
    assert.equal(seen.length, n);
  });

  test('请求体不合格 422 INVALID（与其他路由逐字节相同），不调学习服务；前端传不进科目、学生与额度字段', async () => {
    const n = seen.length;
    for (const body of [{}, { text: '' }, { text: '   ' }, { text: '字'.repeat(501) }, { text: 5 }, { text: TEXT, subjects: ['wenli'] },
                        { text: TEXT, student_ref: O.T }, { text: TEXT, usage_id: randomUUID() }, { text: TEXT, idempotency_key: randomUUID() }]) {
      const r = await callAs(shell.base, 'POST', path(F.S), await sess(F.aS), body);
      assert.equal(r.status, 422, JSON.stringify(body).slice(0, 40));
      assert.equal(r.text, P.INVALID);
    }
    assert.equal(seen.length, n);
  });

  test('没有在读任何可带题来问的科目：409 ENTRY_NO_SUBJECTS，不调学习服务', async () => {
    const n = seen.length;
    const r = await callAs(shell.base, 'POST', path(F.S2), await sess(F.aS2), { text: TEXT });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, 'ENTRY_NO_SUBJECTS');
    assert.equal(seen.length, n);
  });

  test('宵禁：402 reason = curfew，不调学习服务', async () => {
    const n = seen.length;
    await h.su.query(`INSERT INTO platform.student_time_guard (student_id, daily_cap_minutes, curfew_start, curfew_end, updated_at, updated_by)
                      VALUES ($1, 600, '00:00', '23:59', now(), $2)
                      ON CONFLICT (student_id) DO UPDATE SET curfew_start = '00:00', curfew_end = '23:59'`, [F.S, F.g]);
    try {
      const r = await callAs(shell.base, 'POST', path(F.S), await sess(F.aS), { text: TEXT });
      assert.equal(r.status, 402, r.text);
      assert.equal(r.body.reason, 'curfew');
      assert.equal(seen.length, n);
    } finally {
      await h.su.query(`DELETE FROM platform.student_time_guard WHERE student_id = $1`, [F.S]);
    }
  });

  test('学习服务：404 → 404；没开（501）→ 503 ENTRY_UNAVAILABLE；结果未知、决定不合格 → 503 UPSTREAM_UNAVAILABLE；都不重试', async () => {
    const cases: [EntryOutcome<IntentBody>, number, string][] = [
      [{ kind: 'failure', status: 404, problem: { code: 'NOT_FOUND' } }, 404, 'NOT_FOUND'],
      [{ kind: 'failure', status: 400, problem: { code: 'SUBJECT_NOT_SUPPORTED' } }, 503, 'UPSTREAM_UNAVAILABLE'],
      [{ kind: 'unknown', reason: '501 ENTRY_UNAVAILABLE' }, 503, 'ENTRY_UNAVAILABLE'],
      [{ kind: 'unknown', reason: '500 INTERNAL' }, 503, 'UPSTREAM_UNAVAILABLE'],
      [{ kind: 'unknown', reason: 'TimeoutError' }, 503, 'UPSTREAM_UNAVAILABLE'],
      // 科目不是这次给的（S 没在读语文）、多带一段文字、不认识的决定
      [ok({ decision: 'route', intent: 'hint', subject: 'wenli', node_id: 'CHN.SYN.T1.N1' }), 503, 'UPSTREAM_UNAVAILABLE'],
      [ok({ decision: 'close', intent: null, subject: null, node_id: null, text: '答案是 2' } as IntentBody), 503, 'UPSTREAM_UNAVAILABLE'],
      [ok({ decision: 'answer', intent: null, subject: null, node_id: null }), 503, 'UPSTREAM_UNAVAILABLE'],
    ];
    try {
      for (const [outcome, status, code] of cases) {
        impl = () => outcome;
        const n = seen.length;
        const r = await callAs(shell.base, 'POST', path(F.S), await sess(F.aS), { text: TEXT });
        assert.equal(r.status, status, `${JSON.stringify(outcome)} → ${r.text}`);
        assert.equal(r.body.code, code);
        assert.equal(seen.length, n + 1, '每次调用都是一次模型调用：不重试');
        assert.ok(!r.text.includes('答案'), '不转学习服务的文字');
      }
    } finally {
      impl = null;
    }
  });

  test('想找人说说：只转学生 ID，回 referral；宵禁、没有在读学科也能用；不是本人到不了学习服务；失败映射；开关关 404', async () => {
    const p = (student: string) => `/students/${student}/entry/referral`;
    const want = { decision: 'referral', intent: null, subject: null, node_id: null };
    await h.su.query(`INSERT INTO platform.student_time_guard (student_id, daily_cap_minutes, curfew_start, curfew_end, updated_at, updated_by)
                      VALUES ($1, 600, '00:00', '23:59', now(), $2)`, [F.S, F.g]);
    try {
      for (const [account, student] of [[F.aS, F.S], [F.aS2, F.S2]] as const) {
        const r = await callAs(shell.base, 'POST', p(student), await sess(account));
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body, want);
        assert.equal(talked.at(-1), student);
      }
      const n = talked.length;
      assert.equal((await callAs(shell.base, 'POST', p(F.S), await sess(F.g))).status, 403);
      for (const [account, student] of [[F.aS2, F.S], [O.aT, F.S], [F.aS, randomUUID()]] as const) {
        assert.equal((await callAs(shell.base, 'POST', p(student), await sess(account))).text, P.NOT_FOUND);
      }
      assert.equal((await callAs(off.base, 'POST', p(F.S), await off.sessionFor(F.aS))).text, P.NOT_FOUND);
      assert.equal(talked.length, n);
      for (const [o, status, code] of [
        [{ kind: 'failure', status: 404, problem: { code: 'NOT_FOUND' } }, 404, 'NOT_FOUND'],
        [{ kind: 'unknown', reason: '501 ENTRY_UNAVAILABLE' }, 503, 'ENTRY_UNAVAILABLE'],
        [{ kind: 'unknown', reason: 'TimeoutError' }, 503, 'UPSTREAM_UNAVAILABLE'],
        [ok({ decision: 'close', intent: null, subject: null, node_id: null }), 503, 'UPSTREAM_UNAVAILABLE'],
      ] as [EntryOutcome<IntentBody>, number, string][]) {
        talk = o;
        const r = await callAs(shell.base, 'POST', p(F.S), await sess(F.aS));
        assert.deepEqual([r.status, r.body.code], [status, code]);
      }
      assert.equal(await reservations(F.S), 0, '不计量');
    } finally {
      talk = null;
      await h.su.query(`DELETE FROM platform.student_time_guard WHERE student_id = $1`, [F.S]);
    }
  });

  test('限流：每会话每分钟 10 次，第 11 次 429，不调学习服务', async () => {
    // 新的一户（会话只在这条用例里用，前面的请求不占这个桶）：在读语文
    const fam = await createFamily(h, { source: 'pilot_virtual' });
    const R = fam.students[0]!;
    await enroll(R.id, 'wenli', 'active');
    const st = await sess(R.account);
    impl = () => ok({ decision: 'route', intent: 'learn', subject: 'wenli', node_id: 'CHN.SYN.T1.N1' });
    // 测试夹具把限流阈值放大了一万倍（shell-harness.ts）：这条用例把入口桶换回 config/auth.json 的原值（每分钟 10 次，shell-openapi 核对）
    const rule = shell.config.rate_limits['entry.session.minute']!;
    const relaxed = rule.limit;
    rule.limit = 10;
    try {
      for (let i = 0; i < 10; i++) {
        const r = await callAs(shell.base, 'POST', path(R.id), st, { text: TEXT });
        assert.equal(r.status, 200, `${i} ${r.text}`);
        assert.deepEqual(r.body, { decision: 'route', intent: 'learn', subject: 'chinese', node_id: 'CHN.SYN.T1.N1' });
      }
      assert.deepEqual(seen.at(-1)!.subjects, ['wenli']);
      const n = seen.length;
      const r = await callAs(shell.base, 'POST', path(R.id), st, { text: TEXT });
      assert.equal(r.status, 429, r.text);
      assert.equal(seen.length, n);
    } finally {
      impl = null;
      rule.limit = relaxed;
    }
  });

  test('日志：有入口路由的访问日志；不记学生 ID 与原文', () => {
    const text = JSON.stringify(logs);
    assert.ok(logs.some((l) => String(l['route'] ?? '').includes('/entry/intent')), '有入口路由的访问日志');
    for (const banned of [F.S, O.T, TEXT, '合成题目']) assert.ok(!text.includes(banned), banned);
  });
});
