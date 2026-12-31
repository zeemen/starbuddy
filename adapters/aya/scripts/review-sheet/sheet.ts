// 老师核题表的内容（specs/aya-review-sheet）：把内容包里的题按“学期 → 章节”排成一张网页，老师离线打开、逐题勾选、导出结果。
// 这里只有纯函数：输入内容包、修改清单和旧题库里老师核对要看的部分（原题干、解析、图形、知识点名称），输出 HTML 字符串。
// 题面与提示用学生端同一份排版（apps/web/src/lib/rich-item.ts），老师看到的就是学生看到的写法。
// 页面里有标准答案和解析：产物只发给核题的老师，不进仓库、不放到任何网址上。
import { readFileSync } from "node:fs";
import { latexToText, mathRuns } from "../../../../apps/web/src/lib/rich-item.ts";
import type { ContentPack, PackItem } from "../../src/content.ts";
import { optionKeyMap, relabelHint } from "../../src/pack/option-order.ts";
import { checkHint, type StemEdit, type StemEditFile } from "../../src/pack/stem-convert.ts";
import { ANSWER_GUARD_MAX_LEVEL, hintLevelFor, hintRevealsAnswer } from "../../src/methods/teach.ts";
import { runsPlain, type RichInline } from "../../src/rich-text.ts";

export interface SheetQuestion {
  id: string;
  stem: string;
  options?: { key: string; text: string }[];
  analysis: string;
  /** 旧题库图形渲染出的 SVG（只来自旧仓库代码，不含用户输入） */
  figureSvg?: string;
}
export interface SheetChapter {
  id: string;
  semester: string;
  name: string;
  label: string;
  nodes: { id: string; name: string }[];
  questionIds: string[];
}
/** 知识点说明与题目归类的草稿（tools/kge-import/drafts，格式 kge-teacher-draft/1）。有草稿的章按草稿的知识点选、核 */
export interface SheetDraft {
  chapter: string;
  nodes: { id: string; name: string; levels: string[]; includes: string[]; excludes: string[]; examples: string[]; prerequisites: string[] }[];
  items: Record<string, { node: string; level: string }>;
}
/** 一级提示的改写建议（content/hint-drafts.json，specs/aya-item-cleanup）。没有进内容包，老师采用了再写进 stem-edits.json */
export interface HintDraft {
  id: string;
  level: number;
  from: string;
  to: string;
  /** 平台扣下了这一级 / 平台没认出来、学生看得到答案 / 换掉没有内容的一句 */
  reason: "answer_withheld" | "answer_visible" | "context";
}
export interface SheetLegacy {
  chapters: SheetChapter[];
  questions: ReadonlyMap<string, SheetQuestion>;
  /** 错因码 → 说明 */
  traps: ReadonlyMap<string, string>;
}

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const runsHtml = (runs: readonly RichInline[]): string => runs.map((r) =>
  r.type === "text" ? esc(r.text) : r.type === "math" ? `<span class="m">${esc(latexToText(r.latex) ?? r.latex)}</span>` : esc(`［${r.alt ?? "图"}］`)).join("");
/** 带 $…$ 的原文（提示、解析、改写前的题干）；** 强调与换行只做最基本的处理 */
const rawHtml = (s: string): string => s.replace(/\*\*/g, "").split(/\n+/).map((l) => runsHtml(mathRuns(l) as RichInline[])).join("<br>");
/** 只给老师看的原文（改写前的题干、改动片段、解析）：学生端排不出的写法先换成看得懂的；改动片段可能切在公式中间，$ 不成对时整段当公式排 */
const teacherHtml = (s: string): string => {
  const t = s.replace(/\\begin\{cases\}([\s\S]*?)\\end\{cases\}/g, (_, b: string) => `\\{${b.replace(/\\\\/g, "；")}`).replace(/\\odot/g, "⊙").replace(/\^(?:\{\\circ\}|\\circ(?![A-Za-z]))/g, "\\degree ");
  if (t.split("$").length % 2 === 1) return rawHtml(t);
  const whole = t.replace(/\$/g, "").replace(/\*\*/g, "");
  return esc(latexToText(whole) ?? whole);
};
const unrendered = (s: string): boolean => mathRuns(s).some((r) => r.type === "math" && latexToText(r.latex) === null) || /\\[a-zA-Z]/.test(s.split("$").filter((_, i) => i % 2 === 0).join(""));

const REASON: Record<StemEdit["reason"], string> = {
  example_is_answer: "作答示例就是答案，换了一个数",
  no_figure: "现在显示不了图，改成不看图也说得清",
  needs_context: "要看上一题才懂，补全了条件",
  option_gives_away: "选项自己写明了对错，去掉",
  format: "公式排不出来，换成等价写法",
};
/** 认知层次：编码与 kge.item_tag.cognitive_level 一致 */
export const LEVEL_NAME: Record<string, string> = { know: "记住", understand: "理解", apply: "会用", synthesize: "综合运用" };
export const FORMAT_NAME: Record<PackItem["format"], string> = { single: "单选", multi: "多选", fill: "填空" };
export const USAGE_NAME: Record<PackItem["usage"], string> = { D: "诊断", P: "错因探查", L: "学习训练", T: "迁移", R: "延迟复测" };

/** 学生现在最多看到第 3 级；填空题这几级里含答案原文的，适配器整级不给（src/methods/teach.ts），这里用同一个判断 */
const VISIBLE_LEVELS = ANSWER_GUARD_MAX_LEVEL + 1;
const withheld = (it: PackItem, level: number): boolean => hintLevelFor(it, level) === -1;
/** 比对用：公式按学生看到的样子排成文字，去掉空白 */
const flat = (runs: readonly RichInline[]): string => runs.map((r) => (r.type === "text" ? r.text : r.type === "math" ? (latexToText(r.latex) ?? r.latex) : "")).join("").replace(/\s/g, "");
const flatRaw = (s: string): string => flat(mathRuns(s) as RichInline[]);
const flatAnswer = (a: string): string => (latexToText(a) ?? a).replace(/[\s$]/g, "");

/** 建议稿自己先过关：对得上现在的提示、公式排得出、没有写出答案（平台的判断之外，再按学生看到的样子比一遍） */
export function checkHintDraft(it: PackItem | undefined, d: HintDraft): void {
  const where = `提示建议 ${d.id} 第 ${d.level} 级`;
  if (!it || it.format !== "fill" || d.level > ANSWER_GUARD_MAX_LEVEL || it.hintPath[d.level] !== d.from || d.from === d.to) throw new Error(`${where} 对不上内容包`);
  if (d.reason === "answer_withheld" && !withheld(it, d.level)) throw new Error(`${where} 现在并没有被扣下`);
  if (unrendered(checkHint(d.to, where))) throw new Error(`${where} 里有排不出来的公式`);
  const bare = (s: string) => s.replace(/[()（）]/g, "");
  const stem = bare(it.stem!.map((p) => flat(p.runs)).join(""));
  if (hintRevealsAnswer(d.to, it.answer) || it.answer.map((a) => bare(flatAnswer(a))).some((a) => a.length >= 2 && !stem.includes(a) && bare(flatRaw(d.to)).includes(a))) throw new Error(`${where} 里仍有答案`);
}

/** 机器能先看出来、请老师特别留意的地方 */
export function warningsOf(it: PackItem, legacy: SheetQuestion): string[] {
  const out: string[] = [];
  // 答案就是题干里的已知量（“对顶角相等”一类）时，提示里圈出已知条件不算写出答案
  const stem = it.stem!.map((p) => flat(p.runs)).join("");
  const levels = it.hintPath.slice(0, VISIBLE_LEVELS).map((_, i) => i);
  const hidden = levels.filter((i) => withheld(it, i));
  if (hidden.length > 0) out.push(`第 ${hidden.join("、")} 级提示里有答案，平台不给学生看，学生会少看到提示`);
  const early = levels.filter((i) => !hidden.includes(i)).map((i) => it.hintPath[i]!);
  const gives = it.options
    ? early.some((h) => it.answer.some((k) => new RegExp(`(?<!可)选\\s*${k}(?=。|，|；|$)`).test(h)))
    : early.map(flatRaw).some((h) => it.answer.map(flatAnswer).some((a) => a.length >= 2 && !stem.includes(a) && h.includes(a)));
  if (gives) out.push("学生能看到的提示里可能已有答案");
  if (legacy.figureSvg) out.push("原来有图，学生现在看不到");
  if (it.options && it.format === "single") {
    const len = (k: string) => [...runsPlain(it.option_content![k]!)].length;
    const right = len(it.answer[0]!);
    const longest = Math.max(...it.options.filter((o) => o.key !== it.answer[0]).map((o) => len(o.key)));
    if (right >= longest + 6 && right >= longest * 1.5) out.push("正确选项明显比别的长，容易被猜中");
  }
  if (it.hintPath.some(unrendered)) out.push("提示里有排不出来的公式");
  return out;
}

const LEVELS = ["第 0 级", "第 1 级", "第 2 级", "第 3 级", "第 4 级", "第 5 级", "第 6 级"];

function changesHtml(it: PackItem, q: SheetQuestion, file: StemEditFile): string {
  const keys = optionKeyMap(it.id, (q.options ?? []).map((o) => o.key));
  const rows = file.edits.filter((e) => e.id === it.id).map((e) =>
    `<li><b>${e.field === "stem" ? "题干" : e.field.startsWith("hint") ? `第 ${e.field.slice(4)} 级提示` : `选项 ${keys.get(e.field)}`}</b>：<del>${teacherHtml(e.from)}</del> → ${e.to ? `<ins>${teacherHtml(e.to)}</ins>` : "（删去）"}<br><small>${REASON[e.reason]}</small></li>`);
  if (file.strip_option_notes.includes(it.id)) {
    for (const o of [...(q.options ?? [])].sort((a, b) => (keys.get(a.key)! < keys.get(b.key)! ? -1 : 1))) {
      const note = /（[^（）]*）$/.exec(o.text)?.[0];
      if (note) rows.push(`<li><b>选项 ${keys.get(o.key)}</b>：去掉了 <del>${teacherHtml(note)}</del></li>`);
    }
    rows.push("<li><small>括号里写明了对错，学生一看就能排除，所以去掉</small></li>");
  }
  if (rows.length === 0) return "";
  return `<div class="changes"><h4>我们改过这道题，请对一下</h4><ul>${rows.join("")}</ul>` +
    `<details><summary>看改写前的整个题干</summary><p>${teacherHtml(q.stem)}</p></details></div>`;
}

const DRAFT_REASON: Record<HintDraft["reason"], string> = {
  answer_withheld: "现在这一级写出了答案里的字，平台不给学生看，学生少一级提示",
  answer_visible: "现在这一级已经说出或算出了答案，学生提交前就能看到",
  context: "现在这一句没有给出能用的提示",
};
function draftsHtml(list: readonly HintDraft[]): string {
  if (list.length === 0) return "";
  return `<div class="changes"><h4>提示建议改写，请您定</h4><ul>${list.map((d) => `<li><b>第 ${d.level} 级</b>：<del>${rawHtml(d.from)}</del><br>建议改成：<ins>${rawHtml(d.to)}</ins><br><small>${DRAFT_REASON[d.reason]}</small><br>` +
    `<label>这一级 <select name="h-${d.level}"><option value="">还没看</option><option value="use">采用</option><option value="skip">不用，保持原样</option></select></label></li>`).join("")}</ul>` +
    `<small>想换别的说法，写在下面的“意见”里。</small></div>`;
}

export const isEdited = (id: string, file: StemEditFile): boolean => file.strip_option_notes.includes(id) || file.edits.some((e) => e.id === id);

function itemHtml(it: PackItem, chapter: string, legacy: SheetLegacy, nodeName: ReadonlyMap<string, string>, file: StemEditFile, draft: SheetDraft | undefined, hints: readonly HintDraft[]): string {
  const q = legacy.questions.get(it.id);
  if (!q) throw new Error(`旧题库里没有题目 ${it.id}`);
  const keys = optionKeyMap(it.id, (q.options ?? []).map((o) => o.key));
  const trapText = (codes: readonly string[] | undefined) => (codes ?? []).map((c) => teacherHtml(legacy.traps.get(c) ?? c)).join("；");
  const warnings = warningsOf(it, q);
  const edited = isEdited(it.id, file);
  const answer = it.options ? it.answer.join("、") : it.answer.map((a) => `<span class="m">${rawHtml(/\\/.test(a) && !a.includes("$") ? `$${a}$` : a)}</span>`).join(" 或 ");
  const options = it.options
    ? `<ol class="opts">${it.options.map((o) => `<li class="${it.answer.includes(o.key) ? "right" : ""}"><b>${o.key}</b><span>${runsHtml(it.option_content![o.key]!)}` +
      `${it.answer.includes(o.key) ? ' <em>正确</em>' : ""}${o.traps ? `<small>选它说明：${trapText(o.traps)}</small>` : ""}</span></li>`).join("")}</ol>`
    : "";
  const wrong = it.wrongAnswerTraps?.length
    ? `<p class="wrong"><b>常见错答：</b>${it.wrongAnswerTraps.map((w) => `${w.pattern.map((p) => `<span class="m">${esc(latexToText(p) ?? p)}</span>`).join("、")}（${trapText(w.traps)}）`).join("；")}</p>`
    : "";
  const tag = draft?.items[it.id];
  const option = (v: string, t: string, on: boolean) => `<option value="${v}"${on ? " selected" : ""}>${esc(t)}</option>`;
  const about = tag
    ? `<p class="tag"><label>考的知识点 <select name="t-node">${draft!.nodes.map((n) => option(n.id, n.name, n.id === tag.node)).join("")}</select></label> ` +
      `<label>要求 <select name="t-level">${Object.entries(LEVEL_NAME).map(([v, t]) => option(v, t, v === tag.level)).join("")}</select></label></p>`
    : `<p class="nodes">考的知识点：${it.mainNodes.map((n) => teacherHtml(nodeName.get(n) ?? n)).join("、")}</p>`;
  return `<article id="${it.id}" data-chapter="${chapter}" data-nodes="${tag ? tag.node : it.mainNodes.join(" ")}" data-edited="${edited ? 1 : 0}" data-warn="${warnings.length ? 1 : 0}" data-hints="${hints.length ? 1 : 0}">
<header><h3>${it.id}</h3><span>${FORMAT_NAME[it.format]} · ${USAGE_NAME[it.usage]} · 约 ${it.estMinutes} 分钟</span></header>
${about}
${warnings.length ? `<ul class="warn">${warnings.map((w) => `<li>${w}</li>`).join("")}</ul>` : ""}
<div class="stem">${it.stem!.map((p) => `<p>${runsHtml(p.runs)}</p>`).join("")}</div>
${options}<p class="answer"><b>标准答案：</b>${answer}</p>${wrong}
${changesHtml(it, q, file)}${draftsHtml(hints)}
${q.figureSvg ? `<details class="fig"><summary>看原来的图（学生看不到）</summary>${q.figureSvg}</details>` : ""}
<details><summary>解析和提示</summary><p><b>解析（学生看不到）：</b>${teacherHtml(q.options ? relabelHint(it.id, q.analysis, keys) : q.analysis)}</p>
<ol class="hints">${it.hintPath.map((h, i) => `<li><small>${LEVELS[i] ?? `第 ${i} 级`}${i >= VISIBLE_LEVELS ? "，学生现在看不到" : withheld(it, i) ? "，里面有答案，平台不给学生看" : ""}</small>${rawHtml(h)}</li>`).join("")}</ol></details>
<fieldset><legend>这道题</legend>${[["ok", "可以用"], ["fix", "要改"], ["drop", "不用"]].map(([v, t]) =>
    `<label><input type="radio" name="v-${it.id}" value="${v}">${t}</label>`).join("")}<button type="button" class="clear">清除</button>
<label class="note">意见<textarea rows="1" name="n-${it.id}" placeholder="选“要改”或“不用”时，写一句为什么"></textarea></label></fieldset>
</article>`;
}

/** 一个知识点的说明卡：草稿先填好，老师直接改 */
function pointHtml(n: SheetDraft["nodes"][number], draft: SheetDraft): string {
  const area = (k: string, t: string, v: string[]) => `<label class="area">${t}<textarea name="${k}" rows="${Math.max(2, v.length)}">${esc(v.join("\n"))}</textarea></label>`;
  const box = (k: string, v: string, t: string, on: boolean) => `<label><input type="checkbox" name="${k}" value="${v}"${on ? " checked" : ""}>${esc(t)}</label>`;
  const count = Object.values(draft.items).filter((t) => t.node === n.id).length;
  return `<section class="card point" id="p-${n.id}"><h3>${esc(n.name)} <small>${count} 道题</small></h3>
${area("inc", "包含：学生要会什么（一行一条）", n.includes)}${area("exc", "不包含：容易混进来、但算别的知识点的（一行一条）", n.excludes)}${area("exa", "典型题例（自己编的例子，不要抄学生的作答）", n.examples)}
<div class="checks"><b>要求到哪一步</b>${Object.entries(LEVEL_NAME).map(([v, t]) => box("lv", v, t, n.levels.includes(v))).join("")}</div>
<details><summary>要先会哪些知识点 <small class="pre"></small></summary><div class="checks">${draft.nodes.filter((m) => m.id !== n.id).map((m) => box("pre", m.id, m.name, n.prerequisites.includes(m.id))).join("")}</div></details>
<fieldset><legend>这个知识点</legend>${[["ok", "说明没问题"], ["drop", "不要这个知识点"]].map(([v, t]) => `<label><input type="radio" name="pv-${n.id}" value="${v}">${t}</label>`).join("")}<button type="button" class="clear">清除</button>
<label class="note">意见<textarea rows="1" name="pn" placeholder="例如：名称要改成什么"></textarea></label></fieldset></section>`;
}

export function buildSheet(pack: ContentPack, file: StemEditFile, legacy: SheetLegacy, drafts: readonly SheetDraft[] = [], hints: readonly HintDraft[] = []): string {
  const byId = new Map(pack.items.map((i) => [i.id, i]));
  const hintsOf = new Map<string, HintDraft[]>();
  for (const d of hints) {
    checkHintDraft(byId.get(d.id), d);
    const list = hintsOf.get(d.id) ?? [];
    if (list.some((x) => x.level === d.level)) throw new Error(`提示建议 ${d.id} 第 ${d.level} 级写了两遍`);
    hintsOf.set(d.id, [...list, d]);
  }
  const draftOf = new Map(drafts.map((d) => [d.chapter, d]));
  const tagged = new Map(drafts.flatMap((d) => Object.keys(d.items).map((id) => [id, d] as const)));
  for (const [id, d] of tagged) if (!byId.has(id) || !d.nodes.some((n) => n.id === d.items[id]!.node)) throw new Error(`知识点草稿里的 ${id} 对不上题目或知识点`);
  const nodeName = new Map(legacy.chapters.flatMap((c) => c.nodes.map((n) => [n.id, n.name] as const)));
  const placed = legacy.chapters.flatMap((c) => c.questionIds);
  if (new Set(placed).size !== placed.length || placed.length !== byId.size || placed.some((id) => !byId.has(id))) throw new Error("章节里的题目与内容包对不上");
  const count = new Map<string, number>();
  for (const i of pack.items) for (const n of tagged.has(i.id) ? [tagged.get(i.id)!.items[i.id]!.node] : i.mainNodes) count.set(n, (count.get(n) ?? 0) + 1);

  const semesters = [...new Set(legacy.chapters.map((c) => c.semester))];
  const picker = semesters.filter((s) => legacy.chapters.some((c) => c.semester === s && c.nodes.length > 0)).map((s) => `<section><h3>${esc(s)}</h3>${legacy.chapters.filter((c) => c.semester === s).map((c) => {
    const draft = draftOf.get(c.id);
    const nodes = draft?.nodes ?? c.nodes;
    const usable = nodes.filter((n) => count.has(n.id));
    return `<details data-pick="${c.id}"><summary><span>${esc(c.name)}</span> <small>${usable.length} 个知识点有题，共 ${c.questionIds.length} 道 <b class="picked"></b></small></summary>
<label class="all"><input type="checkbox" class="pick-all">整章都选</label>
<div class="picks">${usable.map((n) => `<label><input type="checkbox" name="node" value="${n.id}"><span>${teacherHtml(n.name)} <small>${count.get(n.id)} 道</small></span></label>`).join("")}</div>
${usable.length < nodes.length ? `<p><small>另有 ${nodes.length - usable.length} 个知识点没有题，不能选。</small></p>` : ""}</details>`;
  }).join("")}</section>`).join("");

  // 每章里改写过的排最前，其余按知识点；同一知识点里保持旧题库的先后（压轴专项是一步接一步的）
  const items = legacy.chapters.map((c) => {
    const order = new Map(c.nodes.map((n, i) => [n.id, i]));
    const rank = (it: PackItem) => (isEdited(it.id, file) ? 0 : 1e6) + (order.get(it.mainNodes[0]!) ?? 1e5);
    const list = c.questionIds.map((id) => byId.get(id)!).sort((a, b) => rank(a) - rank(b));
    return `<section class="chapter" data-chapter="${c.id}"><h2>${esc(c.name)} <small>${esc(c.label)}</small></h2>${list.map((i) => itemHtml(i, c.id, legacy, nodeName, file, tagged.get(i.id), hintsOf.get(i.id) ?? [])).join("")}</section>`;
  }).join("");
  const chapters = semesters.map((s) => `<optgroup label="${esc(s)}">${legacy.chapters.filter((c) => c.semester === s).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</optgroup>`).join("");
  const fill: Record<string, string> = {
    VERSION: esc(pack.pack_version), TOTAL: String(pack.items.length), HINTS: String(hints.length), EDITED: String(pack.items.filter((i) => isEdited(i.id, file)).length),
    POINTS: drafts.map((d) => `<h3>${esc(legacy.chapters.find((c) => c.id === d.chapter)!.name)}</h3>${d.nodes.map((n) => pointHtml(n, d)).join("")}`).join(""),
    PICKER: picker, CHAPTERS: chapters, ITEMS: items,
  };
  return readFileSync(new URL("./page.html", import.meta.url), "utf8").replace(/\{\{([A-Z]+)\}\}/g, (_, k: string) => {
    if (!Object.hasOwn(fill, k)) throw new Error(`页面模板里有认不出的占位 ${k}`);
    return fill[k]!;
  });
}
