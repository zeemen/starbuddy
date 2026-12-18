// 冲刺 5-H 信任界面（“为什么”“我不同意”、考试录入与对账卡、家长数据权利）的单测与静态检查：
//   - 前端再断言（src/trust/view.ts）：陈述属于所问判断、待验证只能虚线、证据链只挑四个字段（不带对话原文）；对账卡无 claim_id 的句子丢弃、
//     契约外的方向或调整整张卡不显示、所依据的预测对不上整张卡不显示；异议类型按受众；表单解析；删除申请状态、回执与冷静期倒计时；
//   - 开关：关时客户端不发任何请求；每个页面组件先过开关闸门；下载路由先判断开关；
//   - 文案：全部是 {{TODO_COPY:…}} 占位；编码映射的占位不附提示、键名与文案不含编码原文（one_off_slip 等不上页面）；不出现禁用词；
//   - 渲染 data-claim-id 的只有登记的几个组件，句子文字只从判断来。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ADJUSTMENT, ALL_SHELL_COPY, ALL_TRUST_COPY, DATA_RIGHTS, DEVIATION_DIRECTION, DISPUTE, DISPUTE_KIND, DISPUTE_RESULT, DISPUTE_STATUS, ERASURE_SCOPE,
  ERASURE_STATUS, EVIDENCE_LEVEL, EVIDENCE_SOURCE, WEEKLY_SECTION, WEEKLY_SOURCE, WHY_STATUS,
} from '../src/shell/copy.ts';
import {
  ADJUSTMENTS, coolingLeft, DEVIATION_DIRECTIONS, DISPUTE_KINDS, disputeKindsFor, IDEMPOTENCY_KEY, newIdempotencyKey, NEXT_STEPS, parseExamPlan, expandScope, pickExamScope, pickScopeOptions, SCOPE_MAX,
  parseScore, pickDisputes, pickErasures, pickPrediction, pickReconciliation, pickWeekly, pickWhy, defaultFullScore, verifyByDay,
} from '../src/trust/view.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : [p];
});
const src = files(join(WEB, 'src')).map((p) => ({ path: relative(WEB, p), text: readFileSync(p, 'utf8') }));
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');

const C1 = '00000000-0000-4000-8000-00000000f001';
const C2 = '00000000-0000-4000-8000-00000000f002';
const P1 = '00000000-0000-4000-8000-00000000b001';
const form = (o: Record<string, string | string[]>) => ({
  get: (k: string) => (k in o ? (Array.isArray(o[k]) ? o[k][0] ?? null : o[k]) : null),
  getAll: (k: string) => (k in o ? (Array.isArray(o[k]) ? o[k] : [o[k]]) : []),
});

// ---------------------------------------------------------------- “为什么”

const explain = (over: Record<string, unknown> = {}) => ({
  audience: 'guardian',
  confidence_band: 'moderate',
  statement: { claim_id: C1, template_key: 'syn.math.mastery', template_version: 1, status: 'hypothesis', display: 'solid',
               text: '（合成）模板句', confidence_band: 'moderate' },
  evidence_chain: [
    { evidence_id: '00000000-0000-4000-8000-00000000e101', occurred_at: '2026-10-09T08:00:00Z', source_type: 'objective', evidence_level: 'A',
      node_id: 'MATH.FUNC.QUAD', utterance: '（合成）逐句对话原文', response_text: '（合成）作答原文' },
    { occurred_at: 'not-a-date', source_type: 'objective' },
    { occurred_at: '2026-10-10T08:00:00Z', source_type: 'chat_transcript' },
    { occurred_at: '2026-10-11T08:00:00Z', source_type: 'self', node_id: 'lower.case' },
  ],
  source_version: 'algo:sie-explain@0.1.0',
  ...over,
});

test('“为什么”：陈述属于所问的判断；证据链只挑时间、种类、等级、节点四个字段，不带对话与作答原文', () => {
  const v = pickWhy(explain(), C1, 'guardian')!;
  assert.equal(v.statement.text, '（合成）模板句');
  assert.equal(v.statement.confidence_band, 'moderate');
  assert.equal(v.evidence.length, 2);
  for (const e of v.evidence) assert.deepEqual(Object.keys(e).sort(), ['evidence_level', 'node_id', 'occurred_at', 'source_type']);
  assert.ok(!JSON.stringify(v).includes('原文'));
  assert.equal(v.evidence[1]!.node_id, null);
  assert.equal(v.source_version, 'algo:sie-explain@0.1.0');
  assert.equal(pickWhy(explain(), C2, 'guardian'), null, '别的判断的陈述不显示');
  assert.equal(pickWhy(explain({ statement: { ...explain().statement, claim_id: C2 } }), C1, 'guardian'), null);
});

test('“为什么”：待验证只能虚线且不带文字、成立与假设只能实线且带文字；缺文字、置信度不认识都不显示', () => {
  const st = explain().statement;
  const { text: _t, ...noText } = st;
  assert.equal(pickWhy(explain({ statement: { ...noText, status: 'to_verify', display: 'solid' } }), C1, 'guardian'), null);
  assert.equal(pickWhy(explain({ statement: { ...st, status: 'established', display: 'dashed' } }), C1, 'guardian'), null);
  const dashed = pickWhy(explain({ statement: { ...noText, status: 'to_verify', display: 'dashed' } }), C1, 'guardian')!;
  assert.equal(dashed.statement.display, 'dashed');
  assert.equal(dashed.statement.text, null);
  assert.equal(pickWhy(explain({ statement: { ...st, status: 'to_verify', display: 'dashed' } }), C1, 'guardian'), null, '待验证带了文字整份不显示');
  assert.equal(pickWhy(explain({ statement: { ...noText } }), C1, 'guardian'), null, '实线缺文字');
  assert.equal(pickWhy(explain({ statement: { ...st, status: 'refuted' } }), C1, 'guardian'), null);
  assert.equal(pickWhy(explain({ statement: { ...st, text: '  ' } }), C1, 'guardian'), null);
  assert.equal(pickWhy(explain({ statement: { ...st, confidence_band: 'high' } }), C1, 'guardian'), null);
  assert.equal(pickWhy(null, C1, 'guardian'), null);
});

test('“为什么”：按受众再断言 BFF 的裁剪——受众对不上不显示；学生受众顶层或陈述内带置信度分档不显示，家长两处缺一不显示', () => {
  const { confidence_band: _b, ...stNoBand } = explain().statement;
  const student = explain({ audience: 'student', confidence_band: undefined, statement: stNoBand });
  delete (student as Record<string, unknown>)['confidence_band'];
  const s = pickWhy(student, C1, 'student')!;
  assert.equal(s.statement.confidence_band, null);
  assert.equal(s.statement.text, '（合成）模板句');
  assert.equal(pickWhy(student, C1, 'guardian'), null, '受众对不上');
  assert.equal(pickWhy(explain(), C1, 'student'), null, '家长形状当学生');
  assert.equal(pickWhy({ ...student, confidence_band: 'moderate' }, C1, 'student'), null, '学生顶层带置信度');
  assert.equal(pickWhy({ ...student, statement: { ...stNoBand, confidence_band: 'moderate' } }, C1, 'student'), null, '学生陈述内带置信度');
  assert.equal(pickWhy(explain({ statement: stNoBand }), C1, 'guardian'), null, '家长陈述内缺置信度');
  const noTop = explain();
  delete (noTop as Record<string, unknown>)['confidence_band'];
  assert.equal(pickWhy(noTop, C1, 'guardian'), null, '家长顶层缺置信度');
  const noAud = explain();
  delete (noAud as Record<string, unknown>)['audience'];
  assert.equal(pickWhy(noAud, C1, 'guardian'), null, '没有受众');
});

// ---------------------------------------------------------------- 异议

test('“我不同意”：学生三条路，家长没有“那次只是失误”；幂等键合格式；下一步只认三个编码', () => {
  assert.deepEqual(disputeKindsFor('student'), ['i_know', 'one_off_slip', 'data_error']);
  assert.deepEqual(disputeKindsFor('guardian'), ['i_know', 'data_error']);
  assert.match(newIdempotencyKey('4f0c1c5e-7e0b-4c8e-9a52-5d0f7a1b2c3d'), IDEMPOTENCY_KEY);
  assert.deepEqual([...NEXT_STEPS], ['verification_scheduled', 'observe_followups', 'open_fact_for_correction']);
  for (const n of NEXT_STEPS) assert.ok(DISPUTE_RESULT[n]);
});

test('异议提交后的验证截止日期：只在安排验证题且时间合法时给上海日期；其余一律不显示', () => {
  assert.equal(verifyByDay('verification_scheduled', '2026-12-20T15:59:59Z'), '2026-12-20');
  assert.equal(verifyByDay('verification_scheduled', '2026-12-20T16:00:00Z'), '2026-12-21', '按上海时区换日');
  for (const step of ['observe_followups', 'open_fact_for_correction', 'INTERNAL']) {
    assert.equal(verifyByDay(step, '2026-12-20T00:00:00Z'), undefined, step);
  }
  for (const bad of [null, undefined, '', 'not-a-date', 20261220, {}]) assert.equal(verifyByDay('verification_scheduled', bad), undefined, String(bad));
  // 文案是占位键，进了信任界面文案总表（端到端逐个文本节点核对时认得它）
  assert.match(DISPUTE.verifyBy, /^\{\{TODO_COPY:dispute\.verify_by\}\} /);
  assert.ok(ALL_TRUST_COPY.includes(DISPUTE.verifyBy));
  // 动作只回编码与日期；页面把前缀与日期接在下一步提示后面，日期放在 data-value 里（e2e/dom-leak.ts）
  const act = code(read('src/trust/actions.ts'));
  assert.ok(act.includes('const date = verifyByDay(r.value.next_step, r.value.verify_by);'));
  assert.ok(act.includes('return date ? { code: r.value.next_step, date } : { code: r.value.next_step };'));
  assert.match(code(read('src/trust/WhyPage.tsx')), /domCodes=\{DISPUTE_NEXT_DOM\} dateLabel=\{DISPUTE\.verifyBy\}/);
  assert.ok(code(read('src/auth/ResultForm.tsx')).includes(
    "{state?.date && dateLabel ? <>{' '}<span>{dateLabel}</span>{' '}<span data-value=\"date\">{state.date}</span></> : null}"));
});

test('异议列表：只挑编码列；不认识的类型或状态整行丢弃；结论码不带出来', () => {
  const row = { dispute_id: P1, claim_id: C1, kind: 'one_off_slip', status: 'open', result_code: 'x', created_at: '2026-10-01T00:00:00Z', resolved_at: null };
  const out = pickDisputes({ student_id: C2, disputes: [row, { ...row, kind: 'careless' }, { ...row, status: 'weird' }] })!;
  assert.equal(out.length, 1);
  assert.ok(!('result_code' in out[0]!));
  assert.equal(pickDisputes({}), null);
});

// ---------------------------------------------------------------- 考试、预测与对账卡

const prediction = { prediction_id: P1, claim_id: C2, low: 70, high: 85, interval_level: 0.8, frozen_at: '2026-10-20T16:00:00Z', frozen: true };
const card = (over: Record<string, unknown> = {}) => ({
  reconciliation: {
    prediction_id: P1, actual_score: 62, within_interval: false, deviation_nodes: ['MATH.FUNC.QUAD', 'bad node'],
    deviation_directions: ['diagnosis_optimistic'], adjustments: ['claims_to_verify'],
    statements: [
      { claim_id: C1, text: '（合成）对账句', confidence_band: 'strong' },
      { text: '（合成）没有判断 ID 的句子', confidence_band: 'strong' },
      { claim_id: 'not-a-uuid', text: '（合成）坏 ID', confidence_band: 'strong' },
      { claim_id: C1, text: '', confidence_band: 'strong' },
    ],
    ...over,
  },
});

test('预测：区间、水平 0.8、冻结标记都要合格式，否则不显示', () => {
  assert.deepEqual(pickPrediction({ prediction }), prediction);
  assert.equal(pickPrediction({ prediction: null }), null);
  assert.equal(pickPrediction({ prediction: { ...prediction, claim_id: undefined } }), null);
  assert.equal(pickPrediction({ prediction: { ...prediction, low: 90 } }), null);
  assert.equal(pickPrediction({ prediction: { ...prediction, interval_level: 0.9 } }), null);
});

test('对账卡：无 claim_id 的句子不渲染（计数）；偏差方向只有四个编码之一；契约外编码整卡不显示；预测对不上整卡不显示', () => {
  const p = pickPrediction({ prediction })!;
  const r = pickReconciliation(card(), p)!;
  assert.deepEqual(r.card.statements.map((s) => s.claim_id), [C1]);
  assert.equal(r.dropped, 3);
  assert.deepEqual(r.card.deviation_nodes, ['MATH.FUNC.QUAD']);
  assert.equal(pickReconciliation(card({ deviation_directions: ['careless'] }), p), null);
  assert.equal(pickReconciliation(card({ deviation_directions: ['time_shortage', 'time_shortage'] }), p), null);
  assert.equal(pickReconciliation(card({ adjustments: ['rewrote_claim'] }), p), null);
  assert.equal(pickReconciliation(card({ prediction_id: C1 }), p), null);
  assert.equal(pickReconciliation(card(), null), null, '没有带 claim_id 的预测就没有对账卡');
  assert.deepEqual([...DEVIATION_DIRECTIONS].sort(), Object.keys(DEVIATION_DIRECTION).sort());
  assert.deepEqual([...ADJUSTMENTS].sort(), Object.keys(ADJUSTMENT).sort());
});

const scopeBody = (over: Record<string, unknown> = {}) => ({
  student_id: 'x', subject: 'aya', subjects: ['aya', 'wenli', 'echo'], map_version: '0.9.0',
  domains: [
    { id: 'MATH.A', name: '（合成）领域 A', topics: [
      { id: 'MATH.A.T1', name: '（合成）主题 A1', nodes: [{ id: 'MATH.A.T1.N1', name: '（合成）知识点 1' }, { id: 'MATH.A.T1.N2', name: '（合成）知识点 2' }] },
      { id: 'MATH.A.T2', name: '（合成）主题 A2', nodes: [{ id: 'MATH.A.T2.N3', name: '（合成）知识点 3' }] },
      { id: 'MATH.A.T3', name: '（合成）空主题', nodes: [] },
    ] },
    { id: 'MATH.B', name: '（合成）领域 B', topics: [{ id: 'MATH.B.T1', name: '（合成）主题 B1', nodes: [{ id: 'bad id', name: 'x' }] }] },
  ],
  ...over,
});

test('考试范围可选项：分组照收，形状不对的条目丢掉，空主题、空领域不出现；学科只认数学、语文、道法；没有地图时为空', () => {
  const o = pickScopeOptions(scopeBody())!;
  assert.deepEqual(o.subjects, ['aya', 'wenli']);
  assert.deepEqual(o.domains.map((d) => d.id), ['MATH.A']);
  assert.deepEqual(o.domains[0]!.topics.map((t) => t.id), ['MATH.A.T1', 'MATH.A.T2']);
  assert.deepEqual(pickScopeOptions(scopeBody({ map_version: null }))!.domains, []);
  for (const bad of [null, 'x', { ...scopeBody(), subjects: 'aya' }, { ...scopeBody(), domains: null }, { ...scopeBody(), map_version: 3 }]) {
    assert.equal(pickScopeOptions(bad), null, JSON.stringify(bad));
  }
});

test('考试范围展开：“整个主题”展开成该主题的知识点并去重；一个都没勾、超过 64 个分别给提示码；勾了可选项里没有的 ID 不合要求', () => {
  const o = pickScopeOptions(scopeBody())!;
  assert.deepEqual(expandScope(o, { nodes: ['MATH.A.T1.N2', 'MATH.A.T2.N3'], topics: ['MATH.A.T1'] }),
                   { ok: true, nodes: ['MATH.A.T1.N1', 'MATH.A.T1.N2', 'MATH.A.T2.N3'] });
  assert.deepEqual(expandScope(o, { nodes: [], topics: [] }), { ok: false, code: 'SCOPE_EMPTY' });
  assert.deepEqual(expandScope(o, { nodes: ['MATH.A.T9.N9'], topics: [] }), { ok: false, code: 'INVALID' });
  assert.deepEqual(expandScope(o, { nodes: [], topics: ['MATH.A.T3'] }), { ok: false, code: 'INVALID' }, '空主题不在可选项里');
  const big = pickScopeOptions(scopeBody({ domains: [{ id: 'MATH.A', name: '（合成）领域 A', topics: [{ id: 'MATH.A.T1', name: '（合成）主题', nodes:
    Array.from({ length: 65 }, (_, i) => ({ id: `MATH.A.T1.N${i}`, name: `（合成）知识点 ${i}` })) }] }] }))!;
  assert.deepEqual(expandScope(big, { nodes: [], topics: ['MATH.A.T1'] }), { ok: false, code: 'SCOPE_TOO_MANY' });
  assert.equal((expandScope(big, { nodes: big.domains[0]!.topics[0]!.nodes.slice(0, SCOPE_MAX).map((n) => n.id), topics: [] }) as { nodes: string[] }).nodes.length, SCOPE_MAX);
});

test('考试详情的范围：只留名称（编号丢掉）；已调整的为 null；看不到（scope 为 null）或形状不对时整栏不显示', () => {
  const body = (nodes: unknown) => ({ student_id: 'x', exam_id: 'y', scope: { subject: 'aya', map_version: '0.9.0', nodes } });
  assert.deepEqual(pickExamScope(body([{ id: 'MATH.A.T1.N1', name: '（合成）知识点 1' }, { id: 'MATH.A.T1.GONE', name: null }])),
                   { nodes: [{ name: '（合成）知识点 1' }, { name: null }] });
  assert.ok(!JSON.stringify(pickExamScope(body([{ id: 'MATH.A.T1.N1', name: '（合成）知识点 1' }]))).includes('MATH'), '编号不进视图');
  assert.equal(pickExamScope(body(Array.from({ length: SCOPE_MAX }, () => ({ id: 'MATH.A.T1.N1', name: 'n' }))))!.nodes.length, SCOPE_MAX);
  for (const bad of [null, 'x', { scope: null }, body([]), body(null), body([{ id: 'MATH.A.T1.N1', name: '' }]), body([{ id: 'MATH.A.T1.N1', name: 3 }]),
                     body(['x']), body(Array.from({ length: SCOPE_MAX + 1 }, () => ({ id: 'MATH.A.T1.N1', name: 'n' })))]) {
    assert.equal(pickExamScope(bad), null, JSON.stringify(bad));
  }
});

test('考试表单：学科只有数学、语文、道法（英语不收）；满分 1–300 整数；勾的范围合格式（展开与上限由 expandScope 处理）；成绩两位小数以内', () => {
  const ok = { subject: 'aya', exam_type: 'midterm', exam_date: '2026-11-10', full_score: '120', scope_node: ['MATH.A.T1.N1', 'MATH.A.T2.N3'], scope_topic: 'MATH.A.T1' };
  assert.deepEqual(parseExamPlan(form(ok)), { plan: { subject: 'aya', exam_type: 'midterm', exam_date: '2026-11-10', full_score: 120 },
                                               picks: { nodes: ['MATH.A.T1.N1', 'MATH.A.T2.N3'], topics: ['MATH.A.T1'] } });
  for (const bad of [{ subject: 'echo' }, { exam_type: 'mock' }, { exam_date: '2026/11/10' }, { full_score: '0' }, { full_score: '99.5' },
                     { scope_node: 'math.lower' }, { scope_topic: 'math.lower' }]) {
    assert.equal(parseExamPlan(form({ ...ok, ...bad })), null, JSON.stringify(bad));
  }
  assert.equal(parseScore('88.5'), 88.5);
  for (const bad of ['', '-1', '301', '1e2', '88.555', 'abc']) assert.equal(parseScore(bad), null, bad);
  assert.equal(defaultFullScore(9), 120);
  assert.equal(defaultFullScore(8), 100);
  assert.equal(defaultFullScore(null), 100);
});

// ---------------------------------------------------------------- 家长数据权利

test('删除申请：待确认 / 冷静期中 / 已撤回 / 已删除；回执只在执行后、只有表名与行数；冷静期倒计时按天与小时', () => {
  const base = { request_id: P1, requested_at: '2026-10-01T00:00:00Z', confirmed_at: null, cooling_off_until: null, cancelled_at: null,
                 cancel_reason: null, executed_at: null, receipt: null };
  const rows = pickErasures({ requests: [
    base,
    { ...base, request_id: C1, confirmed_at: '2026-10-01T01:00:00Z', cooling_off_until: '2026-10-08T01:00:00Z' },
    { ...base, request_id: C2, status: 'cancelled', cancel_reason: 'guardian' },
    { ...base, request_id: P1, status: 'cancelled', cancel_reason: '__proto__' },
    { ...base, status: 'executed', receipt: { tables: { 'insight.claim': 3, 'platform.attempt': 12, 'bad name!': 1, 'x.y': -1 }, scopes: ['facts', 'bogus'] } },
  ].map((r, i) => ({ status: 'pending', ...r, ...(i === 4 ? { status: 'executed' } : {}) })) })!;
  assert.deepEqual(rows.map((r) => r.state), ['awaiting_confirm', 'cooling_off', 'cancelled', 'cancelled', 'executed']);
  assert.deepEqual(rows.map((r) => r.cancel_reason), [null, null, 'guardian', null, null], '撤回原因只认契约枚举');
  assert.equal(rows[0]!.receipt, null);
  assert.deepEqual(rows[4]!.receipt, { tables: [['insight.claim', 3], ['platform.attempt', 12]], scopes: ['facts'] });
  assert.deepEqual(coolingLeft('2026-10-08T01:00:00Z', Date.parse('2026-10-01T00:00:00Z')), { days: 7, hours: 1 });
  assert.deepEqual(coolingLeft('2026-10-01T00:00:00Z', Date.parse('2026-10-02T00:00:00Z')), { days: 0, hours: 0 });
  assert.deepEqual(rows.map((r) => r.initiator), [null, null, null, null, null], '没给发起人类型时为 null');
});

test('删除申请（0088，B16 本人入口）：发起人类型只认 guardian / student；本人发起的撤回原因 self、account_inactive 也认', () => {
  const base = { status: 'cancelled', request_id: P1, requested_at: '2026-10-01T00:00:00Z', confirmed_at: null, cooling_off_until: null };
  const rows = pickErasures({ requests: [
    { ...base, initiator: 'student', cancel_reason: 'self' },
    { ...base, initiator: 'guardian', cancel_reason: 'account_inactive' },
    { ...base, initiator: 'parent', cancel_reason: 'bogus' },
    { ...base, initiator: '__proto__', cancel_reason: 'confirm_expired' },
  ] })!;
  assert.deepEqual(rows.map((r) => r.initiator), ['student', 'guardian', null, null]);
  assert.deepEqual(rows.map((r) => r.cancel_reason), ['self', 'account_inactive', null, 'confirm_expired']);
});

// ---------------------------------------------------------------- 周报

test('周报：段落只认该受众的编码；无 claim_id 或空文字的句子丢弃；置信度只在家长版；一句不剩整份不显示；客观栏形状不对不显示', () => {
  const obj = { source_type: 'objective', usage_minutes: 95, subjects: [{ subject: 'aya', practice_minutes: 60, attempts: 18 }],
                self_marked: { source_type: 'self', plan_done: 4, plan_skipped: 1 } };
  const raw = (sections: unknown[], objective: unknown = obj) => ({ student_id: C2, report: { week_start: '2026-09-28', week_end: '2026-10-04',
                                                                                          generated_at: '2026-10-05T00:00:00Z', sections, objective } });
  const v = pickWeekly(raw([
    { key: 'working_on', sentences: [{ claim_id: C1, text: '判断句甲', source_type: 'guardian' }, { text: '没有 claim_id' }, { claim_id: 'x', text: '坏 ID' },
                                     { claim_id: C2, text: ' ' }] },
    { key: 'lit', sentences: [{ claim_id: C2, text: '判断句乙', label: 'preliminary' }] },
    { key: 'stuck', sentences: [{ claim_id: C1, text: '家长的段落' }] },
  ]), 'student')!;
  assert.deepEqual(v.sections.map((x) => x.key), ['lit', 'working_on'], '按固定顺序；家长的段落不进学生版');
  assert.deepEqual(v.sections[1]!.sentences, [{ claim_id: C1, text: '判断句甲', preliminary: false, confidence_band: null, source_type: 'guardian' }]);
  assert.equal(v.sections[0]!.sentences[0]!.source_type, null, '来源缺失或不认识：不标注');
  assert.equal(v.sections[0]!.sentences[0]!.preliminary, true);
  assert.equal(v.dropped, 4);
  assert.deepEqual(v.objective, { usage_minutes: 95, subjects: [{ subject: 'aya', practice_minutes: 60, attempts: 18 }],
                                  self_marked: { plan_done: 4, plan_skipped: 1 } });
  assert.equal(pickWeekly(raw([{ key: 'lit', sentences: [{ claim_id: C1, text: '学生版带了置信度', confidence_band: 'strong' }] }]), 'student'), null);
  const g = pickWeekly(raw([{ key: 'stuck', sentences: [{ claim_id: C1, text: '家长版', confidence_band: 'moderate' }, { claim_id: C2, text: '缺分档' }] }]), 'guardian')!;
  assert.deepEqual(g.sections[0]!.sentences.map((x) => x.confidence_band), ['moderate']);
  assert.equal(pickWeekly(raw([{ key: 'lit', sentences: [{ text: '没有 claim_id' }] }]), 'student'), null, '一句不剩整份不显示');
  assert.equal(pickWeekly({ student_id: C2, report: null }, 'student'), null);
  const sm = obj.self_marked;
  for (const bad of [{ ...obj, source_type: 'inferred' }, { ...obj, usage_minutes: -1 }, { ...obj, subjects: [{ subject: 'echo', practice_minutes: 1, attempts: 1 }] },
                     // 计划计数（0057）：只认 self_marked 栏且来源是 self；缺栏、来源不对、顶层再出现计划计数都整栏不显示
                     { ...obj, self_marked: { ...sm, source_type: 'objective' } }, { ...obj, self_marked: { plan_done: 4, plan_skipped: 1 } },
                     { ...obj, self_marked: { ...sm, plan_skipped: -1 } }, { ...obj, self_marked: undefined }, { ...obj, plan_done: 4 },
                     { source_type: 'objective', usage_minutes: 95, plan_done: 4, plan_skipped: 1, subjects: [] }]) {
    assert.equal(pickWeekly(raw([{ key: 'lit', sentences: [{ claim_id: C1, text: '句' }] }], bad), 'student')!.objective, null, JSON.stringify(bad));
  }
  // 段落编码只映射到占位键，不附提示、不含编码原文
  for (const v2 of Object.values(WEEKLY_SECTION)) assert.match(v2, /^\{\{TODO_COPY:weekly\.section\.\d\}\}$/);
  for (const v2 of Object.values(WEEKLY_SOURCE)) assert.match(v2, /^\{\{TODO_COPY:weekly\.source\.\d\}\}$/);
});

// ---------------------------------------------------------------- 开关：关时不发任何请求

test('开关关时 BFF 客户端不发任何请求（按 404 返回）；打开后才请求', async () => {
  const saved = { env: process.env['STARBUDDY_ENV'], ui: process.env['STARBUDDY_TRUST_UI'], fetch: globalThis.fetch };
  const calls: string[] = [];
  globalThis.fetch = (async (u: string | URL) => { calls.push(String(u)); return new Response('{"code":"UNAVAILABLE"}', { status: 503 }); }) as typeof fetch;
  try {
    const api = await import('../src/lib/trust-api.ts');
    const s = { token: 'a'.repeat(64), csrf: 'b'.repeat(64) };
    process.env['STARBUDDY_ENV'] = 'test';
    delete process.env['STARBUDDY_TRUST_UI'];
    for (const r of [await api.fetchWhy(s, C2, C1), await api.fetchDisputes(s, C2), await api.fetchPrediction(s, C2, P1),
                     await api.fetchReconciliation(s, C2, P1), await api.fetchErasures(s, C2), await api.fetchWeekly(s, C2)]) {
      assert.deepEqual(r, { ok: false, status: 404, code: 'NOT_FOUND' });
    }
    assert.deepEqual(await api.downloadExport(s, C2, P1, `dl_${'0'.repeat(64)}`), { ok: false, status: 404 });
    // 学生本人的数据权利（B16 本人入口，开关 self_data_rights）：同样不发请求
    for (const r of [await api.fetchOwnErasures(s), await api.createOwnExport(s), await api.requestOwnErasure(s),
                     await api.confirmOwnErasure(s, P1, 'a'.repeat(64)), await api.cancelOwnErasure(s, P1)]) {
      assert.deepEqual(r, { ok: false, status: 404, code: 'NOT_FOUND' });
    }
    assert.deepEqual(await api.downloadOwnExport(s, P1, `dl_${'0'.repeat(64)}`), { ok: false, status: 404 });
    process.env['STARBUDDY_TRUST_UI'] = 'why,dispute,reconcile,weekly,data_rights,report';
    assert.deepEqual(await api.fetchOwnErasures(s), { ok: false, status: 404, code: 'NOT_FOUND' }, '其余开关都开、self_data_rights 不开：仍不发');
    process.env['STARBUDDY_ENV'] = 'staging';
    process.env['STARBUDDY_TRUST_UI'] = 'self_data_rights';
    assert.deepEqual(await api.fetchOwnErasures(s), { ok: false, status: 404, code: 'NOT_FOUND' }, 'staging 不能开 self_data_rights');
    process.env['STARBUDDY_ENV'] = 'pilot';
    process.env['STARBUDDY_TRUST_UI'] = 'why,dispute,reconcile,data_rights';
    assert.deepEqual(await api.fetchDisputes(s, C2), { ok: false, status: 404, code: 'NOT_FOUND' }, 'pilot 以上开关一律关（LT-01 起 staging 可开）');
    assert.deepEqual(calls, []);
    process.env['STARBUDDY_ENV'] = 'test';
    assert.deepEqual(await api.fetchPrediction(s, C2, P1), { ok: false, status: 503, code: 'UNAVAILABLE' });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, new RegExp(`/bff/v0/students/${C2}/exams/${P1}/prediction$`));
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.env === undefined) delete process.env['STARBUDDY_ENV']; else process.env['STARBUDDY_ENV'] = saved.env;
    if (saved.ui === undefined) delete process.env['STARBUDDY_TRUST_UI']; else process.env['STARBUDDY_TRUST_UI'] = saved.ui;
  }
});

test('每个信任界面页面先过开关闸门（读会话之前）；下载路由先判断开关；BFF 调用只在 trust-api 里、每个都经开关', () => {
  const pages: [string, string][] = [
    ['src/trust/WhyPage.tsx', 'why'], ['src/trust/DisputesPage.tsx', 'dispute'], ['src/trust/DataRightsPage.tsx', 'data_rights'],
    ['src/trust/WeeklyPage.tsx', 'weekly'], ['src/trust/SelfDataPage.tsx', 'self_data_rights'],
  ];
  for (const [p, f] of pages) {
    const body = code(read(p));
    const gate = body.indexOf(`requireTrust('${f}')`);
    assert.ok(gate > 0, p);
    assert.ok(gate < body.indexOf('await require'), `${p}：开关闸门要在读会话之前`);
  }
  const exams = code(read('src/trust/ExamPages.tsx'));
  assert.equal(exams.match(/requireTrust\('reconcile'\);\n\s+(if \(!UUID\.test\(examId\)\) notFound\(\);\n\s+)?const \{ ps/g)?.length, 2);
  const route = code(read('src/app/family/[studentId]/data/download/route.ts'));
  assert.ok(route.indexOf("trustEnabled('data_rights')") < route.indexOf('await actionSession'));
  const api = code(read('src/lib/trust-api.ts'));
  assert.match(api, /async function call<T>\(feature: TrustFeature[^]*?\{\n\s+if \(!trustEnabled\(feature\)\) return OFF;/);
  assert.match(api, /downloadExport[^]*?\{\n\s+if \(!trustEnabled\('data_rights'\)\)/);
  assert.match(api, /downloadOwnExport[^]*?\{\n\s+if \(!trustEnabled\('self_data_rights'\)\)/);
  const self = code(read('src/app/s/[studentId]/data/download/route.ts'));
  assert.ok(self.indexOf("trustEnabled('self_data_rights')") < self.indexOf('await actionSession'));
  // 请求都经 bff.ts 的 bffFetch（明确超时、断连不抛出，内测前整改 P2），不直接调 fetch
  assert.equal(api.match(/\bbffFetch\(/g)?.length, 3, '只有 call、downloadExport 与 downloadOwnExport 三处请求');
  assert.equal(api.match(/(^|[^.\w])fetch\(/gm), null, 'trust-api 不直接调 fetch');
  // 其余源码不直连信任界面的 BFF 路由（只经 trust-api）
  for (const f of src.filter((x) => /\.(tsx?)$/.test(x.path) && x.path !== 'src/lib/trust-api.ts')) {
    assert.ok(!/\/(claims\/[^'"`]*\/(explain|disputes)|disputes\/[^'"`]*\/withdraw|exports|erasure|weekly-report)\b|\/exams\/[^'"`]*\/(score|prediction|reconciliation)/.test(code(f.text)), f.path);
  }
  // 路由页面只挂组件（组件里过闸门）
  for (const p of ['s/[studentId]/why/[claimId]', 'family/[studentId]/why/[claimId]', 's/[studentId]/disputes', 'family/[studentId]/disputes',
                   's/[studentId]/exams', 'family/[studentId]/exams', 's/[studentId]/exams/[examId]', 'family/[studentId]/exams/[examId]',
                   'family/[studentId]/data', 's/[studentId]/weekly', 'family/[studentId]/weekly', 's/[studentId]/data']) {
    assert.match(read(`src/app/${p}/page.tsx`), /return <(WhyPage|DisputesPage|ExamPlanPage|ExamPage|DataRightsPage|WeeklyPage|SelfDataPage) /, p);
  }
  // server action 先判断开关
  const actions = code(read('src/trust/actions.ts'));
  assert.match(actions, /async function begin\(feature: TrustFeature[^]*?\{\n\s+if \(!trustEnabled\(feature\)\) return \{ code: 'NOT_FOUND' \};/);
  // 9 = 原 7 个 + 撤回异议（sie-deletion-generation 3c）+ 删除考试安排（sie-guardian-item-deletion PR 3-3）；另 4 个本人数据权利（B16）
  assert.equal(actions.match(/await begin\('(dispute|reconcile|data_rights)', f\)/g)?.length, 9);
  assert.equal(actions.match(/await begin\('self_data_rights', f\)/g)?.length, 4);
  assert.equal(actions.match(/await begin\(/g)?.length, 13, '每个 server action 都先过 begin');
});

test('开关关时入口组件返回 null；features.ts 注释写明 BFF 不注册对应路由', () => {
  const links = code(read('src/trust/links.tsx'));
  assert.match(links, /export function ClaimLinks[^]*?\{\n\s+if \(!trustEnabled\('why'\)\) return null;/);
  assert.match(links, /export function TrustNav[^]*?const self = audience === 'student' && selfData && trustEnabled\('self_data_rights'\);\n\s+if \(!anyTrustEnabled\(features\) && !self\) return null;/);
  assert.match(read('src/shell/features.ts'), /开关关时 BFF 不注册对应路由/);
});

// ---------------------------------------------------------------- 文案

test('信任界面文案全部是 {{TODO_COPY:…}} 占位，已并入壳文案（禁语、禁用推断、比较营销词表的扫描在 shell.test.ts）', () => {
  assert.ok(ALL_TRUST_COPY.length > 80);
  for (const s of ALL_TRUST_COPY) assert.match(s, /^\{\{TODO_COPY(:[a-z0-9_.]+)?\}\}/, s);
  for (const s of ALL_TRUST_COPY) assert.ok(ALL_SHELL_COPY.includes(s), s);
});

test('编码只映射到占位键：异议类型、下一步、状态、偏差方向、调整、证据种类的文案没有提示文字，键与文案都不含编码原文；不出现禁用词', () => {
  const pure = [DISPUTE_KIND, DEVIATION_DIRECTION, ADJUSTMENT, DISPUTE_STATUS, EVIDENCE_SOURCE, EVIDENCE_LEVEL, ERASURE_SCOPE, WHY_STATUS, ERASURE_STATUS,
                Object.fromEntries(NEXT_STEPS.map((n) => [n, DISPUTE_RESULT[n]!]))];
  for (const m of pure) for (const v of Object.values(m)) assert.match(v, /^\{\{TODO_COPY:[a-z_.]+\.\d\}\}$/, v);
  const codes = [...DISPUTE_KINDS, ...DEVIATION_DIRECTIONS, ...ADJUSTMENTS.filter((a) => a !== 'none'), ...NEXT_STEPS];
  for (const s of ALL_TRUST_COPY) for (const c of codes) assert.ok(!s.includes(c), `${s} 含编码 ${c}`);
  for (const s of ALL_TRUST_COPY) assert.ok(!/粗心|马虎|失误|不认真|偏乐观|算错|不够|较差|太差|薄弱|弱项/.test(s), s);
  // 页面源码里也不直接写这些编码的显示（只作映射键、表单值与测试标记）
  for (const f of src.filter((x) => x.path.startsWith('src/trust/') && x.path.endsWith('.tsx'))) {
    assert.ok(!/>\s*\{?['"`]?(one_off_slip|calculation_slip)/.test(code(f.text)), f.path);
  }
});

test('信任界面组件里没有中文文案；data-claim-id 只在登记的组件里渲染，句子文字只来自判断', () => {
  const tsx = src.filter((f) => /^src\/(trust|app\/s|app\/family)\/.*\.tsx$/.test(f.path));
  for (const f of tsx) assert.deepEqual(code(f.text).match(/[一-鿿]+/g) ?? [], [], f.path);
  const renderers = src.filter((f) => /data-claim-id/.test(code(f.text))).map((f) => f.path).sort();
  // src/star/StarMapV1.tsx：H5 星图 v1（开关 starmap_v1，默认关），由 tests/star-v1.test.ts 核对；
  // src/trust/FirstReportDemo.tsx：首份报告开发演示页（开关 report，默认关），由 tests/first-report.test.ts 核对
  // 月度计划（PLT-14 第 3 步，开关 monthly_plan，默认关）：家长端页面与学习计划组件，句子只来自 BFF 按模板库渲染、引用判断的结果，
  // 由 tests/monthly-plan.test.ts 与 e2e/monthly-plan.spec.ts 核对
  assert.deepEqual(renderers, ['src/app/family/[studentId]/monthly-plan/page.tsx', 'src/monthly-plan/StudentPlanSection.tsx', 'src/shell/TaskList.tsx',
                               'src/star/StarMapV1.tsx', 'src/trust/ExamPages.tsx', 'src/trust/FirstReportDemo.tsx',
                               'src/trust/WeeklyPage.tsx', 'src/trust/WhyPage.tsx']);
  assert.match(read('src/trust/WhyPage.tsx'), /<span data-claim-id=\{st\.claim_id\}>\{st\.text\}<\/span>/);
  assert.match(read('src/trust/ExamPages.tsx'), /s\.claim_id \? \(\n\s+<li key=\{i\}>\n\s+<span data-claim-id=\{s\.claim_id\}>\{s\.text\}<\/span>/);
  // 学生端不附置信度说明；家长端附（SIE 第八章）
  assert.match(read('src/trust/WeeklyPage.tsx'), /\{sec\.sentences\.map\(\(s\) => s\.claim_id \? \(\n\s+<li key=\{s\.claim_id\}>\n\s+<span data-claim-id=\{s\.claim_id\}>\{s\.text\}<\/span>/);
  for (const p of ['src/trust/WhyPage.tsx', 'src/trust/ExamPages.tsx', 'src/trust/WeeklyPage.tsx', 'src/trust/FirstReportDemo.tsx']) {
    for (const m of code(read(p)).matchAll(/CONFIDENCE_BAND\[/g)) {
      const before = code(read(p)).slice(Math.max(0, m.index! - 200), m.index);
      assert.match(before, /audience === 'guardian'/, p);
    }
  }
  for (const f of src.filter((x) => x.path.startsWith('src/trust/'))) assert.ok(!/localStorage|sessionStorage|indexedDB/.test(code(f.text)), f.path);
});

// ---------------------------------------------------------------- 审查修改（安全审查 1–6、契约审查 M3、L1、L3、L6、L7）

test('导出与删除：凭据只在客户端内存——按钮 onClick + startTransition 调 server action，不用 <form>，水合前禁用；下载 fetch 显式 same-origin', () => {
  const panels = code(read('src/trust/DataPanels.tsx'));
  assert.ok(!/<form\b|action=\{/.test(panels), '没有表单提交（没 JS 时不会整页提交、凭据不会渲染进 HTML）');
  assert.ok(!/type="hidden"|name="(confirm_token|download_ref)"/.test(panels), '凭据不进 DOM');
  assert.equal(panels.match(/startTransition\(async \(\) => \{/g)?.length, 1);
  assert.equal(panels.match(/start(Request|Confirm)\(async \(\) => \{/g)?.length, 2);
  assert.equal(panels.match(/disabled=\{!hydrated \|\| (pending|requesting)\}/g)?.length, 2);
  assert.match(panels, /disabled=\{!understood \|\| confirming\}/);
  assert.match(panels, /referrerPolicy: 'same-origin'/);
  assert.ok(!/1 小时|\d+ ?(小时|分钟)/.test(DATA_RIGHTS.exportNote), '导出说明不写具体时长');
});

test('下载路由：只认 POST（其他方法 404 + no-store）；开关之后先核 CSRF，再核会话是家长且孩子已绑定', () => {
  const route = code(read('src/app/family/[studentId]/data/download/route.ts'));
  assert.match(route, /export \{ notHere as GET, notHere as HEAD, notHere as PUT, notHere as PATCH, notHere as DELETE, notHere as OPTIONS \};/);
  assert.match(route, /const notHere = async \(\): Promise<Response> => gone\(\);/);
  assert.match(route, /const gone = \(status = 404\): Response => new Response\(null, \{ status, headers: NO_STORE \}\);/);
  const i = (s: string) => { const k = route.indexOf(s); assert.ok(k > 0, s); return k; };
  assert.ok(i("trustEnabled('data_rights')") < i('await actionSession') && i('await actionSession') < i('await pageSession()'));
  assert.ok(i("ps.me.account_kind !== 'guardian' || !ps.me.children.some((c) => c.student_id === studentId)") < i('await downloadExport'));
});

test('本人下载路由（B16 本人入口）：只认 POST；开关之后先核 CSRF，再核会话是学生本人；兑换走本人路由', () => {
  const route = code(read('src/app/s/[studentId]/data/download/route.ts'));
  assert.match(route, /export \{ notHere as GET, notHere as HEAD, notHere as PUT, notHere as PATCH, notHere as DELETE, notHere as OPTIONS \};/);
  assert.match(route, /const gone = \(status = 404\): Response => new Response\(null, \{ status, headers: NO_STORE \}\);/);
  const i = (s: string) => { const k = route.indexOf(s); assert.ok(k > 0, s); return k; };
  assert.ok(i("trustEnabled('self_data_rights')") < i('await actionSession') && i('await actionSession') < i('await pageSession()'));
  assert.ok(i("ps.me.account_kind !== 'student' || ps.me.student_id !== studentId") < i('await downloadOwnExport'));
  assert.ok(!/downloadExport\(/.test(route), '不走家长的兑换');
});

test('本人“我的数据”（B16 本人入口）：BFF 列表 404 时整页 404；入口只在布局确认 200 后出现；家长页本人申请不给撤回', () => {
  const page = code(read('src/trust/SelfDataPage.tsx'));
  const i = (s: string) => { const k = page.indexOf(s); assert.ok(k > 0, s); return k; };
  assert.ok(i("requireTrust('self_data_rights')") < i('await requireOwnStudent(studentId)') && i('await requireOwnStudent(studentId)') < i('await fetchOwnErasures'));
  assert.match(page, /if \(!r\.ok && r\.status === 404\) notFound\(\);/);
  assert.equal(page.match(/ self \/>/g)?.length, 2, '两个面板都用本人那一组');
  assert.match(page, /side="self"/);
  const layout = code(read('src/app/s/[studentId]/layout.tsx'));
  assert.match(layout, /trustEnabled\('self_data_rights'\) \? fetchOwnErasures\(ps\.session\) : Promise\.resolve\(null\)/);
  assert.match(layout, /selfData=\{own\?\.ok === true\}/);
  const panels = code(read('src/trust/DataPanels.tsx'));
  assert.match(panels, /self \? `\/s\/\$\{studentId\}\/data\/download` : `\/family\/\$\{studentId\}\/data\/download`/);
  assert.match(panels, /conf\?\.code === 'REAUTH_REQUIRED' && !self \?/, '学生没有验证码登录：不给登录链接');
  const item = code(read('src/trust/DataRightsPage.tsx'));
  assert.match(item, /const canCancel = \(row\.state === 'awaiting_confirm' \|\| row\.state === 'cooling_off'\) && \(side === 'self' \|\| row\.initiator !== 'student'\);/);
  assert.match(item, /\{canCancel \? \(\n\s+<ResultForm action=\{side === 'self' \? selfErasureCancelAction : erasureCancelAction\}/);
});

test('学生侧信任页只给本人：会话里的学生不是路径里的学生时 404', () => {
  assert.match(code(read('src/shell/guard.ts')),
    /export async function requireOwnStudent[^]*?if \(ps\.me\.account_kind !== 'student' \|\| ps\.me\.student_id !== studentId\) notFound\(\);/);
  for (const p of ['src/trust/WhyPage.tsx', 'src/trust/DisputesPage.tsx', 'src/trust/ExamPages.tsx', 'src/trust/SelfDataPage.tsx']) {
    const t = code(read(p));
    assert.ok(!/requireStudent\(/.test(t), p);
    assert.match(t, /requireOwnStudent\(studentId\)/, p);
  }
});

test('异议出错码补 CONFLICT；偏差方向序号取 DEVIATION_DIRECTIONS；学生壳“知道了”能回到信任页', async () => {
  assert.ok(DISPUTE_RESULT['CONFLICT']);
  assert.match(read('src/trust/ExamPages.tsx'), /data-direction-index=\{DEVIATION_DIRECTIONS\.indexOf\(d\) \+ 1\}/);
  const m = /const BACK = (\/.*\/);/.exec(read('src/app/s/[studentId]/actions.ts'))!;
  const back = new Function(`return ${m[1]}`)() as RegExp;
  for (const ok of [`/s/${C2}/why/${C1}`, `/s/${C2}/exams/${P1}`, `/s/${C2}/exams`, `/s/${C2}/disputes`, `/s/${C2}/weekly`, `/s/${C2}/today`]) assert.ok(back.test(ok), ok);
  for (const bad of [`/s/${C2}/why`, `/s/${C2}/exams/x`, `/s/${C2}/data`, `//evil/${C1}`]) assert.ok(!back.test(bad), bad);
});

test('证据表与异议表在手机宽度按卡片排列（specs/trust-tables-mobile）：每格带列名（data-label 取表头同一条文案），显式 role；格子内容与改前相同', () => {
  for (const [file, prefix, cols] of [['src/trust/WhyPage.tsx', 'WHY', ['colTime', 'colKind', 'colLevel', 'colNode']],
                                       ['src/trust/DisputesPage.tsx', 'DISPUTE', ['colKind', 'colStatus', 'colCreated', 'colResolved', 'colClaim', 'colAction']]] as const) {
    const page = code(read(file));
    assert.match(page, /className="trust-table card-table" data-testid="(why-evidence|disputes)" role="table"/, file);
    for (const c of cols) {
      assert.match(page, new RegExp(`<th scope="col" role="columnheader">\\{${prefix}\\.${c}\\}</th>`), `${file} 表头 ${c}`);
      assert.match(page, new RegExp(`<td role="cell" data-label=\\{${prefix}\\.${c}\\}>`), `${file} 格子 ${c}`);
    }
    assert.equal((page.match(/<td role="cell" data-label=/g) ?? []).length, cols.length, `${file}：每个格子都带列名`);
  }
  // 格子内容不变（规则 11：只改布局）：证据表的四格、异议表的五格与改前同一组表达式
  const why = code(read('src/trust/WhyPage.tsx'));
  for (const cell of ['<span data-value="date">{shanghaiDay(e.occurred_at)}</span>', '{EVIDENCE_SOURCE[e.source_type]}',
                      '{e.evidence_level ? EVIDENCE_LEVEL[e.evidence_level] : null}', '{e.node_id ? <span data-value="node">{e.node_id}</span> : null}']) {
    assert.ok(why.includes(cell), cell);
  }
  const disputes = code(read('src/trust/DisputesPage.tsx'));
  for (const cell of ['{DISPUTE_KIND[d.kind]}', '{DISPUTE_STATUS[d.status]}', '<span data-value="date">{shanghaiDay(d.created_at)}</span>',
                      '{d.resolved_at ? <span data-value="date">{shanghaiDay(d.resolved_at)}</span> : null}',
                      "{trustEnabled('why') ? <a href={`${base}/why/${d.claim_id}`}>{DISPUTE.openClaim}</a> : null}"]) {
    assert.ok(disputes.includes(cell), cell);
  }
});
