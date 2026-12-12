// 家长观察采集 PR 3（specs/sie-guardian-observation 第二节第 3、4 条、第四节第 4 条）：
// 家长建档步骤与字段字典、BFF 建档进度步骤枚举的一致性，以及原文输入的取值形状（与迁移 0076 的 1–200 字一致）。
//   - 家长版新增的四步都是 outer.g8 的家长观察原文，字典里 source_type 只有 guardian、已 live、落 insight.guardian_report.value；
//   - 四步都带“不要写身体、心理情况与学校、班级、老师名字”的提示；学生版不出现任何 outer.g8 字段；
//   - 家校沟通（periodic）只在建档首页填，不进建档步骤；
//   - 每个步骤名都在 OpenAPI 的进度步骤枚举里（库里的 onboarding_progress_step_check 由 db/tests 守）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GUARDIAN_NOTE_HINT, SCHOOL_COMMUNICATION_FIELD, STEPS, valueFor, type Step } from '../src/lib/onboarding.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const read = (p: string) => readFileSync(ROOT + p, 'utf8');

/** 从字段字典 YAML 里取一项的若干行（只认 `  - id:` 开头的块，够这里用，不引 YAML 依赖） */
function dictEntry(id: string): string {
  const blocks = read('docs/design/sie/field-dictionary.v0.9.yaml').split(/\n(?=  - id: )/);
  const hit = blocks.find((b) => b.startsWith(`  - id: ${id}\n`));
  assert.ok(hit, `字典里没有 ${id}`);
  return hit;
}

const OBS_FIELDS = ['outer.g8.study_routine', 'outer.g8.sleep_schedule', 'outer.g8.accompany_style', 'outer.g8.expectation'];
const fieldOf = (s: Step) => ('field' in s ? s.field : null);

test('家长版：可配合程度之后依次是四项家长观察原文，然后教材、考试；共 10 步', () => {
  assert.deepEqual(STEPS.guardian.map((s) => s.key),
    ['time', 'devices', 'tutoring', 'cooperation', 'routine', 'sleep', 'accompany', 'expectation', 'textbooks', 'exam']);
  const obs = STEPS.guardian.filter((s) => (fieldOf(s) ?? '').startsWith('outer.g8.') && s.key !== 'cooperation');
  assert.deepEqual(obs.map(fieldOf), OBS_FIELDS);
  for (const s of obs) {
    assert.equal(s.kind, 'text', s.key);
    if (s.kind !== 'text') continue;
    assert.equal(s.prop, 'text', s.key);
    assert.equal(s.hint, GUARDIAN_NOTE_HINT, s.key);
    assert.match(s.title, /可以跳过/, s.key);
  }
  assert.match(GUARDIAN_NOTE_HINT, /身体、心理/);
  assert.match(GUARDIAN_NOTE_HINT, /学校、班级、老师的名字/);
});

test('字典：四项与家校沟通都是家长来源、live、落 insight.guardian_report.value，家长可删', () => {
  for (const id of [...OBS_FIELDS, SCHOOL_COMMUNICATION_FIELD]) {
    const e = dictEntry(id);
    assert.match(e, /\n    source_type: \[guardian\]\n/, id);
    assert.match(e, /\n    status: live\n/, id);
    assert.match(e, /\n    storage: insight\.guardian_report\.value\n/, id);
    assert.match(e, /\n    guardian_deletable: true\n/, id);
  }
  assert.match(dictEntry(SCHOOL_COMMUNICATION_FIELD), /collect: \{ level: optional, timing: periodic \}/);
});

test('家校沟通不进建档步骤；学生版不出现任何 outer.g8 字段', () => {
  assert.ok(!STEPS.guardian.some((s) => fieldOf(s) === SCHOOL_COMMUNICATION_FIELD));
  assert.ok(!STEPS.self.some((s) => (fieldOf(s) ?? '').startsWith('outer.g8.')));
});

test('每个步骤名都在 BFF OpenAPI 的建档进度步骤枚举里', () => {
  const m = read('services/bff/openapi/onboarding.v0.yaml').match(/step: \{ type: string, enum: \[([^\]]+)\] \}/);
  assert.ok(m);
  const allowed = new Set(m[1].split(',').map((x) => x.trim()));
  for (const s of [...STEPS.self, ...STEPS.guardian]) assert.ok(allowed.has(s.key), s.key);
  assert.ok(!allowed.has('school_communication'));
});

test('原文输入：去首尾空白、截到 200 字、空的不交（库里再校验 1–200 字、无控制字符）', () => {
  const step = STEPS.guardian.find((s) => s.key === 'sleep');
  assert.ok(step);
  const form = (t: string) => { const f = new FormData(); f.set('text', t); return f; };
  assert.deepEqual(valueFor(step, form('  十点睡，六点半起  ')), { text: '十点睡，六点半起' });
  assert.equal(valueFor(step, form('   ')), null);
  assert.equal(valueFor(step, new FormData()), null);
  const long = valueFor(step, form('字'.repeat(250)));
  assert.equal((long?.['text'] as string).length, 200);
});
