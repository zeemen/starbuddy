// 讲题对话用到的词表（specs/t5-tutoring 第三节第 5 条第 4 项）：只读仓库里已有的两份真相源，不另抄一份。
//   - 人设禁语：packages/personas/forbidden/ 的 A–E、F-math 与 platform，取 method: rule 的条目（结构层的对错、指着作答、替学生说想法
//     由 chat-check.ts 自己查）；
//   - 禁用推断：docs/design/sie/forbidden-inference.v0.yaml，规范化口径同 sie_lexicon.py 的 normalize（tests/chat-check.test.ts 用词表自带的
//     正反例核对两边一致）。
// 词表里的正则是 Python 写法，这里只用到两种语言共有的语法；编译不过就拒绝启动。
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const ROOT = new URL("../../../../", import.meta.url);
export const PERSONA_FILES = ["A", "B", "C", "D", "E", "F-math", "platform"] as const;

export interface LexiconRule {
  id: string;
  re: RegExp;
}
export interface ChatLexicon {
  persona: LexiconRule[];
  inference: LexiconRule[];
}

const T2S_FROM = "聰懶惰憂鬱慮離異婚學習風覺聽動視關係濟貧窮緒專癡傻學霸渣於們會這個區裡為難課績";
const T2S_TO = "聪懒惰忧郁虑离异婚学习风觉听动视关系济贫穷绪专痴傻学霸渣于们会这个区里为难课绩";
const T2S = new Map(Array.from(T2S_FROM).map((c, i) => [c, Array.from(T2S_TO)[i]!]));

/** NFKC、去掉空白与零宽字符、常用繁体转简体 */
export function normalize(text: string): string {
  const s = text.normalize("NFKC").replace(/[\s\u200b-\u200f\u2060\ufeff]+/g, "");
  return Array.from(s, (c) => T2S.get(c) ?? c).join("");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const read = (rel: string): unknown => parse(readFileSync(new URL(rel, ROOT), "utf8"));

export function loadChatLexicon(): ChatLexicon {
  const persona = PERSONA_FILES.flatMap((f) => {
    const doc = read(`packages/personas/forbidden/${f}.yaml`) as { rules: { rule_id: string; method: string; kind?: string; literal?: boolean; pattern?: string }[] };
    return doc.rules.filter((r) => r.method === "rule" && r.pattern !== undefined)
      .map((r) => ({ id: r.rule_id, re: new RegExp(r.literal ? escapeRe(r.pattern!) : r.pattern!) }));
  });
  const sie = read("docs/design/sie/forbidden-inference.v0.yaml") as { categories: { id: string; patterns: string[] }[] };
  const inference = sie.categories.flatMap((c) => c.patterns.map((p) => ({ id: c.id, re: new RegExp(p, "i") })));
  if (persona.length === 0 || inference.length === 0) throw new Error("讲题对话的词表是空的");
  return { persona, inference };
}

/** 命中的第一条规则编号；原文与规范化文本各查一次 */
export function firstHit(rules: readonly LexiconRule[], text: string): string | null {
  const norm = normalize(text);
  return rules.find((r) => r.re.test(text) || r.re.test(norm))?.id ?? null;
}
