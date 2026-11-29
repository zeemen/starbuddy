// 讲评课草稿预览（specs/lesson-preview-dev）：读本机草稿（aya-lesson-pack/1），逐节用 packages/stage 的同一套入口读入，给播放组件一个本地来源。
// 只在浏览器内存里算：不连 BFF、不接 teach、不计量、不落库、不写浏览器存储。只给开发页 /dev/lesson-preview 用。
//   - 只查讲解 DSL 与台词稿能不能播放；节点与题目、契约文字口径、C9 词表、人设检查以 check:lessons 与人设自检为准；
//   - 打开：与阿鸦打开讲评课同一规则（adapters/aya/src/methods/teach.ts 的 teachLessonOpen），只下发步骤引用的字幕台词，不下发答疑台词；
//   - 提问：与阿鸦答疑同一规则，校验提问对象 → 回放到的那一步 → 只取台词稿里的预制答疑（answerFor）；没有就给兜底；
//   - 不模拟：计量与额度、每节提问上限、票据、学生提交前的答案守门。
import {
  answerFor, migrateStageDsl, migrateStageScript, replayCursor, validateStageQuestion,
  type ValidatedStageDsl, type ValidatedStageScript,
} from '../../../../packages/stage/src/index.ts';
import type { AskInput, AskOutcome, OpenOutcome } from './actions.ts';
import type { LessonSource } from './LessonPlayer.tsx';

export const PREVIEW_DRAFT_FORMAT = 'aya-lesson-pack/1';
/** 草稿文件大小上限（字节） */
export const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
/** 预览不模拟提问上限：播放组件显示的剩余次数固定为这个数 */
export const PREVIEW_QUESTIONS = 20;
/** 预览的“票据”：只是占位，不是 BFF 封装的票据 */
const PREVIEW_TICKET = 'preview';

export type PreviewRow =
  | { key: string; status: 'ok'; title: string; steps: number; answers: number; dsl: ValidatedStageDsl; script: ValidatedStageScript }
  | { key: string; status: 'invalid'; errors: string[] };

export type PreviewDraft = { ok: true; lessons: PreviewRow[] } | { ok: false; error: 'too_large' | 'not_json' | 'format' };

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const codes = (errors: readonly { path: string; code: string }[]) => errors.slice(0, 5).map((e) => `${e.code}${e.path ? ` @ ${e.path}` : ''}`);

/** 读草稿：文件过大、不是 JSON、格式不对整份不收；单节不合格只记在那一行 */
export function parsePreviewDraft(text: string): PreviewDraft {
  if (new TextEncoder().encode(text).length > PREVIEW_MAX_BYTES) return { ok: false, error: 'too_large' };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!isRecord(doc) || doc['format'] !== PREVIEW_DRAFT_FORMAT || !Array.isArray(doc['lessons'])) return { ok: false, error: 'format' };
  const lessons = (doc['lessons'] as unknown[]).map((raw, i): PreviewRow => {
    const l = isRecord(raw) ? raw : {};
    const named = typeof l['lesson_id'] === 'string' && typeof l['lesson_version'] === 'string';
    const key = named ? `${l['lesson_id'] as string}@${l['lesson_version'] as string}` : `lessons[${i}]`;
    const d = migrateStageDsl(l['dsl']);
    if (!d.ok) return { key, status: 'invalid', errors: codes(d.errors.map((e) => ({ ...e, path: `dsl${e.path ? `.${e.path}` : ''}` }))) };
    const s = migrateStageScript(d.dsl, l['script']);
    if (!s.ok) return { key, status: 'invalid', errors: codes(s.errors.map((e) => ({ ...e, path: `script${e.path ? `.${e.path}` : ''}` }))) };
    return { key, status: 'ok', title: d.dsl.title, steps: d.dsl.steps.length, answers: s.script.answers?.length ?? 0, dsl: d.dsl, script: s.script };
  });
  return { ok: true, lessons };
}

/** 一节讲评课的本地来源：打开只下发字幕台词；提问只取预制答疑 */
export function previewSource(row: Extract<PreviewRow, { status: 'ok' }>): LessonSource {
  const { dsl, script } = row;
  const said = new Set(dsl.steps.map((st) => st.say).filter((x): x is string => x !== undefined));
  return {
    open: async (): Promise<OpenOutcome> => ({
      kind: 'open',
      view: {
        dsl: JSON.parse(JSON.stringify(dsl)) as unknown,
        script: { dsl_version: dsl.dsl_version, lines: script.lines.filter((l) => said.has(l.id)).map((l) => ({ id: l.id, role: l.role, text: l.text })) },
        ticket: PREVIEW_TICKET,
        questionsLeft: PREVIEW_QUESTIONS,
      },
    }),
    ask: async (_ticket: string, input: AskInput): Promise<AskOutcome> => {
      const checked = validateStageQuestion(dsl, { dsl_version: dsl.dsl_version, cursor: input.cursor, anchor: input.anchor, intent: input.intent });
      if (!checked.ok) return { kind: 'error', error: 'invalid' };
      const stepId = dsl.steps[replayCursor(dsl, checked.question)]!.id;
      const line = answerFor(dsl, script, stepId, input.intent);
      return line
        ? { kind: 'ask', view: { kind: 'answered', text: line.text, questionsLeft: PREVIEW_QUESTIONS } }
        : { kind: 'ask', view: { kind: 'no_answer', reason: 'not_available', questionsLeft: PREVIEW_QUESTIONS } };
    },
  };
}
