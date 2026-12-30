// 旧题库的题干与选项 → 受限富文本（specs/aya-item-stems）。只在生成内容包时用，纯函数、确定性。
//
// 旧题库写法：`$…$` 之间是 LaTeX，其余是文字，`**…**` 是强调，换行分段。平台只收受限富文本（src/rich-text.ts），前端又只认一张命令表
// （apps/web src/lib/rich-item.ts 的 LATEX_COMMANDS），公式里有一个认不出的命令，整道题就退回显示 LaTeX 源码。所以这里把
// 平台排不出的写法换成等价写法；换不了的抛错、不生成内容包，不留到运行时。
import type { RichInline, RichParagraph } from "../rich-text.ts";

/** 公式里平台排不出、换成普通文字的记号（只在花括号外；花括号里出现就报错） */
const TO_TEXT: Record<string, string> = { odot: "⊙", square: "□", sum: "Σ", leftrightarrow: "↔" };
const BLANK = "____";

/** 一段 LaTeX → 公式与文字片段 */
export function convertMath(source: string, where: string): RichInline[] {
  let s = source
    // 度：平台把 ^\circ 排成“^(°)”，统一写成 \degree
    .replace(/℃/g, "\\degree\\mathrm{C}")
    .replace(/°|\^\s*(?:\{\s*\\circ\s*\}|\\circ(?![A-Za-z]))/g, "\\degree")
    .replace(/\\degree(?=[A-Za-z])/g, "\\degree ")
    // 三角函数名平台不认：写成 \mathrm{sin}，排出来同样是 sin
    .replace(/\\(arctan|sin|cos|tan)(?![A-Za-z])/g, (_m, f: string) => `\\mathrm{${f}}`)
    // 上划线与循环点：平台会把 \bar 整个丢掉（x̄ 变成 x），换成带组合符号的文字
    .replace(/\\bar\s*(?:\{([A-Za-z])\}|([A-Za-z]))/g, (_m, a?: string, b?: string) => `${a ?? b}\u0304`)
    .replace(/\\dot\s*(?:\{(\d)\}|(\d))/g, (_m, a?: string, b?: string) => `${a ?? b}\u0307`);
  // \text{厘米} 这类中文：去掉外壳，下面按文字切出来
  s = s.replace(/\\text\{([^{}]*[^\x20-\x7E][^{}]*)\}/g, "$1");
  const out: RichInline[] = [];
  let math = "";
  let depth = 0;
  const pushText = (t: string) => {
    const last = out.at(-1);
    if (last?.type === "text") last.text += t;
    else out.push({ type: "text", text: t });
  };
  const flush = () => {
    // 切开后留在两端的空格（含 `\ `）没有意义
    const m = math.replace(/^(?:\s|\\ )+/, "").replace(/(?:\\ |\s)+$/, "");
    if (m !== "") out.push({ type: "math", latex: m });
    math = "";
  };
  for (let i = 0; i < s.length; ) {
    const cmd = /^\\([A-Za-z]+)\s*/.exec(s.slice(i));
    const name = cmd?.[1];
    if (name !== undefined && Object.hasOwn(TO_TEXT, name)) {
      if (depth > 0) throw new Error(`${where} 的公式把 \\${name} 写在花括号里，请在修改清单里改写：${source}`);
      flush();
      pushText(TO_TEXT[name]!);
      i += cmd![0].length;
      continue;
    }
    if (cmd) {
      math += cmd[0];
      i += cmd[0].length;
      continue;
    }
    const c = String.fromCodePoint(s.codePointAt(i)!);
    // 组合符号跟着前一个字符一起切成文字
    const combined = /^[A-Za-z0-9][\u0304\u0307]/.exec(s.slice(i));
    if (combined || !/^[\x20-\x7E]$/.test(c)) {
      if (depth > 0) throw new Error(`${where} 的公式在花括号里有平台排不出的字符，请在修改清单里改写：${source}`);
      flush();
      pushText(combined ? combined[0] : c);
      i += (combined ? combined[0] : c).length;
      continue;
    }
    if (c === "\\") {
      math += s.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") depth--;
    math += c;
    i++;
  }
  flush();
  return out;
}

/** 一行旧写法 → 片段 */
export function convertRuns(line: string, where: string): RichInline[] {
  const parts = line.replace(/\*\*/g, "").split("$");
  if (parts.length % 2 === 0) throw new Error(`${where} 的 $ 不成对`);
  const out: RichInline[] = [];
  parts.forEach((p, i) => {
    if (p === "") return;
    const runs: RichInline[] = i % 2 === 1 ? convertMath(p, where) : [{ type: "text", text: p.replace(/_{2,}/g, BLANK) }];
    for (const r of runs) {
      const last = out.at(-1);
      if (r.type === "text" && last?.type === "text") last.text += r.text;
      else out.push(r);
    }
  });
  return out;
}

/** 题干（可多段）→ 段落 */
export function convertStem(stem: string, where: string): RichParagraph[] {
  return stem.split(/\n+/).map((l) => l.trim()).filter((l) => l !== "").map((l) => ({ type: "paragraph", runs: convertRuns(l, where) }));
}

/** 题干里给教研分类用的标签（“【复测】”“（延迟复测：请独立写出每一步依据）”“【切片① 读懂规则】”）。用途另存在 usage 里，学生不需要看到 */
const STEM_TAG = /【(?:复测|迁移|训练|限时挑战|母题变式 · [^】]*|切片[①-⑨] [^】]*)】\s*|（(?:延迟复测|复测|训练|变式)(?:：[^（）]*)?）/g;
/** 去掉标签；还剩认不出的标签就报错，不留到学生面前 */
export function stripTags(stem: string, where: string): string {
  const out = stem.replace(STEM_TAG, "");
  if (/【|】|（[^（）]*(?:复测|切片)[^（）]*）/.test(out)) throw new Error(`${where} 里有认不出的内部标签：${out}`);
  return out;
}

/** 提示里 `$` 不成对，或公式命令写在 `$` 外面：学生会看到源码 */
export function checkHint(hint: string, where: string): string {
  const parts = hint.split("$");
  if (parts.length % 2 === 0 || parts.some((t, i) => i % 2 === 0 && /\\[A-Za-z]/.test(t))) throw new Error(`${where} 的公式没有放在 $ 之间，请在修改清单里改写：${hint}`);
  return hint;
}

/** 题面修改清单里的一条（content/stem-edits.json）：把某处原文换掉；原文必须恰好出现一次 */
export interface StemEdit {
  id: string;
  /** stem、旧题库的选项字母，或 hint0–hint5（第几级提示） */
  field: string;
  from: string;
  to: string;
  reason: "example_is_answer" | "no_figure" | "needs_context" | "option_gives_away" | "format";
}

/** 套用一道题的修改；找不到原文或原文不止一处就报错（旧题库变了，清单要重看） */
export function applyEdits(text: string, edits: readonly StemEdit[]): string {
  return edits.reduce((s, e) => {
    if (s.split(e.from).length !== 2) throw new Error(`题目 ${e.id} 的修改对不上原文（${e.field}：${e.from}）`);
    return s.replace(e.from, () => e.to);
  }, text);
}

export interface StemEditFile {
  format: "aya-stem-edits/1";
  /** 选项末尾括号里写着错在哪里（或对在哪里）的题：全部选项一起去掉末尾的括号 */
  strip_option_notes: string[];
  edits: StemEdit[];
}

/** 去掉选项末尾的一对括号说明 */
export const stripNote = (text: string): string => text.replace(/（[^（）]*）$/, "");

/** 选项里自己写明是错误做法的话。学生一看就能排除，生成内容包时出现就报错 */
export const GIVEAWAY = /误[把以当认变]|漏[乘加看算写]|[写搞看列搬对应]反|搬错|错写成|混淆|不化简|留有空档|忽大忽小/;
