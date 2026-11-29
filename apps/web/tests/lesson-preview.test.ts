// 讲评课草稿预览（specs/lesson-preview-dev）：读草稿、本地来源、播放组件的来源参数、开发页的关。全部合成数据（规则 8）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePreviewDraft, PREVIEW_DRAFT_FORMAT, PREVIEW_MAX_BYTES, PREVIEW_QUESTIONS, previewSource, type PreviewRow } from '../src/lesson/preview.ts';
import { migrateStageDsl, migrateStageScript } from '../../../packages/stage/src/index.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const lesson = (id: string, opts: { say2?: string } = {}) => ({
  lesson_id: id, lesson_version: '0.1.0', skill_node: 'aya:syn-node', item_ref: 'aya:syn-item',
  dsl: {
    dsl_version: '0.3.0', title: '（合成）讲评课', canvas: { width: 960, height: 440 }, roles: ['teacher', 'buddy'], narrated: true,
    steps: [
      { id: 's1', say: 'l1', actions: [{ type: 'speaker', role: 'teacher' }, { type: 'write_text', id: 't1', x: 40, y: 64, text: '（合成）第一行' }] },
      { id: 's2', say: opts.say2 ?? 'l2', actions: [{ type: 'speaker', role: 'buddy' }] },
    ],
  },
  script: {
    dsl_version: '0.3.0',
    lines: [
      { id: 'l1', role: 'teacher', text: '（合成台词）先看第一行。' },
      { id: 'l2', role: 'buddy', text: '（合成台词）我也来看看。' },
      { id: 'a1', role: 'teacher', text: '（合成答疑）因为这样写清楚。' },
    ],
    answers: [{ step: 's1', intent: 'why_step', line: 'a1' }],
  },
});
const draft = (...lessons: unknown[]) => JSON.stringify({ format: PREVIEW_DRAFT_FORMAT, lessons });
const okRow = (r: PreviewRow) => {
  assert.equal(r.status, 'ok');
  return r as Extract<PreviewRow, { status: 'ok' }>;
};

test('读草稿：逐节读入，一节坏课不影响别的节；坏课只给错误码与位置；整份不合格时不收', () => {
  const r = parsePreviewDraft(draft(lesson('syn.lesson.ok'), lesson('syn.lesson.bad', { say2: 'l9' }), { title: 'x' }));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.lessons.map((l) => [l.key, l.status]), [['syn.lesson.ok@0.1.0', 'ok'], ['syn.lesson.bad@0.1.0', 'invalid'], ['lessons[2]', 'invalid']]);
  const ok = okRow(r.lessons[0]!);
  assert.deepEqual([ok.title, ok.steps, ok.answers], ['（合成）讲评课', 2, 1]);
  const bad = r.lessons[1]!;
  assert.ok(bad.status === 'invalid' && bad.errors.length > 0 && bad.errors.every((e) => /^[a-z_]+( @ (dsl|script)\b.*)?$/.test(e)), JSON.stringify(bad));
  assert.ok(bad.status === 'invalid' && !bad.errors.join().includes('合成'), '错误里不带讲解文字');
  assert.deepEqual(parsePreviewDraft('{'), { ok: false, error: 'not_json' });
  assert.deepEqual(parsePreviewDraft(JSON.stringify({ format: 'aya-lesson-pack/2', lessons: [] })), { ok: false, error: 'format' });
  assert.deepEqual(parsePreviewDraft(JSON.stringify({ format: PREVIEW_DRAFT_FORMAT })), { ok: false, error: 'format' });
  assert.deepEqual(parsePreviewDraft(' '.repeat(PREVIEW_MAX_BYTES + 1)), { ok: false, error: 'too_large' });
});

test('打开：与阿鸦同一规则，只下发步骤引用的字幕台词，不下发答疑台词；播放组件能照常读入', async () => {
  const r = parsePreviewDraft(draft(lesson('syn.lesson.ok')));
  assert.ok(r.ok);
  if (!r.ok) return;
  const out = await previewSource(okRow(r.lessons[0]!)).open('k');
  assert.equal(out.kind, 'open');
  if (out.kind !== 'open') return;
  const script = out.view.script as { lines: { id: string }[] };
  assert.deepEqual(script.lines.map((l) => l.id), ['l1', 'l2']);
  assert.equal(out.view.questionsLeft, PREVIEW_QUESTIONS);
  const d = migrateStageDsl(out.view.dsl);
  assert.ok(d.ok && migrateStageScript(d.dsl, out.view.script).ok, '下发的讲解与台词稿经正式页面同一套入口读入');
});

test('提问：校验提问对象 → 回放到的那一步 → 只取预制答疑；没有就给兜底；对象不合法按 invalid', async () => {
  const r = parsePreviewDraft(draft(lesson('syn.lesson.ok')));
  assert.ok(r.ok);
  if (!r.ok) return;
  const src = previewSource(okRow(r.lessons[0]!));
  assert.deepEqual(await src.ask('preview', { cursor: 1, anchor: { kind: 'step', id: 's1' }, intent: 'why_step' }, 'k'),
    { kind: 'ask', view: { kind: 'answered', text: '（合成答疑）因为这样写清楚。', questionsLeft: PREVIEW_QUESTIONS } });
  // 指着第 1 步写上去的元素，在第 2 步问：回放到写它的那一步（s1），取到同一句
  assert.equal((await src.ask('preview', { cursor: 2, anchor: { kind: 'element', id: 't1' }, intent: 'why_step' }, 'k')).kind, 'ask');
  assert.deepEqual(await src.ask('preview', { cursor: 2, anchor: { kind: 'step', id: 's2' }, intent: 'why_step' }, 'k'),
    { kind: 'ask', view: { kind: 'no_answer', reason: 'not_available', questionsLeft: PREVIEW_QUESTIONS } });
  assert.deepEqual(await src.ask('preview', { cursor: 1, anchor: { kind: 'step', id: 's2' }, intent: 'what_is' }, 'k'),
    { kind: 'error', error: 'invalid' }, '还没讲到的一步不能问');
});

test('播放组件：不传来源时仍走 server action；传来源时打开与提问都经来源；预览不连 BFF、不写存储', () => {
  const player = code(read('src/lesson/LessonPlayer.tsx'));
  assert.match(player, /open: \(key\) => openLessonAction\(csrf, student, subject, lesson!, key\)/);
  assert.match(player, /ask: \(ticket, input, key\) => askLessonAction\(csrf, student, subject, ticket, input, key\)/);
  assert.match(player, /const source: LessonSource = injected \?\? \{/);
  assert.match(player, /await source\.open\(openKey\.current\)/);
  assert.match(player, /await ask\(ticket, input, a\.key\)/);
  assert.equal(player.match(/askLessonAction\(/g)?.length, 1);
  for (const f of ['src/lesson/LessonPreview.tsx', 'src/lesson/preview.ts', 'src/app/dev/lesson-preview/page.dev.tsx']) {
    const t = code(read(f));
    for (const bad of [/\bfetch\(/, /localStorage|sessionStorage|indexedDB|document\.cookie/, /Action\(/, /lesson-api/, /\bteach\b/]) {
      assert.ok(!bad.test(t), `${f}: ${bad}`);
    }
  }
  // 预览组件只把本机来源交给播放组件，不带学生、学科与会话
  assert.match(code(read('src/lesson/LessonPreview.tsx')), /<LessonPlayer key=\{picked\} source=\{previewSource\(row\)\} \/>/);
});

test('开发页的关：文件名 page.dev.tsx；运行时先核对环境与本机 Host，不读会话', () => {
  const page = code(read('src/app/dev/lesson-preview/page.dev.tsx'));
  assert.ok(page.indexOf("devRuntimeAllowed((await headers()).get('host'))") < page.indexOf('<LessonPreview'));
  assert.match(page, /notFound\(\)/);
  assert.ok(!/session|cookies\(|requireOwnStudent/.test(page));
});
