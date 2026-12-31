// 生成老师核题表（specs/aya-review-sheet）。用法（在 adapters/aya 下）：
//   AYA_LEGACY_ROOT=/path/to/ayaheshui npm run build:review-sheet -- --out /path/to/数学核题表.html
// 只读内容包与旧题库；旧题库必须正好在内容包记录的提交上，否则题干、解析和图对不上，拒绝生成。
// 产物里有标准答案和旧题库的解析：不进仓库（--out 在本仓库里时拒绝），只发给核题的老师。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { loadPack } from "../src/content.ts";
import type { StemEditFile } from "../src/pack/stem-convert.ts";
import { buildSheet, esc, type SheetChapter, type HintDraft, type SheetDraft, type SheetQuestion } from "./review-sheet/sheet.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const die = (msg: string): never => { console.error(`build-review-sheet: ${msg}`); process.exit(1); };
const outArg = process.argv[process.argv.indexOf("--out") + 1];
if (!process.argv.includes("--out") || !outArg) die("缺 --out <文件>");
const out = resolve(outArg!);
if (!relative(resolve(HERE, "../../.."), out).startsWith("..")) die("产物里有标准答案，不能写进仓库目录");
const ROOT = process.env.AYA_LEGACY_ROOT ?? die("缺 AYA_LEGACY_ROOT（旧题库目录）");
const git = (...args: string[]) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim();
const { pack } = loadPack();
if (git("rev-parse", "HEAD") !== pack.legacy_commit || git("status", "--porcelain") !== "") die(`旧题库不在内容包记录的提交 ${pack.legacy_commit.slice(0, 7)} 上，或有未提交改动`);

type LegacyQuestion = { id: string; stem: string; options?: { key: string; text: string }[]; analysis: string; figure?: unknown };
type Topic = { id: string; name: string; chapterLabel: string; nodes: { id: string; name: string }[]; questions: LegacyQuestion[] };
const load = (p: string) => import(pathToFileURL(`${ROOT}/${p}`).href);
const { TOPICS, allQuestionById } = (await load("content/topics.ts")) as { TOPICS: Topic[]; allQuestionById: Map<string, LegacyQuestion> };
const { SEMESTERS } = (await load("content/curriculum.ts")) as { SEMESTERS: { name: string; topicIds: string[] }[] };
const { ERROR_TRAPS } = (await load("content/abilities.ts")) as { ERROR_TRAPS: { code: string; desc: string }[] };

// 旧仓库的图形组件只用到 JSX 语法，没有状态：编译后给它一个输出字符串的元素函数，不需要 React
const kebab = (k: string) => (k === "viewBox" ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
const svgElement = (tag: string, props: Record<string, unknown> | null, ...kids: unknown[]): { svg: string } => {
  const attrs = Object.entries(props ?? {}).filter(([k, v]) => !["key", "style", "className"].includes(k) && v !== undefined && v !== null)
    .map(([k, v]) => ` ${kebab(k)}="${esc(String(v))}"`).join("");
  const inner = kids.flat(Infinity).map((c) => (c && typeof c === "object" ? (c as { svg: string }).svg : typeof c === "string" || typeof c === "number" ? esc(String(c)) : "")).join("");
  return { svg: `<${tag}${attrs}>${inner}</${tag}>` };
};
const js = ts.transpileModule(readFileSync(`${ROOT}/components/GeometryFigure.tsx`, "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.React, jsxFactory: "svgElement", module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod: { default?: (p: { spec: unknown }) => { svg: string } } = {};
new Function("exports", "svgElement", js)(mod, svgElement);

const semesterOf = new Map(SEMESTERS.flatMap((s) => s.topicIds.map((id) => [id, s.name] as const)));
const rank = new Map(SEMESTERS.flatMap((s) => s.topicIds).map((id, i) => [id, i]));
const chapters: SheetChapter[] = [...TOPICS].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999)).map((t) => ({
  id: t.id, semester: semesterOf.get(t.id) ?? "其他", name: t.name, label: t.chapterLabel,
  nodes: t.nodes.map(({ id, name }) => ({ id, name })), questionIds: t.questions.map((q) => q.id),
}));
// 压轴专项题不属于任何章节（旧仓库 content/sprint），单列在最后；它们考的知识点仍在各章里选
const placed = new Set(chapters.flatMap((c) => c.questionIds));
const sprint = [...allQuestionById.keys()].filter((id) => !placed.has(id));
if (sprint.length > 0) chapters.push({ id: "sprint", semester: "中考专题", name: "压轴专项", label: "跨章节", nodes: [], questionIds: sprint });
const questions = new Map<string, SheetQuestion>([...allQuestionById.values()].map((q) => [q.id, {
  id: q.id, stem: q.stem, analysis: q.analysis,
  ...(q.options ? { options: q.options.map(({ key, text }) => ({ key, text })) } : {}),
  ...(q.figure ? { figureSvg: mod.default!({ spec: q.figure }).svg } : {}),
}]));
const file = JSON.parse(readFileSync(resolve(HERE, "../content/stem-edits.json"), "utf8")) as StemEditFile;
// 只有起草过知识点说明的章才能发布地图；目前只有二次函数
const drafts = [JSON.parse(readFileSync(resolve(HERE, "../../../tools/kge-import/drafts/aya-fun.json"), "utf8")) as SheetDraft];
const hints = (JSON.parse(readFileSync(resolve(HERE, "../content/hint-drafts.json"), "utf8")) as { drafts: HintDraft[] }).drafts;
const html = buildSheet(pack, file, { chapters, questions, traps: new Map(ERROR_TRAPS.map((t) => [t.code, t.desc])) }, drafts, hints);
writeFileSync(out, html);
console.log(`build-review-sheet: ${pack.items.length} 道题、${chapters.length} 章，${(html.length / 1e6).toFixed(1)} MB → ${out}`);
