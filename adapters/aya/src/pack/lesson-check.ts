// 讲评课草稿自检与审核表（specs/lesson-authoring-check PR 1）：给写课与审课的人在本机反复跑，不发布、不写 content/lessons.json。
//
//   1. 逐节自检：每节讲评课各自按发布时同一套规则读入（src/lessons.ts 的 indexLessons：结构、讲解 DSL、台词稿、契约文字口径），
//      一节不合格不影响别的节；通过的再一起过 C9 词表（严格，与 build:lessons 同一个扫描入口）。
//      结果只有编号、摘要、条数、错误码与位置、规则编号，不含讲解文字（与构建报告同一口径，规则 8）。
//   2. 审核状态：给了审核记录时，标出每节与审核记录的关系。审核记录按“审核表”的宽松口径读：结论可以是空字符串（还没填）；
//      build:lessons 仍只认 approved / rejected。
//   3. 审核表：按 aya-lesson-reviews/1 写一份骨架，只收自检通过的讲评课，摘要填好；摘要没变的保留原结论，变了或没审过的结论留空。
//   4. 复现核对（S2 的本地版）：按 build:lessons 的同一流程在内存里重建发布包，与提交的 content/lessons.json 逐字节比对。
//   5. 引语核对（specs/compile-claim-verify PR 2）：与 build:lessons 同一个入口（src/pack/lesson-quotes.ts）。
//      对不上记这一节不合格（quote_mismatch）；无从核对（没有题面）只提示，不影响结论。
import type { LoadedPack } from "../content.ts";
import { indexLessons, LESSON_PACK_FORMAT, LESSON_PERSONAS, lessonDigest, lessonKey, lessonTexts, type LessonPersona } from "../lessons.ts";
import {
  buildLessonRelease, defaultRunnerFor, LESSON_REVIEWS_FORMAT, scanLessonTexts, serializeLessonPack,
  type GuardRunnerFor, type LessonScanHit,
} from "./lesson-release.ts";
import { checkLessonQuotes } from "./lesson-quotes.ts";

export const LESSON_CHECK_FORMAT = "aya-lesson-check/1";

/** 自检结论：通过、结构或文字不合格、C9 有命中、引语对不上题面 */
export type LessonCheckStatus = "ok" | "invalid" | "c9_hit" | "quote_mismatch";
/** 与审核记录的关系 */
export type LessonReviewState = "approved" | "pending" | "digest_mismatch" | "not_reviewed" | "content_rejected" | "persona_rejected";

export interface LessonCheckRow {
  /** `${lesson_id}@${lesson_version}`；编号或版本本身不合格时是 lessons[<序号>] */
  lesson: string;
  status: LessonCheckStatus;
  /** 这一版内容的摘要（src/lessons.ts lessonDigest）；审核记录里填的就是它 */
  digest?: string;
  steps?: number;
  lines?: Record<LessonPersona, number>;
  answers?: number;
  /** 不合格时：第一处错误（只有位置与错误码，没有讲解文字） */
  error?: string;
  /** C9 命中：文字位置与规则编号 */
  hits?: Omit<LessonScanHit, "lesson">[];
  /** 引语核对：对不上题面的文字位置（不合格）、无从核对的文字位置（只提示）；都没有时不出现 */
  quotes?: { mismatch: string[]; unverifiable: string[] };
  review?: LessonReviewState;
}

export interface LessonCheckReport {
  format: typeof LESSON_CHECK_FORMAT;
  lessons: LessonCheckRow[];
  /** 审核记录里有、草稿里没有的讲评课（build:lessons 会因此失败） */
  unknown_reviews: string[];
  lexicon_version: string;
  guard_version: string;
  ok: boolean;
}

interface SheetRow {
  lesson_id: string;
  lesson_version: string;
  digest: string;
  content_review: string;
  persona_review: string;
}
export interface ReviewSheet {
  format: typeof LESSON_REVIEWS_FORMAT;
  reviews: SheetRow[];
}

const SHEET_FIELDS = "content_review,digest,lesson_id,lesson_version,persona_review";
const SHEET_VERDICTS = ["approved", "rejected", ""];

/** 宽松读审核记录（审核表）：结构与 build:lessons 相同，结论多收一个空字符串（还没填）。不合格抛错，只报位置 */
export function parseReviewSheet(raw: unknown): ReviewSheet {
  const doc = raw as { format?: unknown; reviews?: unknown };
  if (!doc || doc.format !== LESSON_REVIEWS_FORMAT || !Array.isArray(doc.reviews)) {
    throw new Error(`审核记录不合格：format 应为 ${LESSON_REVIEWS_FORMAT}，reviews 应为数组`);
  }
  const seen = new Set<string>();
  const reviews = (doc.reviews as unknown[]).map((r, i) => {
    const where = `审核记录 reviews[${i}]`;
    if (!r || typeof r !== "object" || Object.keys(r).sort().join() !== SHEET_FIELDS) {
      throw new Error(`${where}：字段应为 lesson_id、lesson_version、digest、content_review、persona_review`);
    }
    const row = r as Record<string, unknown>;
    if (["lesson_id", "lesson_version", "digest"].some((f) => typeof row[f] !== "string")) throw new Error(`${where}：编号、版本或 digest 不合格`);
    if (!SHEET_VERDICTS.includes(row.content_review as string) || !SHEET_VERDICTS.includes(row.persona_review as string)) {
      throw new Error(`${where}：审核结论只能是 approved、rejected 或留空`);
    }
    const key = lessonKey(row.lesson_id as string, row.lesson_version as string);
    if (seen.has(key)) throw new Error(`${where}：${key} 重复`);
    seen.add(key);
    return row as unknown as SheetRow;
  });
  return { format: LESSON_REVIEWS_FORMAT, reviews };
}

function reviewStateOf(r: SheetRow | undefined, digest: string): LessonReviewState {
  if (!r) return "not_reviewed";
  if (r.digest !== digest) return "digest_mismatch";
  if (r.content_review === "" || r.persona_review === "") return "pending";
  if (r.content_review !== "approved") return "content_rejected";
  if (r.persona_review !== "approved") return "persona_rejected";
  return "approved";
}

/** 错误信息去掉单节读入时的 lessons[0] 前缀，换成这一节在草稿里的序号 */
const relocate = (msg: string, i: number) => msg.replace(/^lessons\[0\]/, `lessons[${i}]`);

/** 逐节自检。草稿外层格式不对抛错；单节的问题记在那一行，不抛错 */
export function checkLessonDraft(draft: unknown, content: LoadedPack, reviewsRaw?: unknown,
                                 runnerFor: GuardRunnerFor = defaultRunnerFor): LessonCheckReport {
  const doc = draft as { format?: unknown; lessons?: unknown };
  if (!doc || doc.format !== LESSON_PACK_FORMAT || !Array.isArray(doc.lessons)) {
    throw new Error(`讲评课草稿不合格：format 应为 ${LESSON_PACK_FORMAT}，lessons 应为数组`);
  }
  const sheet = reviewsRaw === undefined ? undefined : parseReviewSheet(reviewsRaw);
  const reviewByKey = new Map((sheet?.reviews ?? []).map((r) => [lessonKey(r.lesson_id, r.lesson_version), r]));

  const rows: LessonCheckRow[] = [];
  const valid: { row: LessonCheckRow; key: string; texts: ReturnType<typeof lessonTexts> }[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of (doc.lessons as unknown[]).entries()) {
    const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const named = typeof l.lesson_id === "string" && typeof l.lesson_version === "string";
    const key = named ? lessonKey(l.lesson_id as string, l.lesson_version as string) : `lessons[${i}]`;
    try {
      if (named && seen.has(key)) throw new Error(`lessons[${i}]（${key}）：讲评课重复（同一编号与版本出现两次）`);
      const one = indexLessons({ format: LESSON_PACK_FORMAT, lessons: [raw] }, content, "check").byRef.get(key)!;
      seen.add(key);
      const lines = { aya: 0, diandian: 0 } as Record<LessonPersona, number>;
      const answers = one.script.answers ?? [];
      const answerLines = new Set(answers.map((a) => a.line));
      for (const ln of one.script.lines) if (!answerLines.has(ln.id)) lines[LESSON_PERSONAS[ln.role]] += 1;
      const row: LessonCheckRow = {
        lesson: key, status: "ok", digest: lessonDigest(l), steps: one.dsl.steps.length, lines, answers: answers.length,
      };
      const found = checkLessonQuotes(key, one, content);
      if (found.length) {
        const parts = (o: string) => found.filter((f) => f.outcome === o).map((f) => f.part);
        row.quotes = { mismatch: parts("quote_mismatch"), unverifiable: parts("quote_unverifiable") };
        if (row.quotes.mismatch.length) row.status = "quote_mismatch";
      }
      rows.push(row);
      valid.push({ row, key, texts: lessonTexts(key, one) });
    } catch (e) {
      if (named) seen.add(key);
      rows.push({ lesson: key, status: "invalid", error: relocate((e as Error).message, i) });
    }
  }

  const { hits, lexicon, guard } = scanLessonTexts(valid.flatMap((v) => v.texts), runnerFor);
  for (const v of valid) {
    const mine = hits.filter((h) => h.lesson === v.key).map(({ lesson: _drop, ...rest }) => rest);
    if (mine.length) Object.assign(v.row, { status: "c9_hit", hits: mine });
  }
  if (sheet) {
    for (const v of valid) v.row.review = reviewStateOf(reviewByKey.get(v.key), v.row.digest!);
  }
  const draftKeys = new Set(rows.map((r) => r.lesson));
  const unknown = [...reviewByKey.keys()].filter((k) => !draftKeys.has(k)).sort();
  return {
    format: LESSON_CHECK_FORMAT, lessons: rows, unknown_reviews: unknown, lexicon_version: lexicon, guard_version: guard,
    ok: rows.every((r) => r.status === "ok") && unknown.length === 0,
  };
}

/** 审核表：只收自检通过的讲评课，按编号排序；摘要没变的保留原结论，变了或没审过的结论留空 */
export function reviewSheet(report: LessonCheckReport, reviewsRaw?: unknown): ReviewSheet {
  const old = new Map((reviewsRaw === undefined ? [] : parseReviewSheet(reviewsRaw).reviews)
    .map((r) => [lessonKey(r.lesson_id, r.lesson_version), r]));
  const reviews = report.lessons.filter((r) => r.status === "ok").map((r) => r.lesson).sort().map((key) => {
    const row = report.lessons.find((x) => x.lesson === key)!;
    const at = key.lastIndexOf("@");
    const prev = old.get(key);
    const keep = prev && prev.digest === row.digest;
    return {
      lesson_id: key.slice(0, at), lesson_version: key.slice(at + 1), digest: row.digest!,
      content_review: keep ? prev.content_review : "", persona_review: keep ? prev.persona_review : "",
    };
  });
  return { format: LESSON_REVIEWS_FORMAT, reviews };
}

/** 审核表的序列化：键按固定顺序、一格缩进、末尾换行 */
export function serializeReviewSheet(sheet: ReviewSheet): string {
  return JSON.stringify(sheet, ["format", "reviews", "lesson_id", "lesson_version", "digest", "content_review", "persona_review"], 1) + "\n";
}

export interface VerifyResult {
  ok: boolean;
  /** 不一致的地方：讲评课编号，或“发布记录” */
  differing: string[];
  /** 重建本身失败时的原因（草稿或审核记录不合格、C9 命中） */
  error?: string;
}

/** 复现核对：按 build:lessons 的同一流程重建发布包，与提交的文件逐字节比对 */
export function verifyPublished(draft: unknown, reviewsRaw: unknown, content: LoadedPack, publishedText: string,
                                runnerFor: GuardRunnerFor = defaultRunnerFor): VerifyResult {
  let rebuilt: string;
  try {
    rebuilt = serializeLessonPack(buildLessonRelease(draft, reviewsRaw, content, runnerFor).pack);
  } catch (e) {
    return { ok: false, differing: [], error: (e as Error).message.split("\n")[0]! };
  }
  if (rebuilt === publishedText) return { ok: true, differing: [] };
  let committed: { lessons?: Record<string, unknown>[]; release?: unknown } = {};
  try {
    committed = JSON.parse(publishedText) as typeof committed;
  } catch {
    return { ok: false, differing: ["整个文件（不是合法的 JSON）"] };
  }
  const fresh = JSON.parse(rebuilt) as { lessons: Record<string, unknown>[]; release: unknown };
  const byKey = (ls: Record<string, unknown>[] | undefined) =>
    new Map((Array.isArray(ls) ? ls : []).map((l) => [lessonKey(String(l.lesson_id), String(l.lesson_version)), JSON.stringify(l)]));
  const a = byKey(fresh.lessons), b = byKey(committed.lessons);
  const differing = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
  if (JSON.stringify(fresh.release) !== JSON.stringify(committed.release)) differing.push("发布记录（审核记录摘要或 C9 记录）");
  if (differing.length === 0) differing.push("整个文件（内容相同，排版不同：不是 build:lessons 写出的）");
  return { ok: false, differing };
}
