// 自适应诊断（SIE-02a；道法见 specs/zhixing-diagnosis-session PR 2）BFF 的单测：请求体白名单与前端视图裁剪（不连库）。全部合成数据。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { classify } from '../src/diagnosis/learning-client.ts';
import { DIAGNOSIS_SUBJECTS, MAX_TEXT, parseAbandon, parseAnswer, parsePause, parseProbe, parseStart, probeKeyFor, publicView } from '../src/diagnosis/service.ts';

const k = () => randomUUID();

test('开始：只收 subject = aya 或 zhixing 与小写 UUIDv4 幂等键，多一个键都不收', () => {
  assert.deepEqual(DIAGNOSIS_SUBJECTS, ['aya', 'zhixing']);
  for (const subject of ['aya', 'zhixing']) {
    assert.deepEqual(parseStart({ subject, idempotency_key: '0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3' }),
                     { subject, idempotency_key: '0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3' });
  }
  for (const b of [{ subject: 'wenli', idempotency_key: k() }, { subject: 'echo', idempotency_key: k() }, { subject: 'chinese', idempotency_key: k() },
                   { subject: 'Zhixing', idempotency_key: k() }, { subject: ['zhixing'], idempotency_key: k() }, { subject: null, idempotency_key: k() },
                   { subject: 'aya' }, { subject: 'aya', idempotency_key: 'x' },
                   { subject: 'aya', idempotency_key: k().toUpperCase() }, { subject: 'aya', idempotency_key: k(), grade: 9 }]) {
    assert.equal(parseStart(b as Record<string, unknown>), null, JSON.stringify(b));
  }
});

test('作答：text 或 choice 二选一；过程说明是可选字符串；用时 0–7200 整数', () => {
  const ok = parseAnswer({ seq: 3, answer: { choice: ['A'] }, elapsed_sec: 40, idempotency_key: k() });
  assert.ok(ok && 'choice' in ok.answer && ok.work === undefined);
  assert.ok(parseAnswer({ seq: 3, answer: { text: '2,3' }, elapsed_sec: 0, idempotency_key: k(), work: '合成过程' })?.work);
  for (const b of [
    { seq: 3, answer: { choice: ['A'], text: '1' }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { choice: ['A', 'A'] }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { choice: [] }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { text: '' }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { text: 'x'.repeat(4001) }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { text: '   ' }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { text: 3 }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 0, answer: { text: '1' }, elapsed_sec: 40, idempotency_key: k() },
    { seq: 3, answer: { text: '1' }, elapsed_sec: 7201, idempotency_key: k() },
    { seq: 3, answer: { text: '1' }, elapsed_sec: 1.5, idempotency_key: k() },
    { seq: 3, answer: { text: '1' }, elapsed_sec: 5, idempotency_key: k(), work: '' },
    { seq: 3, answer: { text: '1' }, elapsed_sec: 5, idempotency_key: k(), verdict: 'correct' },
  ]) assert.equal(parseAnswer(b as Record<string, unknown>), null, JSON.stringify(b));
  // 解析按最宽的上限（道法简答 4000 字，含）；数学填空的 200 字在核对会话归属后按会话学科收紧（集成测试）
  assert.deepEqual(MAX_TEXT, { aya: 200, zhixing: 4000 });
  assert.ok(parseAnswer({ seq: 3, answer: { text: '字'.repeat(4000) }, elapsed_sec: 40, idempotency_key: k() }));
  assert.ok(parseAnswer({ seq: 3, answer: { text: 'x'.repeat(201) }, elapsed_sec: 40, idempotency_key: k() }));
});

test('探针、暂停、放弃的请求体', () => {
  assert.ok(parseProbe({ seq: 1, prediction: 'unsure', asked_at: '2026-10-10T09:00:00+08:00', idempotency_key: k() }));
  assert.equal(parseProbe({ seq: 1, prediction: 'maybe', asked_at: '2026-10-10T09:00:00+08:00', idempotency_key: k() }), null);
  assert.equal(parseProbe({ seq: 1, prediction: 'yes', asked_at: '2026-10-10 09:00', idempotency_key: k() }), null);
  assert.deepEqual(parsePause({ idempotency_key: '0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3' }),
                   { seq: null, step_elapsed_sec: null, idempotency_key: '0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3' });
  assert.equal(parsePause({ idempotency_key: k(), seq: 2, step_elapsed_sec: -1 }), null);
  assert.ok(parseAbandon({ idempotency_key: k() }));
  assert.equal(parseAbandon({ idempotency_key: k(), reason: 'bored' }), null);
});

test('前端视图：去掉题号、额度占用、状态机内部状态；选项只留键与文字', () => {
  const v = publicView({
    session_id: 's', status: 'active', state: 'probing', usage_id: 'u', elapsed_sec: 30, time_budget_sec: 2100, item_count: 1, item_limit: 20,
    process_tasks: false,
    step: { seq: 2, kind: 'adaptive', subject: 'aya', item_id: 'Q-FUN-U01-T-002', probe_recorded: false, step_elapsed_sec: 0,
            item: { format: 'single', stem: '合成题面', options: [{ key: 'A', text: '甲', answer: true } as never] } },
  });
  const raw = JSON.stringify(v);
  assert.ok(!/Q-FUN|usage|probing|answer|subject/.test(raw), raw);
  assert.deepEqual((v['step'] as { item: { options: unknown[] } }).item.options, [{ key: 'A', text: '甲' }]);
  assert.equal(v['process_tasks'], false);
  assert.ok(!('max_length' in (v['step'] as { item: object }).item));
});

test('前端视图：道法简答带作答字数上限，不带选项、题号、学科', () => {
  const v = publicView({
    session_id: 's', status: 'active', state: 'presented', usage_id: 'u', elapsed_sec: 0, time_budget_sec: 2100, item_count: 0, item_limit: 8,
    process_tasks: false,
    step: { seq: 1, kind: 'adaptive', subject: 'zhixing', item_id: 'synthetic-m3-01', probe_recorded: false, step_elapsed_sec: 0,
            item: { format: 'text', stem: '合成材料与设问', max_length: 4000 } },
  });
  assert.deepEqual((v['step'] as { item: unknown }).item, { format: 'text', stem: '合成材料与设问', max_length: 4000 });
  assert.ok(!/synthetic-m3|zhixing|usage/.test(JSON.stringify(v)));
  // 选择题即使上游多给了 max_length 也不转（只有简答才有）
  const c = publicView({
    session_id: 's', status: 'active', state: 'presented', usage_id: 'u', elapsed_sec: 0, time_budget_sec: 2100, item_count: 0, item_limit: 20,
    process_tasks: false,
    step: { seq: 1, kind: 'adaptive', subject: 'aya', item_id: 'q', probe_recorded: false, step_elapsed_sec: 0,
            item: { format: 'single', stem: 's', options: [{ key: 'A', text: '甲' }], max_length: 9 } },
  });
  assert.ok(!('max_length' in (c['step'] as { item: object }).item));
});

test('探针幂等键由（会话、序号）派生：同一步同一个键，换一步或换会话就不同（安全审查 S3）', () => {
  const s1 = randomUUID();
  assert.equal(probeKeyFor(s1, 3), probeKeyFor(s1, 3));
  assert.notEqual(probeKeyFor(s1, 3), probeKeyFor(s1, 4));
  assert.notEqual(probeKeyFor(s1, 3), probeKeyFor(randomUUID(), 3));
  assert.match(probeKeyFor(s1, 3), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('学习服务响应分类：5xx、429、retryable 是结果未知；4xx 是确定失败', () => {
  assert.equal(classify(500, { code: 'INTERNAL' }, false).kind, 'unknown');
  assert.equal(classify(503, { code: 'BUSY', retryable: true }, false).kind, 'unknown');
  assert.equal(classify(409, { code: 'STEP_NOT_CURRENT' }, false).kind, 'failure');
  assert.equal(classify(422, { code: 'INVALID_ANSWER', retryable: true }, false).kind, 'unknown');
  assert.equal(classify(200, {}, true).kind, 'ok');
});

test('OpenAPI 与代码一致：前端视图与作答响应的键', () => {
  const y = readFileSync(new URL('../openapi/diagnosis.v0.yaml', import.meta.url), 'utf8');
  assert.match(y, /required: \[session_id, status, elapsed_sec, time_budget_sec, item_count, item_limit, process_tasks, step\]/);
  assert.match(y, /reason = curfew/);
  assert.match(y, /required: \[seq, kind, item, probe_recorded, step_elapsed_sec\]/);
  assert.match(y, /subject: \{ enum: \[aya, zhixing\]/);
  assert.match(y, /format: \{ enum: \[single, multi, fill, text\] \}/);
  assert.match(y, /text: \{ type: string, minLength: 1, maxLength: 4000 \}/);
  assert.match(y, /max_length: \{ type: integer, minimum: 1, maximum: 4000/);
  assert.ok(!/item_id|node_id|reason_code|verdict/.test(y.split('components:')[1]!.split('responses:')[0]!.replace(/description:.*$/gm, '')));
});
