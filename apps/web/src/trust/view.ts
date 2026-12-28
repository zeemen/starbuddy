// 信任界面（冲刺 5-H）的纯函数：BFF 响应的前端再核对、表单解析、冷静期倒计时。不引用 next/*，单测直接调用。
// 判断先于展示（规则 11）：前端对 BFF 给的内容再断言一次——
//   - 关于学生的句子只保留带合法 claim_id、非空文字的；“为什么”的陈述必须属于所问的判断，待验证的判断只能是虚线（不作为陈述）；
//   - 对账卡的偏差方向、平台调整只认契约的编码，出现别的编码整张卡不显示（与 BFF 同一口径）；
//   - 对账卡只有在同页的预测（带 claim_id）对得上时才显示（预测所引的判断就是卡片结构部分的依据）。
// 证据链只挑固定几个字段（时间、来源类型、证据等级、节点编号），不带任何文字字段：逐句对话、作答原文进不来。

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const NODE_ID = /^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && Number.isFinite(Date.parse(v));

export type Audience = 'student' | 'guardian';
export type Band = 'few_evidence' | 'moderate' | 'strong';
export const BANDS: readonly string[] = ['few_evidence', 'moderate', 'strong'];

// ---------------------------------------------------------------- “为什么”

/** text 只在实线（假设、成立）上，待验证为 null；confidence_band 只在家长受众，学生为 null（BFF 已按受众与状态裁剪） */
export interface WhyStatement {
  claim_id: string; status: 'hypothesis' | 'established' | 'to_verify'; display: 'solid' | 'dashed'; text: string | null; confidence_band: Band | null;
}
export interface WhyEvidence { occurred_at: string; source_type: 'objective' | 'self' | 'guardian' | 'inferred'; evidence_level: 'A' | 'B' | null; node_id: string | null }
export interface WhyView { claim_id: string; statement: WhyStatement; evidence: WhyEvidence[]; source_version: string | null }

export const SOURCES: readonly string[] = ['objective', 'self', 'guardian', 'inferred'];

/**
 * “为什么”的响应（BFF GET …/claims/{claim_id}/explain，openapi/trust.v0.yaml getClaimExplain；按契约 InsightExplainResponse 取子集）：
 * 受众必须等于本页受众；陈述必须属于所问的判断、状态可展示、待验证只能虚线、成立与假设只能实线；
 * 按受众与状态再断言 BFF 的裁剪——学生受众顶层与陈述内都不能有置信度分档，家长两处都必须有；待验证不能带文字，实线必须带。
 * 任何一处不合整份不显示；证据链逐条只挑四个字段，不合格的条目丢弃。
 */
export function pickWhy(raw: unknown, claimId: string, audience: Audience): WhyView | null {
  if (!obj(raw) || !obj(raw['statement']) || raw['audience'] !== audience) return null;
  const s = raw['statement'];
  const status = s['status'];
  const display = s['display'];
  const text = s['text'];
  const band = s['confidence_band'];
  if (s['claim_id'] !== claimId || !UUID.test(claimId)) return null;
  if (status !== 'hypothesis' && status !== 'established' && status !== 'to_verify') return null;
  if ((status === 'to_verify') !== (display === 'dashed') || (display !== 'solid' && display !== 'dashed')) return null;
  if (status === 'to_verify' ? 'text' in s : typeof text !== 'string' || text.trim() === '' || text.length > 300) return null;
  if (audience === 'student'
    ? 'confidence_band' in s || 'confidence_band' in raw
    : typeof band !== 'string' || !BANDS.includes(band) || typeof raw['confidence_band'] !== 'string' || !BANDS.includes(raw['confidence_band'])) {
    return null;
  }
  const chain = Array.isArray(raw['evidence_chain']) ? raw['evidence_chain'].slice(0, 200) : [];
  const evidence: WhyEvidence[] = [];
  for (const e of chain) {
    if (!obj(e) || !isIso(e['occurred_at']) || typeof e['source_type'] !== 'string' || !SOURCES.includes(e['source_type'])) continue;
    const level = e['evidence_level'] === 'A' || e['evidence_level'] === 'B' ? e['evidence_level'] : null;
    const node = typeof e['node_id'] === 'string' && NODE_ID.test(e['node_id']) ? e['node_id'] : null;
    evidence.push({ occurred_at: e['occurred_at'], source_type: e['source_type'] as WhyEvidence['source_type'], evidence_level: level, node_id: node });
  }
  const version = typeof raw['source_version'] === 'string' && /^[A-Za-z0-9:@._-]{1,64}$/.test(raw['source_version']) ? raw['source_version'] : null;
  return {
    claim_id: claimId,
    statement: { claim_id: claimId, status, display, text: status === 'to_verify' ? null : text as string,
                 confidence_band: audience === 'guardian' ? band as Band : null },
    evidence, source_version: version,
  };
}

// ---------------------------------------------------------------- 异议

export const DISPUTE_KINDS = ['i_know', 'one_off_slip', 'data_error'] as const;
export type DisputeKind = (typeof DISPUTE_KINDS)[number];

/** 各受众能用的异议类型：“那次只是失误”只给学生本人（规则 6；BFF 对家长会话也 403） */
export const disputeKindsFor = (audience: Audience): DisputeKind[] =>
  audience === 'student' ? [...DISPUTE_KINDS] : DISPUTE_KINDS.filter((k) => k !== 'one_off_slip');

export const NEXT_STEPS = ['verification_scheduled', 'observe_followups', 'open_fact_for_correction'] as const;

/** 异议的幂等键（每次渲染表单生成一个；同一次提交的重试用同一个键） */
export const newIdempotencyKey = (uuid: string): string => `web.${uuid}`;
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{15,127}$/;

export interface DisputeRow { dispute_id: string; claim_id: string; kind: DisputeKind; status: string; created_at: string; resolved_at: string | null }
export const DISPUTE_STATUSES: readonly string[] = ['open', 'verifying', 'resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn'];

/** 异议列表：只挑编码列；结论码（result_code）不显示（没有文案，也不能把编码直接给人看） */
export function pickDisputes(raw: unknown): DisputeRow[] | null {
  if (!obj(raw) || !Array.isArray(raw['disputes'])) return null;
  const out: DisputeRow[] = [];
  for (const d of raw['disputes']) {
    if (!obj(d) || typeof d['dispute_id'] !== 'string' || !UUID.test(d['dispute_id']) || typeof d['claim_id'] !== 'string' || !UUID.test(d['claim_id'])) continue;
    if (!(DISPUTE_KINDS as readonly unknown[]).includes(d['kind']) || typeof d['status'] !== 'string' || !DISPUTE_STATUSES.includes(d['status'])) continue;
    if (!isIso(d['created_at']) || (d['resolved_at'] !== null && !isIso(d['resolved_at']))) continue;
    out.push({ dispute_id: d['dispute_id'], claim_id: d['claim_id'], kind: d['kind'] as DisputeKind, status: d['status'],
               created_at: d['created_at'], resolved_at: d['resolved_at'] as string | null });
  }
  return out;
}

// ---------------------------------------------------------------- 考试、预测与对账卡

export const EXAM_SUBJECTS = ['aya', 'wenli', 'zhixing'] as const;  // 英语（echo）不显示
export const EXAM_TYPES = ['monthly', 'midterm', 'final', 'mock1', 'mock2', 'other'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface ExamPlanInput { subject: string; exam_type: string; exam_date: string; full_score: number; scope_node_ids: string[] }

/** 考试范围的可选项（BFF GET /students/{id}/exams/scope-options/{subject}；specs/sie-exam-scope 第二节第 1 条）：只有 ID 与名称 */
export interface ScopeOptions {
  subject: string;
  /** 在读且有已发布地图的学科（产品命名空间） */
  subjects: string[];
  map_version: string | null;
  domains: { id: string; name: string; topics: { id: string; name: string; nodes: { id: string; name: string }[] }[] }[];
}
export const SCOPE_MAX = 64;

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const named = (v: unknown): v is Record<string, unknown> & { id: string; name: string } =>
  !!v && typeof v === 'object' && NODE_ID.test((v as { id?: unknown }).id as string) && str((v as { name?: unknown }).name);

/** 挑字段并核对形状：ID 合格式、名称非空；形状不对的条目丢掉，没有知识点的主题、没有主题的领域不出现 */
export function pickScopeOptions(v: unknown): ScopeOptions | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!str(o['subject']) || !Array.isArray(o['subjects']) || !Array.isArray(o['domains'])) return null;
  const version = o['map_version'];
  if (version !== null && !str(version)) return null;
  const subjects = o['subjects'].filter((x): x is string => typeof x === 'string' && (EXAM_SUBJECTS as readonly string[]).includes(x));
  const domains = version === null ? [] : o['domains'].filter(named).map((d) => ({
    id: d.id, name: d.name,
    topics: (Array.isArray(d['topics']) ? d['topics'] : []).filter(named).map((t) => ({
      id: t.id, name: t.name,
      nodes: (Array.isArray(t['nodes']) ? t['nodes'] : []).filter(named).map((n) => ({ id: n.id, name: n.name })),
    })).filter((t) => t.nodes.length > 0),
  })).filter((d) => d.topics.length > 0);
  return { subject: o['subject'], subjects, map_version: version, domains };
}

/** 表单里勾的范围：单个知识点（scope_node）与“整个主题”（scope_topic） */
export interface ScopePicks { nodes: string[]; topics: string[] }
export type ScopeResult = { ok: true; nodes: string[] } | { ok: false; code: 'SCOPE_EMPTY' | 'SCOPE_TOO_MANY' | 'INVALID' };

/** 按可选项展开“整个主题”、去重；勾了可选项里没有的 ID 视为不合要求（页面过期或被改过），超过 64 个、一个都没有分别给提示码 */
export function expandScope(opts: ScopeOptions, picks: ScopePicks): ScopeResult {
  const topicNodes = new Map<string, string[]>();
  const nodeIds = new Set<string>();
  for (const d of opts.domains) for (const t of d.topics) {
    topicNodes.set(t.id, t.nodes.map((n) => n.id));
    for (const n of t.nodes) nodeIds.add(n.id);
  }
  const out: string[] = [];
  const add = (id: string) => { if (!out.includes(id)) out.push(id); };
  for (const t of picks.topics) {
    const ns = topicNodes.get(t);
    if (!ns) return { ok: false, code: 'INVALID' };
    ns.forEach(add);
  }
  for (const n of picks.nodes) {
    if (!nodeIds.has(n)) return { ok: false, code: 'INVALID' };
    add(n);
  }
  if (out.length === 0) return { ok: false, code: 'SCOPE_EMPTY' };
  if (out.length > SCOPE_MAX) return { ok: false, code: 'SCOPE_TOO_MANY' };
  return { ok: true, nodes: out };
}

/** 考试安排表单：格式在这里先挡一次（日期是否在一年内、节点是否在已发布地图里等由库函数判断）。范围另由 expandScope 处理 */
export function parseExamPlan(f: { get(k: string): unknown; getAll(k: string): unknown[] })
  : { plan: Omit<ExamPlanInput, 'scope_node_ids'>; picks: ScopePicks } | null {
  const s = (k: string): string => (typeof f.get(k) === 'string' ? (f.get(k) as string).trim() : '');
  const many = (k: string): string[] => f.getAll(k).filter((x): x is string => typeof x === 'string');
  const subject = s('subject');
  const type = s('exam_type');
  const date = s('exam_date');
  const full = Number(s('full_score'));
  const picks = { nodes: many('scope_node'), topics: many('scope_topic') };
  if (!(EXAM_SUBJECTS as readonly string[]).includes(subject) || !(EXAM_TYPES as readonly string[]).includes(type) || !DAY.test(date)) return null;
  if (!Number.isInteger(full) || full < 1 || full > 300) return null;
  if (![...picks.nodes, ...picks.topics].every((n) => NODE_ID.test(n)) || picks.nodes.length + picks.topics.length > 512) return null;
  return { plan: { subject, exam_type: type, exam_date: date, full_score: full }, picks };
}

export function parseScore(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,3}(\.\d{1,2})?$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return n >= 0 && n <= 300 ? n : null;
}

/** 满分默认值（spec：七八年级 100 分制、九年级 120 分制；学生会话拿不到年级时按 100） */
export const defaultFullScore = (grade: number | null): number => (grade === 9 ? 120 : 100);

/** 详情页的考试范围：只留名称（不留编号，页面不显示编号）；name 为 null 表示这个知识点已调整（不在当前地图知识点层） */
export interface ExamScopeView { nodes: { name: string | null }[] }

/** 看不到（scope 为 null）或形状不对时为 null，页面不显示范围这一栏；1–64 个，名称是非空字符串或 null */
export function pickExamScope(raw: unknown): ExamScopeView | null {
  if (!obj(raw) || !obj(raw['scope'])) return null;
  const nodes = raw['scope']['nodes'];
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > SCOPE_MAX) return null;
  const out: { name: string | null }[] = [];
  for (const n of nodes) {
    if (!obj(n) || !(n['name'] === null || str(n['name']))) return null;
    out.push({ name: n['name'] as string | null });
  }
  return { nodes: out };
}

/** 范围的学科与知识点编号：只在服务端用来对上错题再练的条目（specs/exam-scope-practice），不交给页面显示 */
export function pickExamScopeNodes(raw: unknown): { subject: string; nodeIds: string[] } | null {
  if (!pickExamScope(raw)) return null;
  const { subject, nodes } = (raw as { scope: { subject: unknown; nodes: { id: unknown }[] } }).scope;
  if (typeof subject !== 'string' || !nodes.every((n) => typeof n.id === 'string')) return null;
  return { subject, nodeIds: nodes.map((n) => n.id as string) };
}

export interface PredictionView { prediction_id: string; claim_id: string; low: number; high: number; interval_level: number; frozen_at: string; frozen: boolean }

export function pickPrediction(raw: unknown): PredictionView | null {
  if (!obj(raw) || !obj(raw['prediction'])) return null;
  const p = raw['prediction'];
  const low = p['low'];
  const high = p['high'];
  if (typeof p['prediction_id'] !== 'string' || !UUID.test(p['prediction_id']) || typeof p['claim_id'] !== 'string' || !UUID.test(p['claim_id'])) return null;
  if (typeof low !== 'number' || typeof high !== 'number' || !(low >= 0 && low <= high && high <= 150)) return null;
  if (p['interval_level'] !== 0.8 || !isIso(p['frozen_at']) || typeof p['frozen'] !== 'boolean') return null;
  return { prediction_id: p['prediction_id'], claim_id: p['claim_id'], low, high, interval_level: 0.8, frozen_at: p['frozen_at'], frozen: p['frozen'] };
}

export const DEVIATION_DIRECTIONS = ['item_type_transfer', 'time_shortage', 'calculation_slip', 'diagnosis_optimistic'] as const;
export const ADJUSTMENTS = ['claims_to_verify', 'retest_scheduled', 'interval_widened', 'model_parameter_adjusted', 'none'] as const;

export interface CardStatement { claim_id: string; text: string; confidence_band: Band }
export interface ReconcileView {
  prediction_id: string; actual_score: number; within_interval: boolean; deviation_nodes: string[];
  deviation_directions: (typeof DEVIATION_DIRECTIONS)[number][]; adjustments: (typeof ADJUSTMENTS)[number][]; statements: CardStatement[];
}

/**
 * 对账卡的前端再断言：方向、调整出现契约外的编码 → 整张卡不显示；没有合法 claim_id 或文字的句子丢弃（dropped 计数）；
 * 卡片所依据的预测必须是同页那条带 claim_id 的预测，否则整张卡不显示。
 */
export function pickReconciliation(raw: unknown, prediction: PredictionView | null): { card: ReconcileView; dropped: number } | null {
  if (!prediction || !obj(raw) || !obj(raw['reconciliation'])) return null;
  const c = raw['reconciliation'];
  if (c['prediction_id'] !== prediction.prediction_id) return null;
  const dirs = c['deviation_directions'];
  const adj = c['adjustments'];
  if (!Array.isArray(dirs) || !dirs.every((d) => (DEVIATION_DIRECTIONS as readonly unknown[]).includes(d)) || new Set(dirs).size !== dirs.length) return null;
  if (!Array.isArray(adj) || !adj.every((a) => (ADJUSTMENTS as readonly unknown[]).includes(a)) || new Set(adj).size !== adj.length) return null;
  if (typeof c['actual_score'] !== 'number' || !(c['actual_score'] >= 0 && c['actual_score'] <= 150) || typeof c['within_interval'] !== 'boolean') return null;
  const nodes = Array.isArray(c['deviation_nodes']) ? c['deviation_nodes'].filter((n): n is string => typeof n === 'string' && NODE_ID.test(n)).slice(0, 100) : [];
  const raws = Array.isArray(c['statements']) ? c['statements'].slice(0, 20) : [];
  const statements: CardStatement[] = [];
  for (const s of raws) {
    if (obj(s) && typeof s['claim_id'] === 'string' && UUID.test(s['claim_id']) && typeof s['text'] === 'string' && s['text'].trim() !== ''
        && s['text'].length <= 300 && typeof s['confidence_band'] === 'string' && BANDS.includes(s['confidence_band'])) {
      statements.push({ claim_id: s['claim_id'], text: s['text'], confidence_band: s['confidence_band'] as Band });
    }
  }
  return {
    card: { prediction_id: prediction.prediction_id, actual_score: c['actual_score'], within_interval: c['within_interval'], deviation_nodes: nodes,
            deviation_directions: dirs as ReconcileView['deviation_directions'], adjustments: adj as ReconcileView['adjustments'], statements },
    dropped: raws.length - statements.length,
  };
}

// ---------------------------------------------------------------- 周报

export const WEEKLY_SECTIONS: Record<Audience, readonly string[]> = {
  student: ['lit', 'working_on', 'next'], guardian: ['progress', 'stuck', 'suggestion', 'prediction'],
};
export const OBJECTIVE_SUBJECTS = ['aya', 'zhixing', 'wenli'] as const;
export interface WeeklySentence { claim_id: string; text: string; preliminary: boolean; confidence_band: Band | null;
                                  source_type: 'inferred' | 'objective' | 'self' | 'guardian' | null }
/** 使用记录：使用时长与各科练习是客观记录（objective）；计划完成 / 跳过是学生自己标记的（self_marked，来源 self，迁移 0057） */
export interface WeeklyObjective { usage_minutes: number;
                                   subjects: { subject: (typeof OBJECTIVE_SUBJECTS)[number]; practice_minutes: number; attempts: number }[];
                                   self_marked: { plan_done: number; plan_skipped: number } }
export interface WeeklyView { week_start: string; week_end: string; sections: { key: string; sentences: WeeklySentence[] }[];
                              objective: WeeklyObjective | null; dropped: number }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const nat = (v: unknown, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= hi;

function pickObjectiveColumn(raw: unknown): WeeklyObjective | null {
  // 计划计数只认 self_marked 栏且来源必须是 self（BFF 已把旧快照的顶层计数转进来）；顶层再出现计划计数就整栏不显示
  const sm = obj(raw) ? raw['self_marked'] : undefined;
  if (!obj(raw) || raw['source_type'] !== 'objective' || !nat(raw['usage_minutes'], 10080) || !Array.isArray(raw['subjects'])
      || 'plan_done' in raw || 'plan_skipped' in raw
      || !obj(sm) || sm['source_type'] !== 'self' || !nat(sm['plan_done'], 9999) || !nat(sm['plan_skipped'], 9999)) {
    return null;
  }
  const subjects: WeeklyObjective['subjects'] = [];
  for (const x of raw['subjects'].slice(0, 3)) {
    if (!obj(x) || !(OBJECTIVE_SUBJECTS as readonly unknown[]).includes(x['subject']) || !nat(x['practice_minutes'], 10080) || !nat(x['attempts'], 99999)) {
      return null;
    }
    subjects.push({ subject: x['subject'] as WeeklyObjective['subjects'][number]['subject'], practice_minutes: x['practice_minutes'], attempts: x['attempts'] });
  }
  return { usage_minutes: raw['usage_minutes'], subjects, self_marked: { plan_done: sm['plan_done'], plan_skipped: sm['plan_skipped'] } };
}

/**
 * 周报的前端再断言（规则 11）：段落只认该受众的固定编码；句子只保留带合法 claim_id、非空文字的（dropped 计数）；
 * 置信度分档只在家长版出现；一句不剩时整份不显示（null）。客观栏形状不对就不显示。
 */
export function pickWeekly(raw: unknown, audience: Audience): WeeklyView | null {
  if (!obj(raw) || !obj(raw['report'])) return null;
  const r = raw['report'];
  if (typeof r['week_start'] !== 'string' || !DATE.test(r['week_start']) || typeof r['week_end'] !== 'string' || !DATE.test(r['week_end'])
      || !Array.isArray(r['sections'])) {
    return null;
  }
  let dropped = 0;
  const sections: WeeklyView['sections'] = [];
  for (const sec of r['sections'].slice(0, 4)) {
    if (!obj(sec) || typeof sec['key'] !== 'string' || !WEEKLY_SECTIONS[audience].includes(sec['key']) || !Array.isArray(sec['sentences'])
        || sections.some((x) => x.key === sec['key'])) {
      dropped += obj(sec) && Array.isArray(sec['sentences']) ? sec['sentences'].length : 1;
      continue;
    }
    const sentences: WeeklySentence[] = [];
    for (const s of sec['sentences'].slice(0, 10)) {
      const band = obj(s) ? s['confidence_band'] : undefined;
      if (obj(s) && typeof s['claim_id'] === 'string' && UUID.test(s['claim_id']) && typeof s['text'] === 'string' && s['text'].trim() !== ''
          && s['text'].length <= 300 && (audience === 'guardian' ? typeof band === 'string' && BANDS.includes(band) : band === undefined)) {
        sentences.push({ claim_id: s['claim_id'], text: s['text'], preliminary: s['label'] === 'preliminary',
                         confidence_band: audience === 'guardian' ? band as Band : null,
                         source_type: SOURCES.includes(s['source_type'] as string) ? s['source_type'] as WeeklySentence['source_type'] : null });
      } else {
        dropped += 1;
      }
    }
    if (sentences.length > 0) sections.push({ key: sec['key'], sentences });
  }
  if (sections.length === 0) return null;
  sections.sort((a, b) => WEEKLY_SECTIONS[audience].indexOf(a.key) - WEEKLY_SECTIONS[audience].indexOf(b.key));
  return { week_start: r['week_start'], week_end: r['week_end'], sections, objective: pickObjectiveColumn(r['objective']), dropped };
}

// ---------------------------------------------------------------- 家长数据权利

export interface ErasureRow {
  request_id: string; state: 'awaiting_confirm' | 'cooling_off' | 'cancelled' | 'executed'; requested_at: string;
  cooling_off_until: string | null; cancel_reason: string | null; receipt: { tables: [string, number][]; scopes: string[] } | null;
  /** 谁发起的（0088 requested_by_kind）：家长端的列表才带；学生本人的列表只有本人发起的，为 null */
  initiator: 'guardian' | 'student' | null;
}
export const SCOPES: readonly string[] = ['claim_ledger', 'facts', 'evidence', 'inference', 'reports', 'uploads'];
/** 撤回原因只认契约枚举（trust.v0.yaml cancel_reason），别的一律当作没有 */
export const CANCEL_REASONS = ['guardian', 'link_revoked', 'confirm_expired', 'self', 'account_inactive'] as const;
const TABLE = /^[a-z_][a-z0-9_]{0,62}(\.[a-z_][a-z0-9_]{0,62})?$/;

/** 删除申请列表：pending 按是否已确认分“待确认 / 冷静期中”；回执只有“表名 → 行数”与范围编码（执行后才有） */
export function pickErasures(raw: unknown): ErasureRow[] | null {
  if (!obj(raw) || !Array.isArray(raw['requests'])) return null;
  const out: ErasureRow[] = [];
  for (const r of raw['requests']) {
    if (!obj(r) || typeof r['request_id'] !== 'string' || !UUID.test(r['request_id']) || !isIso(r['requested_at'])) continue;
    const st = r['status'];
    const state = st === 'pending' ? (r['confirmed_at'] ? 'cooling_off' : 'awaiting_confirm') : st === 'cancelled' ? 'cancelled' : st === 'executed' ? 'executed' : null;
    if (!state) continue;
    let receipt: ErasureRow['receipt'] = null;
    if (state === 'executed' && obj(r['receipt']) && obj(r['receipt']['tables'])) {
      const tables = Object.entries(r['receipt']['tables'])
        .filter((e): e is [string, number] => TABLE.test(e[0]) && typeof e[1] === 'number' && Number.isInteger(e[1]) && e[1] >= 0)
        .sort((a, b) => a[0].localeCompare(b[0]));
      const scopes = Array.isArray(r['receipt']['scopes']) ? r['receipt']['scopes'].filter((x): x is string => typeof x === 'string' && SCOPES.includes(x)) : [];
      receipt = { tables, scopes };
    }
    out.push({ request_id: r['request_id'], state, requested_at: r['requested_at'],
               cooling_off_until: state === 'cooling_off' && isIso(r['cooling_off_until']) ? r['cooling_off_until'] : null,
               cancel_reason: (CANCEL_REASONS as readonly unknown[]).includes(r['cancel_reason']) ? r['cancel_reason'] as string : null, receipt,
               initiator: r['initiator'] === 'guardian' || r['initiator'] === 'student' ? r['initiator'] : null });
  }
  return out;
}

/** 冷静期剩余（天、小时，向下取整；已过为 0）：页面渲染时的剩余时间 */
export function coolingLeft(until: string, now: number): { days: number; hours: number } {
  const ms = Math.max(0, Date.parse(until) - now);
  const h = Math.floor(ms / 3_600_000);
  return { days: Math.floor(h / 24), hours: h % 24 };
}

/** 页面上显示的日期（上海时区，YYYY-MM-DD） */
export const shanghaiDay = (iso: string): string => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10);

/** 异议提交后显示的验证截止日期（specs/trust-ui-sprint5 lessons 第 3 条）：只在“安排验证题”这一步、且 BFF 给了合法时间时才有；
 *  其余下一步、缺失或不是时间的一律不显示（不猜）。只给日期，不给时分 */
export function verifyByDay(step: string, verifyBy: unknown): string | undefined {
  if (step !== 'verification_scheduled' || typeof verifyBy !== 'string' || Number.isNaN(Date.parse(verifyBy))) return undefined;
  return shanghaiDay(verifyBy);
}

export const DOWNLOAD_REF = /^dl_[0-9a-f]{64}$/;
export const CONFIRM_TOKEN = /^[0-9a-f]{64}$/;
