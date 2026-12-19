// B16 PR 2：满 14 周岁的学生本人的导出与删除（specs/b16-student-self-data-rights，开关 self_data_rights）。
// 一次性 Postgres（db/tests/pg-ephemeral.sh），BFF 登录角色只继承 starbuddy_bff，走真实 RLS、真实会话与 0088 的本人函数。全部合成数据（规则 8）。
// 覆盖 spec 第五节“BFF”：开关关时路由不存在；家长会话、不满 14 周岁、出生年月为空与表外同一个 404（家长会话在请求体、CSRF 之前）；
// 本人导出（学生受众：含本人全部自述，不含三个家长主题）与一次性兑换；删除的发起 → 会话内二次确认（10 分钟内打开的学生模式）
// → 冷静期 → 本人撤回；家长看得到孩子本人的请求（initiator）但不能确认、撤回；一方已有未结束的请求时另一方发起 409；
// 发起后失去资格仍能查看、撤回；访问日志只有操作编码与账号摘要。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { P } from '../src/http/problems.ts';
import type { Route } from '../src/http/routes.ts';
import { TRUST_ROUTES } from '../src/http/trust-routes.ts';
import { trustMac } from '../src/trust/proof.ts';
import { HAS_DB, setupHarness, type Harness } from './harness.ts';
import { callAs, startShell, type ShellHarness } from './shell-harness.ts';

const MISSING = '5e000000-0000-4000-8000-0000000000aa';
const SELF = TRUST_ROUTES.filter((r) => r.feature === 'self_data_rights');
const EXPORT = '/student/data/export';
const ERASURE = '/student/data/erasure';

let h: Harness;
let shell: ShellHarness;  // data_rights + self_data_rights
let off: ShellHarness;    // 只开 data_rights（本人入口的开关关）
const logs: Record<string, unknown>[] = [];

interface Fam { guardian: string; kid: { id: string; account: string } }
let A: Fam;  // 满 14 周岁（2010-01）
let B: Fam;  // 满 14 周岁：失去资格用例
let O: Fam;  // 满 14 周岁：家长先发起删除的用例
let Y: Fam;  // 不满 14 周岁
let N: Fam;  // 出生年月为空

async function family(birth: string | null): Promise<Fam> {
  const guardian = randomUUID();
  const household = randomUUID();
  const account = randomUUID();
  const id = randomUUID();
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'guardian'), ($2, 'student')`, [guardian, account]);
  await h.su.query(`INSERT INTO platform.household (id, created_by_account) VALUES ($1, $2)`, [household, guardian]);
  await h.su.query(`INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, birth_year_month)
                    VALUES ($1, $2, $3, 8, 'nanjing', $4::date)`, [id, account, household, birth]);
  await h.su.query(`INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ($1, $2, 'household_creator')`,
                   [guardian, id]);
  return { guardian, kid: { id, account } };
}

const sess = (account: string) => shell.sessionFor(account);
const get = async (account: string, path: string) => callAs(shell.base, 'GET', path, await sess(account));
const post = async (account: string, path: string, body?: unknown) => callAs(shell.base, 'POST', path, await sess(account), body);
const same = (a: { status: number; text: string }, b: { status: number; text: string }, what: string) => {
  assert.equal(a.status, b.status, `${what}：${a.text}`);
  assert.equal(a.text, b.text, what);
};
/** 按路由模板生成路径：二级参数取给定 ID（缺省不存在的 UUID） */
const pathOf = (r: Route, id = MISSING) => r.path.replace(/\{[a-z_]+\}/g, id);
const bodyOf = (r: Route): unknown => {
  if (!r.body) return undefined;
  if (r.path.endsWith('/download')) return { download_ref: `dl_${'0'.repeat(64)}` };
  if (r.path.endsWith('/confirm')) return { confirm_token: '0'.repeat(64) };
  throw new Error(`no body for ${r.path}`);
};
const count = async (sql: string, params: unknown[]) => (await h.su.query<{ n: number }>(sql, params)).rows[0]!.n;
/** 把这个会话的签发时间往前或往后拨（近期学生模式按库里的签发时间算，0088） */
const shiftSession = (token: string, sign: '-' | '+', minutes: number) => h.su.query(
  `UPDATE platform.auth_session SET created_at = created_at ${sign} make_interval(mins => $2) WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
  [token, minutes]);
/** 清单里只给家长的导出主题（0088 export_audience = guardian） */
const guardianTopics = async (): Promise<string[]> => (await h.su.query<{ t: string }>(
  `SELECT export_topic AS t FROM platform.personal_table_registry WHERE export_audience = 'guardian' AND export_topic IS NOT NULL ORDER BY 1`)).rows.map((r) => r.t);
const selfReportTopic = async (): Promise<string> => (await h.su.query<{ t: string }>(
  `SELECT export_topic AS t FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'self_report'`)).rows[0]!.t;

before(async () => {
  if (!HAS_DB) return;
  h = await setupHarness();
  A = await family('2010-01-01');
  B = await family('2010-02-01');
  O = await family('2009-06-01');
  Y = await family('2014-01-01');
  N = await family(null);
  shell = await startShell(h.bff, h.su, { log: (l) => logs.push(l), trust: { features: new Set(['data_rights', 'self_data_rights'] as const) } });
  off = await startShell(h.bff, h.su, { log: () => undefined, trust: { features: new Set(['data_rights'] as const) } });
});

after(async () => {
  if (!HAS_DB) return;
  await shell.close();
  await off.close();
  await h.close();
});

test('路由表：六条本人路由都挂在 self_data_rights 上，auth = session 且只给学生（studentOnly404），改变状态的开 CSRF、都有限流', () => {
  assert.deepEqual(SELF.map((r) => `${r.method} ${r.path}`).sort(), [
    `GET ${ERASURE}`, `POST ${ERASURE}`, `POST ${ERASURE}/{request_id}/cancel`, `POST ${ERASURE}/{request_id}/confirm`,
    `POST ${EXPORT}`, `POST ${EXPORT}/{export_job_id}/download`,
  ].sort());
  for (const r of SELF) {
    assert.equal(r.auth, 'session', r.path);
    assert.equal(r.studentOnly404, true, r.path);
    assert.ok(!r.path.includes('{student_id}'), '身份只取自会话，路径不带学生');
    assert.ok(r.rateLimits.length > 0, r.path);
    assert.equal(r.csrf, r.method === 'GET' ? 'none' : 'session', r.path);
  }
});

test('开关关闭：本人路由不注册，与表外路径逐字节相同的 404（学生、家长、未登录都一样）', { skip: !HAS_DB }, async () => {
  const st = await off.sessionFor(A.kid.account);
  const g = await off.sessionFor(A.guardian);
  const outside = await callAs(off.base, 'GET', '/bff/v0/definitely-not-a-route', st);
  assert.equal(outside.status, 404);
  for (const r of SELF) {
    for (const who of [null, st, g]) same(await callAs(off.base, r.method, pathOf(r), who, bodyOf(r)), outside, `${r.method} ${r.path}`);
  }
  // 家长的数据权利照常可用（只关了本人这一块）
  assert.equal((await callAs(off.base, 'GET', `/students/${A.kid.id}/erasure`, g)).status, 200);
});

test('家长会话：与表外同一个 404，在请求体、CSRF、Origin 之前；未登录 401', { skip: !HAS_DB }, async () => {
  const g = await sess(A.guardian);
  const outside = await callAs(shell.base, 'GET', '/bff/v0/definitely-not-a-route', g);
  for (const r of SELF) {
    const k = `${r.method} ${r.path}`;
    same(await callAs(shell.base, r.method, pathOf(r), g, bodyOf(r)), outside, `家长 ${k}`);
    const anon = await callAs(shell.base, r.method, pathOf(r), null, bodyOf(r));
    assert.equal(anon.text, P.UNAUTHENTICATED, `未登录 ${k}`);
    if (r.method === 'GET') continue;
    same(await callAs(shell.base, r.method, pathOf(r), g, bodyOf(r), { csrf: null }), outside, `家长缺 CSRF ${k}`);
    same(await callAs(shell.base, r.method, pathOf(r), g, bodyOf(r), { origin: 'http://evil.test' }), outside, `家长错 Origin ${k}`);
    if (r.body) same(await callAs(shell.base, r.method, pathOf(r), g, undefined, { rawBody: '{bad' }), outside, `家长坏 JSON ${k}`);
    // 学生本人缺 CSRF：照常 403（本人路由的 CSRF 不因 studentOnly404 放松）
    const st = await sess(A.kid.account);
    assert.equal((await callAs(shell.base, r.method, pathOf(r), st, bodyOf(r), { csrf: null })).text, P.CSRF, `学生缺 CSRF ${k}`);
  }
  assert.equal(await count(`SELECT count(*)::int AS n FROM platform.export_job WHERE requested_by = $1`, [A.guardian]), 0);
});

test('不满 14 周岁、出生年月为空：每条路由与表外同一个 404；库里没有导出任务，也没有删除请求', { skip: !HAS_DB }, async () => {
  for (const f of [Y, N]) {
    const st = await sess(f.kid.account);
    const outside = await callAs(shell.base, 'GET', '/bff/v0/definitely-not-a-route', st);
    for (const r of SELF) same(await callAs(shell.base, r.method, pathOf(r), st, bodyOf(r)), outside, `${r.method} ${r.path}`);
    assert.equal(await count(`SELECT count(*)::int AS n FROM platform.export_job WHERE student_id = $1`, [f.kid.id]), 0);
    assert.equal(await count(`SELECT count(*)::int AS n FROM platform.erasure_request WHERE student_id = $1`, [f.kid.id]), 0);
  }
});

test('本人导出：建任务（发起账号是学生）、一次性兑换；含本人全部自述，不含三个家长主题；家长导出口径不变；别人拿凭据 404', { skip: !HAS_DB }, async () => {
  // 学生本人填一条不对家长生效的自述（不在 A 类 5 项里）：本人导出里有，家长导出里没有
  const field = 'middle.g6.learning_mode_preference';
  const put = await callAs(shell.base, 'PUT', `/students/${A.kid.id}/onboarding/answers`, await sess(A.kid.account),
                           { field_id: field, value: { mode: 'challenge' }, expected_generation: 0 });
  assert.equal(put.status, 200, put.text);
  const x = await post(A.kid.account, EXPORT);
  assert.equal(x.status, 201, x.text);
  assert.deepEqual(Object.keys(x.body).sort(), ['download_ref', 'expires_at', 'export_job_id', 'status']);
  assert.match(x.body.download_ref, /^dl_[0-9a-f]{64}$/);
  const { rows } = await h.su.query(`SELECT requested_by, student_id FROM platform.export_job WHERE id = $1`, [x.body.export_job_id]);
  assert.deepEqual(rows[0], { requested_by: A.kid.account, student_id: A.kid.id }, '导出任务记发起账号（学生本人）');
  const dl = `${EXPORT}/${x.body.export_job_id}/download`;
  // 别的学生、家长（同一孩子的）拿同一凭据；错凭据；不存在的任务：404，且不作废
  assert.equal((await post(O.kid.account, dl, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(A.guardian, dl, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(A.guardian, `/students/${A.kid.id}/exports/${x.body.export_job_id}/download`, { download_ref: x.body.download_ref })).status, 404,
               '家长端的兑换路径也换不出学生本人的包');
  assert.equal((await post(A.kid.account, dl, { download_ref: `dl_${'f'.repeat(64)}` })).status, 404);
  assert.equal((await post(A.kid.account, `${EXPORT}/${MISSING}/download`, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(A.kid.account, dl, { download_ref: 'nope' })).text, P.INVALID);
  const d = await post(A.kid.account, dl, { download_ref: x.body.download_ref });
  assert.equal(d.status, 200, d.text);
  assert.equal(d.headers.get('cache-control'), 'no-store');
  assert.match(String(d.headers.get('content-disposition')), /^attachment; filename="starbuddy-export-[0-9a-f-]{36}\.json"$/);
  assert.equal(d.body.format, 'starbuddy-export@1');
  assert.equal(d.body.student_id, A.kid.id);
  assert.ok(!('download_ref' in d.body) && !d.text.includes(x.body.download_ref), '下载内容不含凭据');
  const gt = await guardianTopics();
  assert.deepEqual(gt.length, 3, `只给家长的主题：${gt.join(',')}`);
  for (const t of gt) assert.ok(!(t in d.body.topics), `本人导出不含家长主题 ${t}`);
  const sr = await selfReportTopic();
  assert.ok((d.body.topics[sr] as { field_id: string }[]).some((r) => r.field_id === field), '本人导出含本人的自述');
  assert.equal((await post(A.kid.account, dl, { download_ref: x.body.download_ref })).status, 404, '只能兑换一次');
  // 家长导出口径不变：有家长主题，没有不对家长生效的自述
  const g = await post(A.guardian, `/students/${A.kid.id}/exports`);
  assert.equal(g.status, 201, g.text);
  const gd = await post(A.guardian, `/students/${A.kid.id}/exports/${g.body.export_job_id}/download`, { download_ref: g.body.download_ref });
  assert.equal(gd.status, 200, gd.text);
  for (const t of gt) assert.ok(t in gd.body.topics, `家长导出含 ${t}`);
  assert.ok(!(gd.body.topics[sr] as { field_id: string }[]).some((r) => r.field_id === field), '家长导出不含不对家长生效的自述');
  // 学生本人拿家长的凭据走本人路径：404
  const g2 = await post(A.guardian, `/students/${A.kid.id}/exports`);
  assert.equal((await post(A.kid.account, `${EXPORT}/${g2.body.export_job_id}/download`, { download_ref: g2.body.download_ref })).status, 404);
});

// 0089（specs/b16-export-raw-answers 第三节第 4 条）：导出包多 attempts、responses 两个主题，BFF 不改代码、原样转交
test('导出含作答（0089）：本人导出、家长导出都有作答记录与作答原文，没有验证器轨迹与幂等键', { skip: !HAS_DB }, async () => {
  const Z = await family('2010-03-01');
  // 证据与作答的题目必须已登记（0004 外键）：登记一个合成课程版本与一道待审的合成题，只为外键（题面不进导出包）
  const ITEM = 'synthetic-item-0089-01';
  const cv = randomUUID();
  await h.su.query(`INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version)
                    VALUES ($1, 'nanjing', 2027, 9, 'bubian-2024', 'zhixing', '0.0.89')`, [cv]);
  await h.su.query(`INSERT INTO platform.item (subject, item_id, curriculum_version_id, admission, source_ref, source_type, license_status)
                    VALUES ('zhixing', $1, $2, 'pending_review', 'SYN-SRC-0089', 'self_authored', 'cleared')`, [ITEM, cv]);
  const text = randomUUID();
  const trace = randomUUID();
  const attempt = randomUUID();
  const ev = (id: string, kind: string, payload: unknown, key: string) => h.su.query(
    `INSERT INTO platform.evidence_event (evidence_id, occurred_at, student_id, subject, kind, item_id, admission, payload, source_method,
       request_id, request_idempotency_key) VALUES ($1, now(), $2, 'zhixing', $3, $4, 'admitted', $5::jsonb, 'grade', gen_random_uuid(), $6)`,
    [id, Z.kid.id, kind, ITEM, JSON.stringify(payload), key]);
  await ev(text, 'response_text', { text: '合成：0089 作答原文' }, `synthetic-0089-bff-text-${text}`);
  await ev(trace, 'verifier_trace', { sampled_points: 3, agreeing_points: 3, reason_codes: ['synthetic_trace_0089'] },
           `synthetic-0089-bff-trace-${trace}`);
  await h.su.query(`INSERT INTO platform.attempt (attempt_id, occurred_at, student_id, subject, item_id, elapsed_sec, hint_level_used, self_report,
                      response_evidence_id, request_idempotency_key) VALUES ($1, now(), $2, 'zhixing', $3, 30, 1, 'confident', $4, $5)`,
                   [attempt, Z.kid.id, ITEM, text, `synthetic-0089-bff-attempt-${attempt}`]);
  const self = await post(Z.kid.account, EXPORT);
  assert.equal(self.status, 201, self.text);
  const sd = await post(Z.kid.account, `${EXPORT}/${self.body.export_job_id}/download`, { download_ref: self.body.download_ref });
  const g = await post(Z.guardian, `/students/${Z.kid.id}/exports`);
  assert.equal(g.status, 201, g.text);
  const gd = await post(Z.guardian, `/students/${Z.kid.id}/exports/${g.body.export_job_id}/download`, { download_ref: g.body.download_ref });
  for (const [who, d] of [['本人导出', sd], ['家长导出', gd]] as const) {
    assert.equal(d.status, 200, `${who}：${d.text}`);
    assert.deepEqual(d.body.topics.attempts, [{ subject: 'zhixing', item_id: ITEM, occurred_at: d.body.topics.attempts[0]?.occurred_at,
                                                elapsed_sec: 30, hint_level_used: 1, self_report: 'confident', response_evidence_id: text }],
                     `${who}：作答记录一行，带用时、提示级别、自评与作答证据 ID`);
    assert.deepEqual(d.body.topics.responses, [{ evidence_id: text, occurred_at: d.body.topics.responses[0]?.occurred_at, subject: 'zhixing',
                                                 item_id: ITEM, kind: 'response_text', payload: { text: '合成：0089 作答原文' } }],
                     `${who}：作答原文一行，只有学生写的`);
    assert.ok(!d.text.includes(trace) && !d.text.includes('synthetic_trace_0089'), `${who}：没有验证器轨迹`);
    assert.ok(!d.text.includes('synthetic-0089-bff-') && !d.text.includes('request_idempotency_key'), `${who}：没有幂等键`);
  }
});

test('本人删除：发起（幂等）→ 会话内二次确认（错凭据、学生模式超过 10 分钟 403）→ 冷静期 → 本人撤回；家长看得到（initiator）但不能确认、撤回，也不能另发起', { skip: !HAS_DB }, async () => {
  const r = await post(A.kid.account, ERASURE);
  assert.equal(r.status, 201, r.text);
  assert.match(r.body.confirm_token, /^[0-9a-f]{64}$/);
  assert.equal((await post(A.kid.account, ERASURE)).body.request_id, r.body.request_id, '本人未结束的请求只有一条');
  const confirm = `${ERASURE}/${r.body.request_id}/confirm`;
  const cancel = `${ERASURE}/${r.body.request_id}/cancel`;
  // 家长：看得到、标明孩子本人发起；不能确认、撤回（与不存在同一个 404）；再发起冲突
  const gl = await get(A.guardian, `/students/${A.kid.id}/erasure`);
  const grow = gl.body.requests.find((x: { request_id: string }) => x.request_id === r.body.request_id);
  assert.equal(grow.initiator, 'student');
  assert.equal(grow.status, 'pending');
  assert.equal((await post(A.guardian, `/students/${A.kid.id}/erasure/${r.body.request_id}/cancel`)).status, 404);
  // 确认：即使拿着本会话对这条请求的有效凭据（库函数只认发起人本人，0088），也是 404
  const gs = await sess(A.guardian);
  const gToken = trustMac(shell.keys, 'erasure-confirm', `${gs.token}:${r.body.request_id}`);
  assert.equal((await post(A.guardian, `/students/${A.kid.id}/erasure/${r.body.request_id}/confirm`, { confirm_token: gToken })).status, 404);
  const gr = await post(A.guardian, `/students/${A.kid.id}/erasure`);
  assert.equal(gr.status, 409);
  assert.equal(gr.text, P.STATE_CONFLICT);
  // 别的学生确认、撤回这条：404
  assert.equal((await post(O.kid.account, `${ERASURE}/${r.body.request_id}/confirm`, { confirm_token: r.body.confirm_token })).status, 404);
  assert.equal((await post(O.kid.account, `${ERASURE}/${r.body.request_id}/cancel`)).status, 404);
  // 错凭据；换了会话（家长重新打开学生模式）拿旧凭据：403 CONFIRMATION_REQUIRED
  assert.equal((await post(A.kid.account, confirm, { confirm_token: '0'.repeat(64) })).text, P.CONFIRM_REQUIRED);
  shell.forget(A.kid.account);
  assert.equal((await post(A.kid.account, confirm, { confirm_token: r.body.confirm_token })).text, P.CONFIRM_REQUIRED, '换了会话');
  const fresh = await post(A.kid.account, ERASURE);
  assert.equal(fresh.body.request_id, r.body.request_id);
  // 学生模式超过 10 分钟：403 REAUTH_REQUIRED（请家长重新打开学生模式）
  const st = await sess(A.kid.account);
  await shiftSession(st.token, '-', 11);
  try {
    assert.equal((await post(A.kid.account, confirm, { confirm_token: fresh.body.confirm_token })).text, P.REAUTH_REQUIRED);
  } finally {
    await shiftSession(st.token, '+', 11);
  }
  const ok = await post(A.kid.account, confirm, { confirm_token: fresh.body.confirm_token });
  assert.equal(ok.status, 200, ok.text);
  const until = Date.parse(ok.body.cooling_off_until);
  assert.ok(until - Date.now() > 6.9 * 86400_000 && until - Date.now() <= 7 * 86400_000 + 60_000, '冷静期 7 天');
  // 冷静期中：本人不能再导出（409）
  const blocked = await post(A.kid.account, EXPORT);
  assert.equal(blocked.text, P.STATE_CONFLICT);
  // 本人列表：只有本人发起的；字段与家长端相同，不带发起人
  const list = await get(A.kid.account, ERASURE);
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(Object.keys(list.body), ['requests']);
  const row = list.body.requests.find((x: { request_id: string }) => x.request_id === r.body.request_id);
  assert.deepEqual(Object.keys(row).sort(), ['cancel_reason', 'cancelled_at', 'confirmed_at', 'cooling_off_until', 'executed_at', 'receipt',
                                             'request_id', 'requested_at', 'status']);
  assert.equal(row.cooling_off_until, ok.body.cooling_off_until);
  assert.ok(!list.text.includes(A.kid.account) && !list.text.includes(A.guardian), '不含账号');
  // 冷静期内本人撤回；再撤回幂等；撤回后不能再确认
  assert.deepEqual((await post(A.kid.account, cancel)).body, { request_id: r.body.request_id, status: 'cancelled' });
  assert.equal((await post(A.kid.account, cancel)).status, 200);
  assert.equal((await post(A.kid.account, confirm, { confirm_token: fresh.body.confirm_token })).text, P.STATE_CONFLICT);
  const after = await get(A.kid.account, ERASURE);
  const row2 = after.body.requests.find((x: { request_id: string }) => x.request_id === r.body.request_id);
  assert.deepEqual([row2.status, row2.cancel_reason], ['cancelled', 'self']);
  const { rows } = await h.su.query(`SELECT requested_by, requested_by_kind, cancelled_by FROM platform.erasure_request WHERE id = $1`, [r.body.request_id]);
  assert.deepEqual(rows[0], { requested_by: A.kid.account, requested_by_kind: 'student', cancelled_by: A.kid.account }, '本人操作在库里留痕');
  assert.equal((await post(A.kid.account, EXPORT)).status, 201, '撤回后可以导出');
  // 访问日志：操作编码与账号摘要，不含凭据与账号原文
  const self = logs.filter((l) => typeof l['audit_event'] === 'string' && String(l['audit_event']).startsWith('self_'));
  for (const op of ['self_export', 'self_export_download', 'self_erasure_request', 'self_erasure_confirm', 'self_erasure_cancel']) {
    assert.ok(self.some((l) => l['audit_event'] === op), op);
  }
  assert.ok(self.every((l) => /^[0-9a-f]{16}$/.test(String(l['account']))), '账号是摘要');
  const text = JSON.stringify(logs);
  assert.ok(!text.includes(fresh.body.confirm_token) && !/dl_[0-9a-f]{64}/.test(text), '日志没有凭据');
  assert.ok(!JSON.stringify(self).includes(A.kid.account), '本人操作的日志没有账号原文');
});

test('家长已有未结束的请求：本人发起 409；本人看不到、也确认撤回不了家长那条；家长那条已确认时本人导出的包兑换不出', { skip: !HAS_DB }, async () => {
  const g = await post(O.guardian, `/students/${O.kid.id}/erasure`);
  assert.equal(g.status, 201, g.text);
  const mine = await post(O.kid.account, ERASURE);
  assert.equal(mine.status, 409);
  assert.equal(mine.text, P.STATE_CONFLICT);
  const list = await get(O.kid.account, ERASURE);
  assert.deepEqual(list.body, { requests: [] }, '本人看不到家长发起的请求');
  assert.equal((await post(O.kid.account, `${ERASURE}/${g.body.request_id}/confirm`, { confirm_token: g.body.confirm_token })).status, 404);
  assert.equal((await post(O.kid.account, `${ERASURE}/${g.body.request_id}/cancel`)).status, 404);
  assert.equal((await get(O.guardian, `/students/${O.kid.id}/erasure`)).body.requests[0].initiator, 'guardian');
  // 家长确认后（冷静期中）：学生在 BFF 看不到家长那条，导出任务照建；兑换时库里的占用函数拦下（0088），同一个 404
  const ok = await post(O.guardian, `/students/${O.kid.id}/erasure/${g.body.request_id}/confirm`, { confirm_token: g.body.confirm_token });
  assert.equal(ok.status, 200, ok.text);
  const x = await post(O.kid.account, EXPORT);
  assert.equal(x.status, 201, x.text);
  assert.equal((await post(O.kid.account, `${EXPORT}/${x.body.export_job_id}/download`, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(O.guardian, `/students/${O.kid.id}/erasure/${g.body.request_id}/cancel`)).status, 200);
});

test('发起后失去资格（出生年月被改成不满 14 周岁）：发起、导出 404；仍能查看并撤回自己的申请', { skip: !HAS_DB }, async () => {
  const r = await post(B.kid.account, ERASURE);
  assert.equal(r.status, 201, r.text);
  await h.su.query(`UPDATE platform.student_profile SET birth_year_month = '2014-01-01' WHERE id = $1`, [B.kid.id]);
  try {
    assert.equal((await post(B.kid.account, ERASURE)).text, P.NOT_FOUND);
    assert.equal((await post(B.kid.account, EXPORT)).text, P.NOT_FOUND);
    const list = await get(B.kid.account, ERASURE);
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(list.body.requests.map((x: { request_id: string }) => x.request_id), [r.body.request_id]);
    assert.equal((await post(B.kid.account, `${ERASURE}/${r.body.request_id}/confirm`, { confirm_token: r.body.confirm_token })).status, 404,
                 '确认仍要求满 14 周岁');
    assert.equal((await post(B.kid.account, `${ERASURE}/${r.body.request_id}/cancel`)).status, 200);
  } finally {
    await h.su.query(`UPDATE platform.student_profile SET birth_year_month = '2010-02-01' WHERE id = $1`, [B.kid.id]);
  }
});

test('禁用推断：本人路由不生成关于学生的文字（与信任界面同一条源码检查，trust.integration）；响应只有编码与时间', { skip: !HAS_DB }, async () => {
  const st = await sess(B.kid.account);
  const x = await callAs(shell.base, 'GET', `/bff/v0${ERASURE}`, st);
  assert.equal(x.status, 200);
  assert.ok(!/[一-鿿]/.test(x.text));
});
