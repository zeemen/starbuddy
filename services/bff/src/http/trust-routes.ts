// SIE-03 PR③：信任界面的 BFF 读写接口（specs/sie-03-dispute-reconcile/spec.md 范围 3；页面随冲刺 5-H）。
// 每条路由挂在一个功能开关上（src/trust/features.ts：dispute / reconcile / weekly / data_rights），默认关闭：关闭时不注册，
// 与表外路径同一个 404（4-H“信任界面预留”验收继续成立）。
//   异议（dispute）：提出 → 洞察服务 insight.dispute；查看自己提出的异议与状态（0032 RLS：只读自己提出的，家长须有效绑定）；
//     撤回自己提出、还没有结束的异议 → insight.dispute_withdraw（sie-deletion-generation 3c）。
//   考试（reconcile）：录入考试安排（insight.submit_exam_plan）、按安排录成绩（insight.submit_exam_score）；读预测与对账卡。
//   周报（weekly，冲刺 5-H）：读最近一周已生成的周报（0036 insight.weekly_report，按受众只读），每句在库里再核判断。
//   学情档案页（profile，KGE-04 第二步 PR 4）：经 0037 陈述视图读引用（不含待办），按调用者身份再核判断，文字经 insight.explain。
//   首份报告（report）与单条解释（why）（SIE-02b 第二步 PR 2）：经 insight.report / insight.explain，只转发 result（信封外层不给前端），
//     每个判断在库里再核。
//   数据权利（data_rights，只给家长）：导出（0035 platform.export_student_data，BFF 暂存、一次性兑换下载）；
//     删除申请 → 会话内二次确认 → 冷静期内撤回；查看状态与回执（回执只有表名与行数）。
//   本人数据权利（self_data_rights，只给满 14 周岁的学生本人，specs/b16-student-self-data-rights PR 2）：同一套导出与删除，
//     路径不带 student_id（/student/data/…），身份只取自会话，经 0088 的本人函数；家长会话、不满 14 周岁与表外同一个 404。
// 与其他路由同一套规矩：身份只来自会话；路径里的 student_id 只作查询条件，授权在库里（RLS、SECURITY DEFINER 函数），
// 无权与不存在同一个 404；改变状态的一律 Origin + 会话 CSRF；限流桶在 config/auth.json；响应一律 no-store（server.ts）。
// 禁用推断（规则 11、12）：BFF 不生成任何关于学生的文字。异议类型、结论、偏差方向、调整只传编码；前端能看到的句子只来自判断
// （每句带 claim_id，并在库里核对该判断对当前受众可见、成立或假设、未过期、模板在对外白名单里），其余句子丢弃并记计数。
import { enrolledSubjects, publishedMaps, scopeTree } from '../kge-map.ts';
import { withAccount } from '../metering/db.ts';
import { emit } from '../observability/log.ts';
import { loadShellConfig, type ShellConfig } from '../shell/config.ts';
import type { Audience } from '../shell/insight-client.ts';
import { linkIdFor, resolveStatements, templateRef, type StatementJob } from '../shell/statements.ts';
import { productOf } from './shell-routes.ts';
import { DISPUTE_KINDS, IDEMPOTENCY_KEY, pickPrediction, pickReconciliation, type DisputeKind, type Who } from '../trust/clients.ts';
import { DbExportStore, type ExportStore, type ReleaseOutcome } from '../trust/exports.ts';
import { forbiddenHits, lexicon } from '../trust/lexicon.ts';
import { pickObjective, pickWeeklySentence, WEEKLY_SECTIONS, type WeeklySentence } from '../trust/weekly.ts';
import {
  explainForAudience, pickExplain, pickReport, POLICY_VERSION, reportTexts, sectionMismatches, type EnvelopeNote, type ReadOutcome,
} from '../trust/report.ts';
import { recentHandoff, recentLogin, trustMac } from '../trust/proof.ts';
import { P } from './problems.ts';
import type { Ctx, Handler, Query, Reply, Route, ShellDeps } from './routes.ts';
import { logHash, safeEqual } from './secrets.ts';

const json = (status: number, v: unknown, headers?: Record<string, string>): Reply => ({ status, body: JSON.stringify(v), ...(headers ? { headers } : {}) });
const problem = (body: string): Reply => ({ status: (JSON.parse(body) as { status: number }).status, body });
const pgCode = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
const student = (ctx: Ctx): string => ctx.params['student_id']!;
const audienceOf = (ctx: Ctx): Audience => (ctx.session!.kind === 'student' ? 'student' : 'guardian');
/** 请求体只能恰好是这些键（未知键 422，不静默忽略） */
const exactKeys = (b: Record<string, unknown> | null, keys: string[]): b is Record<string, unknown> =>
  b !== null && Object.keys(b).sort().join(',') === [...keys].sort().join(',');
/** 洞察服务单次调用的时限（与 insight.explain 的单次时限同一处配置） */
let defaultConfig: ShellConfig | null = null;
const shellConfig = (deps: ShellDeps): ShellConfig => deps.shell?.config ?? (defaultConfig ??= loadShellConfig());
const timeoutOf = (deps: ShellDeps): number => shellConfig(deps).explain.timeoutMs;
const nowMs = (deps: ShellDeps): number => (deps.now ? deps.now() : new Date()).getTime();

/** 取值不合要求的库错误码（与建档同一组） */
const INVALID_CODES = new Set(['22023', '23514', '22P02', '22007', '22008', '23502', '22003']);

async function readable(q: Query, id: string): Promise<boolean> {
  const { rows } = await q('SELECT 1 FROM platform.student_profile s WHERE s.id = $1', [id]);
  return rows.length > 0;
}

/** 当前会话、受众下可见的判断（RLS 之外再显式要求：属于该学生、可见范围含受众、未过期、模板已审核），带模板引用 */
async function visibleClaims(q: Query, id: string, audience: Audience, claimIds: string[], statuses: string[])
  : Promise<Map<string, string>> {
  if (claimIds.length === 0) return new Map();
  const { rows } = await q<{ id: string; template_key: string; template_version: number }>(
    `SELECT c.id, c.template_key, c.template_version FROM insight.claim c
       JOIN insight.claim_template t ON t.template_key = c.template_key AND t.version = c.template_version AND t.status = 'approved'
      WHERE c.id = ANY ($1::uuid[]) AND c.student_id = $2 AND $3 = ANY (c.visibility) AND c.expires_at > now()
        AND c.status::text = ANY ($4::text[])`, [[...new Set(claimIds)], id, audience, statuses]);
  return new Map(rows.map((r) => [r.id, templateRef(r.template_key, r.template_version)]));
}

// ---------------------------------------------------------------- 异议（dispute）

/** 与 insight.raise_dispute 同一条件：对提出人可见、非终态、未过期、模板已审核 */
const DISPUTABLE = ['hypothesis', 'established', 'to_verify'];

const disputeCreate: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['kind', 'idempotency_key'])) return problem(P.INVALID);
  const kind = b['kind'];
  const key = b['idempotency_key'];
  if (typeof kind !== 'string' || !(DISPUTE_KINDS as readonly string[]).includes(kind) || typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key)) {
    return problem(P.INVALID);
  }
  const s = ctx.session!;
  // “那次只是失误”只能由学生本人提出（规则 6，0032 dispute_slip_self）：家长会话在任何查询之前拒绝
  if (kind === 'one_off_slip' && s.kind !== 'student') return problem(P.FORBIDDEN);
  const id = student(ctx);
  const claimId = ctx.params['claim_id']!;
  const audience = audienceOf(ctx);
  const pre = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
    const q: Query = (sql, p) => c.query(sql, p);
    if (!(await readable(q, id))) return null;
    if (!(await visibleClaims(q, id, audience, [claimId], DISPUTABLE)).has(claimId)) return null;
    return { linkId: audience === 'guardian' ? await linkIdFor(q, id) : undefined };
  });
  if (!pre || (audience === 'guardian' && !pre.linkId)) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.dispute;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  // 幂等键按账号派生（信任界面专用密钥的 HMAC）：不同账号用同一个键不会撞上洞察服务里别人的缓存；原键不出 BFF
  const idem = `bff.${trustMac(ctx.deps.keys, 'dispute-idem', `${s.accountId}:${key}`).slice(0, 48)}`;
  const who: Who = { studentRef: id, audience, actorRef: s.accountId, ...(pre.linkId ? { linkId: pre.linkId } : {}) };
  const out = await client.dispute({ ...who, claimId, kind: kind as DisputeKind, idempotencyKey: idem }, timeoutOf(ctx.deps));
  ctx.note('outcome', out.kind);
  switch (out.kind) {
    case 'ok':
      // 只有编码与时间：不转发 fact_ref（原始事实的内部引用）与验证题引用（接口桩的占位）
      return json(200, { dispute_id: out.value.dispute_id, kind, next_step: out.value.next_step, verify_by: out.value.verify_by });
    case 'not_found': return problem(P.NOT_FOUND);
    case 'conflict': return problem(P.STATE_CONFLICT);
    case 'too_many': return problem(P.WRITE_CAP);
    case 'invalid': return problem(P.INVALID);
    default: return problem(P.TRUST_UNAVAILABLE);
  }
};

/**
 * 撤回自己提出的异议（sie-deletion-generation 3c）→ 洞察服务 insight.dispute_withdraw。
 * 先在库里（会话 RLS：0032 只放行自己提出的，家长须有效绑定）再显式按提出人找这条异议：找不到一律同一个 404，不到洞察服务；
 * 状态由洞察服务判（已被本人撤回返回现状，以其他方式结束的 409）。只回异议 ID、状态编码与撤回时间。
 */
const disputeWithdraw: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['idempotency_key'])) return problem(P.INVALID);
  const key = b['idempotency_key'];
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key)) return problem(P.INVALID);
  const s = ctx.session!;
  const id = student(ctx);
  const disputeId = ctx.params['dispute_id']!;
  const audience = audienceOf(ctx);
  const pre = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
    const q: Query = (sql, p) => c.query(sql, p);
    if (!(await readable(q, id))) return null;
    const { rows } = await c.query(
      `SELECT 1 FROM insight.dispute d WHERE d.id = $1 AND d.student_id = $2 AND d.raised_by = platform.current_account_id()
          AND d.raised_by_role = $3`, [disputeId, id, audience]);
    if (rows.length === 0) return null;
    return { linkId: audience === 'guardian' ? await linkIdFor(q, id) : undefined };
  });
  if (!pre || (audience === 'guardian' && !pre.linkId)) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.dispute;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  // 幂等键与提出异议同一做法（按账号派生，另一个用途标签，原键不出 BFF）
  const idem = `bff.${trustMac(ctx.deps.keys, 'dispute-withdraw-idem', `${s.accountId}:${key}`).slice(0, 48)}`;
  const who: Who = { studentRef: id, audience, actorRef: s.accountId, ...(pre.linkId ? { linkId: pre.linkId } : {}) };
  const out = await client.withdraw({ ...who, disputeId, idempotencyKey: idem }, timeoutOf(ctx.deps));
  ctx.note('outcome', out.kind);
  switch (out.kind) {
    case 'ok': return json(200, { dispute_id: out.value.dispute_id, status: out.value.status, withdrawn_at: out.value.withdrawn_at });
    case 'not_found': return problem(P.NOT_FOUND);
    case 'conflict': return problem(P.STATE_CONFLICT);
    case 'too_many': return problem(P.WRITE_CAP);
    case 'invalid': return problem(P.INVALID);
    default: return problem(P.TRUST_UNAVAILABLE);
  }
};

const disputeList: Handler = async (ctx) => {
  const id = student(ctx);
  if (!(await readable(ctx.q, id))) return problem(P.NOT_FOUND);
  // 0032：BFF 只有这几列的读权限，RLS 只放行自己提出的（家长须有效绑定）；这里再显式按提出人过滤
  const { rows } = await ctx.q<{ dispute_id: string; claim_id: string; kind: string; status: string; result_code: string | null;
                                 created_at: Date; resolved_at: Date | null }>(
    `SELECT d.id AS dispute_id, d.claim_id, d.kind, d.status, d.result_note_code AS result_code, d.created_at, d.resolved_at
       FROM insight.dispute d
      WHERE d.student_id = $1 AND d.raised_by = platform.current_account_id()
      ORDER BY d.created_at DESC, d.id LIMIT 100`, [id]);
  return json(200, {
    student_id: id,
    disputes: rows.map((r) => ({ dispute_id: r.dispute_id, claim_id: r.claim_id, kind: r.kind, status: r.status, result_code: r.result_code,
                                 created_at: r.created_at.toISOString(), resolved_at: r.resolved_at ? r.resolved_at.toISOString() : null })),
  });
};

// ---------------------------------------------------------------- 考试录入、预测与对账卡（reconcile）

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SUBJECT = /^[a-z]{2,16}$/;
const EXAM_TYPES = ['monthly', 'midterm', 'final', 'mock1', 'mock2', 'other'];
const NODE = /^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}$/;

const writeError = (e: unknown): Reply => {
  const code = pgCode(e);
  if (code === '42501') return problem(P.NOT_FOUND);
  if (INVALID_CODES.has(code)) return problem(P.INVALID);
  if (code === '54000') return problem(P.WRITE_CAP);
  if (code === '23505') return problem(P.CONFLICT);
  throw e;
};

const examPlan: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['subject', 'exam_type', 'exam_date', 'full_score', 'scope_node_ids'])) return problem(P.INVALID);
  const nodes = b['scope_node_ids'];
  if (typeof b['subject'] !== 'string' || !SUBJECT.test(b['subject']) || typeof b['exam_type'] !== 'string' || !EXAM_TYPES.includes(b['exam_type'])
      || typeof b['exam_date'] !== 'string' || !DAY.test(b['exam_date'])
      || typeof b['full_score'] !== 'number' || !Number.isInteger(b['full_score']) || b['full_score'] < 1 || b['full_score'] > 300
      || !Array.isArray(nodes) || nodes.length < 1 || nodes.length > 64 || !nodes.every((n) => typeof n === 'string' && NODE.test(n))
      || new Set(nodes).size !== nodes.length) {
    return problem(P.INVALID);
  }
  try {
    // 库函数核对学生本人 / 有效绑定家长（无权 42501）、日期一年内、满分、范围节点；同一场考试已有安排时返回原安排
    const { rows } = await ctx.q<{ id: string }>(
      'SELECT insight.submit_exam_plan($1, $2::platform.subject, $3, $4::date, $5, $6::text[]) AS id',
      [student(ctx), b['subject'], b['exam_type'], b['exam_date'], b['full_score'], nodes]);
    return json(201, { exam_id: rows[0]!.id });
  } catch (e) {
    return writeError(e);
  }
};

/** 考试范围的可选项（specs/sie-exam-scope 第二节第 1 条）：该学科当前已发布地图的 领域 → 主题 → 知识点（只有 ID 与名称，公共层）。
 *  授权与考试安排相同（学生本人或有效绑定家长，RLS；无权与不存在同一个 404）。subjects 是“在读且有已发布地图”的学科，
 *  请求的学科不在其中时 map_version 为 null、domains 为空（前端提示地图还没发布，不能录）。不读、不返回任何个人数据 */
const SCOPE_SUBJECTS = new Set(['aya', 'wenli', 'zhixing']);
const examScopeOptions: Handler = async (ctx) => {
  const id = student(ctx);
  const subject = ctx.params['subject']!;
  if (!SCOPE_SUBJECTS.has(subject) || !(await readable(ctx.q, id))) return problem(P.NOT_FOUND);
  const enrolled = (await enrolledSubjects(ctx.q, id)).map((e) => e.product);
  const maps = await publishedMaps(ctx.q, enrolled);
  const subjects = enrolled.filter((p) => maps.versions.has(p));
  const version = (subjects as string[]).includes(subject) ? maps.versions.get(subject)! : null;
  return json(200, {
    student_id: id, subject, subjects, map_version: version,
    domains: version === null ? [] : scopeTree(maps.rows.filter((r) => r.subject === subject)),
  });
};

/**
 * 一场考试安排的范围（specs/sie-exam-scope 第二节第 5 条，PR 3b）：库函数 insight.exam_plan_scope（0078）按受众裁剪
 * （学生只见自己录的，家长见全部），看不到的 scope 为 null，不区分原因。名称按该学科当前已发布地图取（公共层）；
 * 不在当前地图知识点层的节点 name 为 null，详情页显示“已调整”
 */
const examScope: Handler = async (ctx) => {
  const id = student(ctx);
  if (!(await readable(ctx.q, id))) return problem(P.NOT_FOUND);
  const examId = ctx.params['exam_id']!;
  const { rows } = await ctx.q<{ v: { subject: string; scope_node_ids: string[] } | null }>(
    'SELECT insight.exam_plan_scope($1, $2) AS v', [id, examId]);
  const v = rows[0]?.v ?? null;
  if (!v) return json(200, { student_id: id, exam_id: examId, scope: null });
  const maps = await publishedMaps(ctx.q, [v.subject]);
  const names = new Map(maps.rows.filter((r) => r.level === 'node').map((r) => [r.id, r.name]));
  return json(200, {
    student_id: id, exam_id: examId,
    scope: {
      subject: v.subject, map_version: maps.versions.get(v.subject) ?? null,
      nodes: v.scope_node_ids.map((n) => ({ id: n, name: names.get(n) ?? null })),
    },
  });
};

const examScore: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['raw_score'])) return problem(P.INVALID);
  const score = b['raw_score'];
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 300) return problem(P.INVALID);
  try {
    const { rows } = await ctx.q<{ id: string }>('SELECT insight.submit_exam_score($1, $2, $3) AS id', [student(ctx), ctx.params['exam_id'], score]);
    return json(201, { score_id: rows[0]!.id });
  } catch (e) {
    return writeError(e);
  }
};

/** 预测与对账卡的前置：能读到这个学生、家长的绑定关系 */
async function examWho(ctx: Ctx): Promise<Who | null> {
  const s = ctx.session!;
  const id = student(ctx);
  const audience = audienceOf(ctx);
  const linkId = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
    const q: Query = (sql, p) => c.query(sql, p);
    if (!(await readable(q, id))) return null;
    return audience === 'guardian' ? (await linkIdFor(q, id)) ?? null : '';
  });
  if (linkId === null) return null;
  return { studentRef: id, audience, actorRef: s.accountId, ...(linkId ? { linkId } : {}) };
}

/** 判断先于展示：库里核对这些判断对当前受众可见、成立或假设、未过期、模板已审核，且模板在对外白名单里 */
async function shownClaims(ctx: Ctx, claimIds: string[]): Promise<Map<string, string>> {
  const cfg = shellConfig(ctx.deps);
  const vis = await withAccount(ctx.deps.pool, ctx.session!.accountId, (c) =>
    visibleClaims((sql, p) => c.query(sql, p), student(ctx), audienceOf(ctx), claimIds, ['hypothesis', 'established']));
  return new Map([...vis].filter(([, ref]) => cfg.externalTemplates.has(ref)));
}

const prediction: Handler = async (ctx) => {
  const who = await examWho(ctx);
  if (!who) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.exams;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  const examId = ctx.params['exam_id']!;
  const p = pickPrediction(await client.prediction({ ...who, examRecordId: examId }, timeoutOf(ctx.deps)).catch(() => null));
  // 预测对应一条考试类判断：该判断对当前受众不可见（例如只给 agent）时不显示区间
  const shown = p ? await shownClaims(ctx, [p.claim_id]) : new Map<string, string>();
  if (p && !shown.has(p.claim_id)) ctx.note('prediction', 'claim_not_shown');
  const view = p && shown.has(p.claim_id) ? p : null;
  return json(200, {
    student_id: student(ctx), exam_id: examId,
    // 冻结（考试当天零点，上海）之后区间只读；BFF 没有任何改预测的入口
    prediction: view ? { ...view, frozen: Date.parse(view.frozen_at) <= nowMs(ctx.deps) } : null,
  });
};

const reconciliation: Handler = async (ctx) => {
  const who = await examWho(ctx);
  if (!who) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.exams;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  const examId = ctx.params['exam_id']!;
  const req = { ...who, examRecordId: examId };
  const [rawCard, rawPrediction] = await Promise.all([client.reconciliation(req, timeoutOf(ctx.deps)).catch(() => null),
                                                      client.prediction(req, timeoutOf(ctx.deps)).catch(() => null)]);
  const picked = pickReconciliation(rawCard);
  const pred = pickPrediction(rawPrediction);
  const none = json(200, { student_id: student(ctx), exam_id: examId, reconciliation: null });
  if (!picked) return none;
  const { card } = picked;
  let dropped = picked.dropped;
  // 每句都要对上一条可见、成立或假设、白名单内的判断，模板也要对上；实线才显示。
  // 卡片本身依据的预测（prediction_id → 预测所引的考试类判断）也要对当前受众可见，否则整张卡不显示（安全审查 M3）
  const shown = await shownClaims(ctx, [...card.statements.map((s) => s.claim_id), ...(pred ? [pred.claim_id] : [])]);
  if (!pred || pred.prediction_id !== card.prediction_id || !shown.has(pred.claim_id)) {
    ctx.note('reconciliation', 'prediction_claim_not_shown');
    return none;
  }
  const statements = card.statements.filter((s) => shown.get(s.claim_id) === templateRef(s.template_key, s.template_version) && s.display === 'solid');
  dropped += card.statements.length - statements.length;
  if (dropped > 0) ctx.note('dropped_statements', String(dropped));
  return json(200, {
    student_id: student(ctx), exam_id: examId,
    reconciliation: {
      prediction_id: card.prediction_id, actual_score: card.actual_score, within_interval: card.within_interval,
      deviation_nodes: card.deviation_nodes, deviation_directions: card.deviation_directions, adjustments: card.adjustments,
      statements: statements.map((s) => ({ claim_id: s.claim_id, text: s.text, confidence_band: s.confidence_band })),
    },
  });
};

// ---------------------------------------------------------------- 周报（weekly，冲刺 5-H 跨科周报 v0）

/**
 * 周报句子引用的判断：属于该学生、对当前受众可见、成立或假设、未过期、知识节点、模板已审核、学生版不收来源为家长观察的，
 * 而且判断的 updated_at 等于句子的修订标记（生成之后被修订过的判断，它的句子丢弃，安全审查 F1）。返回当前状态与来源，
 * “初步判断”标注按当前状态推导；置信度分档沿用快照里的（修订标记对得上 = 置信度没变；分档阈值在洞察服务的策略里，BFF 不另存一份）
 */
interface WeeklyClaim { ref: string; status: string; source_type: string }
async function weeklyClaims(q: Query, id: string, audience: Audience, sentences: WeeklySentence[]): Promise<Map<string, WeeklyClaim>> {
  if (sentences.length === 0) return new Map();
  const { rows } = await q<{ id: string; template_key: string; template_version: number; status: string; source_type: string }>(
    `SELECT c.id, c.template_key, c.template_version, c.status::text AS status, c.source_type::text AS source_type
       FROM unnest($1::uuid[], $2::timestamptz[]) AS x(id, rev)
       JOIN insight.claim c ON c.id = x.id AND c.updated_at = x.rev
       JOIN insight.claim_template t ON t.template_key = c.template_key AND t.version = c.template_version AND t.status = 'approved'
      WHERE c.student_id = $3 AND $4 = ANY (c.visibility) AND c.expires_at > now()
        AND c.status IN ('hypothesis', 'established') AND c.target_type = 'node'
        AND ($4 <> 'student' OR c.source_type <> 'guardian')`,
    [sentences.map((s) => s.claim_id), sentences.map((s) => s.claim_revision), id, audience]);
  return new Map(rows.map((r) => [r.id, { ref: templateRef(r.template_key, r.template_version), status: r.status, source_type: r.source_type }]));
}

const weeklyReport: Handler = async (ctx) => {
  const id = student(ctx);
  if (!(await readable(ctx.q, id))) return problem(P.NOT_FOUND);
  const audience = audienceOf(ctx);
  // 0036 RLS：学生本人只读学生版、有效绑定家长只读家长版，只读已生成的；这里再显式按受众与状态过滤
  const { rows } = await ctx.q<{ week_start: string; week_end: string; sentences: unknown; objective: unknown; generated_at: Date }>(
    `SELECT to_char(w.week_start, 'YYYY-MM-DD') AS week_start, to_char(w.week_end, 'YYYY-MM-DD') AS week_end, w.sentences, w.objective,
            w.generated_at
       FROM insight.weekly_report w
      WHERE w.student_id = $1 AND w.audience = $2 AND w.status = 'generated'
      ORDER BY w.week_start DESC LIMIT 1`, [id, audience]);
  const none = json(200, { student_id: id, report: null });
  const w = rows[0];
  if (!w) return none;
  const raws = Array.isArray(w.sentences) ? w.sentences.slice(0, 40) : [];
  const picked = raws.map((r) => pickWeeklySentence(r, audience)).filter((x): x is WeeklySentence => x !== null);
  // 判断先于展示（规则 11）：每句在库里再核判断（含修订标记），再过对外模板白名单，模板键与版本也要对得上；文字再过禁用推断词表
  const cfg = shellConfig(ctx.deps);
  let clean: (text: string) => boolean;
  try {
    const lex = lexicon();
    clean = (text) => forbiddenHits(text, lex).length === 0;
  } catch {
    ctx.note('weekly', 'lexicon_unavailable');  // 词表读不到：一句都不显示（fail closed）
    return none;
  }
  const shown = await weeklyClaims(ctx.q, id, audience, picked);
  const kept = picked.filter((s) => {
    const c = shown.get(s.claim_id);
    const ref = templateRef(s.template_key, s.template_version);
    return c !== undefined && c.ref === ref && cfg.externalTemplates.has(ref) && clean(s.text);
  });
  const dropped = raws.length - kept.length;
  if (dropped > 0) ctx.note('dropped_statements', String(dropped));
  if (kept.length === 0) return none;
  const sections = WEEKLY_SECTIONS[audience]
    .map((key) => ({ key, sentences: kept.filter((s) => s.section === key).slice(0, 10).map((s) => {
      const c = shown.get(s.claim_id)!;
      return { claim_id: s.claim_id, text: s.text, source_type: c.source_type, ...(c.status === 'hypothesis' ? { label: 'preliminary' } : {}),
               ...(s.confidence_band ? { confidence_band: s.confidence_band } : {}) };
    }) }))
    .filter((sec) => sec.sentences.length > 0);
  return json(200, {
    student_id: id,
    report: { week_start: w.week_start, week_end: w.week_end, generated_at: w.generated_at.toISOString(), sections, objective: pickObjective(w.objective) },
  });
};

// ---------------------------------------------------------------- 学情档案页（profile，KGE-04 第二步 PR 4）

/** 0037 固定六节（与学习服务编译器、platform.valid_profile_sections 同一套编码） */
export const PROFILE_SECTIONS = ['current_stage', 'mastered', 'working_on', 'root_cause', 'recent_progress', 'next_step'] as const;
interface ProfileStatementRow { section: string; claim_id: string; template_key: string; template_version: number; claim_status: string }

/**
 * 学生、家长视图（第一步待人确认 #18 默认）：
 *   1. 只经 platform.profile_page_statement_v 读陈述引用（BFF 读不到 sections：Agent 版待办与对本人不可见的引用都在里面）；
 *      视图已按 can_read_student 与 claim_front_read 同一条件过滤，只给成立或假设、不含待办；
 *   2. 再按调用者身份在 insight.claim 上重核一次（属于该学生、对当前受众可见、成立或假设、未过期、模板已审核），再过对外模板白名单，
 *      模板键与版本也要对得上（视图属主绕过 RLS，这里兜底；模板退役的陈述因此不显示）；
 *   3. 文字只取洞察服务 insight.explain 的 RenderedStatement（与壳的今日计划同一条路径：并发、整页时限、每会话限频），核对属于这条判断、实线。
 * 不返回衔接语（视图里没有这一列，第二步 lessons 待人确认）、不返回待办、不返回检查状态；一句都不剩时 page 为 null。
 */
const profilePage: Handler = async (ctx) => {
  const { deps } = ctx;
  const s = ctx.session!;
  const id = student(ctx);
  const audience = audienceOf(ctx);
  const cfg = shellConfig(deps);
  const pre = await withAccount(deps.pool, s.accountId, async (c) => {
    const q: Query = (sql, p) => c.query(sql, p);
    if (!(await readable(q, id))) return null;
    const product = await productOf(q, ctx.params['subject']!);
    if (!product) return null;
    const { rows: pages } = await q<{ compiled_at: Date }>(
      'SELECT p.compiled_at FROM platform.profile_page p WHERE p.student_id = $1 AND p.subject = $2::platform.subject', [id, product]);
    const { rows } = await q<ProfileStatementRow>(
      `SELECT v.section, v.claim_id, v.template_key, v.template_version, v.claim_status FROM platform.profile_page_statement_v v
        WHERE v.student_id = $1 AND v.subject = $2::platform.subject AND v.claim_status IN ('hypothesis', 'established')
        ORDER BY v.section_ord, v.item_ord LIMIT 180`, [id, product]);
    const shown = await visibleClaims(q, id, audience, rows.map((r) => r.claim_id), ['hypothesis', 'established']);
    return { page: pages[0] ?? null, rows, shown, linkId: audience === 'guardian' ? await linkIdFor(q, id) : undefined };
  });
  if (!pre || (audience === 'guardian' && !pre.linkId)) return problem(P.NOT_FOUND);
  const subject = ctx.params['subject']!;
  const none = json(200, { student_id: id, subject, page: null });
  if (!pre.page) return none;
  const kept = pre.rows.filter((r) => {
    const ref = templateRef(r.template_key, r.template_version);
    return (PROFILE_SECTIONS as readonly string[]).includes(r.section) && pre.shown.get(r.claim_id) === ref && cfg.externalTemplates.has(ref);
  });
  const jobs: StatementJob[] = kept.map((r, i) => ({ key: i, claims: [{ id: r.claim_id, target_id: '', template_key: r.template_key,
    template_version: r.template_version, status: r.claim_status as 'hypothesis' | 'established', basis_id: null }] }));
  const texts = await resolveStatements(deps, cfg, deps.shell?.insight, s.token,
    { student: id, audience, actor: s.accountId, ...(pre.linkId ? { linkId: pre.linkId } : {}) }, jobs);
  const dropped = pre.rows.length - texts.size;
  if (dropped > 0) ctx.note('dropped_statements', String(dropped));
  const sections = PROFILE_SECTIONS.map((key) => ({ key, statements: kept.flatMap((r, i) => {
    const st = texts.get(i);
    if (r.section !== key || !st) return [];
    return [{ claim_id: st.claim_id, text: st.text, confidence_band: st.confidence_band,
              ...(r.claim_status === 'hypothesis' ? { label: 'preliminary' } : {}) }];
  }) })).filter((x) => x.statements.length > 0);
  if (sections.length === 0) return none;
  return json(200, { student_id: id, subject, page: { compiled_at: pre.page.compiled_at.toISOString(), sections } });
};

// ---------------------------------------------------------------- 首份报告与单条解释（report / why，SIE-02b 第二步 PR 2）

/** 能取解释的判断状态（与异议同一组：待验证也能看“为什么”，前端画虚线、不作为陈述） */
const EXPLAINABLE = ['hypothesis', 'established', 'to_verify'];

interface ClaimState { ref: string; status: string }

/**
 * 判断在当前会话、受众下的状态：属于该学生、对当前受众可见、未过期、模板已审核、状态在 statuses 里（nodeOnly：目标是知识节点）。
 * RLS（0010 claim_front_read）之外再显式写一遍条件，与 visibleClaims 同一口径，另带状态（报告与解释要核对状态与“初步判断”标注）
 */
async function claimStates(q: Query, id: string, audience: Audience, claimIds: string[], statuses: string[], nodeOnly: boolean)
  : Promise<Map<string, ClaimState>> {
  if (claimIds.length === 0) return new Map();
  const { rows } = await q<{ id: string; template_key: string; template_version: number; status: string }>(
    `SELECT c.id, c.template_key, c.template_version, c.status::text AS status FROM insight.claim c
       JOIN insight.claim_template t ON t.template_key = c.template_key AND t.version = c.template_version AND t.status = 'approved'
      WHERE c.id = ANY ($1::uuid[]) AND c.student_id = $2 AND $3 = ANY (c.visibility) AND c.expires_at > now()
        AND c.status::text = ANY ($4::text[]) AND ($5::boolean IS FALSE OR c.target_type = 'node')`,
    [[...new Set(claimIds)], id, audience, statuses, nodeOnly]);
  return new Map(rows.map((r) => [r.id, { ref: templateRef(r.template_key, r.template_version), status: r.status }]));
}

/** 信封外层只记这两项进访问日志（不给前端）：依据版本只收版本串的字符集，是否要人工复核 */
function noteEnvelope(ctx: Ctx, env: EnvelopeNote): void {
  if (/^[A-Za-z0-9:@._;-]{1,160}$/.test(env.source_version)) ctx.note('source_version', env.source_version);
  if (env.human_review_required) ctx.note('human_review_required', 'true');
}

/** 文字过禁用推断词表（SIE-00）；词表读不到当作命中（fail closed） */
function inferenceFree(ctx: Ctx, texts: string[]): boolean {
  try {
    const lex = lexicon();
    return texts.every((t) => forbiddenHits(t, lex).length === 0);
  } catch {
    ctx.note('lexicon', 'unavailable');
    return false;
  }
}

/**
 * 首份报告（开关 report）：先按档案授权（学生本人或有效绑定家长，RLS 读档案 + 家长的绑定关系；规则 5），再调 insight.report。
 * 只转发 result：按契约逐字段核对（受众必须等于会话受众），文字再过禁用推断词表，每个判断在库里再核（属于该学生、对当前受众可见、
 * 假设或成立、未过期、知识节点、模板已审核且在对外白名单里、模板键与版本和状态都对得上），节键与句子模板类别对应。任何一处不合整份不出
 * （不挑句子、不截断），与洞察服务 404（无权、没有报告、检查不过）一样回 report: null；洞察服务不可用 503。信封要求人工复核时同样不出。
 * 访问日志另记 policy_version（只在字符集合格时）。
 */
const firstReport: Handler = async (ctx) => {
  // 事务一（examWho → withAccount）：按会话账号读档案（RLS）与家长的有效绑定，撤销绑定的家长在这里就 404。
  // 本事务与下面的库内再核（事务二）不是同一个快照：两者之间绑定被撤销时，依赖 0010 claim_front_read（platform.is_linked_guardian）
  // 对撤销绑定生效，事务二读不到任何判断 → 整份不出（失败即关闭）；洞察服务那一侧另由 0044 insight.verify_actor 再核。
  const who = await examWho(ctx);
  if (!who) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.read;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  const out = await client.report(who, timeoutOf(ctx.deps)).catch((): ReadOutcome => ({ kind: 'unavailable' }));
  ctx.note('outcome', out.kind);
  const none = json(200, { student_id: who.studentRef, report: null });
  if (out.kind === 'not_found') return none;
  if (out.kind !== 'ok') return problem(P.TRUST_UNAVAILABLE);
  noteEnvelope(ctx, out.envelope);
  if (out.envelope.human_review_required) return none;
  const report = pickReport(out.result, who.audience);
  if (!report) {
    ctx.note('report', 'invalid_shape');
    return none;
  }
  if (POLICY_VERSION.test(report.policy_version)) ctx.note('policy_version', report.policy_version);
  if (!inferenceFree(ctx, reportTexts(report))) {
    ctx.note('report', 'forbidden_inference');
    return none;
  }
  const cfg = shellConfig(ctx.deps);
  // 事务二（库内再核）：依赖 0010 claim_front_read 对撤销绑定生效——事务一之后绑定被撤销，这里读不到任何判断，
  // bad 等于句数，整份不出（失败即关闭，不会出半份）。
  const states = await withAccount(ctx.deps.pool, ctx.session!.accountId, (c) =>
    claimStates((sql, p) => c.query(sql, p), who.studentRef, who.audience, report.claim_ids, ['hypothesis', 'established'], true));
  const bad = report.sections.flatMap((sec) => sec.sentences).filter((x) => {
    const c = states.get(x.claim_id);
    const ref = templateRef(x.template_key, x.template_version);
    return !c || c.ref !== ref || c.status !== x.status || !cfg.externalTemplates.has(ref);
  }).length;
  if (bad > 0) {
    ctx.note('report', 'claim_not_shown');
    ctx.note('dropped_statements', String(bad));
    return none;
  }
  if (sectionMismatches(report) > 0) {
    ctx.note('report', 'section_template_mismatch');
    return none;
  }
  return json(200, { student_id: who.studentRef, report });
};

/**
 * 单条解释（开关 why）：先按档案授权，并在库里核对这条判断属于该学生、对当前受众可见、假设 / 成立 / 待验证、未过期、模板已审核且在
 * 对外白名单里（判断不属于、不可见、不存在同一个 404，越权请求到不了洞察服务），再调 insight.explain。只转发 result 的子集：
 * 陈述（模板键、版本、状态须与库里一致；待验证只能虚线）、证据链（时间、来源、等级、节点）、置信度分档、到期时间，另带会话受众；
 * 返回前按受众裁剪：学生受众没有置信度分档（顶层与陈述内都去掉），待验证没有陈述文字。
 * 洞察服务 404 → 404；不可用、形状不合、要人工复核、陈述命中禁用推断词表 → 503。
 */
const claimExplain: Handler = async (ctx) => {
  const s = ctx.session!;
  const id = student(ctx);
  const audience = audienceOf(ctx);
  const claimId = ctx.params['claim_id']!;
  const cfg = shellConfig(ctx.deps);
  const pre = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
    const q: Query = (sql, p) => c.query(sql, p);
    if (!(await readable(q, id))) return null;
    const st = (await claimStates(q, id, audience, [claimId], EXPLAINABLE, false)).get(claimId);
    if (!st || !cfg.externalTemplates.has(st.ref)) return null;
    return { st, linkId: audience === 'guardian' ? await linkIdFor(q, id) : undefined };
  });
  if (!pre || (audience === 'guardian' && !pre.linkId)) return problem(P.NOT_FOUND);
  const client = ctx.deps.trust?.read;
  if (!client) return problem(P.TRUST_UNAVAILABLE);
  const out = await client.explain({ studentRef: id, audience, actorRef: s.accountId, ...(pre.linkId ? { linkId: pre.linkId } : {}), claimId },
                                   timeoutOf(ctx.deps)).catch((): ReadOutcome => ({ kind: 'unavailable' }));
  ctx.note('outcome', out.kind);
  if (out.kind === 'not_found') return problem(P.NOT_FOUND);
  if (out.kind !== 'ok') return problem(P.TRUST_UNAVAILABLE);
  noteEnvelope(ctx, out.envelope);
  if (out.envelope.human_review_required) return problem(P.TRUST_UNAVAILABLE);
  const view = pickExplain(out.result, claimId);
  if (!view || templateRef(view.statement.template_key, view.statement.template_version) !== pre.st.ref || view.statement.status !== pre.st.status) {
    ctx.note('explain', 'invalid_shape');
    return problem(P.TRUST_UNAVAILABLE);
  }
  if (!inferenceFree(ctx, [view.statement.text])) {
    ctx.note('explain', 'forbidden_inference');
    return problem(P.TRUST_UNAVAILABLE);
  }
  // 返回前按受众与状态裁剪：学生不带置信度分档（顶层与陈述内），待验证（虚线）不带陈述文字
  return json(200, { student_id: id, ...explainForAudience(view, audience) });
};

// ---------------------------------------------------------------- 导出与删除（data_rights，只给家长）

const exportStores = new WeakMap<ShellDeps, ExportStore>();
const exportStore = (deps: ShellDeps): ExportStore => {
  if (deps.trust?.exports) return deps.trust.exports;
  let s = exportStores.get(deps);
  if (!s) {
    s = new DbExportStore(deps.pool);  // 库里的暂存（0081）：多实例、重启后都能兑换
    exportStores.set(deps, s);
  }
  return s;
};

const DOWNLOAD_REF = /^dl_[0-9a-f]{64}$/;

/** 删除请求已确认（冷静期中）或已执行、学生已删除：不再导出、不再兑换（安全审查 M1） */
async function erasureBlocked(q: Query, id: string): Promise<boolean> {
  const { rows } = await q<{ blocked: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = $1 AND s.erased_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM platform.erasure_request r
                     WHERE r.student_id = $1 AND (r.status = 'executed' OR (r.status = 'pending' AND r.confirmed_at IS NOT NULL))) AS blocked`, [id]);
  return rows[0]?.blocked === true;
}

const exportCreate: Handler = async (ctx) => {
  const id = student(ctx);
  const s = ctx.session!;
  ctx.note('guardian_op', 'export');
  ctx.note('account', logHash(ctx.deps.keys, s.accountId));
  let out: { jobId: string; ref: string; expiresAt: string; body: string } | 'blocked';
  try {
    out = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
      const q: Query = (sql, p) => c.query(sql, p);
      if (await erasureBlocked(q, id)) return 'blocked' as const;
      // 库函数只认有效绑定家长（规则 5）：建导出任务（审计）、按清单列白名单取数、返回一次性下载凭据
      const { rows } = await c.query<{ r: Record<string, unknown> }>('SELECT platform.export_student_data($1) AS r', [id]);
      const r = rows[0]!.r;
      const { download_ref: _ref, ...pkg } = r;  // 凭据不进下载内容
      return { jobId: String(r['export_job_id']), ref: String(r['download_ref']), expiresAt: String(r['expires_at']), body: JSON.stringify(pkg) };
    });
  } catch (e) {
    if (pgCode(e) === '42501') return problem(P.NOT_FOUND);
    if (pgCode(e) === '54000') return problem(P.WRITE_CAP);
    throw e;
  }
  if (out === 'blocked') return problem(P.STATE_CONFLICT);
  ctx.note('export_job', out.jobId);
  // 事务提交之后才暂存（契约审查 M1；暂存函数只认已提交的导出任务）：放不进（条数、单包、总量上限）回 503，库里的导出任务照样留作审计
  if (!(await exportStore(ctx.deps).put(out.ref, { jobId: out.jobId, studentId: id, accountId: s.accountId, body: out.body }))) {
    ctx.note('export_store', 'full');
    return problem(P.TRUST_UNAVAILABLE);
  }
  return json(201, { export_job_id: out.jobId, status: 'ready', expires_at: new Date(out.expiresAt).toISOString(), download_ref: out.ref });
};

/** 兑换一次性下载凭据（家长与学生本人共用；调用方已核过授权）：凭据、任务、学生、当前账号都对上才返回包 */
async function redeem(ctx: Ctx, ref: string, match: { jobId: string; studentId: string; accountId: string }): Promise<Reply> {
  const { jobId, accountId: account } = match;
  // 兑换留痕：库里的 export_job 对 BFF 不可读、也没有兑换记录列（迁移，必停，lessons）；访问日志记账号摘要与任务 ID
  // 只占用、不作废（specs/export-download-voucher，PR 28 增量审查 N8）：响应写完才作废，没写完（写出失败、连接中途断开、事务提交失败）
  // 解除占用，凭据在原有效期内可再用（最多 MAX_CLAIMS 次）
  const claim = await exportStore(ctx.deps).claim(ref, match);
  if (claim === null) {
    ctx.note('export_store', 'miss');  // 凭据不对、已用过、过期、不是本人发起、正被占用、次数用完：同一个 404，日志也不细分
    return problem(P.NOT_FOUND);
  }
  ctx.note('export_store', 'claimed');
  ctx.note('attempts', String(claim.attempt));
  if (!ctx.onDelivered) {
    await claim.commit();  // 没有响应结果回调（直接调 handler）：退回兑换即作废，失败即关闭
  } else {
    const keys = ctx.deps.keys;
    const log = ctx.deps.log ?? ((line: Record<string, unknown>) => emit('info', line));
    ctx.onDelivered((delivered) => {
      void (async () => {
        let outcome: 'delivered' | ReleaseOutcome | 'error' = 'delivered';
        try {
          if (delivered) await claim.commit();
          else outcome = await claim.release();
        } catch {
          // 结算失败（库不可达）：占用 2 分钟后自动视为已释放，凭据在原有效期内仍可再兑换（次数照算）；只记一行
          outcome = 'error';
        }
        // 写出结束另记一行（访问日志在写出之前已落）：只有元数据
        log({ event: 'export_download_settled', export_job: jobId, account: logHash(keys, account), outcome, attempts: String(claim.attempt) });
      })();
    });
  }
  return { status: 200, body: claim.body, headers: { 'content-disposition': `attachment; filename="starbuddy-export-${jobId}.json"` } };
}

const exportDownload: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['download_ref']) || typeof b['download_ref'] !== 'string' || !DOWNLOAD_REF.test(b['download_ref'])) return problem(P.INVALID);
  const id = student(ctx);
  const account = ctx.session!.accountId;
  const jobId = ctx.params['export_job_id']!;
  ctx.note('guardian_op', 'export_download');
  ctx.note('account', logHash(ctx.deps.keys, account));
  ctx.note('export_job', jobId);
  // 兑换时再核一次（安全审查 M1、L2）：仍是这个孩子的有效绑定家长；学生未删除、没有已确认或已执行的删除请求；与凭据不对同一个 404。
  // 暂存的清理在库里：解除绑定（只清这位家长发起的）与删除确认（清这个学生全部）由触发器做，占用函数也再核一次（0081）
  const { rows } = await ctx.q<{ linked: boolean }>('SELECT platform.is_linked_guardian($1) AS linked', [id]);
  if (rows[0]?.linked !== true) return problem(P.NOT_FOUND);
  if (await erasureBlocked(ctx.q, id)) return problem(P.NOT_FOUND);
  return redeem(ctx, b['download_ref'], { jobId, studentId: id, accountId: account });
};

/** 删除的会话内二次确认凭据：绑定本次会话与这条删除请求（带密钥 HMAC）；换了会话、换了请求都对不上 */
const confirmTokenFor = (ctx: Ctx, requestId: string): string => trustMac(ctx.deps.keys, 'erasure-confirm', `${ctx.session!.token}:${requestId}`);
const CONFIRM_TOKEN = /^[0-9a-f]{64}$/;

const erasureError = (e: unknown): Reply => {
  const code = pgCode(e);
  if (code === '42501') return problem(P.NOT_FOUND);
  if (code === '23514') return problem(P.STATE_CONFLICT);  // 已删除过、已结束、确认超时、已执行不能撤回
  if (code === '54000') return problem(P.WRITE_CAP);
  throw e;
};

async function requestOf(q: Query, id: string, requestId: string): Promise<boolean> {
  const { rows } = await q('SELECT 1 FROM platform.erasure_request r WHERE r.id = $1 AND r.student_id = $2', [requestId, id]);
  return rows.length > 0;
}

const erasureRequest: Handler = async (ctx) => {
  ctx.note('guardian_op', 'erasure_request');
  try {
    const { rows } = await ctx.q<{ id: string }>('SELECT platform.request_erasure($1) AS id', [student(ctx)]);
    const requestId = rows[0]!.id;
    // 二次确认：默认要求在本会话内提交这张凭据（短信验证码复核现有接口不支持，lessons PR③ 待人确认）
    return json(201, { request_id: requestId, confirm_token: confirmTokenFor(ctx, requestId) });
  } catch (e) {
    return erasureError(e);
  }
};

const erasureConfirm: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['confirm_token']) || typeof b['confirm_token'] !== 'string' || !CONFIRM_TOKEN.test(b['confirm_token'])) return problem(P.INVALID);
  const requestId = ctx.params['request_id']!;
  ctx.note('guardian_op', 'erasure_confirm');
  if (!(await requestOf(ctx.q, student(ctx), requestId))) return problem(P.NOT_FOUND);
  // 本会话须在 10 分钟内经验证码登录过（安全审查 H1）：按会话签发时间查库（0079，多实例一致）；短信复核需新库函数，必停
  if (!(await recentLogin(ctx.q, ctx.session!.token))) return problem(P.REAUTH_REQUIRED);
  if (!safeEqual(b['confirm_token'], confirmTokenFor(ctx, requestId))) return problem(P.CONFIRM_REQUIRED);
  try {
    // 库函数：只有发起人本人、仍有效绑定、发起后 24 小时内；确认后冷静期 7 天
    const { rows } = await ctx.q<{ until: Date }>('SELECT platform.confirm_erasure($1) AS until', [requestId]);
    // 删除已确认：该学生未兑换的导出包由库里的触发器清掉（0081）
    return json(200, { request_id: requestId, cooling_off_until: rows[0]!.until.toISOString() });
  } catch (e) {
    return erasureError(e);
  }
};

const erasureCancel: Handler = async (ctx) => {
  const requestId = ctx.params['request_id']!;
  ctx.note('guardian_op', 'erasure_cancel');
  if (!(await requestOf(ctx.q, student(ctx), requestId))) return problem(P.NOT_FOUND);
  try {
    await ctx.q('SELECT platform.cancel_erasure($1)', [requestId]);
    return json(200, { request_id: requestId, status: 'cancelled' });
  } catch (e) {
    return erasureError(e);
  }
};

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const erasureList: Handler = async (ctx) => {
  const id = student(ctx);
  if (!(await readable(ctx.q, id))) return problem(P.NOT_FOUND);
  // 0035：BFF 只有这几列（没有发起人、撤回人的账号）；RLS 只放行有效绑定家长。回执只有“表名 → 行数”与范围编码，不含被删内容。
  // 0088：孩子本人发起的请求家长也看得到（spec 第六节 #4），initiator 只区分发起人类型（guardian / student），不给账号
  const rows = await erasureRows(ctx.q, 'r.student_id = $1', [id]);
  return json(200, { student_id: id, requests: rows.map((r) => ({ ...erasureView(r), initiator: r.requested_by_kind })) });
};

interface ErasureRow {
  id: string; requested_at: Date; confirmed_at: Date | null; cooling_off_until: Date | null; status: string; cancelled_at: Date | null;
  cancel_reason: string | null; executed_at: Date | null; receipt: Record<string, number> | null; scopes: string[] | null; requested_by_kind: string;
}
const erasureRows = async (q: Query, where: string, params: unknown[]): Promise<ErasureRow[]> => (await q<ErasureRow>(
  `SELECT r.id, r.requested_at, r.confirmed_at, r.cooling_off_until, r.status, r.cancelled_at, r.cancel_reason, r.executed_at, r.receipt, r.scopes,
          r.requested_by_kind FROM platform.erasure_request r WHERE ${where} ORDER BY r.requested_at DESC, r.id LIMIT 20`, params)).rows;
const erasureView = (r: ErasureRow) => ({
  request_id: r.id, status: r.status, requested_at: iso(r.requested_at), confirmed_at: iso(r.confirmed_at),
  cooling_off_until: iso(r.cooling_off_until), cancelled_at: iso(r.cancelled_at), cancel_reason: r.cancel_reason,
  executed_at: iso(r.executed_at), receipt: r.status === 'executed' ? { tables: r.receipt, scopes: r.scopes } : null,
});

// ---------------------------------------------------------------- 本人的导出与删除（self_data_rights，只给满 14 周岁的学生本人）
// specs/b16-student-self-data-rights PR 2。路径不带 student_id：身份只取自会话，库函数（0088）也不收学生 ID。
// 家长会话在请求体、CSRF、限流之前得到与“不存在”逐字节相同的 404（server.ts studentOnly404）；不满 14 周岁、出生年月为空、
// 档案已删除同样 404（先问 platform.student_self_rights_eligible，库函数再核一次，42501 也是 404）。
// 例外：撤回与查看状态不看年龄（lessons PR 1 第 3 条：资格可能在发起后失去，本人仍能撤回、查看自己的申请）。
// 访问日志记 audit_event（self_export …）与账号摘要，不记凭据。

/** 当前学生会话的档案与本人资格；不是学生账号（或账号已停用）为 null */
async function ownStudent(q: Query): Promise<{ id: string; eligible: boolean } | null> {
  const { rows } = await q<{ id: string; eligible: boolean | null }>(
    `SELECT p.id, platform.student_self_rights_eligible(p.id) AS eligible FROM platform.student_profile p
      WHERE p.account_id = platform.current_account_id()`);
  const r = rows[0];
  return r ? { id: r.id, eligible: r.eligible === true } : null;
}

/** 本人发起的这条删除请求：学生会话下 RLS 只有 0088 的 erasure_request_self_read 放行（本人发起、仍是本人账号）；
 *  BFF 读不到发起人列（0035 列权限），这里再显式要求发起人类型是学生 */
async function ownRequest(q: Query, requestId: string): Promise<boolean> {
  const { rows } = await q(`SELECT 1 FROM platform.erasure_request r WHERE r.id = $1 AND r.requested_by_kind = 'student'`, [requestId]);
  return rows.length > 0;
}

const selfNote = (ctx: Ctx, op: string): void => {
  ctx.note('audit_event', op);
  ctx.note('account', logHash(ctx.deps.keys, ctx.session!.accountId));
};

const selfExportCreate: Handler = async (ctx) => {
  const s = ctx.session!;
  selfNote(ctx, 'self_export');
  let out: { studentId: string; jobId: string; ref: string; expiresAt: string; body: string } | 'not_found' | 'blocked';
  try {
    out = await withAccount(ctx.deps.pool, s.accountId, async (c) => {
      const q: Query = (sql, p) => c.query(sql, p);
      const me = await ownStudent(q);
      if (!me?.eligible) return 'not_found' as const;
      // 学生只看得到本人发起的删除请求（RLS）：家长发起、已确认的那条在这里看不到，由兑换时的占用函数再拦（lessons PR 2）
      if (await erasureBlocked(q, me.id)) return 'blocked' as const;
      // 库函数：本人、满 14 周岁；学生受众（含本人全部自述，不含三个家长主题，判断只导出对学生可见的）；与家长导出共用每个学生 24 小时 10 次
      const { rows } = await c.query<{ r: Record<string, unknown> }>('SELECT platform.export_own_data() AS r');
      const r = rows[0]!.r;
      const { download_ref: _ref, ...pkg } = r;  // 凭据不进下载内容
      return { studentId: me.id, jobId: String(r['export_job_id']), ref: String(r['download_ref']), expiresAt: String(r['expires_at']),
               body: JSON.stringify(pkg) };
    });
  } catch (e) {
    if (pgCode(e) === '42501') return problem(P.NOT_FOUND);
    if (pgCode(e) === '54000') return problem(P.WRITE_CAP);
    throw e;
  }
  if (out === 'not_found') return problem(P.NOT_FOUND);
  if (out === 'blocked') return problem(P.STATE_CONFLICT);
  ctx.note('export_job', out.jobId);
  if (!(await exportStore(ctx.deps).put(out.ref, { jobId: out.jobId, studentId: out.studentId, accountId: s.accountId, body: out.body }))) {
    ctx.note('export_store', 'full');
    return problem(P.TRUST_UNAVAILABLE);
  }
  return json(201, { export_job_id: out.jobId, status: 'ready', expires_at: new Date(out.expiresAt).toISOString(), download_ref: out.ref });
};

const selfExportDownload: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['download_ref']) || typeof b['download_ref'] !== 'string' || !DOWNLOAD_REF.test(b['download_ref'])) return problem(P.INVALID);
  const jobId = ctx.params['export_job_id']!;
  selfNote(ctx, 'self_export_download');
  ctx.note('export_job', jobId);
  // 兑换时再核一次：仍满 14 周岁的本人；没有本人看得到的已确认或已执行的删除请求（家长那条由占用函数再核，0088）
  const me = await ownStudent(ctx.q);
  if (!me?.eligible) return problem(P.NOT_FOUND);
  if (await erasureBlocked(ctx.q, me.id)) return problem(P.NOT_FOUND);
  return redeem(ctx, b['download_ref'], { jobId, studentId: me.id, accountId: ctx.session!.accountId });
};

const selfErasureList: Handler = async (ctx) => {
  const me = await ownStudent(ctx.q);
  if (!me) return problem(P.NOT_FOUND);
  // 本人发起的（RLS 0088 erasure_request_self_read；家长发起的学生看不到）
  const rows = await erasureRows(ctx.q, `r.student_id = $1 AND r.requested_by_kind = 'student'`, [me.id]);
  // 不满 14 周岁：没有自己发起过的请求时与表外同一个 404；有（发起后失去资格）照样列出，好让本人撤回
  if (!me.eligible && rows.length === 0) return problem(P.NOT_FOUND);
  return json(200, { requests: rows.map(erasureView) });
};

const selfErasureRequest: Handler = async (ctx) => {
  selfNote(ctx, 'self_erasure_request');
  try {
    // 库函数：满 14 周岁的本人；本人已有未结束的返回它；家长已有未结束的请求 23514 → 409（lessons PR 1 第 2 条）
    const { rows } = await ctx.q<{ id: string }>('SELECT platform.request_own_erasure() AS id');
    const requestId = rows[0]!.id;
    return json(201, { request_id: requestId, confirm_token: confirmTokenFor(ctx, requestId) });
  } catch (e) {
    return erasureError(e);
  }
};

const selfErasureConfirm: Handler = async (ctx) => {
  const b = ctx.body;
  if (!exactKeys(b, ['confirm_token']) || typeof b['confirm_token'] !== 'string' || !CONFIRM_TOKEN.test(b['confirm_token'])) return problem(P.INVALID);
  const requestId = ctx.params['request_id']!;
  selfNote(ctx, 'self_erasure_confirm');
  if (!(await ownRequest(ctx.q, requestId))) return problem(P.NOT_FOUND);
  // 学生没有验证码登录：本会话须是 10 分钟内打开的学生模式（spec 第六节 #2；0088 auth_session_recent_handoff），否则请家长重新打开
  if (!(await recentHandoff(ctx.q, ctx.session!.token))) return problem(P.REAUTH_REQUIRED);
  if (!safeEqual(b['confirm_token'], confirmTokenFor(ctx, requestId))) return problem(P.CONFIRM_REQUIRED);
  try {
    // 库函数：只有本人、仍满 14 周岁、发起后 24 小时内；确认后冷静期 7 天，该学生未兑换的导出包由触发器清掉
    const { rows } = await ctx.q<{ until: Date }>('SELECT platform.confirm_own_erasure($1) AS until', [requestId]);
    return json(200, { request_id: requestId, cooling_off_until: rows[0]!.until.toISOString() });
  } catch (e) {
    return erasureError(e);
  }
};

const selfErasureCancel: Handler = async (ctx) => {
  const requestId = ctx.params['request_id']!;
  selfNote(ctx, 'self_erasure_cancel');
  if (!(await ownRequest(ctx.q, requestId))) return problem(P.NOT_FOUND);
  try {
    // 库函数：只有本人（不看年龄），执行前都能撤回；已撤回再撤回幂等；已执行 409
    await ctx.q('SELECT platform.cancel_own_erasure($1)', [requestId]);
    return json(200, { request_id: requestId, status: 'cancelled' });
  } catch (e) {
    return erasureError(e);
  }
};

// ---------------------------------------------------------------- 路由

const S = '/students/{student_id}';
const ME = '/student/data';
type Feature = NonNullable<Route['feature']>;
const read = (feature: Feature, path: string, auth: Route['auth'], handler: Handler, rateLimits: Route['rateLimits'] = [], ownTx = false): Route =>
  ({ feature, method: 'GET', path, auth, csrf: 'none', body: false, handler, rateLimits, ...(ownTx ? { ownTx } : {}) });
const write = (feature: Feature, path: string, auth: Route['auth'], body: boolean, handler: Handler, rateLimits: Route['rateLimits'], ownTx = false): Route =>
  ({ feature, method: 'POST', path, auth, csrf: 'session', body, handler, rateLimits, ...(ownTx ? { ownTx } : {}) });

export const TRUST_ROUTES: readonly Route[] = [
  write('dispute', `${S}/claims/{claim_id}/disputes`, 'session', true, disputeCreate, [{ bucket: 'dispute.account.hour', dim: 'account' }], true),
  read('dispute', `${S}/disputes`, 'session', disputeList, [{ bucket: 'trust_read.session.minute', dim: 'session' }]),
  write('dispute', `${S}/disputes/{dispute_id}/withdraw`, 'session', true, disputeWithdraw, [{ bucket: 'dispute.account.hour', dim: 'account' }], true),
  write('reconcile', `${S}/exams`, 'session', true, examPlan, [{ bucket: 'exam_write.account.hour', dim: 'account' }]),
  read('reconcile', `${S}/exams/scope-options/{subject}`, 'session', examScopeOptions, [{ bucket: 'exam_view.session.minute', dim: 'session' }]),
  read('reconcile', `${S}/exams/{exam_id}/scope`, 'session', examScope, [{ bucket: 'exam_view.session.minute', dim: 'session' }]),
  write('reconcile', `${S}/exams/{exam_id}/score`, 'session', true, examScore, [{ bucket: 'exam_write.account.hour', dim: 'account' }]),
  read('reconcile', `${S}/exams/{exam_id}/prediction`, 'session', prediction, [{ bucket: 'exam_view.session.minute', dim: 'session' }], true),
  read('reconcile', `${S}/exams/{exam_id}/reconciliation`, 'session', reconciliation, [{ bucket: 'exam_view.session.minute', dim: 'session' }], true),
  read('weekly', `${S}/weekly-report`, 'session', weeklyReport, [{ bucket: 'trust_read.session.minute', dim: 'session' }]),
  read('profile', `${S}/profile-pages/{subject}`, 'session', profilePage, [{ bucket: 'trust_read.session.minute', dim: 'session' }], true),
  read('report', `${S}/first-report`, 'session', firstReport, [{ bucket: 'trust_read.session.minute', dim: 'session' }], true),
  read('why', `${S}/claims/{claim_id}/explain`, 'session', claimExplain, [{ bucket: 'trust_read.session.minute', dim: 'session' }], true),
  write('data_rights', `${S}/exports`, 'guardian', false, exportCreate, [{ bucket: 'export.account.hour', dim: 'account' }], true),
  write('data_rights', `${S}/exports/{export_job_id}/download`, 'guardian', true, exportDownload, [{ bucket: 'export_download.account.hour', dim: 'account' }]),
  read('data_rights', `${S}/erasure`, 'guardian', erasureList, [{ bucket: 'trust_read.session.minute', dim: 'session' }]),
  write('data_rights', `${S}/erasure`, 'guardian', false, erasureRequest, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
  write('data_rights', `${S}/erasure/{request_id}/confirm`, 'guardian', true, erasureConfirm, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
  write('data_rights', `${S}/erasure/{request_id}/cancel`, 'guardian', false, erasureCancel, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
  // 本人（B16 PR 2）：限流桶与家长的同名（按账号计数，学生与家长各算各的）
  ...[
    write('self_data_rights', `${ME}/export`, 'session', false, selfExportCreate, [{ bucket: 'export.account.hour', dim: 'account' }], true),
    write('self_data_rights', `${ME}/export/{export_job_id}/download`, 'session', true, selfExportDownload,
          [{ bucket: 'export_download.account.hour', dim: 'account' }]),
    read('self_data_rights', `${ME}/erasure`, 'session', selfErasureList, [{ bucket: 'trust_read.session.minute', dim: 'session' }]),
    write('self_data_rights', `${ME}/erasure`, 'session', false, selfErasureRequest, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
    write('self_data_rights', `${ME}/erasure/{request_id}/confirm`, 'session', true, selfErasureConfirm, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
    write('self_data_rights', `${ME}/erasure/{request_id}/cancel`, 'session', false, selfErasureCancel, [{ bucket: 'erasure.account.hour', dim: 'account' }]),
  ].map((r): Route => ({ ...r, studentOnly404: true })),
];
