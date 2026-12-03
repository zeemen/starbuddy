// 道法诊断的学生端入口与做题页（specs/zhixing-diagnosis-session PR 3）的单测与静态检查：
//   - 文案：道法与数学不同的几条（入口、标题、说明、简答作答框的标签与字数）只是 {{TODO_COPY:diagnosis.politics.*}} 占位（人写人审），
//     已并入诊断文案的禁语扫描；其余沿用数学诊断的文案；
//   - 开始诊断：浏览器只传前端学科码，服务端（ops）核对后映射成 BFF 学科码；不在范围的学科不发请求；
//   - 题面视图：简答（format = text）带字数上限 max_length（只认 1–4000 的整数），别的题型不带；作答文本这里只挡到 4000，BFF 再按会话的学科收紧；
//   - 组件：简答是多行输入框，显示已写字数与上限，提交时与填空一样交文本；纯文字题面按换行分段（材料与设问）；
//   - 今日计划的道法诊断任务仍去科目页（道法版今日链接另起）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allDiagnosisCopy, DIAGNOSIS_COPY, DIAGNOSIS_ENTRY_COPY, DIAGNOSIS_POLITICS_COPY, diagnosisCopyFor } from '../src/diagnosis/copy.ts';
import { MAX_TEXT_ANSWER } from '../src/diagnosis/limits.ts';
import { pickView, type DiagnosisView } from '../src/lib/diagnosis.ts';
import { goHref } from '../src/today/orch.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('道法文案只是 {{TODO_COPY:diagnosis.politics.*}} 占位，并入禁语扫描；其余沿用数学诊断的文案', () => {
  for (const [k, v] of Object.entries(DIAGNOSIS_POLITICS_COPY)) {
    const s = typeof v === 'function' ? v(120, 4000) : v;
    assert.match(s, new RegExp(`^\\{\\{TODO_COPY:diagnosis\\.politics\\.${k}\\}\\} `), k);
    assert.ok(allDiagnosisCopy().includes(s), k);
  }
  const p = diagnosisCopyFor('politics');
  assert.equal(p.entry, DIAGNOSIS_POLITICS_COPY.entry);
  assert.equal(p.copy.heading, DIAGNOSIS_POLITICS_COPY.heading);
  assert.equal(p.copy.intro, DIAGNOSIS_POLITICS_COPY.intro);
  assert.equal(p.copy.textLabel, DIAGNOSIS_POLITICS_COPY.textLabel);
  assert.equal(p.copy.textCount?.(3, 4000), DIAGNOSIS_POLITICS_COPY.textCount(3, 4000));
  for (const k of Object.keys(DIAGNOSIS_COPY) as (keyof typeof DIAGNOSIS_COPY)[]) {
    if (k !== 'heading' && k !== 'intro') assert.equal(p.copy[k], DIAGNOSIS_COPY[k], `${k} 沿用数学`);
  }
  assert.ok(!/二次函数|数学/.test(p.copy.heading + p.copy.intro), '道法页不出现数学的标题与说明');
  const m = diagnosisCopyFor('math');
  assert.ok(m.copy === DIAGNOSIS_COPY, '数学沿用原文案对象');
  assert.equal(m.entry, DIAGNOSIS_ENTRY_COPY.entry);
  assert.equal(m.copy.textLabel, undefined);
});

test('开始诊断：前端学科码在服务端映射成 BFF 学科码；不在范围的学科不发请求', async () => {
  const ops = code(read('src/diagnosis/ops.ts'));
  assert.match(ops, /if \(!who \|\| !isUuid\(student\) \|\| !isDiagnosisSubject\(subject\) \|\| !isKey\(key\)\) return \{ ok: false \};\n\s+const r = await startDiagnosis\(who, student, DIAGNOSIS_BFF_SUBJECT\[subject\], key\);/);
  assert.match(code(read('src/lib/diagnosis.ts')), /call<\{ session_id: string; status: string \}>\(account, student, 'POST', '', \{ subject, idempotency_key: key \}\)/);
  assert.match(code(read('src/diagnosis/DiagnosisStudent.tsx')), /start: \(\) => startDiagnosisAction\(csrf, student, subject, crypto\.randomUUID\(\)\),/);
  assert.match(code(read('src/app/dev/diagnosis/actions.ts')), /return startOp\(await account\(csrf\), student, 'math', key\);/);
  const saved = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
  try {
    const { startOp } = await import('../src/diagnosis/ops.ts');
    const who = { token: 'a'.repeat(64), csrf: 'b'.repeat(64) };
    for (const s of ['chinese', 'aya', 'zhixing', 'POLITICS', '']) {
      assert.deepEqual(await startOp(who, '59000000-0000-4000-8000-0000000000c1', s, '4ebe4691-a717-4d45-b99a-b60e25640271'), { ok: false }, s);
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = saved;
  }
});

test('题面视图：简答带字数上限（只认 1–4000 的整数），别的题型不带；作答文本只挡到 4000', () => {
  const view = (item: Record<string, unknown>) => ({
    session_id: 's', status: 'active', elapsed_sec: 0, time_budget_sec: 2100, item_count: 0, item_limit: 8, process_tasks: false,
    step: { seq: 1, kind: 'adaptive', probe_recorded: true, step_elapsed_sec: 0, item },
  }) as unknown as DiagnosisView;
  assert.deepEqual(pickView(view({ format: 'text', stem: '材料\n设问', max_length: 4000, item_id: 'x' })).step?.item,
                   { format: 'text', stem: '材料\n设问', max_length: 4000 });
  assert.equal(pickView(view({ format: 'text', stem: 'q', max_length: 300 })).step?.item.max_length, 300);
  for (const bad of [0, 4001, 1.5, '300', null]) {
    assert.ok(!('max_length' in pickView(view({ format: 'text', stem: 'q', max_length: bad })).step!.item), String(bad));
  }
  assert.ok(!('max_length' in pickView(view({ format: 'fill', stem: 'q', max_length: 200 })).step!.item), '只有简答带上限');
  assert.equal(MAX_TEXT_ANSWER, 4000);
  assert.match(code(read('src/diagnosis/ops.ts')), /o\['text'\]\.length > 0 && o\['text'\]\.length <= MAX_TEXT_ANSWER;/);
});

test('组件：简答是多行输入框（上限来自题面视图、显示字数），提交与填空一样交文本；纯文字题面按换行分段', () => {
  const d = code(read('src/diagnosis/Diagnosis.tsx'));
  assert.match(d, /export function Diagnosis\(\{ api, copy: C = DIAGNOSIS_COPY \}: \{ api: DiagnosisApi; copy\?: DiagnosisCopy \}\)/);
  assert.match(d, /const textMax = step\?\.item\.max_length \?\? MAX_TEXT_ANSWER;/);
  assert.match(d, /<textarea id=\{ids\.answer\} rows=\{8\} value=\{text\} maxLength=\{textMax\} aria-describedby=\{ids\.count\}/);
  assert.match(d, /<span id=\{ids\.count\} className="muted" data-testid="diagnosis-text-count">/);
  assert.match(d, /\(text\.length, textMax\)/);
  assert.match(d, /step\.item\.format === 'fill' \|\| step\.item\.format === 'text' \? \(text\.trim\(\) \? \{ text: text\.trim\(\) \} : null\)/);
  assert.match(d, /step\.item\.stem\.split\('\\n'\)\.map\(\(para, i\) => <p key=\{i\}>\{para\}<\/p>\)/);
  // 数学填空照旧 200 字
  assert.match(d, /<input id=\{ids\.answer\} type="text" value=\{text\} maxLength=\{200\} autoComplete="off"/);
  // 客户端组件不引用服务端模块（上限常量放在不引用任何服务端模块的 limits.ts）
  assert.ok(!/from '\.\.\/lib\/diagnosis\.ts'/.test(d.replace(/import type [^;]+;/g, '')), '组件只按类型引用 BFF 客户端');
  assert.ok(!/^import (?!type)/m.test(read('src/diagnosis/limits.ts')), 'limits.ts 不引用任何模块');
});

test('今日计划：道法的诊断任务仍去科目页（道法版今日链接另起）', () => {
  const S = '59000000-0000-4000-8000-0000000000c1';
  const env = { STARBUDDY_ENV: 'test', STARBUDDY_DIAGNOSIS_UI: 'diagnosis' };
  assert.equal(goHref(S, { source: 'plan', subject: 'politics', entry_id: null, kind: 'diagnose' }, env), `/s/${S}/learn/politics`);
  assert.equal(goHref(S, { source: 'plan', subject: 'math', entry_id: null, kind: 'diagnose' }, env), `/s/${S}/learn/math/diagnosis`);
});
