// SIE-03 PR③ 信任界面 BFF 接口的集成测试（specs/sie-03-dispute-reconcile/spec.md 范围 3、验收“导出”“删除”；5-H spec 验收）。
// 一次性 Postgres（db/tests/pg-ephemeral.sh），BFF 登录角色只继承 starbuddy_bff，走真实 RLS、真实会话与 0032–0035 的库函数；
// 洞察服务的 insight.dispute 与预测 / 对账卡读取用按契约返回的假实现。全部合成数据（规则 8）。
// 覆盖：开关关闭时路由不注册（与表外同一个 404）；从路由表生成的授权矩阵（未登录 401、账号类型 403、缺 CSRF / 错 Origin 403、
// 另一户与不存在同一个 404）；异议（one_off_slip 只学生、判断不可见 404、fact_ref 不外传、幂等键按账号派生、只看自己提出的）；
// 考试录入；预测与对账卡只显示可见判断的句子（无 claim_id 的丢弃并记数）；导出（只绑定家长、一次性兑换、no-store 附件）；
// 删除（会话内二次确认、冷静期、撤回、状态与回执、监护操作留痕）；限流桶都在配置里；
// 周报（冲刺 5-H，0036）：学生读学生版、家长读家长版，每句库内再核判断，删掉或降为不可见的判断对应句子消失。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAuthConfig } from '../src/http/config.ts';
import { P } from '../src/http/problems.ts';
import type { Route } from '../src/http/routes.ts';
import { TRUST_ROUTES } from '../src/http/trust-routes.ts';
import { loadShellConfig, type ShellConfig } from '../src/shell/config.ts';
import type { ExplainRequest, InsightClient, RenderedStatement } from '../src/shell/insight-client.ts';
import type { DisputeClient, DisputeOutcome, DisputeRequest, ExamViewClient, ExamViewRequest, WithdrawOutcome, WithdrawRequest } from '../src/trust/clients.ts';
import { TRUST_FEATURES } from '../src/trust/features.ts';
import { HASHED_FIELDS, LOG_FIELDS } from '../src/observability/log.ts';
import { ensureExamScopeNodes, HAS_DB, setupHarness, type Harness } from './harness.ts';
import { callAs, ORIGIN, startShell, type ShellHarness } from './shell-harness.ts';

const TPL = 'syn.trust.node_mastery';      // 对外白名单里
const TPL_HIDDEN = 'syn.trust.not_listed'; // 已审核但不在白名单里
const MISSING = '5e000000-0000-4000-8000-0000000000ff';

let h: Harness;
let shell: ShellHarness;  // 开关全开
let off: ShellHarness;    // 缺省（开关全关）
let dropExamScope: () => Promise<void> = async () => {};
const logs: Record<string, unknown>[] = [];
// 导出包暂存在库里（0081，BFF 默认的 DbExportStore）：本文件不注入替身，多实例兑换用共用同一库与密钥的第二个实例核对

// ---------------------------------------------------------------- 假洞察服务
class FakeDispute implements DisputeClient {
  calls: DisputeRequest[] = [];
  next: DisputeOutcome | null = null;
  withdrawals: WithdrawRequest[] = [];
  nextWithdraw: WithdrawOutcome | null = null;
  async withdraw(req: WithdrawRequest): Promise<WithdrawOutcome> {
    this.withdrawals.push(req);
    if (this.nextWithdraw) return this.nextWithdraw;
    return { kind: 'ok', value: { dispute_id: req.disputeId, status: 'withdrawn', withdrawn_at: '2026-10-10T09:00:00.000Z' } };
  }
  async dispute(req: DisputeRequest): Promise<DisputeOutcome> {
    this.calls.push(req);
    if (this.next) return this.next;
    // 契约形状里带 fact_ref / 验证题引用的结果，经 pickDispute 后应只剩三个字段；这里直接给 BFF 看到的形状
    return { kind: 'ok', value: { dispute_id: randomUUID(), next_step: req.kind === 'i_know' ? 'verification_scheduled' : req.kind === 'data_error'
      ? 'open_fact_for_correction' : 'observe_followups', verify_by: req.kind === 'i_know' ? '2026-10-10T08:00:00.000Z' : null } };
  }
}
class FakeExams implements ExamViewClient {
  calls: ExamViewRequest[] = [];
  prediction_: unknown = null;
  card: unknown = null;
  async prediction(req: ExamViewRequest) { this.calls.push(req); return this.prediction_; }
  async reconciliation(req: ExamViewRequest) { this.calls.push(req); return this.card; }
}
/** 假 insight.explain（学情档案页取文字用）：按判断 ID 给实线陈述；dashed 中的判断给虚线（BFF 应丢弃） */
class FakeInsight implements InsightClient {
  calls: ExplainRequest[] = [];
  dashed = new Set<string>();
  async explain(req: ExplainRequest): Promise<RenderedStatement | null> {
    this.calls.push(req);
    const { rows } = await h.su.query<{ template_key: string; template_version: number; status: string }>(
      'SELECT template_key, template_version, status::text AS status FROM insight.claim WHERE id = $1', [req.claimId]);
    const r = rows[0];
    if (!r) return null;
    const dashed = this.dashed.has(req.claimId);
    return { claim_id: req.claimId, template_key: r.template_key, template_version: r.template_version,
             status: (dashed ? 'to_verify' : r.status) as RenderedStatement['status'], display: dashed ? 'dashed' : 'solid',
             text: `synthetic statement ${req.claimId.slice(0, 8)}`, confidence_band: 'moderate' };
  }
}
const disputes = new FakeDispute();
const exams = new FakeExams();
const insight = new FakeInsight();
const cfg: ShellConfig = { ...loadShellConfig(), externalTemplates: new Set([`${TPL}@1`]) };

// ---------------------------------------------------------------- 合成家庭
interface Kid { id: string; account: string }
interface Fam { guardian: string; household: string; kid: Kid }
let F: Fam;          // 主家庭
let O: Fam;          // 另一户
let coGuardian = ''; // F 孩子的第二位有效绑定家长
let unlinked = '';   // 没有绑定任何孩子的家长

async function family(): Promise<Fam> {
  const guardian = randomUUID();
  const household = randomUUID();
  const account = randomUUID();
  const id = randomUUID();
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'guardian'), ($2, 'student')`, [guardian, account]);
  await h.su.query(`INSERT INTO platform.household (id, created_by_account) VALUES ($1, $2)`, [household, guardian]);
  await h.su.query(`INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES ($1, $2, $3, 8, 'nanjing')`,
                   [id, account, household]);
  await h.su.query(`INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ($1, $2, 'household_creator')`,
                   [guardian, id]);
  return { guardian, household, kid: { id, account } };
}

/** 合成判断：复制模式直接写行（0010 的触发器只允许洞察服务写入；只在一次性测试库里造数据） */
async function claim(kid: Kid, o: { status?: string; visibility?: string[]; template?: string; expired?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  const c = await h.su.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence,
                                  source_type, status, change_reason, visibility, expires_at, basis_kind, basis_id, model_version, evidence_ids, created_at, updated_at)
       VALUES ($1, $2, 'aya', 'node', 'MATH.TRU.T1.A', $3, 1, 0.7, 'inferred', $4::insight.claim_status, 'created', $5, $6,
               'mastery_estimate', gen_random_uuid(), 'algo:sie-claims@0.1.0', ARRAY[gen_random_uuid()], $7, $7)`,
      [id, kid.id, o.template ?? TPL, o.status ?? 'established', o.visibility ?? ['agent', 'student', 'guardian'],
       new Date(Date.now() + (o.expired ? -3600_000 : 30 * 86400_000)), new Date(Date.now() - (o.expired ? 7200_000 : 0))]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release(true);
  }
  return id;
}

/** 合成异议行（同上，复制模式；只造 open 状态的 i_know） */
async function disputeRow(kid: Kid, claimId: string, raisedBy: string, role: 'student' | 'guardian'): Promise<string> {
  const id = randomUUID();
  const c = await h.su.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(`INSERT INTO insight.dispute (id, student_id, claim_id, raised_by, raised_by_role, source_type, kind, status)
                   VALUES ($1, $2, $3, $4, $5, $6::insight.source_type, 'i_know', 'open')`,
                  [id, kid.id, claimId, raisedBy, role, role === 'student' ? 'self' : 'guardian']);
    await c.query('COMMIT');
  } finally {
    c.release(true);
  }
  return id;
}

const relink = (guardian: string, studentId: string) => h.su.query(
  `INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ($1, $2, 'household_creator')`, [guardian, studentId]);
const sess = (account: string) => shell.sessionFor(account);
const get = async (account: string | null, path: string) => callAs(shell.base, 'GET', path, account ? await sess(account) : null);
const post = async (account: string, path: string, body?: unknown) => callAs(shell.base, 'POST', path, await sess(account), body);
const same = (a: { status: number; text: string }, b: { status: number; text: string }, what: string) => {
  assert.equal(a.status, b.status, what);
  assert.equal(a.text, b.text, what);
};
/** 上海时区今天起 n 天后的日期 */
const dayPlus = (n: number) => new Date(Date.now() + 8 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);

before(async () => {
  if (!HAS_DB) return;
  h = await setupHarness();
  dropExamScope = await ensureExamScopeNodes(h.su);  // 考试安排的范围节点须在已发布地图里（迁移 0077）
  await h.su.query(`INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
                    VALUES ($1, 1, 'node', ARRAY['agent', 'student', 'guardian'], interval '60 days', '（合成模板）', 'approved', 'synthetic', now()),
                           ($2, 1, 'node', ARRAY['agent', 'student', 'guardian'], interval '60 days', '（合成模板）', 'approved', 'synthetic', now())
                    ON CONFLICT DO NOTHING`, [TPL, TPL_HIDDEN]);
  F = await family();
  O = await family();
  coGuardian = randomUUID();
  unlinked = randomUUID();
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'guardian'), ($2, 'guardian')`, [coGuardian, unlinked]);
  await h.su.query(`INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ($1, $2, 'household_creator')`,
                   [coGuardian, F.kid.id]);
  shell = await startShell(h.bff, h.su, { log: (l) => logs.push(l), shell: { config: cfg, insight },
                                          trust: { features: new Set(TRUST_FEATURES), dispute: disputes, exams } });
  off = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg } });
  // 中途断开的用例要 32 MB 的合成包（本机回环的内核缓冲吃不下，specs/export-download-voucher），超过库里 8 MB 的单包上限：
  // 本文件期间由超级用户临时去掉这条约束，结束时删掉合成大包再加回（单包上限本身由 db/tests/79zz 覆盖）
  await h.su.query('ALTER TABLE platform.export_package DROP CONSTRAINT export_package_body_check');
});

after(async () => {
  if (!HAS_DB) return;
  await h.su.query(`DELETE FROM platform.export_package WHERE octet_length(body) > 8388608`);
  await h.su.query('ALTER TABLE platform.export_package ADD CONSTRAINT export_package_body_check CHECK (octet_length(body) BETWEEN 1 AND 8388608)');
  await shell.close();
  await off.close();
  await dropExamScope();
  await h.close();
});

// ---------------------------------------------------------------- 开关与路由表

/** 按路由模板生成路径：student_id 取给定学生，其他参数取不存在的 UUID */
const pathFor = (r: Route, studentId: string) => r.path.replace('{student_id}', studentId)
  .replace('{subject}', r.path.includes('/scope-options/') ? 'aya' : 'math').replace(/\{[a-z_]+\}/g, MISSING);
/** 能通过请求体校验的合成请求体（授权矩阵要测到库里的授权，而不是停在 422） */
const bodyFor = (r: Route): unknown => {
  if (!r.body) return undefined;
  if (r.path.endsWith('/disputes')) return { kind: 'data_error', idempotency_key: 'matrix-key-0000000001' };
  if (r.path.endsWith('/withdraw')) return { idempotency_key: 'matrix-key-0000000002' };
  if (r.path.endsWith('/exams')) return { subject: 'aya', exam_type: 'monthly', exam_date: dayPlus(10), full_score: 100, scope_node_ids: ['MATH.TRU.T1.A'] };
  if (r.path.endsWith('/score')) return { raw_score: 90 };
  if (r.path.endsWith('/download')) return { download_ref: `dl_${'0'.repeat(64)}` };
  if (r.path.endsWith('/confirm')) return { confirm_token: '0'.repeat(64) };
  throw new Error(`no body for ${r.path}`);
};

test('开关关闭（缺省）：信任界面路由一律不注册，与表外路径逐字节相同的 404（有会话也一样）', { skip: !HAS_DB }, async () => {
  const g = await off.sessionFor(F.guardian);
  const outside = await callAs(off.base, 'GET', '/bff/v0/definitely-not-a-route', g);
  assert.equal(outside.status, 404);
  for (const r of TRUST_ROUTES) {
    for (const who of [null, g]) {
      const x = await callAs(off.base, r.method, pathFor(r, F.kid.id), who, bodyFor(r));
      same(x, outside, `${r.method} ${r.path}`);
    }
  }
  // 开关只打开一块：别的块仍不注册
  const partial = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg }, trust: { features: new Set(['dispute'] as const) } });
  try {
    const pg = await partial.sessionFor(F.guardian);
    assert.equal((await callAs(partial.base, 'GET', `/students/${F.kid.id}/disputes`, pg)).status, 200);
    same(await callAs(partial.base, 'GET', `/students/${F.kid.id}/erasure`, pg), outside, 'data_rights 未打开');
    same(await callAs(partial.base, 'GET', `/students/${F.kid.id}/exams/${MISSING}/prediction`, pg), outside, 'reconcile 未打开');
  } finally {
    await partial.close();
  }
});

test('授权矩阵（从路由表生成）：未登录 401；学生会话调家长路由 403；缺 CSRF、错 Origin 403；另一户、未绑定与不存在同一个 404', { skip: !HAS_DB }, async () => {
  const st = await sess(F.kid.account);
  const other = await sess(O.guardian);
  const none = await sess(unlinked);
  for (const r of TRUST_ROUTES) {
    const path = pathFor(r, F.kid.id);
    const body = bodyFor(r);
    const anon = await callAs(shell.base, r.method, path, null, body);
    assert.equal(anon.status, 401, `未登录 ${r.method} ${r.path}`);
    assert.equal(anon.text, P.UNAUTHENTICATED);
    if (r.auth === 'guardian') {
      const x = await callAs(shell.base, r.method, path, st, body);
      assert.equal(x.status, 403, `学生会话 ${r.method} ${r.path}`);
      assert.equal(x.text, P.FORBIDDEN);
    }
    if (r.method !== 'GET') {
      const g = await sess(F.guardian);
      const who = r.auth === 'guardian' ? g : st;
      const noCsrf = await callAs(shell.base, r.method, path, who, body, { csrf: null });
      assert.equal(noCsrf.text, P.CSRF, `缺 CSRF ${r.method} ${r.path}`);
      same(await callAs(shell.base, r.method, path, who, body, { origin: 'http://evil.test' }), noCsrf, `错 Origin ${r.method} ${r.path}`);
      same(await callAs(shell.base, r.method, path, who, body, { csrf: other.csrf }), noCsrf, `别的会话的 CSRF ${r.method} ${r.path}`);
    }
    // 另一户家长、没有绑定的家长访问 F 的孩子，与访问不存在的学生：同一个 404
    const missing = await callAs(shell.base, r.method, pathFor(r, MISSING), other, body);
    assert.equal(missing.status, 404, `不存在 ${r.method} ${r.path} ${missing.text}`);
    assert.equal(missing.text, P.NOT_FOUND);
    same(await callAs(shell.base, r.method, path, other, body), missing, `另一户 ${r.method} ${r.path}`);
    same(await callAs(shell.base, r.method, path, none, body), missing, `未绑定 ${r.method} ${r.path}`);
    // 学生会话访问另一户的孩子
    const stOther = await callAs(shell.base, r.method, pathFor(r, O.kid.id), st, body);
    assert.equal(stOther.status, r.auth === 'guardian' ? 403 : 404, `学生访问另一户 ${r.method} ${r.path}`);
    // 非 UUID 参数：与不存在同一个 404
    same(await callAs(shell.base, r.method, r.path.replace('{student_id}', 'not-a-uuid').replace(/\{[a-z_]+\}/g, MISSING), other, body), missing,
         `非 UUID ${r.method} ${r.path}`);
  }
  assert.equal(disputes.calls.length, 0, '没有一次越权请求到达洞察服务');
  assert.equal(insight.calls.length, 0, '档案页：越权请求不调 insight.explain');
  assert.equal(exams.calls.length, 0);
  // 矩阵从路由表生成，所以另外写死“谁能用”：导出与删除只给家长，其余学生本人与家长都能用
  for (const r of TRUST_ROUTES) assert.equal(r.auth, r.feature === 'data_rights' ? 'guardian' : 'session', `${r.method} ${r.path}`);
  for (const p of ['exports', 'erasure']) {
    const x = await callAs(shell.base, 'POST', `/students/${F.kid.id}/${p}`, st);
    assert.equal(x.text, P.FORBIDDEN, `学生本人也不能${p}`);
  }
});

test('限流桶都在 config/auth.json；改变状态的路由都有限流；超了是统一的 429', { skip: !HAS_DB }, async () => {
  const c = loadAuthConfig();
  for (const r of TRUST_ROUTES) {
    for (const l of r.rateLimits) assert.ok(c.rate_limits[l.bucket], `${r.path} 的限流桶 ${l.bucket}`);
    if (r.method !== 'GET') assert.ok(r.rateLimits.length > 0, `${r.method} ${r.path} 有限流`);
  }
  const bucket = 'erasure.account.hour';
  const saved = shell.config.rate_limits[bucket]!;
  const fresh = randomUUID();  // 还没有用过这个桶的家长账号
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'guardian')`, [fresh]);
  const g = await sess(fresh);
  shell.config.rate_limits[bucket] = { window_seconds: 3600, limit: 1 };
  try {
    assert.equal((await post(fresh, `/students/${MISSING}/erasure`)).status, 404);
    const x = await callAs(shell.base, 'POST', `/students/${MISSING}/erasure`, g);
    assert.equal(x.status, 429);
    assert.equal(x.text, P.TOO_MANY);
  } finally {
    shell.config.rate_limits[bucket] = saved;
  }
});

// ---------------------------------------------------------------- 异议

test('异议：学生与家长可提；one_off_slip 只学生本人（家长 403，不到洞察服务）；响应只有编码，不含 fact_ref 与验证题引用', { skip: !HAS_DB }, async () => {
  const c1 = await claim(F.kid);
  disputes.calls.length = 0;
  const a = await post(F.kid.account, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'i_know', idempotency_key: 'student-key-000000001' });
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(Object.keys(a.body).sort(), ['dispute_id', 'kind', 'next_step', 'verify_by']);
  assert.equal(a.body.next_step, 'verification_scheduled');
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const call = disputes.calls[0]!;
  assert.deepEqual({ ...call, idempotencyKey: '' }, { studentRef: F.kid.id, audience: 'student', actorRef: F.kid.account, claimId: c1, kind: 'i_know',
                                                      idempotencyKey: '' });
  // 幂等键按账号派生：不把原键转给洞察服务；同一账号同一个键稳定，别的账号同一个键不同
  assert.match(call.idempotencyKey, /^bff\.[0-9a-f]{48}$/);
  assert.ok(!call.idempotencyKey.includes('student-key'));
  await post(F.kid.account, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'i_know', idempotency_key: 'student-key-000000001' });
  assert.equal(disputes.calls[1]!.idempotencyKey, call.idempotencyKey);
  const g = await post(F.guardian, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'data_error', idempotency_key: 'student-key-000000001' });
  assert.equal(g.status, 200);
  assert.equal(g.body.next_step, 'open_fact_for_correction');
  assert.ok(!('fact_ref' in g.body));
  const gc = disputes.calls[2]!;
  assert.equal(gc.audience, 'guardian');
  assert.match(String(gc.linkId), /^[0-9a-f-]{36}$/, '家长带绑定关系');
  assert.notEqual(gc.idempotencyKey, call.idempotencyKey);
  // 家长提“那次只是失误”：403，洞察服务没有收到
  const before = disputes.calls.length;
  const slip = await post(F.guardian, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'one_off_slip', idempotency_key: 'guardian-slip-00000001' });
  assert.equal(slip.status, 403);
  assert.equal(slip.text, P.FORBIDDEN);
  assert.equal(disputes.calls.length, before);
  const own = await post(F.kid.account, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'one_off_slip', idempotency_key: 'student-slip-00000001' });
  assert.equal(own.status, 200);
  assert.equal(own.body.next_step, 'observe_followups');
  // 类型不在三类里（包括“粗心”）、多余的键、键格式不对：422
  for (const body of [{ kind: 'careless', idempotency_key: 'student-key-000000009' }, { kind: 'i_know', idempotency_key: 'short' },
                      { kind: 'i_know', idempotency_key: 'student-key-000000009', account_id: O.guardian }]) {
    assert.equal((await post(F.kid.account, `/students/${F.kid.id}/claims/${c1}/disputes`, body)).status, 422, JSON.stringify(body));
  }
});

test('异议：判断不可见（另一个学生的、对受众不可见、已推翻、已过期、不存在）一律同一个 404，不到洞察服务', { skip: !HAS_DB }, async () => {
  const others = await claim(O.kid);
  const agentOnly = await claim(F.kid, { visibility: ['agent'] });
  const guardianOnly = await claim(F.kid, { visibility: ['agent', 'guardian'] });
  const refuted = await claim(F.kid, { status: 'refuted' });
  const expired = await claim(F.kid, { expired: true });
  const before = disputes.calls.length;
  const missing = await post(F.kid.account, `/students/${F.kid.id}/claims/${MISSING}/disputes`, { kind: 'i_know', idempotency_key: 'invisible-000000000' });
  assert.equal(missing.status, 404);
  for (const c of [others, agentOnly, guardianOnly, refuted, expired]) {
    same(await post(F.kid.account, `/students/${F.kid.id}/claims/${c}/disputes`, { kind: 'i_know', idempotency_key: 'invisible-000000000' }), missing, c);
  }
  // 家长能看的（guardian 可见）家长可以提
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/claims/${guardianOnly}/disputes`, { kind: 'data_error', idempotency_key: 'visible-g-000000000' })).status, 200);
  assert.equal(disputes.calls.length, before + 1);
});

test('异议：洞察服务的结果映射（404 / 409 / 429 / 不可用）；没有配洞察服务时 503', { skip: !HAS_DB }, async () => {
  const c1 = await claim(F.kid);
  const path = `/students/${F.kid.id}/claims/${c1}/disputes`;
  const cases: [DisputeOutcome, string][] = [[{ kind: 'not_found' }, P.NOT_FOUND], [{ kind: 'conflict' }, P.STATE_CONFLICT],
    [{ kind: 'too_many' }, P.WRITE_CAP], [{ kind: 'unavailable' }, P.TRUST_UNAVAILABLE]];
  try {
    for (const [out, want] of cases) {
      disputes.next = out;
      assert.equal((await post(F.kid.account, path, { kind: 'i_know', idempotency_key: 'mapping-key-00000001' })).text, want, out.kind);
    }
  } finally {
    disputes.next = null;
  }
  const bare = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg }, trust: { features: new Set(['dispute'] as const) } });
  try {
    const x = await callAs(bare.base, 'POST', path, await bare.sessionFor(F.kid.account), { kind: 'i_know', idempotency_key: 'mapping-key-00000002' });
    assert.equal(x.status, 503);
    assert.equal(x.text, P.TRUST_UNAVAILABLE);
  } finally {
    await bare.close();
  }
});

test('异议列表：学生、家长各只看自己提出的；只有编码列，没有事实、作答、验证与复核引用', { skip: !HAS_DB }, async () => {
  const c1 = await claim(F.kid);
  const c2 = await claim(F.kid);
  const dS = await disputeRow(F.kid, c1, F.kid.account, 'student');
  const dG = await disputeRow(F.kid, c2, F.guardian, 'guardian');
  const dC = await disputeRow(F.kid, c1, coGuardian, 'guardian');
  const s = await get(F.kid.account, `/students/${F.kid.id}/disputes`);
  assert.equal(s.status, 200);
  const ids = (r: typeof s) => r.body.disputes.map((d: { dispute_id: string }) => d.dispute_id);
  assert.ok(ids(s).includes(dS) && !ids(s).includes(dG) && !ids(s).includes(dC));
  const g = await get(F.guardian, `/students/${F.kid.id}/disputes`);
  assert.ok(ids(g).includes(dG) && !ids(g).includes(dS) && !ids(g).includes(dC));
  assert.ok(ids(await get(coGuardian, `/students/${F.kid.id}/disputes`)).includes(dC));
  for (const d of [...s.body.disputes, ...g.body.disputes]) {
    assert.deepEqual(Object.keys(d).sort(), ['claim_id', 'created_at', 'dispute_id', 'kind', 'resolved_at', 'result_code', 'status']);
  }
  assert.ok(!/fact|attempt|verification|review|raised_by/.test(s.text + g.text));
  // 解除绑定后读不到（404，与不存在相同）
  await h.su.query(`UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = $1 AND student_id = $2 AND status = 'active'`, [coGuardian, F.kid.id]);
  try {
    same(await get(coGuardian, `/students/${F.kid.id}/disputes`), await get(coGuardian, `/students/${MISSING}/disputes`), '解除绑定');
  } finally {
    await relink(coGuardian, F.kid.id);  // 绑定只能解除不能恢复：重新绑定一条
  }
});

test('撤回异议：只撤回本人提出的（学生撤不了家长的、家长撤不了学生的和另一位家长的、另一户与不存在同一个 404，都不到洞察服务）；'
  + '响应只有编码与时间；幂等键按账号派生', { skip: !HAS_DB }, async () => {
  const c1 = await claim(F.kid);
  const dS = await disputeRow(F.kid, c1, F.kid.account, 'student');
  const dG = await disputeRow(F.kid, c1, F.guardian, 'guardian');
  const dC = await disputeRow(F.kid, c1, coGuardian, 'guardian');
  const dO = await disputeRow(O.kid, await claim(O.kid), O.kid.account, 'student');
  const w = (d: string, student = F.kid.id) => `/students/${student}/disputes/${d}/withdraw`;
  disputes.withdrawals.length = 0;
  const missing = await post(F.kid.account, w(MISSING), { idempotency_key: 'withdraw-key-0000001' });
  assert.equal(missing.status, 404);
  same(await post(F.kid.account, w(dG), { idempotency_key: 'withdraw-key-0000001' }), missing, '学生撤家长的');
  same(await post(F.guardian, w(dS), { idempotency_key: 'withdraw-key-0000001' }), missing, '家长撤学生的');
  same(await post(F.guardian, w(dC), { idempotency_key: 'withdraw-key-0000001' }), missing, '家长撤另一位家长的');
  same(await post(F.kid.account, w(dO), { idempotency_key: 'withdraw-key-0000001' }), missing, '另一户的异议（路径用自己的学生）');
  same(await post(F.kid.account, w(dO, O.kid.id), { idempotency_key: 'withdraw-key-0000001' }), missing, '另一户的学生');
  assert.equal(disputes.withdrawals.length, 0, '越权的撤回一次也没有到达洞察服务');
  const a = await post(F.kid.account, w(dS), { idempotency_key: 'withdraw-key-0000001' });
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.body, { dispute_id: dS, status: 'withdrawn', withdrawn_at: '2026-10-10T09:00:00.000Z' });
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const call = disputes.withdrawals[0]!;
  assert.deepEqual({ ...call, idempotencyKey: '' }, { studentRef: F.kid.id, audience: 'student', actorRef: F.kid.account, disputeId: dS, idempotencyKey: '' });
  assert.match(call.idempotencyKey, /^bff\.[0-9a-f]{48}$/);
  assert.ok(!call.idempotencyKey.includes('withdraw-key'));
  // 与提出异议同一个原键也派生出不同的键（用途标签不同）
  await post(F.kid.account, `/students/${F.kid.id}/claims/${c1}/disputes`, { kind: 'i_know', idempotency_key: 'withdraw-key-0000001' });
  assert.notEqual(disputes.calls.at(-1)!.idempotencyKey, call.idempotencyKey);
  const g = await post(F.guardian, w(dG), { idempotency_key: 'withdraw-key-0000001' });
  assert.equal(g.status, 200);
  const gc = disputes.withdrawals[1]!;
  assert.equal(gc.audience, 'guardian');
  assert.match(String(gc.linkId), /^[0-9a-f-]{36}$/, '家长带绑定关系');
  assert.notEqual(gc.idempotencyKey, call.idempotencyKey, '别的账号同一个原键派生出不同的键');
  // 多余的键、键格式不对、没有请求体：422
  for (const body of [{ idempotency_key: 'short' }, { idempotency_key: 'withdraw-key-0000009', reason: 'x' }, {}]) {
    assert.equal((await post(F.kid.account, w(dS), body)).status, 422, JSON.stringify(body));
  }
  // 洞察服务的结果映射
  const cases: [WithdrawOutcome, string][] = [[{ kind: 'not_found' }, P.NOT_FOUND], [{ kind: 'conflict' }, P.STATE_CONFLICT],
    [{ kind: 'too_many' }, P.WRITE_CAP], [{ kind: 'unavailable' }, P.TRUST_UNAVAILABLE]];
  try {
    for (const [out, want] of cases) {
      disputes.nextWithdraw = out;
      assert.equal((await post(F.kid.account, w(dS), { idempotency_key: 'withdraw-key-0000002' })).text, want, out.kind);
    }
  } finally {
    disputes.nextWithdraw = null;
  }
  // 解除绑定的家长：与不存在相同
  await h.su.query(`UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = $1 AND student_id = $2 AND status = 'active'`, [coGuardian, F.kid.id]);
  try {
    const before = disputes.withdrawals.length;
    same(await post(coGuardian, w(dC), { idempotency_key: 'withdraw-key-0000003' }), missing, '解除绑定后撤自己的');
    assert.equal(disputes.withdrawals.length, before);
  } finally {
    await relink(coGuardian, F.kid.id);
  }
});

// ---------------------------------------------------------------- 考试录入、预测与对账卡

test('考试录入：学生、家长都能录安排（同一场复用）；按安排录成绩；取值不合要求 422；成绩行不混进建档的考试安排', { skip: !HAS_DB }, async () => {
  const plan = { subject: 'aya', exam_type: 'midterm', exam_date: dayPlus(20), full_score: 120, scope_node_ids: ['MATH.TRU.T1.A', 'MATH.TRU.T1.B'] };
  const a = await post(F.kid.account, `/students/${F.kid.id}/exams`, plan);
  assert.equal(a.status, 201, a.text);
  const b = await post(F.guardian, `/students/${F.kid.id}/exams`, plan);
  assert.equal(b.body.exam_id, a.body.exam_id, '同一场考试只有一条当前安排');
  const { rows } = await h.su.query(`SELECT entered_by_role, source_type::text AS s, raw_score FROM insight.exam_record WHERE id = $1`, [a.body.exam_id]);
  assert.deepEqual(rows[0], { entered_by_role: 'self', s: 'self', raw_score: null });
  const sc = await post(F.guardian, `/students/${F.kid.id}/exams/${a.body.exam_id}/score`, { raw_score: 96 });
  assert.equal(sc.status, 201);
  const r2 = await h.su.query(`SELECT plan_record_id, entered_by_role FROM insight.exam_record WHERE id = $1`, [sc.body.score_id]);
  assert.deepEqual(r2.rows[0], { plan_record_id: a.body.exam_id, entered_by_role: 'guardian' });
  const bad = [
    { ...plan, exam_date: dayPlus(-1) }, { ...plan, exam_date: dayPlus(400) }, { ...plan, full_score: 301 }, { ...plan, full_score: 99.5 },
    { ...plan, exam_type: 'mock' }, { ...plan, scope_node_ids: [] }, { ...plan, scope_node_ids: ['not a node'] }, { ...plan, subject: 'nope' },
    { ...plan, extra: 1 },
    // 迁移 0077：格式合法、但不在已发布地图知识点层的范围（地图里没有的编号、主题层）
    { ...plan, scope_node_ids: ['MATH.TRU.T1.NOPE'] }, { ...plan, scope_node_ids: ['MATH.TRU.T1'] }, { ...plan, subject: 'wenli' },
  ];
  for (const x of bad) assert.equal((await post(F.kid.account, `/students/${F.kid.id}/exams`, x)).status, 422, JSON.stringify(x));
  assert.equal((await post(F.kid.account, `/students/${F.kid.id}/exams/${a.body.exam_id}/score`, { raw_score: 121 })).status, 422, '超过满分');
  assert.equal((await post(F.kid.account, `/students/${F.kid.id}/exams/${MISSING}/score`, { raw_score: 1 })).status, 422, '安排不存在');
  // 另一户孩子的安排 ID 挂在自己孩子路径下：库函数按学生核对，不认
  const oPlan = await post(O.guardian, `/students/${O.kid.id}/exams`, plan);
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/exams/${oPlan.body.exam_id}/score`, { raw_score: 1 })).status, 422);
});

test('考试范围可选项：本人、绑定家长看到已发布地图的 领域 → 主题 → 知识点（只有 ID 与名称）；撤下的节点、草稿地图不出现；'
  + '不在读或没有已发布地图的学科为空；学科码与英语 404', { skip: !HAS_DB }, async () => {
  await h.su.query(`INSERT INTO platform.subject_enrollment (student_id, subject, status) VALUES ($1, 'aya', 'active') ON CONFLICT DO NOTHING`, [F.kid.id]);
  const map = (await h.su.query<{ id: string; version: string }>(`SELECT id, version FROM kge.map_version WHERE subject = 'aya' AND status = 'published'`)).rows[0]!;
  const draft = randomUUID();
  const c = await h.su.connect();
  try {  // 已发布地图里一个撤下的知识点、一份草稿地图里的知识点：都不该出现
    await c.query('SET session_replication_role = replica');
    await c.query(`INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, status)
                   VALUES ($1, 'MATH.TRU.T1.OLD', 'node', 'MATH.TRU.T1', 'kp', '（合成）撤下的知识点', 'deprecated')`, [map.id]);
    await c.query(`INSERT INTO kge.map_version (id, subject, standard_year, version, status) VALUES ($1, 'aya', 2022, '9.9.9', 'draft')`, [draft]);
    await c.query(`INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name) VALUES
                     ($1, 'MATH.TRU', 'domain', NULL, NULL, '（合成）草稿领域'), ($1, 'MATH.TRU.T1', 'topic', 'MATH.TRU', NULL, '（合成）草稿主题'),
                     ($1, 'MATH.TRU.T1.DRAFT', 'node', 'MATH.TRU.T1', 'kp', '（合成）草稿知识点')`, [draft]);
  } finally {
    await c.query('SET session_replication_role = origin');
    c.release();
  }
  try {
    const path = `/students/${F.kid.id}/exams/scope-options/aya`;
    const st = await get(F.kid.account, path);
    assert.equal(st.status, 200);
    assert.deepEqual(Object.keys(st.body).sort(), ['domains', 'map_version', 'student_id', 'subject', 'subjects']);
    assert.equal(st.body.map_version, map.version);
    assert.ok(st.body.subjects.includes('aya'));
    const dom = st.body.domains.find((d: { id: string }) => d.id === 'MATH.TRU');
    assert.deepEqual(dom, { id: 'MATH.TRU', name: '（合成）领域 TRU', topics: [{ id: 'MATH.TRU.T1', name: '（合成）主题 TRU', nodes: [
      { id: 'MATH.TRU.T1.A', name: '（合成）考试范围节点 A' }, { id: 'MATH.TRU.T1.B', name: '（合成）考试范围节点 B' }] }] });
    // 每个返回的知识点都在已发布地图里、active、知识点层（与库函数 0077 的核对同一口径），三层的 ID 都对得上层级
    const ids = (lvl: string) => st.body.domains.flatMap((d: { id: string; topics: { id: string; nodes: { id: string }[] }[] }) =>
      lvl === 'domain' ? [d.id] : lvl === 'topic' ? d.topics.map((t) => t.id) : d.topics.flatMap((t) => t.nodes.map((n) => n.id)));
    for (const lvl of ['domain', 'topic', 'node']) {
      const { rows } = await h.su.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM kge.knowledge_node WHERE map_version_id = $1 AND status = 'active' AND level = $2 AND id = ANY ($3::text[])`,
        [map.id, lvl, ids(lvl)]);
      assert.equal(rows[0]!.n, ids(lvl).length, lvl);
    }
    assert.ok(!JSON.stringify(st.body).includes('OLD') && !JSON.stringify(st.body).includes('DRAFT'), '撤下的节点、草稿地图不出现');
    // 绑定家长看到同样的内容
    assert.deepEqual((await get(F.guardian, path)).body, st.body);
    // 没在读道法：subjects 不含、map_version 为 null、domains 为空（不论道法有没有已发布地图）
    const zx = await get(F.kid.account, `/students/${F.kid.id}/exams/scope-options/zhixing`);
    assert.equal(zx.status, 200);
    assert.equal(zx.body.map_version, null);
    assert.deepEqual(zx.body.domains, []);
    assert.ok(!zx.body.subjects.includes('zhixing'));
    // 学科码（math）、英语与不认识的值：404
    for (const bad of ['math', 'echo', 'nope']) assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/scope-options/${bad}`)).status, 404, bad);
  } finally {
    const d = await h.su.connect();
    try {
      await d.query('SET session_replication_role = replica');
      await d.query(`DELETE FROM kge.knowledge_node WHERE (map_version_id = $1 AND id = 'MATH.TRU.T1.OLD') OR map_version_id = $2`, [map.id, draft]);
      await d.query('DELETE FROM kge.map_version WHERE id = $1', [draft]);
    } finally {
      await d.query('SET session_replication_role = origin');
      d.release();
    }
  }
});

test('考试范围读：本人看自己录的、家长看全部，名称取当前已发布地图；学生看家长录的、别的学生的、成绩行为 null；'
  + '不在当前地图的节点 name 为 null；不带录入人；另一户与未绑定 404', { skip: !HAS_DB }, async () => {
  const plan = { subject: 'aya', exam_type: 'final', exam_date: dayPlus(33), full_score: 100, scope_node_ids: ['MATH.TRU.T1.B', 'MATH.TRU.T1.A'] };
  const mine = await post(F.kid.account, `/students/${F.kid.id}/exams`, plan);
  assert.equal(mine.status, 201, mine.text);
  const theirs = await post(F.guardian, `/students/${F.kid.id}/exams`, { ...plan, exam_date: dayPlus(34), scope_node_ids: ['MATH.TRU.T1.A'] });
  assert.equal(theirs.status, 201, theirs.text);
  const other = await post(O.guardian, `/students/${O.kid.id}/exams`, { ...plan, exam_date: dayPlus(35) });
  const version = (await h.su.query<{ version: string }>(`SELECT version FROM kge.map_version WHERE subject = 'aya' AND status = 'published'`)).rows[0]!.version;
  // 地图改版前录的安排（库里直接写，模拟范围节点后来撤下、改成了主题）：不在当前地图知识点层的 name 为 null
  const old = (await h.su.query<{ id: string }>(
    `INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids,
                                      entered_by_role, entered_by_account_id, source_type)
     VALUES ($1, 'aya', 'final', $2, 100, NULL, '{MATH.TRU.T1.GONE,MATH.TRU.T1,MATH.TRU.T1.A}', 'guardian', $3, 'guardian') RETURNING id`,
    [F.kid.id, dayPlus(36), F.guardian])).rows[0]!.id;
  const scope = (account: string, exam: string, kid = F.kid.id) => get(account, `/students/${kid}/exams/${exam}/scope`);

  const st = await scope(F.kid.account, mine.body.exam_id);
  assert.equal(st.status, 200, st.text);
  assert.deepEqual(st.body, { student_id: F.kid.id, exam_id: mine.body.exam_id, scope: { subject: 'aya', map_version: version, nodes: [
    { id: 'MATH.TRU.T1.B', name: '（合成）考试范围节点 B' }, { id: 'MATH.TRU.T1.A', name: '（合成）考试范围节点 A' }] } }, '按录入顺序，带名称');
  assert.deepEqual((await scope(F.guardian, mine.body.exam_id)).body, st.body, '家长读孩子录的：相同');
  assert.equal((await scope(coGuardian, theirs.body.exam_id)).body.scope.nodes.length, 1, '另一位家长读家长录的');
  assert.deepEqual((await scope(F.guardian, old)).body.scope.nodes,
                   [{ id: 'MATH.TRU.T1.GONE', name: null }, { id: 'MATH.TRU.T1', name: null }, { id: 'MATH.TRU.T1.A', name: '（合成）考试范围节点 A' }],
                   '已撤下的、不在知识点层的（主题层编号）name 都为 null');
  // 看不到的一律 200 + null（不区分原因）
  const hidden = await scope(F.kid.account, theirs.body.exam_id);
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.scope, null, '学生看家长录的：null（与建档视图同一口径）');
  assert.equal((await scope(F.guardian, other.body.exam_id)).body.scope, null, '别的学生的安排挂在本学生路径下：null');
  assert.equal((await scope(F.kid.account, MISSING)).body.scope, null, '不存在的安排：null');
  const score = await post(F.kid.account, `/students/${F.kid.id}/exams/${mine.body.exam_id}/score`, { raw_score: 70 });
  assert.equal((await scope(F.kid.account, score.body.score_id)).body.scope, null, '成绩行：null');
  // 另一户、未绑定家长：404
  for (const who of [O.guardian, unlinked]) assert.equal((await scope(who, mine.body.exam_id)).status, 404);
  // 不带录入人、录入方、账号
  for (const r of [st, await scope(F.guardian, old)]) {
    assert.ok(!/entered_by|account|guardian|self/.test(r.text), r.text);
    assert.ok(!r.text.includes(F.kid.account) && !r.text.includes(F.guardian));
  }
});

test('预测：只有预测所引判断对当前受众可见、在白名单里才显示区间；冻结标记；不可见的判断（只给 agent）不显示', { skip: !HAS_DB }, async () => {
  const visible = await claim(F.kid);
  const agentOnly = await claim(F.kid, { visibility: ['agent'] });
  const exam = randomUUID();
  const base = { prediction_id: randomUUID(), low: 88, high: 104, interval_level: 0.8, frozen_at: '2026-01-05T00:00:00+08:00', basis: { node_count: 2, evidence_count: 1 } };
  exams.prediction_ = { ...base, claim_id: visible };
  const s = await get(F.kid.account, `/students/${F.kid.id}/exams/${exam}/prediction`);
  assert.equal(s.status, 200);
  assert.deepEqual(s.body.prediction, { prediction_id: base.prediction_id, claim_id: visible, low: 88, high: 104, interval_level: 0.8,
                                        frozen_at: '2026-01-04T16:00:00.000Z', frozen: true });
  assert.ok(!('basis' in s.body.prediction));
  const call = exams.calls.at(-1)!;
  assert.deepEqual(call, { studentRef: F.kid.id, audience: 'student', actorRef: F.kid.account, examRecordId: exam });
  exams.prediction_ = { ...base, claim_id: agentOnly };
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${exam}/prediction`)).body.prediction, null);
  exams.prediction_ = { ...base, claim_id: visible, frozen_at: '2099-01-05T00:00:00+08:00' };
  assert.equal((await get(F.guardian, `/students/${F.kid.id}/exams/${exam}/prediction`)).body.prediction.frozen, false);
  assert.ok(exams.calls.at(-1)!.linkId, '家长带绑定关系');
  exams.prediction_ = null;
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${exam}/prediction`)).body.prediction, null);
});

test('对账卡：每句带 claim_id，只留可见、成立或假设、白名单内、模板对得上的实线句子；其余丢弃并在日志记数；方向只是编码', { skip: !HAS_DB }, async () => {
  const ok = await claim(F.kid);
  const hidden = await claim(F.kid, { template: TPL_HIDDEN });
  const guardianOnly = await claim(F.kid, { visibility: ['agent', 'guardian'] });
  const others = await claim(O.kid);
  const st = (id: string | undefined, extra: Record<string, unknown> = {}) => ({ claim_id: id, template_key: TPL, template_version: 1,
    status: 'established', display: 'solid', text: `（合成模板句 ${String(id).slice(-4)}）`, confidence_band: 'moderate', ...extra });
  const predictionId = randomUUID();
  const predClaim = await claim(F.kid);
  exams.prediction_ = { prediction_id: predictionId, claim_id: predClaim, low: 88, high: 104, interval_level: 0.8, frozen_at: '2026-01-05T00:00:00+08:00',
                        basis: { node_count: 1, evidence_count: 1 } };
  exams.card = { prediction_id: predictionId, actual_score: 81, within_interval: false, deviation_nodes: ['MATH.TRU.T1.A'],
                 deviation_directions: ['diagnosis_optimistic'], adjustments: ['claims_to_verify'],
                 statements: [st(ok), st(undefined), { text: '（没有判断的句子）' }, st(hidden, { template_key: TPL_HIDDEN }), st(guardianOnly), st(others),
                              st(ok, { template_key: 'syn.trust.other' }), st(MISSING)] };
  const before = logs.length;
  const r = await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`);
  assert.equal(r.status, 200);
  const card = r.body.reconciliation;
  assert.deepEqual(card.statements, [{ claim_id: ok, text: `（合成模板句 ${ok.slice(-4)}）`, confidence_band: 'moderate' }]);
  assert.deepEqual(card.deviation_directions, ['diagnosis_optimistic']);
  assert.deepEqual(card.adjustments, ['claims_to_verify']);
  const line = logs.slice(before).find((l) => String(l['route']).endsWith('/reconciliation'));
  assert.equal(line?.['dropped_statements'], '7');
  // 家长能看 guardian 可见的那句
  const g = await get(F.guardian, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`);
  assert.deepEqual(g.body.reconciliation.statements.map((x: { claim_id: string }) => x.claim_id), [ok, guardianOnly]);
  // 卡片依据的预测所引判断对受众不可见、或预测对不上这张卡：整张卡不显示（安全审查 M3）
  const good = exams.card;
  exams.prediction_ = { ...(exams.prediction_ as object), claim_id: await claim(F.kid, { visibility: ['agent'] }) };
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`)).body.reconciliation, null);
  exams.prediction_ = { ...(exams.prediction_ as object), claim_id: predClaim, prediction_id: randomUUID() };
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`)).body.reconciliation, null);
  exams.prediction_ = null;
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`)).body.reconciliation, null);
  exams.prediction_ = { ...(exams.prediction_ ?? {}), prediction_id: predictionId, claim_id: predClaim, low: 88, high: 104, interval_level: 0.8,
                        frozen_at: '2026-01-05T00:00:00+08:00' };
  assert.notEqual((await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`)).body.reconciliation, null);
  // 契约外的方向编码：整张卡不显示
  exams.card = { ...(good as object), deviation_directions: ['careless'] };
  assert.equal((await get(F.kid.account, `/students/${F.kid.id}/exams/${randomUUID()}/reconciliation`)).body.reconciliation, null);
  exams.card = null;
  exams.prediction_ = null;
});

test('预测与对账卡：没有读取通道时 503（契约没有 BFF 可用的工具）', { skip: !HAS_DB }, async () => {
  const bare = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg }, trust: { features: new Set(['reconcile'] as const) } });
  try {
    const s = await bare.sessionFor(F.kid.account);
    for (const p of ['prediction', 'reconciliation']) {
      const x = await callAs(bare.base, 'GET', `/students/${F.kid.id}/exams/${MISSING}/${p}`, s);
      assert.equal(x.status, 503, p);
      assert.equal(x.text, P.TRUST_UNAVAILABLE);
    }
  } finally {
    await bare.close();
  }
});

// ---------------------------------------------------------------- 导出

test('导出：绑定家长建任务、拿一次性凭据；经 BFF 兑换一次（no-store 附件，不含凭据）；别人、用过、解除绑定后都 404', { skip: !HAS_DB }, async () => {
  const x = await post(F.guardian, `/students/${F.kid.id}/exports`);
  assert.equal(x.status, 201, x.text);
  assert.deepEqual(Object.keys(x.body).sort(), ['download_ref', 'expires_at', 'export_job_id', 'status']);
  assert.match(x.body.download_ref, /^dl_[0-9a-f]{64}$/);
  assert.ok(Date.parse(x.body.expires_at) - Date.now() <= 24 * 3600_000 + 60_000);
  const { rows } = await h.su.query(`SELECT requested_by, status FROM platform.export_job WHERE id = $1`, [x.body.export_job_id]);
  assert.deepEqual(rows[0], { requested_by: F.guardian, status: 'ready' }, '导出任务即审计记录');
  const dl = `/students/${F.kid.id}/exports/${x.body.export_job_id}/download`;
  // 别的家长（另一户、同一孩子的另一位家长）拿同一个凭据：404，且不作废
  assert.equal((await post(O.guardian, dl, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(coGuardian, dl, { download_ref: x.body.download_ref })).status, 404);
  assert.equal((await post(F.guardian, dl, { download_ref: `dl_${'f'.repeat(64)}` })).status, 404);
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/exports/${MISSING}/download`, { download_ref: x.body.download_ref })).status, 404);
  const d = await post(F.guardian, dl, { download_ref: x.body.download_ref });
  assert.equal(d.status, 200, d.text);
  assert.equal(d.headers.get('cache-control'), 'no-store');
  assert.match(String(d.headers.get('content-disposition')), /^attachment; filename="starbuddy-export-[0-9a-f-]{36}\.json"$/);
  assert.equal(d.body.format, 'starbuddy-export@1');
  assert.equal(d.body.student_id, F.kid.id);
  assert.equal(d.body.export_job_id, x.body.export_job_id);
  assert.ok(d.body.topics && typeof d.body.topics === 'object');
  assert.ok(!d.text.includes(x.body.download_ref) && !('download_ref' in d.body), '下载内容不含凭据');
  assert.ok(!d.text.includes(O.kid.id), '不含别的学生');
  same(await post(F.guardian, dl, { download_ref: x.body.download_ref }), await post(F.guardian, `/students/${F.kid.id}/exports/${MISSING}/download`,
       { download_ref: x.body.download_ref }), '只能兑换一次');
  // 解除绑定：发起导出 404；解除前拿到的凭据兑换也 404
  const y = await post(coGuardian, `/students/${F.kid.id}/exports`);
  assert.equal(y.status, 201);
  await h.su.query(`UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = $1 AND student_id = $2 AND status = 'active'`, [coGuardian, F.kid.id]);
  try {
    assert.equal((await post(coGuardian, `/students/${F.kid.id}/exports`)).status, 404);
    assert.equal((await post(coGuardian, `/students/${F.kid.id}/exports/${y.body.export_job_id}/download`, { download_ref: y.body.download_ref })).status, 404);
  } finally {
    await relink(coGuardian, F.kid.id);  // 绑定只能解除不能恢复：重新绑定一条
  }
  // 解除绑定时库里的触发器清掉了这位家长的暂存（0081）：重新绑定后旧凭据也不能再用（安全审查 M1）
  assert.equal(await packages(y.body.download_ref), 0, '解除绑定即清掉这位家长的暂存');
  assert.equal((await post(coGuardian, `/students/${F.kid.id}/exports/${y.body.export_job_id}/download`, { download_ref: y.body.download_ref })).status, 404);
  // 访问日志：导出与兑换记账号摘要与任务 ID（安全审查 M2），不记账号原文与凭据
  const lines = logs.filter((l) => l['guardian_op'] === 'export' || l['guardian_op'] === 'export_download');
  assert.ok(lines.length >= 3 && lines.every((l) => /^[0-9a-f]{16}$/.test(String(l['account'])) && l['account'] !== F.guardian));
  assert.ok(lines.some((l) => l['export_job'] === x.body.export_job_id));
});

test('导出（多实例，B22 PR 3）：一个实例导出，共用同一库与密钥的另一个实例兑换成功；兑换后两边都 404', { skip: !HAS_DB }, async () => {
  const x = await post(F.guardian, `/students/${F.kid.id}/exports`);
  assert.equal(x.status, 201, x.text);
  assert.equal(await packages(x.body.download_ref), 1, '暂存在库里');
  const twin = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg, insight }, keys: shell.keys,
                                               trust: { features: new Set(TRUST_FEATURES), dispute: disputes, exams } });
  const dl = `/students/${F.kid.id}/exports/${x.body.export_job_id}/download`;
  try {
    const gSess = await shell.sessionFor(F.guardian);
    const d = await callAs(twin.base, 'POST', dl, gSess, { download_ref: x.body.download_ref });
    assert.equal(d.status, 200, d.text);
    assert.equal(d.body.export_job_id, x.body.export_job_id);
    for (let i = 0; i < 200 && (await packages(x.body.download_ref)) > 0; i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.equal(await packages(x.body.download_ref), 0, '写完即作废（库里删除）');
    assert.equal((await callAs(twin.base, 'POST', dl, gSess, { download_ref: x.body.download_ref })).status, 404);
  } finally {
    await twin.close();
  }
  assert.equal((await post(F.guardian, dl, { download_ref: x.body.download_ref })).status, 404, '发起导出的实例也拿不到了');
});

// ---------------------------------------------------------------- 导出凭据：响应写完才作废（specs/export-download-voucher，PR 28 增量审查 N8）

const BIG = 32 * 1024 * 1024;
/** 库里这张凭据的暂存条数（0 或 1） */
async function packages(ref: string): Promise<number> {
  const { rows } = await h.su.query(`SELECT count(*)::int AS n FROM platform.export_package WHERE download_ref_digest = sha256(convert_to($1, 'UTF8'))`, [ref]);
  return rows[0].n;
}
/** 暂存一份合成大包（绑定给定家长与孩子），返回凭据、任务与内容：超级用户直接写导出任务与暂存行（不占导出次数；
 *  暂存函数本身由 db/tests/79zz 覆盖），合成包 32 MB，保证本机回环的内核缓冲吃不下（specs/export-download-voucher） */
async function stageBig(account: string, kid: string): Promise<{ ref: string; job: string; body: string }> {
  const ref = `dl_${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
  const body = JSON.stringify({ format: 'starbuddy-export@1', pad: 'x'.repeat(BIG) });
  // 导出任务记成两天前建的（不占这个孩子“24 小时 10 次”的导出上限；任务本身已过期不要紧：兑换只看暂存行的有效期）
  const { rows } = await h.su.query(
    `INSERT INTO platform.export_job (student_id, requested_by, status, download_ref_digest, expires_at, topics, row_count, created_at)
     VALUES ($1, $2, 'ready', sha256(convert_to($3, 'UTF8')), now() - interval '1 day', '{}', 0, now() - interval '2 days') RETURNING id`,
    [kid, account, ref]);
  const job = String(rows[0].id);
  await h.su.query(`INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
                    VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, $4, convert_to($5, 'UTF8'), now() + interval '10 minutes')`,
                   [ref, job, kid, account, body]);
  return { ref, job, body };
}

interface Held { status: number; rest: () => Promise<string>; drop: () => void }
/** 原始 HTTP 兑换：收到响应头即返回，响应体暂不读（rest 读完、drop 断开） */
async function rawDownload(account: string, kid: string, job: string, ref: string): Promise<Held> {
  const s = await sess(account);
  const u = new URL(shell.base);
  const payload = JSON.stringify({ download_ref: ref });
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: Number(u.port), method: 'POST', path: `/bff/v0/students/${kid}/exports/${job}/download`, agent: false,
                          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), origin: ORIGIN,
                                     'x-sb-session': s.token, 'x-csrf-token': s.csrf } }, (res: IncomingMessage) => {
      res.pause();
      resolve({
        status: res.statusCode ?? 0,
        rest: () => new Promise((ok, bad) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
          res.on('error', bad);
          res.resume();
        }),
        drop: () => { res.destroy(); req.destroy(); },
      });
    });
    req.on('error', () => undefined);  // drop 之后的连接错误
    req.once('error', reject);
    req.end(payload);
  });
}

const settledLines = (job: string) => logs.filter((l) => l['event'] === 'export_download_settled' && l['export_job'] === job);
async function waitSettled(job: string, n: number): Promise<string[]> {
  for (let i = 0; i < 400 && settledLines(job).length < n; i += 1) await new Promise((r) => setTimeout(r, 25));
  const got = settledLines(job);
  assert.equal(got.length, n, `结算行 ${got.length} 条，应为 ${n}`);
  return got.map((l) => String(l['outcome']));
}
const dropOnce = async (account: string, kid: string, x: { job: string; ref: string }) => {
  const r = await rawDownload(account, kid, x.job, x.ref);
  assert.equal(r.status, 200);
  r.drop();
};

test('导出凭据：中途断开可在原有效期内再兑换；占用中并发的第二个请求与“凭据不对”同一个 404；写完才作废', { skip: !HAS_DB, timeout: 120_000 }, async () => {
  const x = await stageBig(F.guardian, F.kid.id);
  const dl = `/students/${F.kid.id}/exports/${x.job}/download`;
  const wrong = await post(F.guardian, dl, { download_ref: `dl_${'e'.repeat(64)}` });
  assert.equal(wrong.status, 404);
  await dropOnce(F.guardian, F.kid.id, x);
  assert.deepEqual(await waitSettled(x.job, 1), ['released'], '收到响应头就断开：释放');
  const held = await rawDownload(F.guardian, F.kid.id, x.job, x.ref);
  assert.equal(held.status, 200, '断开之后同一凭据可再兑换');
  same(await post(F.guardian, dl, { download_ref: x.ref }), wrong, '占用中：第二个请求与凭据不对逐字节相同');
  const text = await held.rest();
  assert.equal(text.length, x.body.length);
  assert.equal(text, x.body, '重试拿到完整的同一份包');
  assert.deepEqual(await waitSettled(x.job, 2), ['released', 'delivered']);
  same(await post(F.guardian, dl, { download_ref: x.ref }), wrong, '写完即作废');
  assert.equal(await packages(x.ref), 0, '是作废（库里删除）而不是一直占着');
  assert.equal(settledLines(x.job).length, 2, '拿不到占用的请求不结算');
});

test('导出凭据：最多 3 次，第 3 次也没写完即作废；之后 404', { skip: !HAS_DB, timeout: 120_000 }, async () => {
  const x = await stageBig(F.guardian, F.kid.id);
  for (let i = 1; i <= 3; i += 1) {
    await dropOnce(F.guardian, F.kid.id, x);
    await waitSettled(x.job, i);
  }
  assert.deepEqual(settledLines(x.job).map((l) => [l['outcome'], l['attempts']]), [['released', '1'], ['released', '2'], ['released_final', '3']]);
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/exports/${x.job}/download`, { download_ref: x.ref })).status, 404);
});

test('导出凭据：占用中家长解除绑定即清掉暂存（库里的触发器），断开后的释放是 stale；再兑换 404；重新绑定也不能再用（授权口径不变）', { skip: !HAS_DB, timeout: 120_000 }, async () => {
  const x = await stageBig(coGuardian, F.kid.id);
  const held = await rawDownload(coGuardian, F.kid.id, x.job, x.ref);
  assert.equal(held.status, 200);
  // 别的家长、别的孩子路径带这张凭据：404（占用不放松绑定）
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/exports/${x.job}/download`, { download_ref: x.ref })).status, 404);
  assert.equal((await post(O.guardian, `/students/${O.kid.id}/exports/${x.job}/download`, { download_ref: x.ref })).status, 404);
  await h.su.query(`UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = $1 AND student_id = $2 AND status = 'active'`, [coGuardian, F.kid.id]);
  try {
    assert.equal(await packages(x.ref), 0, '解除绑定即清掉这位家长的暂存（占用中也清）');
    held.drop();
    assert.deepEqual(await waitSettled(x.job, 1), ['stale'], '暂存已清掉：释放什么也不改');
    assert.equal((await post(coGuardian, `/students/${F.kid.id}/exports/${x.job}/download`, { download_ref: x.ref })).status, 404);
  } finally {
    await relink(coGuardian, F.kid.id);
  }
  assert.equal((await post(coGuardian, `/students/${F.kid.id}/exports/${x.job}/download`, { download_ref: x.ref })).status, 404);
});

test('导出凭据：兑换与结算的日志只有白名单里的元数据，账号是摘要，不含凭据与包内容', { skip: !HAS_DB, timeout: 60_000 }, async () => {
  const x = await stageBig(F.guardian, F.kid.id);
  const held = await rawDownload(F.guardian, F.kid.id, x.job, x.ref);
  await held.rest();
  await waitSettled(x.job, 1);
  const access = logs.filter((l) => l['guardian_op'] === 'export_download' && l['export_job'] === x.job);
  assert.equal(access.length, 1);
  assert.equal(access[0]!['export_store'], 'claimed');
  assert.equal(access[0]!['attempts'], '1');
  for (const l of [...access, ...settledLines(x.job)]) {
    for (const k of Object.keys(l)) assert.ok(LOG_FIELDS.has(k) || HASHED_FIELDS.has(k), `日志键 ${k} 不在白名单`);
    assert.match(String(l['account']), /^[0-9a-f]{16}$/);
  }
  const text = JSON.stringify(logs);
  assert.ok(!text.includes(x.ref) && !text.includes(x.ref.slice(3)), '日志不含凭据');
  assert.ok(!text.includes('"pad"') && !text.includes('x'.repeat(64)), '日志不含包内容');
  // 拿不到占用：访问日志记 miss，不细分原因
  await post(F.guardian, `/students/${F.kid.id}/exports/${x.job}/download`, { download_ref: x.ref });
  const miss = logs.filter((l) => l['guardian_op'] === 'export_download' && l['export_job'] === x.job);
  assert.equal(miss.at(-1)!['export_store'], 'miss');
});

// ---------------------------------------------------------------- 删除

test('删除：发起 → 会话内二次确认（换会话、错凭据 403）→ 冷静期 → 另一位家长撤回；状态与回执；监护操作留痕', { skip: !HAS_DB }, async () => {
  const r = await post(F.guardian, `/students/${F.kid.id}/erasure`);
  assert.equal(r.status, 201, r.text);
  assert.match(r.body.confirm_token, /^[0-9a-f]{64}$/);
  const again = await post(F.guardian, `/students/${F.kid.id}/erasure`);
  assert.equal(again.body.request_id, r.body.request_id, '未结束的请求只有一条');
  const confirm = `/students/${F.kid.id}/erasure/${r.body.request_id}/confirm`;
  // 错凭据、换了会话（同一家长重新登录）拿旧凭据：403
  assert.equal((await post(F.guardian, confirm, { confirm_token: '0'.repeat(64) })).text, P.CONFIRM_REQUIRED);
  shell.forget(F.guardian);
  assert.equal((await post(F.guardian, confirm, { confirm_token: r.body.confirm_token })).text, P.CONFIRM_REQUIRED, '换了会话');
  // 另一位家长不是发起人：即使拿到自己会话的凭据也确认不了（库函数只认发起人）→ 404
  const co = await post(coGuardian, `/students/${F.kid.id}/erasure`);
  assert.equal(co.body.request_id, r.body.request_id);
  assert.equal((await post(coGuardian, confirm, { confirm_token: co.body.confirm_token })).status, 404);
  // 本会话重新发起拿到新凭据；登录超过 10 分钟：403 要求重新登录（安全审查 H1）。
  // 近期登录按库里的会话签发时间算（0079），所以把本会话的签发时间往前拨 11 分钟，而不是拨 BFF 的时钟
  const fresh = await post(F.guardian, `/students/${F.kid.id}/erasure`);
  const gSess = await shell.sessionFor(F.guardian);
  const shift = (sign: '-' | '+') => h.su.query(
    `UPDATE platform.auth_session SET created_at = created_at ${sign} interval '11 minutes' WHERE token_hash = sha256(convert_to($1, 'UTF8'))`, [gSess.token]);
  await shift('-');
  try {
    assert.equal((await post(F.guardian, confirm, { confirm_token: fresh.body.confirm_token })).text, P.REAUTH_REQUIRED);
  } finally {
    await shift('+');
  }
  // 多实例（B22 PR 1）：会话在本实例登录，换一个共用同一库与密钥的实例确认，照样算近期登录（原来记在进程内，换实例一律 403）
  const twin = await startShell(h.bff, h.su, { log: () => undefined, shell: { config: cfg, insight }, keys: shell.keys,
                                               trust: { features: new Set(TRUST_FEATURES), dispute: disputes, exams } });
  let ok: Awaited<ReturnType<typeof callAs>>;
  try {
    ok = await callAs(twin.base, 'POST', confirm, gSess, { confirm_token: fresh.body.confirm_token });
  } finally {
    await twin.close();
  }
  assert.equal(ok.status, 200, ok.text);
  const until = Date.parse(ok.body.cooling_off_until);
  assert.ok(until - Date.now() > 6.9 * 86400_000 && until - Date.now() <= 7 * 86400_000 + 60_000, '冷静期 7 天');
  const list = await get(F.guardian, `/students/${F.kid.id}/erasure`);
  const row = list.body.requests.find((x: { request_id: string }) => x.request_id === r.body.request_id);
  assert.equal(row.status, 'pending');
  assert.equal(row.cooling_off_until, ok.body.cooling_off_until);
  assert.equal(row.receipt, null);
  assert.equal(row.initiator, 'guardian', '发起人类型（0088：孩子本人发起的是 student）');
  assert.ok(!/requested_by|cancelled_by|[+]999/.test(list.text) && !list.text.includes(F.guardian), '不含发起人、撤回人的账号');
  // 冷静期内撤回：同一孩子的另一位有效绑定家长也能撤回；再撤回幂等
  const cancel = `/students/${F.kid.id}/erasure/${r.body.request_id}/cancel`;
  assert.equal((await post(O.guardian, cancel)).status, 404);
  const c = await post(coGuardian, cancel);
  assert.deepEqual(c.body, { request_id: r.body.request_id, status: 'cancelled' });
  assert.equal((await post(coGuardian, cancel)).status, 200);
  assert.equal((await post(F.guardian, confirm, { confirm_token: fresh.body.confirm_token })).text, P.STATE_CONFLICT, '已撤回的不能再确认');
  const after = await get(F.guardian, `/students/${F.kid.id}/erasure`);
  const row2 = after.body.requests.find((x: { request_id: string }) => x.request_id === r.body.request_id);
  assert.equal(row2.status, 'cancelled');
  assert.equal(row2.cancel_reason, 'guardian');
  const { rows } = await h.su.query(`SELECT requested_by, cancelled_by FROM platform.erasure_request WHERE id = $1`, [r.body.request_id]);
  assert.deepEqual(rows[0], { requested_by: F.guardian, cancelled_by: coGuardian }, '监护操作在库里留痕');
  // 访问日志只记操作编码，不记凭据
  const text = logs.map((l) => JSON.stringify(l)).join('\n');
  for (const op of ['erasure_request', 'erasure_confirm', 'erasure_cancel', 'export', 'export_download']) assert.ok(text.includes(`"guardian_op":"${op}"`), op);
  assert.ok(!text.includes(fresh.body.confirm_token) && !/dl_[0-9a-f]{64}/.test(text), '日志没有凭据');
  // 路径里的请求属于别的孩子：404
  const o = await post(O.guardian, `/students/${O.kid.id}/erasure`);
  assert.equal((await post(F.guardian, `/students/${F.kid.id}/erasure/${o.body.request_id}/cancel`)).status, 404);
});

test('禁用推断：BFF 不生成关于学生的文字——信任界面的源码除注释与启动配置错误外没有中文字符串（显示文案属 5-H 模板）', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const files = [new URL('../src/http/trust-routes.ts', import.meta.url),
                 ...readdirSync(new URL('../src/trust/', import.meta.url)).map((n) => new URL(`../src/trust/${n}`, import.meta.url))];
  for (const f of files) {
    const code = readFileSync(f, 'utf8').split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/throw new Error\(/.test(l))  // 启动时的配置错误不是给学生、家长看的文字
      .map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    const strings = code.match(/(['"`])(?:\\.|(?!\1).)*\1/g) ?? [];
    for (const s of strings) assert.ok(!/[一-鿿]/.test(s), `${fileURLToPath(f)}: ${s}`);
  }
});

test('删除已确认：未兑换的导出包作废、下载 404、不能新导出（409）；撤回后恢复；解除绑定的家长兑换时只清自己的（安全审查 M1）', { skip: !HAS_DB }, async () => {
  const kid = O.kid.id;
  const a = await post(O.guardian, `/students/${kid}/exports`);
  assert.equal(a.status, 201, a.text);
  assert.equal(await packages(a.body.download_ref), 1);
  shell.forget(O.guardian);  // 重新登录：删除确认要求近期登录
  const r = await post(O.guardian, `/students/${kid}/erasure`);
  assert.equal((await post(O.guardian, `/students/${kid}/erasure/${r.body.request_id}/confirm`, { confirm_token: r.body.confirm_token })).status, 200);
  assert.equal(await packages(a.body.download_ref), 0, '确认时库里的触发器清掉该学生的暂存');
  assert.equal((await post(O.guardian, `/students/${kid}/exports/${a.body.export_job_id}/download`, { download_ref: a.body.download_ref })).status, 404);
  // 触发器失效时的第二道：超级用户放回一份暂存（确认之后），兑换时查到已确认的删除请求，同样 404
  const ref = `dl_${'7'.repeat(64)}`;
  await h.su.query(`INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
                    VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, $4, '\\x7b7d', now() + interval '10 minutes')`,
                   [ref, a.body.export_job_id, kid, O.guardian]);
  try {
    assert.equal((await post(O.guardian, `/students/${kid}/exports/${a.body.export_job_id}/download`, { download_ref: ref })).status, 404);
    assert.equal(await packages(ref), 1, '拿不到：没有占用，也没有改动');
  } finally {
    await h.su.query(`DELETE FROM platform.export_package WHERE download_ref_digest = sha256(convert_to($1, 'UTF8'))`, [ref]);
  }
  const blocked = await post(O.guardian, `/students/${kid}/exports`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.text, P.STATE_CONFLICT);
  const { rows } = await h.su.query(`SELECT count(*)::int AS n FROM platform.export_job WHERE student_id = $1`, [kid]);
  assert.equal(rows[0].n, 1, '被拒的导出没有建任务');
  assert.equal((await post(O.guardian, `/students/${kid}/erasure/${r.body.request_id}/cancel`)).status, 200);
  assert.equal((await post(O.guardian, `/students/${kid}/exports`)).status, 201, '撤回后可以导出');
});

test('读路由限流：GET 异议列表、删除状态与周报按会话每分钟（trust_read.session.minute）', { skip: !HAS_DB }, async () => {
  const bucket = 'trust_read.session.minute';
  const saved = shell.config.rate_limits[bucket]!;
  shell.forget(F.guardian);
  shell.forget(F.kid.account);
  shell.forget(coGuardian);
  shell.forget(O.kid.account);
  const g = await sess(F.guardian);
  const st = await sess(F.kid.account);
  const co = await sess(coGuardian);
  const ost = await sess(O.kid.account);
  shell.config.rate_limits[bucket] = { window_seconds: 60, limit: 1 };
  try {
    for (const [who, path] of [[st, `/students/${F.kid.id}/disputes`], [g, `/students/${F.kid.id}/erasure`], [co, `/students/${F.kid.id}/weekly-report`],
                               [ost, `/students/${O.kid.id}/profile-pages/math`]] as const) {
      assert.equal((await callAs(shell.base, 'GET', path, who)).status, 200, path);
      assert.equal((await callAs(shell.base, 'GET', path, who)).text, P.TOO_MANY, path);
    }
  } finally {
    shell.config.rate_limits[bucket] = saved;
  }
});

// ---------------------------------------------------------------- 周报（weekly，冲刺 5-H 跨科周报 v0）

/** 合成判断（周报用；可指定来源）：复制模式直接写行，只在一次性测试库里造数据 */
async function claimW(kid: Kid, o: { source?: string; template?: string; visibility?: string[]; status?: string } = {}): Promise<string> {
  const id = randomUUID();
  const c = await h.su.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence, source_type,
                                  status, change_reason, visibility, expires_at, evidence_ids)
       VALUES ($1, $2, 'aya', 'node', 'MATH.TRU.W1.A', $3, 1, 0.7, $4::insight.source_type, $6::insight.claim_status, 'created', $5,
               now() + interval '30 days', ARRAY[gen_random_uuid()])`,
      [id, kid.id, o.template ?? TPL, o.source ?? 'objective', o.visibility ?? ['agent', 'student', 'guardian'], o.status ?? 'established']);
    await c.query('COMMIT');
  } finally {
    c.release(true);
  }
  return id;
}
const wsent = (claimId: string, section: string, audience: 'student' | 'guardian', tpl = TPL) =>
  ({ claim_id: claimId, template_key: tpl, template_version: 1, section, text: `合成渲染句 ${section}`, ...(audience === 'guardian' ? { confidence_band: 'moderate' } : {}) });
// 旧快照形状（sie-weekly@0.1.0，顶层计划计数）；BFF 转给前端时计划计数一律放进 self_marked、标 self（0057）
const OBJECTIVE = { source_type: 'objective', usage_minutes: 95, plan_done: 4, plan_skipped: 1, subjects: [{ subject: 'aya', practice_minutes: 60, attempts: 18 }] };
const OBJECTIVE_OUT = { source_type: 'objective', usage_minutes: 95, subjects: [{ subject: 'aya', practice_minutes: 60, attempts: 18 }],
                        self_marked: { source_type: 'self', plan_done: 4, plan_skipped: 1 } };
/** 写一份周报（超级用户；replica = 绕过写入守卫，模拟“库里已有的不合规快照”，验证 BFF 的库内再核）。
 *  每句按库里判断当前的 updated_at 盖修订标记（与 0036 守卫同一做法；replica 下守卫不跑，这里照样盖上）；默认上一周（只收已结束的周） */
async function weeklyRow(kid: Kid, audience: 'student' | 'guardian', sentences: object[],
                         o: { weeksAgo?: number; withheld?: boolean; replica?: boolean; objective?: object; version?: string } = {}) {
  const c = await h.su.connect();
  try {
    await c.query('BEGIN');
    if (o.replica) await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `INSERT INTO insight.weekly_report (student_id, week_start, week_end, audience, status, sentences, objective, withheld_reasons, algorithm_version, policy_version)
       SELECT $1, w, w + 6, $2, $3,
              (SELECT coalesce(jsonb_agg(x.s || jsonb_build_object('claim_revision', c.updated_at) ORDER BY x.o), '[]')
                 FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY x(s, o) JOIN insight.claim c ON c.id = (x.s ->> 'claim_id')::uuid),
              $5::jsonb, $6::text[], $8, 'syn'
         FROM (SELECT date_trunc('week', (now() AT TIME ZONE 'Asia/Shanghai')::date)::date - 7 * $7::int AS w) x`,
      [kid.id, audience, o.withheld ? 'withheld' : 'generated', JSON.stringify(o.withheld ? [] : sentences),
       o.withheld ? null : JSON.stringify(o.objective ?? OBJECTIVE), o.withheld ? ['forbidden_inference'] : [], o.weeksAgo ?? 1,
       o.version ?? 'sie-weekly@0.1.0']);
    await c.query('COMMIT');
  } finally {
    c.release(true);
  }
}
const weeklyOf = (account: string, kid: Kid) => get(account, `/students/${kid.id}/weekly-report`);

test('周报：学生读学生版“成长手记”、家长读家长版；每句带 claim_id；客观栏来源 objective；no-store；只取最近一周', { skip: !HAS_DB }, async () => {
  const W = await family();
  const c1 = await claimW(W.kid);
  const c2 = await claimW(W.kid, { status: 'hypothesis' });
  await weeklyRow(W.kid, 'student', [wsent(c1, 'lit', 'student'), { ...wsent(c2, 'working_on', 'student'), label: 'preliminary' }]);
  await weeklyRow(W.kid, 'guardian', [wsent(c1, 'progress', 'guardian'), { ...wsent(c2, 'stuck', 'guardian'), label: 'preliminary' }]);
  await weeklyRow(W.kid, 'student', [wsent(c1, 'working_on', 'student')], { weeksAgo: 2 });
  const s = await weeklyOf(W.kid.account, W.kid);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.headers.get('cache-control'), 'no-store');
  const r = s.body.report;
  assert.deepEqual(Object.keys(r).sort(), ['generated_at', 'objective', 'sections', 'week_end', 'week_start']);
  assert.deepEqual(r.sections.map((x: any) => x.key), ['lit', 'working_on'], '最近一周（本周）的学生版');
  assert.deepEqual(r.sections.flatMap((x: any) => x.sentences.map((y: any) => y.claim_id)), [c1, c2]);
  assert.deepEqual(r.sections[1].sentences[0], { claim_id: c2, text: '合成渲染句 working_on', source_type: 'objective', label: 'preliminary' },
                   '学生版不带置信度分档，不转模板键与修订标记；“初步判断”按判断当前状态推导，随句带来源');
  assert.equal(r.sections[0].sentences[0].label, undefined, '成立的判断不标“初步判断”');
  assert.deepEqual(r.objective, OBJECTIVE_OUT);
  const g = await weeklyOf(W.guardian, W.kid);
  assert.deepEqual(g.body.report.sections.map((x: any) => x.key), ['progress', 'stuck']);
  assert.ok(g.body.report.sections.every((x: any) => x.sentences.every((y: any) => y.confidence_band === 'moderate')));
  // 另一户、没有绑定的家长：与不存在同一个 404（授权矩阵另有全表覆盖）
  assert.equal((await weeklyOf(O.guardian, W.kid)).status, 404);
  assert.equal((await weeklyOf(unlinked, W.kid)).status, 404);
  // 还没有周报的孩子：report 为 null
  assert.deepEqual((await weeklyOf(O.kid.account, O.kid)).body, { student_id: O.kid.id, report: null });
});

test('周报：新形状（sie-weekly@0.2.0，0057）计划计数在“学生自己标记”栏、标来源 self，原样转给学生与家长', { skip: !HAS_DB }, async () => {
  const W = await family();
  const c1 = await claimW(W.kid);
  await weeklyRow(W.kid, 'student', [wsent(c1, 'lit', 'student')], { objective: OBJECTIVE_OUT, version: 'sie-weekly@0.2.0' });
  await weeklyRow(W.kid, 'guardian', [wsent(c1, 'progress', 'guardian')], { objective: OBJECTIVE_OUT, version: 'sie-weekly@0.2.0' });
  for (const account of [W.kid.account, W.guardian]) {
    const r = await weeklyOf(account, W.kid);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.report.objective, OBJECTIVE_OUT);
  }
});

test('周报：删掉或降为不可见任一判断、撤回或待验证、过期、白名单外、模板对不上，对应句子消失并记数；一句不剩时 report 为 null', { skip: !HAS_DB }, async () => {
  const W = await family();
  const [a, b, c, d, e, f] = [await claimW(W.kid), await claimW(W.kid), await claimW(W.kid), await claimW(W.kid, { template: TPL_HIDDEN }), await claimW(W.kid),
                              await claimW(W.kid)];
  await weeklyRow(W.kid, 'student', [wsent(a, 'lit', 'student'), wsent(b, 'working_on', 'student'), wsent(c, 'working_on', 'student'),
                                     wsent(d, 'working_on', 'student', TPL_HIDDEN), wsent(e, 'working_on', 'student'), wsent(f, 'working_on', 'student')]);
  const ids = async () => ((await weeklyOf(W.kid.account, W.kid)).body.report?.sections ?? [])
    .flatMap((x: any) => x.sentences.map((y: any) => y.claim_id)).sort();
  assert.deepEqual(await ids(), [a, b, c, e, f].sort(), '白名单外的判断即使可见也不展示');
  const su = async (sql: string, p: unknown[]) => {
    const k = await h.su.connect();
    try {
      await k.query('BEGIN');
      await k.query('SET LOCAL session_replication_role = replica');
      await k.query(sql, p);
      await k.query('COMMIT');
    } finally {
      k.release(true);
    }
  };
  await su(`UPDATE insight.claim SET visibility = '{agent,guardian}' WHERE id = $1`, [b]);          // 降为学生不可见
  await su(`UPDATE insight.claim SET status = 'withdrawn' WHERE id = $1`, [c]);                     // 撤回
  await su(`UPDATE insight.claim SET created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE id = $1`, [e]); // 过期
  // 待验证（to_verify）：前端 RLS（0010 claim_front_read）放行，只有周报的库内再核（只收成立或假设）挡得住；修订标记不变（replica 不跑守卫）
  await su(`UPDATE insight.claim SET status = 'to_verify' WHERE id = $1`, [f]);
  logs.length = 0;
  assert.deepEqual(await ids(), [a], '周报只收成立或假设的判断：撤回、待验证的句子不出现');
  assert.ok(logs.some((l) => l['dropped_statements'] === '5'), JSON.stringify(logs.slice(-3)));
  await su(`UPDATE insight.claim SET template_version = 2 WHERE id = $1`, [a]);                    // 模板对不上
  assert.deepEqual((await weeklyOf(W.kid.account, W.kid)).body, { student_id: W.kid.id, report: null });
});

test('周报：学生版不显示家长观察来源的判断（库内再核，即使快照里有）；不出的周报谁都读不到', { skip: !HAS_DB }, async () => {
  const W = await family();
  const own = await claimW(W.kid);
  const fromGuardian = await claimW(W.kid, { source: 'guardian' });
  await weeklyRow(W.kid, 'student', [wsent(own, 'working_on', 'student'), wsent(fromGuardian, 'working_on', 'student')], { replica: true });
  await weeklyRow(W.kid, 'guardian', [wsent(fromGuardian, 'stuck', 'guardian')]);
  const s = await weeklyOf(W.kid.account, W.kid);
  assert.deepEqual(s.body.report.sections.flatMap((x: any) => x.sentences.map((y: any) => y.claim_id)), [own]);
  assert.deepEqual((await weeklyOf(W.guardian, W.kid)).body.report.sections[0].sentences.map((y: any) => [y.claim_id, y.source_type]),
                   [[fromGuardian, 'guardian']], '家长版可以有家长观察来源的判断，随句标来源');
  const V = await family();
  const v1 = await claimW(V.kid);
  await weeklyRow(V.kid, 'student', [], { withheld: true });
  await weeklyRow(V.kid, 'guardian', [wsent(v1, 'stuck', 'guardian')], { withheld: true });
  assert.deepEqual((await weeklyOf(V.kid.account, V.kid)).body, { student_id: V.kid.id, report: null });
  assert.deepEqual((await weeklyOf(V.guardian, V.kid)).body, { student_id: V.kid.id, report: null });
});

test('周报：生成之后被修订过的判断（修订标记对不上）句子丢弃；命中禁用推断词表的句子丢弃（安全审查 F1）', { skip: !HAS_DB }, async () => {
  const W = await family();
  const [a, b, c] = [await claimW(W.kid), await claimW(W.kid), await claimW(W.kid)];
  await weeklyRow(W.kid, 'student', [wsent(a, 'lit', 'student'), wsent(b, 'working_on', 'student'),
                                     { ...wsent(c, 'working_on', 'student'), text: '合成渲染句：这孩子有点懒惰' }]);
  const ids = async () => ((await weeklyOf(W.kid.account, W.kid)).body.report?.sections ?? [])
    .flatMap((x: any) => x.sentences.map((y: any) => y.claim_id)).sort();
  logs.length = 0;
  assert.deepEqual(await ids(), [a, b].sort(), '命中禁用推断词表的句子不显示');
  assert.ok(logs.some((l) => l['dropped_statements'] === '1'));
  // 正常修订（守卫照常写 updated_at 与历史）：判断在生成之后变了，快照里的句子不再显示
  await h.su.query(`UPDATE insight.claim SET confidence = 0.9, change_reason = 'revised' WHERE id = $1`, [b]);
  assert.deepEqual(await ids(), [a]);
});

// ---------------------------------------------------------------- 学情档案页（profile，KGE-04 第二步 PR 4）

const ref = (claimId: string, tpl = TPL) => ({ claim_id: claimId, template_key: tpl, template_version: 1 });
/** 档案页（复制模式直接写行，模拟学习服务编译的结果；只在一次性测试库里造数据）：sections = { 节: [陈述, 待办] } */
async function profileRow(kid: Kid, sections: Record<string, [object[], object[]]>): Promise<void> {
  const c = await h.su.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `INSERT INTO platform.profile_page (student_id, subject, map_version_id, sections, claims_digest, compiler_version, check_status)
       VALUES ($1, 'aya', gen_random_uuid(), $2::jsonb, repeat('a', 64), 'kge-profile@0.1.0', 'passed')
       ON CONFLICT (student_id, subject) DO UPDATE SET sections = EXCLUDED.sections`,
      [kid.id, JSON.stringify(Object.entries(sections).map(([key, [statements, todo]]) => ({ key, connective: '另外', statements, todo })))]);
    await c.query('COMMIT');
  } finally {
    c.release(true);
  }
}
const profileOf = (account: string, kid: Kid, code = 'math') => get(account, `/students/${kid.id}/profile-pages/${code}`);
const shownIds = (body: any) => Object.fromEntries((body.page?.sections ?? []).map((s: any) => [s.key, s.statements.map((x: any) => x.claim_id)]));

test('档案页：学生、家长各看对自己可见的成立或假设陈述；待验证（Agent 待办）从不出现；文字来自 insight.explain；不返回衔接语与待办', { skip: !HAS_DB }, async () => {
  const W = await family();
  const a = await claimW(W.kid);
  const b = await claimW(W.kid, { status: 'hypothesis' });
  const onlyStudent = await claimW(W.kid, { visibility: ['agent', 'student'] });
  const onlyGuardian = await claimW(W.kid, { visibility: ['agent', 'guardian'] });
  const hidden = await claimW(W.kid, { template: TPL_HIDDEN });
  const todo = await claimW(W.kid, { status: 'to_verify' });
  await profileRow(W.kid, { mastered: [[ref(a), ref(onlyStudent), ref(onlyGuardian), ref(hidden, TPL_HIDDEN)], []],
                            working_on: [[ref(b)], [ref(todo)]] });
  const s = await profileOf(W.kid.account, W.kid);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.headers.get('cache-control'), 'no-store');
  assert.deepEqual(shownIds(s.body), { mastered: [a, onlyStudent], working_on: [b] }, '学生：可见范围含 student、白名单内');
  assert.deepEqual(s.body.page.sections[1].statements[0], { claim_id: b, text: `synthetic statement ${b.slice(0, 8)}`, confidence_band: 'moderate',
                                                            label: 'preliminary' }, '假设标“初步判断”；文字来自洞察服务');
  assert.deepEqual(Object.keys(s.body.page).sort(), ['compiled_at', 'sections']);
  assert.ok(!s.text.includes(todo) && !s.text.includes('connective') && !s.text.includes('todo') && !s.text.includes(TPL), '不含待办、衔接语与模板键');
  const g = await profileOf(W.guardian, W.kid);
  assert.deepEqual(shownIds(g.body), { mastered: [a, onlyGuardian], working_on: [b] }, '家长：可见范围含 guardian');
  assert.ok(!g.text.includes(todo));
  assert.ok(insight.calls.every((x) => x.claimId !== todo && x.claimId !== hidden), '待办与白名单外的判断不调 insight.explain');
  // 另一户、未绑定、英语与不认识的学科码：同一个 404；没有页：page 为 null
  for (const x of [await profileOf(O.guardian, W.kid), await profileOf(unlinked, W.kid), await profileOf(W.kid.account, W.kid, 'english'),
                   await profileOf(W.kid.account, W.kid, 'xyz')]) {
    assert.equal(x.status, 404);
    assert.equal(x.text, P.NOT_FOUND);
  }
  assert.deepEqual((await profileOf(O.kid.account, O.kid)).body, { student_id: O.kid.id, subject: 'math', page: null });
  // 兄妹（同一家庭的另一个孩子）读不到；撤销绑定后的家长读不到：与不存在同一个 404（规则 5）
  const sib = { id: randomUUID(), account: randomUUID() };
  const exGuardian = randomUUID();
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'student'), ($2, 'guardian')`, [sib.account, exGuardian]);
  await h.su.query(`INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES ($1, $2, $3, 7, 'nanjing')`,
                   [sib.id, sib.account, W.household]);
  await relink(W.guardian, sib.id);  // 兄妹也绑定同一位家长（学生模式要求有有效绑定家长）
  await relink(exGuardian, W.kid.id);
  assert.equal((await profileOf(exGuardian, W.kid)).status, 200, '绑定有效时第二位家长读得到');
  await h.su.query(`UPDATE platform.guardian_student_link SET status = 'revoked', revoked_at = now() WHERE guardian_account_id = $1 AND student_id = $2`,
                   [exGuardian, W.kid.id]);
  for (const x of [await profileOf(sib.account, W.kid), await profileOf(exGuardian, W.kid)]) {
    assert.equal(x.status, 404);
    assert.equal(x.text, P.NOT_FOUND);
  }
});

test('档案页：所引判断被推翻、撤回、过期、转待验证，或洞察服务给的不是实线陈述，读取时消失；一句不剩时 page 为 null', { skip: !HAS_DB }, async () => {
  const W = await family();
  const [a, b, c, d, e] = [await claimW(W.kid), await claimW(W.kid), await claimW(W.kid), await claimW(W.kid), await claimW(W.kid)];
  await profileRow(W.kid, { mastered: [[ref(a), ref(b), ref(c), ref(d), ref(e)], []] });
  const ids = async () => shownIds((await profileOf(W.kid.account, W.kid)).body)['mastered'] ?? [];
  assert.deepEqual(await ids(), [a, b, c, d, e]);
  await h.su.query(`UPDATE insight.claim SET status = 'to_verify', change_reason = 'dispute' WHERE id = $1`, [a]);
  assert.deepEqual(await ids(), [b, c, d, e], '转待验证：不再作陈述');
  await h.su.query(`UPDATE insight.claim SET status = 'refuted', change_reason = 'verification_refuted' WHERE id = $1`, [a]);
  await h.su.query(`UPDATE insight.claim SET status = 'withdrawn', change_reason = 'fact_corrected' WHERE id = $1`, [b]);
  assert.deepEqual(await ids(), [c, d, e], '推翻、撤回：消失');
  await h.su.query(`UPDATE insight.claim SET expires_at = now() + interval '1 second', change_reason = 'revised' WHERE id = $1`, [c]);
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepEqual(await ids(), [d, e], '过期：消失');
  insight.dashed.add(d);
  logs.length = 0;
  assert.deepEqual(await ids(), [e], '洞察服务给的是虚线（待验证）：不显示');
  assert.ok(logs.some((l) => l['dropped_statements'] === '1'));
  await h.su.query(`UPDATE insight.claim SET status = 'withdrawn', change_reason = 'fact_corrected' WHERE id = $1`, [e]);
  assert.deepEqual((await profileOf(W.kid.account, W.kid)).body.page, null);
});
