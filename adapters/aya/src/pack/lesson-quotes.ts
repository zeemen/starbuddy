// 讲评课引语核对（specs/compile-claim-verify 第四节，PR 2）：台词稿每一行与板书原文里引号之间的文字，
// 必须是这节课所讲那道题（item_ref）题面的原文。借鉴 DeepTutor lesson_evidence 的 SourceQuoteMismatch 规则，不引代码。
//   - 只查引语，不查数字（讲评课要写演算过程，中间结果本来就不在题面里）；
//   - 原文：那道题的题干 stem 与选项 option_content 的纯文字（runsPlain）。题面来自传入的内容包；
//   - 两边都做 NFKC 规范化、去掉空白，引语是题面某段文字的子串才算核对上；单个字符的引语不算（字母记号之类）；
//   - 结果三种：核对上；对不上（quote_mismatch：这道题有题面，引语不在里面）；无从核对（quote_unverifiable：没有 item_ref 或那道题没有题面）。
// 结果只有讲评课编号与文字位置（line:<台词编号> / board:<序号>），不含引语与讲解原文（与 C9 同一口径，规则 8）。
import type { LoadedPack } from "../content.ts";
import { lessonTexts, type Lesson } from "../lessons.ts";
import { runsPlain } from "../rich-text.ts";

export type QuoteOutcome = "quote_mismatch" | "quote_unverifiable";

export interface QuoteFinding {
  lesson: string;
  /** 文字位置：line:<台词编号> 或 board:<序号> */
  part: string;
  outcome: QuoteOutcome;
}

const QUOTES = [/“([^”]*)”/g, /「([^」]*)」/g, /『([^』]*)』/g, /‘([^’]*)’/g, /"([^"\n]*)"/g];

/** NFKC（全角转半角）并去掉全部空白 */
export const normQuote = (s: string): string => s.normalize("NFKC").replace(/\s+/gu, "");

/** 一段文字里的引语（规范化后）；空的、单个字符的不算 */
export function quotesIn(text: string): string[] {
  const t = text.normalize("NFKC");
  const out: string[] = [];
  for (const re of QUOTES) {
    for (const m of t.matchAll(re)) {
      const q = normQuote(m[1]!);
      if ([...q].length > 1) out.push(q);
    }
  }
  return out;
}

/** 这道题题面的原文（规范化后）：题干每段、每个选项；没有题面时为 undefined */
export function itemSourceTexts(content: LoadedPack, itemId: string | undefined): string[] | undefined {
  const it = itemId === undefined ? undefined : content.itemById.get(itemId);
  if (!it?.stem) return undefined;
  return [...it.stem.map((p) => p.runs), ...Object.values(it.option_content ?? {})].map((runs) => normQuote(runsPlain(runs)));
}

/** 一节讲评课的引语核对结果：只列对不上与无从核对的文字位置（每处文字至多一条，对不上优先） */
export function checkLessonQuotes(key: string, lesson: Pick<Lesson, "dsl" | "script" | "itemId">, content: LoadedPack): QuoteFinding[] {
  const source = itemSourceTexts(content, lesson.itemId);
  const out: QuoteFinding[] = [];
  for (const t of lessonTexts(key, lesson)) {
    const quotes = quotesIn(t.text);
    if (quotes.length === 0) continue;
    if (source === undefined) out.push({ lesson: key, part: t.part, outcome: "quote_unverifiable" });
    else if (quotes.some((q) => !source.some((s) => s.includes(q)))) out.push({ lesson: key, part: t.part, outcome: "quote_mismatch" });
  }
  return out;
}
