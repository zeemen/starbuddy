// 建档接口集成测试（SIE-01 验收：写入授权、互不可见、取值校验、404 不泄露、日志不带答案）。
// 一次性 Postgres，登录角色 bff_app 只继承 starbuddy_bff；合成家庭来自 db/seeds/dev/star-map-synthetic.sql（规则 8）。
// 4-H H2：挂在统一壳路由表上，身份只来自真实会话（tests/shell-harness.ts），写入另带 Origin 与 CSRF 令牌。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { withAccount } from '../src/metering/db.ts';
import { ensureExamScopeNodes } from './harness.ts';
import { fetchAs, startShell, type ShellHarness } from './shell-harness.ts';

const HAS_DB = Boolean(process.env['PGHOST']);
const ROOT = new URL('../../../', import.meta.url);
const ID = {
  gS: '5a000000-0000-4000-8000-0000000000a1',  // S1、S2 的家长
  gO: '5a000000-0000-4000-8000-0000000000a2',  // 无关家庭的家长
  S1acc: '5a000000-0000-4000-8000-0000000000b1',
  S2acc: '5a000000-0000-4000-8000-0000000000b2',
  S1: '5a000000-0000-4000-8000-0000000000c1',
  S2: '5a000000-0000-4000-8000-0000000000c2',
  missing: '5a000000-0000-4000-8000-00000000ffff',
};

let su: pg.Pool;
let bff: pg.Pool;
let shell: ShellHarness;
let dropExamScope: () => Promise<void> = async () => {};
let base = '';
const logs: Record<string, unknown>[] = [];
/** 考试记录删除后的通知（洞察服务客户端的替身）：记下参数，回答由 notifyOk 控制 */
const notes: unknown[][] = [];
let notifyOk = true;

before(async () => {
  if (!HAS_DB) return;
  su = new pg.Pool({ user: 'postgres', max: 3 });
  await su.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bff_app') THEN
      CREATE ROLE bff_app LOGIN IN ROLE starbuddy_bff;
      CREATE ROLE scheduler_app LOGIN IN ROLE starbuddy_scheduler;
    END IF; END $$;`);
  const seeded = await su.query(`SELECT 1 FROM platform.household WHERE id = '5a000000-0000-4000-8000-0000000000d1'`);
  if (seeded.rowCount === 0) {
    const register = execFileSync(process.execPath, ['--no-warnings', '../../tools/content-register/aya.ts'],
      { cwd: new URL('adapters/aya/', ROOT), encoding: 'utf8', maxBuffer: 16 << 20 });
    await su.query(register);
    const seeder = await su.connect();
    try {
      await seeder.query(`SET starbuddy.allow_synthetic_seed = 'on'`);
      await seeder.query(readFileSync(new URL('db/seeds/dev/syn-publish-content.sql', ROOT), 'utf8'));  // 种子要用的合成发布函数（迁移 0039）
      await seeder.query(readFileSync(new URL('db/seeds/dev/star-map-synthetic.sql', ROOT), 'utf8'));
    } finally {
      seeder.release(true);
    }
  }
  dropExamScope = await ensureExamScopeNodes(su);  // 考试安排的范围节点须在已发布地图里（迁移 0077）
  bff = new pg.Pool({ user: 'bff_app', max: 5 });
  shell = await startShell(bff, su, { log: (l) => logs.push(l),
    onboarding: { examDeleted: { notify: async (...a) => { notes.push(a); return notifyOk; } } } });
  base = shell.base;
});

after(async () => {
  if (!HAS_DB) return;
  await shell.close();
  await dropExamScope();
  await bff.end();
  await su.end();
});

const url = (student: string, sub = '') => `${base}/bff/v0/students/${student}/onboarding${sub}`;
const call = (method: string, u: string, account?: string, body?: unknown) => fetchAs(shell, method, u, account, body);
const view = async (student: string, account: string) => (await (await call('GET', url(student), account)).json()) as any;

test('学生写自述、家长写家长观察；互不可见', { skip: !HAS_DB }, async () => {
  let r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: 'through.g9.near_term_goal', value: { text: '合成：期末数学提高十分' }, expected_generation: 0 });
  assert.equal(r.status, 200);
  r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: 'outer.g1.weekly_available_time', value: { minutes: 300 }, expected_generation: 0 });
  assert.equal(r.status, 200);
  r = await call('PUT', url(ID.S1, '/answers'), ID.gS, { field_id: 'outer.g1.weekly_available_time', value: { minutes: 120 }, expected_generation: 0 });
  assert.equal(r.status, 200);
  const me = await view(ID.S1, ID.S1acc);
  assert.equal(me.role, 'self');
  assert.equal(me.reports['outer.g1.weekly_available_time'].minutes, 300);
  assert.ok(!JSON.stringify(me).includes('120'), '学生看不到家长说的 120 分钟');
  const parent = await view(ID.S1, ID.gS);
  assert.equal(parent.role, 'guardian');
  assert.equal(parent.reports['outer.g1.weekly_available_time'].minutes, 120);
  assert.ok(!JSON.stringify(parent.reports).includes('期末数学') && !JSON.stringify(parent.generations).includes('near_term_goal'),
    '家长自己那一方（reports、generations）里没有学生自述');
  // 0074 / 0075：名单内 5 项孩子的回答另放在 child_reports，与家长自己的回答分开（说法不同两边都在，不取平均）
  assert.equal(parent.child_reports['through.g9.near_term_goal'].value.text, '合成：期末数学提高十分');
  assert.equal(parent.child_reports['outer.g1.weekly_available_time'].value.minutes, 300);
  assert.equal(parent.reports['outer.g1.weekly_available_time'].minutes, 120, '同一题家长自己的 120 分钟照旧在 reports');
  assert.ok(!('child_reports' in me), '学生视图不带 child_reports');
  // 同一题，家长用学生专属字段、学生用家长专属字段：取值不合要求
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.gS, { field_id: 'through.g9.near_term_goal', value: { text: 'x' }, expected_generation: 0 })).status, 422);
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: 'outer.g8.cooperation_capacity', value: { level: 'regular' }, expected_generation: 0 })).status, 422);
});

test('代号（迁移 0068）：视图带出代号；带旧代号 409 STALE_GENERATION、不写入；不带或不合规 422', { skip: !HAS_DB }, async () => {
  const field = 'middle.g6.stated_interests';
  const g0 = (await view(ID.S1, ID.S1acc)).generations[field] ?? 0;
  let r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: field, value: { text: '合成兴趣：天文' }, expected_generation: g0 });
  assert.equal(r.status, 200);
  const v1 = await view(ID.S1, ID.S1acc);
  assert.equal(v1.generations[field], g0 + 1, '写入后视图里的代号加一');
  r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: field, value: { text: '合成兴趣：过期页面' }, expected_generation: g0 });
  assert.equal(r.status, 409);
  const body = (await r.json()) as any;
  assert.equal(body.code, 'STALE_GENERATION');
  assert.ok(!JSON.stringify(body).includes('过期页面'), '错误体不回显输入');
  assert.equal((await view(ID.S1, ID.S1acc)).reports[field].text, '合成兴趣：天文', '旧代号的提交没有盖掉答案');
  for (const bad of [undefined, null, -1, 1.5, '1', g0 + 1e10]) {
    const b: Record<string, unknown> = { field_id: field, value: { text: '合成兴趣：坏代号' } };
    if (bad !== undefined) b['expected_generation'] = bad;
    assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, b)).status, 422, String(bad));
  }
  r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: field, value: { text: '合成兴趣：围棋' }, expected_generation: g0 + 1 });
  assert.equal(r.status, 200, '带上新代号可以再改');
  // 家长那一方的代号各计各的，不出现在学生视图里（互不可见）
  assert.ok(!(field in (await view(ID.S1, ID.gS)).generations), '家长视图里没有学生字段的代号');
});

test('逐条删除（迁移 0069）：带代号删掉自己的答案，只留墓碑；旧代号 409、已删 404；家长删不了孩子的自述', { skip: !HAS_DB }, async () => {
  const field = 'middle.g6.self_pain_points';
  const g0 = (await view(ID.S1, ID.S1acc)).generations[field] ?? 0;
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: field, value: { points: ['concept'] }, expected_generation: g0 })).status, 200);
  let r = await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, { field_id: field, expected_generation: g0 });
  assert.equal(r.status, 409, '拿写入前的旧代号删：409');
  assert.equal(((await r.json()) as any).code, 'STALE_GENERATION');
  assert.deepEqual((await view(ID.S1, ID.S1acc)).reports[field], { points: ['concept'] }, '被拒的删除不动答案');
  r = await call('POST', url(ID.S1, '/answers/delete'), ID.gS, { field_id: field, expected_generation: g0 + 1 });
  assert.equal(r.status, 422, '家长删孩子的自述：家长端删除只走家长观察，这一方没有这个字段（422）；孩子的答案不动');
  assert.deepEqual((await view(ID.S1, ID.S1acc)).reports[field], { points: ['concept'] });
  for (const bad of [undefined, null, -1, 1.5, '1']) {
    const b: Record<string, unknown> = { field_id: field };
    if (bad !== undefined) b['expected_generation'] = bad;
    assert.equal((await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, b)).status, 422, String(bad));
  }
  assert.equal((await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, { field_id: 7, expected_generation: g0 + 1 })).status, 422, '字段不是字符串');
  r = await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, { field_id: field, expected_generation: g0 + 1 });
  assert.equal(r.status, 200, '带上读到的代号可以删');
  const v = await view(ID.S1, ID.S1acc);
  assert.ok(!(field in v.reports), '视图里不再有这个答案');
  assert.equal(v.generations[field], g0 + 2, '代号是墓碑的代号');
  const rows = await su.query(`SELECT count(*)::int AS n, bool_and(value IS NULL) AS tomb FROM insight.self_report WHERE student_id = $1 AND field_id = $2`, [ID.S1, field]);
  assert.deepEqual(rows.rows[0], { n: 1, tomb: true }, '库里这个字段只剩一条墓碑');
  r = await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, { field_id: field, expected_generation: g0 + 2 });
  assert.equal(r.status, 404, '已经删过再删：404');
  r = await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: field, value: { points: ['time'] }, expected_generation: g0 + 1 });
  assert.equal(r.status, 409, '删除前打开的页面拿旧代号提交：409，删掉的值不复活');
  // 家长删自己写的观察
  const gf = 'outer.g8.cooperation_capacity';
  const h0 = (await view(ID.S1, ID.gS)).generations[gf] ?? 0;
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.gS, { field_id: gf, value: { level: 'regular' }, expected_generation: h0 })).status, 200);
  assert.equal((await call('POST', url(ID.S1, '/answers/delete'), ID.S1acc, { field_id: gf, expected_generation: h0 + 1 })).status, 422,
    '学生删家长的字段：不合要求（自述没有这个字段）');
  assert.equal((await call('POST', url(ID.S1, '/answers/delete'), ID.gS, { field_id: gf, expected_generation: h0 + 1 })).status, 200);
  assert.ok(!(gf in (await view(ID.S1, ID.gS)).reports), '家长视图里不再有这个答案');
});

test('家长读删孩子的 5 项回答（迁移 0074 / 0075）：只见名单内的，带代号删；学生走这条路由 404；名单外、已删、别家都 404', { skip: !HAS_DB }, async () => {
  const field = 'through.g9.focus_subject';
  const other = 'middle.g6.stated_interests';  // S2 的 learning_mode_preference 留给后面的并发用例
  const g0 = (await view(ID.S2, ID.S2acc)).generations[field] ?? 0;
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.S2acc, { field_id: field, value: { subject: 'aya' }, expected_generation: g0 })).status, 200);
  const o0 = (await view(ID.S2, ID.S2acc)).generations[other] ?? 0;
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.S2acc, { field_id: other, value: { text: '合成兴趣：不给家长看' }, expected_generation: o0 })).status, 200);
  const p1 = await view(ID.S2, ID.gS);
  const got = p1.child_reports[field];
  assert.deepEqual(got.value, { subject: 'aya' });
  assert.equal(got.generation, g0 + 1, '家长读到的代号与孩子那边一致');
  assert.ok(typeof got.answered_at === 'string' && !Number.isNaN(Date.parse(got.answered_at)));
  assert.ok(!(other in p1.child_reports) && !JSON.stringify(p1).includes('不给家长看'), '名单外的自述（middle.g6）家长读不到');
  assert.ok(!JSON.stringify(p1.child_reports).includes(ID.S2acc), '不带填写人账号');

  const del = url(ID.S2, '/child-answers/delete');
  // 学生会话：与“不存在”逐字节相同的 404（路由只给家长），孩子的答案不动
  const ref = await (await call('GET', url(ID.missing), ID.S2acc)).text();
  let r = await call('POST', del, ID.S2acc, { field_id: field, expected_generation: g0 + 1 });
  assert.equal(r.status, 404);
  assert.equal(await r.text(), ref);
  r = await call('POST', del, ID.S2acc, 'not-an-object');
  assert.equal(r.status, 404, '学生会话连请求体错误都先 404');
  assert.deepEqual((await view(ID.S2, ID.S2acc)).reports[field], { subject: 'aya' });
  // 另一户家长、名单外字段：404；坏代号 422；旧代号 409
  assert.equal((await call('POST', del, ID.gO, { field_id: field, expected_generation: g0 + 1 })).status, 404, '另一户家长');
  assert.equal((await call('POST', del, ID.gS, { field_id: other, expected_generation: o0 + 1 })).status, 404, '名单外的自述家长删不了');
  assert.equal((await call('POST', del, ID.gS, { field_id: 'outer.g8.cooperation_capacity', expected_generation: 0 })).status, 404, '家长观察字段不是孩子的回答');
  for (const bad of [undefined, null, -1, 1.5, '1']) {
    const b: Record<string, unknown> = { field_id: field };
    if (bad !== undefined) b['expected_generation'] = bad;
    assert.equal((await call('POST', del, ID.gS, b)).status, 422, String(bad));
  }
  assert.equal((await call('POST', del, ID.gS, { field_id: 7, expected_generation: g0 + 1 })).status, 422, '字段不是字符串');
  r = await call('POST', del, ID.gS, { field_id: field, expected_generation: g0 });
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as any).code, 'STALE_GENERATION');
  assert.equal((await call('POST', del, ID.gS, { field_id: field, expected_generation: g0 + 1 })).status, 200, '带读到的代号删掉孩子的回答');
  assert.ok(!(field in (await view(ID.S2, ID.gS)).child_reports), '家长视图里不再有这一项');
  const kid = await view(ID.S2, ID.S2acc);
  assert.ok(!(field in kid.reports), '孩子视图里也没有了（删的是孩子那一行）');
  assert.equal(kid.generations[field], g0 + 2, '代号是墓碑的代号');
  const { rows: [tomb] } = await su.query(`SELECT count(*)::int AS n, bool_and(value IS NULL) AS tomb, bool_and(respondent_account_id = $3) AS by_guardian
                                             FROM insight.self_report WHERE student_id = $1 AND field_id = $2`, [ID.S2, field, ID.gS]);
  assert.deepEqual(tomb, { n: 1, tomb: true, by_guardian: true }, '只剩一条墓碑，填写人记删除它的家长');
  assert.equal((await call('POST', del, ID.gS, { field_id: field, expected_generation: g0 + 2 })).status, 404, '已删过再删 404');
  assert.deepEqual((await view(ID.S2, ID.S2acc)).reports[other], { text: '合成兴趣：不给家长看' }, '名单外的回答不受影响');
  // 孩子照样能重填，家长又能读到
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.S2acc, { field_id: field, value: { subject: 'wenli' }, expected_generation: g0 + 2 })).status, 200);
  assert.deepEqual((await view(ID.S2, ID.gS)).child_reports[field].value, { subject: 'wenli' });
});

test('家长观察原文（迁移 0076）：家长写、读、删 outer.g8 五项；学生写不了也看不到；新步骤名记得进度', { skip: !HAS_DB }, async () => {
  const f = 'outer.g8.expectation';
  let r = await call('PUT', url(ID.S2, '/answers'), ID.gS, { field_id: f, value: { text: '合成：希望多读课外书' }, expected_generation: 0 });
  assert.equal(r.status, 200);
  const parent = await view(ID.S2, ID.gS);
  assert.equal(parent.reports[f].text, '合成：希望多读课外书');
  assert.equal(parent.generations[f], 1);
  assert.ok(!JSON.stringify(await view(ID.S2, ID.S2acc)).includes('课外书'), '学生视图里没有家长写的原文');
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.S2acc, { field_id: f, value: { text: '合成' }, expected_generation: 0 })).status, 422,
    '学生写家长观察字段：不合要求');
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.gS, { field_id: f, value: { text: '' }, expected_generation: 1 })).status, 422, '空原文 422');
  assert.equal((await call('PUT', url(ID.S2, '/answers'), ID.gS, { field_id: f, value: { text: 'x'.repeat(201) }, expected_generation: 1 })).status, 422,
    '超过 200 字 422');
  r = await call('POST', url(ID.S2, '/answers/delete'), ID.gS, { field_id: f, expected_generation: 1 });
  assert.equal(r.status, 200);
  assert.ok(!(f in (await view(ID.S2, ID.gS)).reports), '删掉后视图不再列出');
  for (const step of ['routine', 'sleep', 'accompany', 'expectation']) {
    assert.equal((await call('POST', url(ID.S2, '/progress'), ID.gS, { step, status: 'skipped' })).status, 200, step);
  }
  assert.equal((await call('POST', url(ID.S2, '/progress'), ID.gS, { step: 'school_communication', status: 'started' })).status, 422,
    '家校沟通不进建档步骤');
});

test('兄妹、另一户家长、不存在、非法 ID：同一个 404', { skip: !HAS_DB }, async () => {
  const ref = await call('GET', url(ID.missing), ID.S1acc);
  assert.equal(ref.status, 404);
  const refBody = await ref.text();
  for (const [student, account] of [[ID.S2, ID.S1acc], [ID.S1, ID.gO], [ID.S1, ID.S2acc], ['not-a-uuid', ID.S1acc]] as const) {
    const r = await call('GET', url(student), account);
    assert.equal(r.status, 404, `${student} ${account}`);
    assert.equal(await r.text(), refBody);
  }
  const w = await call('PUT', url(ID.S1, '/answers'), ID.gO, { field_id: 'outer.g1.devices', value: { devices: ['phone'] }, expected_generation: 0 });
  assert.equal(w.status, 404);
  assert.equal(await w.text(), refBody);
});

test('考试记录、教材版本、进度；学生看不到排名区间', { skip: !HAS_DB }, async () => {
  const exam = { subject: 'aya', exam_type: 'midterm', exam_date: '2026-11-10', full_score: 100, raw_score: 92, rank_band: 'top30' };
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.gS, exam)).status, 200);
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.S1acc, { ...exam, raw_score: 95, rank_band: 'top10' })).status, 422, '学生不能录排名区间');
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.S1acc, { ...exam, raw_score: 95, rank_band: 7 })).status, 422, '非字符串不当成 null');
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.S1acc, { ...exam, raw_score: 95, rank_band: null })).status, 200);
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.S1acc, { ...exam, raw_score: 101 })).status, 422);
  assert.equal((await call('POST', url(ID.S1, '/exams'), ID.S1acc, { ...exam, exam_date: '11/10' })).status, 422);
  const me = await view(ID.S1, ID.S1acc);
  assert.equal(me.exams.length, 1);
  assert.ok(!('rank_band' in me.exams[0]));
  assert.equal((await view(ID.S1, ID.gS)).exams.length, 2);
  assert.equal((await call('PUT', url(ID.S1, '/textbooks'), ID.S1acc, { subject: 'aya', textbook_version: 'suke-2024' })).status, 200);
  assert.equal((await call('PUT', url(ID.S1, '/textbooks'), ID.gS, { subject: 'zhixing', textbook_version: null })).status, 200);
  assert.equal((await call('PUT', url(ID.S1, '/textbooks'), ID.gS, { subject: 'aya', textbook_version: 'Bad Code' })).status, 422);
  assert.deepEqual((await view(ID.S1, ID.S1acc)).textbooks, { aya: 'suke-2024' }, '学生只看到自己填的教材版本');
  assert.deepEqual((await view(ID.S1, ID.gS)).textbooks, { zhixing: null }, '家长只看到自己填的教材版本');
  assert.equal((await call('POST', url(ID.S1, '/progress'), ID.S1acc, { step: 'onboarding', status: 'started' })).status, 200);
  assert.deepEqual((await view(ID.S1, ID.S1acc)).progress, [{ step: 'onboarding', status: 'started' }]);
  assert.deepEqual((await view(ID.S1, ID.gS)).progress, [], '进度按填写人分开');
  assert.equal((await call('POST', url(ID.S1, '/progress'), ID.S1acc, { step: 'made_up', status: 'started' })).status, 422, '步骤名只收白名单');
});

test('删除考试记录（迁移 0072）：只能删本人录入的成绩与安排；删后通知洞察服务，通知失败不影响结果', { skip: !HAS_DB }, async () => {
  const dayPlus = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const planId = await withAccount(bff, ID.gS, async (c) => (await c.query<{ id: string }>(
    `SELECT insight.submit_exam_plan($1, 'aya'::platform.subject, 'final', $2::date, 120, ARRAY['MATH.TRU.T1.A']) AS id`, [ID.S1, dayPlus(30)])).rows[0]!.id);
  const g = await view(ID.S1, ID.gS);
  const mineScore = g.exams.find((e: any) => e.mine === true)!;
  const childScore = g.exams.find((e: any) => e.mine === false)!;
  assert.ok(mineScore && childScore, '家长视图里有自己录的与孩子录的成绩');
  assert.deepEqual(g.exam_plans.map((p: any) => [p.id, p.mine]), [[planId, true]], '安排单列，带 mine');
  assert.deepEqual((await view(ID.S1, ID.S1acc)).exam_plans, [], '学生看不到家长录的安排（与成绩同一可见范围）');
  const del = (account: string, exam_id: unknown, student = ID.S1) => call('POST', url(student, '/exams/delete'), account, { exam_id });
  const ref = await (await call('GET', url(ID.missing), ID.S1acc)).text();
  // 不是本人录的、别家、兄妹档案、不存在：同一个 404，不通知
  for (const [account, id, student] of [[ID.gS, childScore.id, ID.S1], [ID.S1acc, mineScore.id, ID.S1], [ID.S1acc, planId, ID.S1],
                                         [ID.gO, mineScore.id, ID.S1], [ID.gS, mineScore.id, ID.S2], [ID.gS, ID.missing, ID.S1]] as const) {
    const r = await del(account, id, student);
    assert.equal(r.status, 404, `${account} ${id} ${student}`);
    assert.equal(await r.text(), ref);
  }
  for (const bad of [undefined, 7, 'x', mineScore.id.toUpperCase(), null]) assert.equal((await del(ID.gS, bad)).status, 422, String(bad));
  assert.equal(notes.length, 0, '没删成的不通知');
  // 家长删自己录的成绩：200，记录没了，通知带家长身份与当前账号
  assert.equal((await del(ID.gS, mineScore.id)).status, 200);
  assert.deepEqual(notes, [[ID.S1, 'guardian', ID.gS]]);
  assert.ok(!(await view(ID.S1, ID.gS)).exams.some((e: any) => e.id === mineScore.id));
  assert.equal((await del(ID.gS, mineScore.id)).status, 404, '重复删除 404');
  assert.equal(notes.length, 1);
  // 通知失败：删除照样成功（每天的扫描兜底）
  notifyOk = false;
  try {
    assert.equal((await del(ID.gS, planId)).status, 200);
  } finally {
    notifyOk = true;
  }
  assert.deepEqual(notes[1], [ID.S1, 'guardian', ID.gS]);
  assert.deepEqual((await view(ID.S1, ID.gS)).exam_plans, []);
  // 学生删自己录的：通知带学生身份
  assert.equal((await del(ID.S1acc, childScore.id)).status, 200);
  assert.deepEqual(notes[2], [ID.S1, 'student', ID.S1acc]);
  const { rows } = await su.query('SELECT count(*)::int AS n FROM insight.exam_record WHERE id = ANY($1::uuid[])', [[mineScore.id, childScore.id, planId]]);
  assert.equal(rows[0].n, 0, '物理删除');
  assert.ok(logs.some((l) => l['route'] === 'POST /students/{student_id}/onboarding/exams/delete'));
  assert.ok(!JSON.stringify(logs).includes(planId), '访问日志不带记录 ID');
});

test('请求体：不是 JSON 对象 422，超过 16 KB 413；方法不对 405；未登录 401', { skip: !HAS_DB }, async () => {
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, '{"field_id":')).status, 422);
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, '[1,2]')).status, 422);
  assert.equal((await call('PUT', url(ID.S1, '/answers'), ID.S1acc, { field_id: 'through.g9.near_term_goal', value: { text: 'x'.repeat(20000) }, expected_generation: 0 })).status, 413);
  assert.equal((await call('POST', url(ID.S1, '/answers'), ID.S1acc, {})).status, 405);
  assert.equal((await call('GET', url(ID.S1, '/exams'), ID.S1acc)).status, 405);
  assert.equal((await call('GET', url(ID.S1))).status, 401);
  const plain = await fetchAs(shell, 'PUT', url(ID.S1, '/answers'), ID.S1acc,
    JSON.stringify({ field_id: 'through.g9.near_term_goal', value: { text: '合成' }, expected_generation: 0 }), { 'content-type': 'text/plain' });
  assert.equal(plain.status, 415, 'Content-Type 必须是 application/json');
});

test('写入要 CSRF：缺令牌、令牌属于别的会话、Origin 不符都 403 CSRF，库里不变（H2 挂到路由表后与认证路由同一套）', { skip: !HAS_DB }, async () => {
  const body = { field_id: 'through.g9.near_term_goal', value: { text: '合成：CSRF 探测' }, expected_generation: 0 };
  const other = await shell.sessionFor(ID.S2acc);
  for (const extra of [{ 'x-csrf-token': '' }, { 'x-csrf-token': other.csrf }, { origin: 'http://evil.test' }] as Record<string, string>[]) {
    const r = await fetchAs(shell, 'PUT', url(ID.S1, '/answers'), ID.S1acc, body, extra);
    assert.equal(r.status, 403, JSON.stringify(extra));
    assert.equal(((await r.json()) as any).code, 'CSRF');
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  }
  const { rows } = await su.query(`SELECT count(*)::int AS n FROM insight.self_report WHERE student_id = $1 AND value::text LIKE '%CSRF%'`, [ID.S1]);
  assert.equal(rows[0].n, 0);
});

test('同一字段并发提交（都带同一个代号）：不出 500，只有一个成功，其余 409，最后只有一条当前答案', { skip: !HAS_DB }, async () => {
  const body = (i: number) => ({ field_id: 'middle.g6.learning_mode_preference', value: { mode: i % 2 ? 'challenge' : 'independent' }, expected_generation: 0 });
  const statuses = (await Promise.all(Array.from({ length: 8 }, (_, i) => call('PUT', url(ID.S2, '/answers'), ID.S2acc, body(i))))).map((r) => r.status);
  assert.ok(statuses.every((s) => s === 200 || s === 409), statuses.join(','));
  assert.equal(statuses.filter((s) => s === 200).length, 1, statuses.join(','));
  const { rows } = await su.query(`SELECT count(*)::int AS n FROM insight.self_report
    WHERE student_id = $1 AND field_id = 'middle.g6.learning_mode_preference' AND superseded_at IS NULL`, [ID.S2]);
  assert.equal(rows[0].n, 1);
});

test('访问日志不含答案、学生 ID 原文', { skip: !HAS_DB }, () => {
  const text = JSON.stringify(logs);
  for (const s of ['期末数学', 'suke-2024', ID.S1]) assert.ok(!text.includes(s), s);
  assert.ok(logs.some((l) => l['route'] === 'PUT /students/{student_id}/onboarding/answers'));
});
