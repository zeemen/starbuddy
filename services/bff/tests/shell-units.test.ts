// 统一壳 H4 的纯函数单测：学习服务计划响应只挑契约字段、洞察服务陈述形状核对、explain 请求体、连续使用提醒规则、
// 试用天数的上海自然日、显示规则配置的校验。
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { shanghaiDaysBetween } from '../src/http/shell-routes.ts';
import type { Query } from '../src/http/routes.ts';
import { loadShellConfig } from '../src/shell/config.ts';
import { explainBody, pickStatement } from '../src/shell/insight-client.ts';
import { pickSections } from '../src/shell/plan-client.ts';
import { restAck, restTouch, restView } from '../src/shell/rest.ts';

const task = { kind: 'retest', target_node_ids: ['MATH.SYN.T1.N1'], priority: 0.9, estimated_minutes: 10, rationale_code: 'retest_scheduled' };

test('计划响应：只挑契约字段；多给的 p_mastery、confidence、evidence_ids、learner_context 不进 BFF', () => {
  const body = { subjects: [
    { subject: 'aya', status: 'ok', learner_context: [{}], tasks: [{ ...task, p_mastery: 0.3, confidence: 0.9, evidence_ids: ['x'] }] },
    { subject: 'wenli', status: 'unavailable', tasks: [] },
  ] };
  const out = pickSections(body, ['aya', 'wenli', 'zhixing'])!;
  assert.deepEqual(out, [
    { subject: 'aya', status: 'ok', tasks: [task] },
    { subject: 'wenli', status: 'unavailable', tasks: [] },
    { subject: 'zhixing', status: 'unavailable', tasks: [] },  // 学习服务没回的学科按不可用
  ]);
  assert.ok(!JSON.stringify(out).includes('p_mastery'));
});

test('计划响应：任何一条不合契约，整科按不可用（不猜）', () => {
  for (const bad of [{ ...task, kind: 'homework' }, { ...task, priority: 2 }, { ...task, target_node_ids: ['aya:K-1'] },
                     { ...task, rationale_code: '该复习了' }, { ...task, estimated_minutes: 0 }]) {
    assert.deepEqual(pickSections({ subjects: [{ subject: 'aya', status: 'ok', tasks: [task, bad] }] }, ['aya']),
                     [{ subject: 'aya', status: 'unavailable', tasks: [] }], JSON.stringify(bad));
  }
  assert.equal(pickSections(null, ['aya']), null);
  assert.equal(pickSections({ subjects: 'x' }, ['aya']), null);
});

const stmt = { claim_id: '00000000-0000-4000-8000-00000000f001', template_key: 'syn.math.node_mastery', template_version: 1,
               status: 'established', display: 'solid', text: '（合成模板句）', confidence_band: 'moderate' };

test('洞察服务陈述：按 RenderedStatement 形状核对；待验证必须虚线；多余字段不带出', () => {
  assert.deepEqual(pickStatement({ ...stmt, extra: 'x' }), stmt);
  for (const bad of [{ ...stmt, claim_id: 'nope' }, { ...stmt, status: 'refuted' }, { ...stmt, status: 'to_verify' },
                     { ...stmt, display: 'dashed' }, { ...stmt, text: '' }, { ...stmt, text: 'x'.repeat(301) },
                     { ...stmt, confidence_band: 'high' }, { ...stmt, template_version: 0 }]) {
    assert.equal(pickStatement(bad), null, JSON.stringify(bad));
  }
});

test('explain 请求体：caller = bff、带 actor；家长带 link_id，学生不带', () => {
  const s = explainBody({ studentRef: 'S', audience: 'student', actorRef: 'A', claimId: 'C' }, 'R') as any;
  assert.deepEqual(s.context, { request_id: 'R', contract_version: '0.9.0', caller: 'bff', data_class: 'L2', student_ref: 'S', audience: 'student',
                                actor: { role: 'student', actor_ref: 'A' } });
  assert.equal(s.claim_id, 'C');
  const g = explainBody({ studentRef: 'S', audience: 'guardian', actorRef: 'G', linkId: 'L', claimId: 'C' }, 'R') as any;
  assert.deepEqual(g.context.actor, { role: 'guardian', actor_ref: 'G', link_id: 'L' });
});

test('连续使用提醒：按库返回的开始时间与现在算整分钟，满阈值才提醒；时钟异常按 0', () => {
  const rule = { continuousMinutes: 40, breakMinutes: 10 };
  const M = 60_000;
  assert.deepEqual(restView(0, 39 * M + 59_999, rule), { show: false, continuous_minutes: 39, threshold_minutes: 40, suggest_break_minutes: 10 });
  assert.deepEqual(restView(0, 40 * M, rule), { show: true, continuous_minutes: 40, threshold_minutes: 40, suggest_break_minutes: 10 });
  assert.equal(restView(5 * M, 0, rule).continuous_minutes, 0);
});

test('连续使用提醒：调库（0080）的 SQL 与参数；没有行（不是有效的学生会话）返回 null', async () => {
  const rule = { continuousMinutes: 40, breakMinutes: 10 };
  const calls: { sql: string; params: unknown[] | undefined }[] = [];
  let rows: unknown[] = [];
  const q = (async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows }; }) as Query;
  rows = [{ since: new Date('2027-01-01T00:00:00Z'), now: new Date('2027-01-01T00:41:30Z') }];
  assert.deepEqual(await restTouch(q, 'a'.repeat(64), rule), { show: true, continuous_minutes: 41, threshold_minutes: 40, suggest_break_minutes: 10 });
  assert.match(calls[0]!.sql, /platform\.auth_session_rest_touch\(\$1, make_interval\(mins => \$2\)\)/);
  assert.deepEqual(calls[0]!.params, ['a'.repeat(64), 10]);
  rows = [];
  assert.equal(await restTouch(q, 'a'.repeat(64), rule), null);
  rows = [{ since: new Date('2027-01-01T00:00:00Z') }];
  assert.deepEqual(await restAck(q, 'b'.repeat(64), rule), { show: false, continuous_minutes: 0, threshold_minutes: 40, suggest_break_minutes: 10 });
  assert.match(calls.at(-1)!.sql, /platform\.auth_session_rest_ack\(\$1\)/);
  assert.deepEqual(calls.at(-1)!.params, ['b'.repeat(64)]);
  rows = [{ since: null }];
  assert.equal(await restAck(q, 'b'.repeat(64), rule), null);
});

test('试用剩余天数按上海自然日：跨 UTC 零点仍是同一天', () => {
  assert.equal(shanghaiDaysBetween('2026-10-01T02:00:00Z', '2026-10-15T02:00:00Z'), 14);
  assert.equal(shanghaiDaysBetween('2026-10-01T15:59:00Z', '2026-10-01T16:01:00Z'), 1);   // 上海 23:59 → 00:01
  assert.equal(shanghaiDaysBetween('2026-10-01T16:01:00Z', '2026-10-02T15:00:00Z'), 0);   // 同一个上海日
});

test('显示规则配置：白名单正好是默认模板里学生或家长可见、有文案的那几个；格式错误拒绝加载', () => {
  const c = loadShellConfig();
  // 与 deploy/signed-config/defaults/claim-templates.default.json 对齐（specs/t3b-formal-mode-gaps）：只给 Agent 看的、没有文案的不在里面
  const tpl = (JSON.parse(readFileSync(new URL('../../../deploy/signed-config/defaults/claim-templates.default.json', import.meta.url), 'utf8')) as
    { templates: { template_key: string; version: number; max_visibility: string[]; text_template: string | null }[] }).templates
    .filter((t) => t.text_template !== null && t.max_visibility.some((v) => v !== 'agent')).map((t) => `${t.template_key}@${t.version}`);
  assert.deepEqual([...c.externalTemplates].sort(), tpl.sort());
  assert.ok(!c.externalTemplates.has('exam.prediction@1') && !c.externalTemplates.has('metric.middle_circle@1'));
  assert.ok(c.contentRationale.has('high_exam_weight') && c.studentRationale.has('retest_scheduled'));
  assert.equal(c.rest.continuousMinutes, 40);
  const dir = tmpdir();
  const base = JSON.parse(JSON.stringify({ rationale_codes: { content: ['a'], about_student: ['b'] }, external_claim_templates: ['x.y@1'],
    rationale_templates: { b: ['x.y@1'] }, star_map: { timeout_ms: 3000, mastery_templates: ['x.y@1'], transfer_templates: [] },
    explain: { max_per_page: 10, timeout_ms: 1500, concurrency: 4, page_deadline_ms: 3000 }, plan: { timeout_ms: 8000 },
    rest_reminder: { continuous_minutes: 40, break_minutes: 10 }, curfew_near_minutes: 30,
    meter_defaults: { curfew_start: '22:00', curfew_end: '06:00', retained_daily_practice: 5 } }));
  const bad = (mut: (x: any) => void) => {
    const x = JSON.parse(JSON.stringify(base));
    mut(x);
    const p = join(dir, `shell-${process.pid}-${Math.random()}.json`);
    writeFileSync(p, JSON.stringify(x));
    return () => loadShellConfig(p);
  };
  assert.doesNotThrow(bad(() => undefined));
  assert.throws(bad((x) => { x.rationale_codes.about_student = ['a']; }));
  assert.throws(bad((x) => { x.external_claim_templates = ['math.node']; }));
  assert.throws(bad((x) => { x.rest_reminder.break_minutes = 50; }));
  assert.throws(bad((x) => { x.explain.max_per_page = 50; }));
  assert.throws(bad((x) => { x.rationale_templates = { a: ['x.y@1'] }; }), '内容类编码不能登记模板');
  assert.throws(bad((x) => { x.rationale_templates = { b: ['z.w@1'] }; }), '登记的模板必须在白名单里');
  assert.throws(bad((x) => { x.meter_defaults.curfew_start = '22'; }));
  assert.throws(bad((x) => { x.rest_reminder.single_instance = false; }), /已删除/, '计时已落库（0080），单实例声明不再接受');
  // H5 星图 v1：两维模板表必须是白名单子集、互不相交
  assert.throws(bad((x) => { delete x.star_map; }));
  assert.throws(bad((x) => { x.star_map.mastery_templates = ['z.w@1']; }), '知识掌握模板必须在白名单里');
  assert.throws(bad((x) => { x.star_map.transfer_templates = ['x.y@1']; }), '同一模板不能两维都算');
  assert.throws(bad((x) => { x.star_map.transfer_templates = ['z.w@1']; }), '知识迁移模板必须在白名单里');
  assert.throws(bad((x) => { x.star_map.timeout_ms = 60_000; }));
  assert.deepEqual([[...c.starMap.masteryTemplates], [...c.starMap.transferTemplates]], [['math.node_mastery@1'], ['math.node_transfer@1']]);
  // 现有模板只说做对过：可以当复测的理由，不能当“薄弱”的理由
  assert.deepEqual([...c.rationaleTemplates.keys()].sort(), ['retest_due', 'retest_scheduled']);
  assert.equal(c.explain.concurrency, 4);
  assert.equal(c.explain.pageDeadlineMs, 3000);
});

test('计量缺省值只在 config/shell.json 一处，并与迁移里写死的值一致（meter_guard_status 不返回，改函数属必停）', () => {
  const d = loadShellConfig().meterDefaults;
  const m15 = readFileSync(new URL('../../../db/migrations/0015_platform__metering_v2.up.sql', import.meta.url), 'utf8');
  const m30 = readFileSync(new URL('../../../db/migrations/0030_platform__meter_guard_status.up.sql', import.meta.url), 'utf8');
  assert.ok(m15.includes(`time '${d.curfewStart}', time '${d.curfewEnd}'`), '默认宵禁与 0015 set_time_guard 一致');
  assert.ok(m30.includes(`greatest(${d.retainedDailyPractice} - v_practice, 0)`), '每天自练次数与 0030 一致');
  // BFF 路由里不写死这些值
  const src = readFileSync(new URL('../src/http/shell-routes.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/'22:00'|'06:00'|\b5 次/.test(src));
});
