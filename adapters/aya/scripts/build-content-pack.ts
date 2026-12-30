// 从 legacy 阿鸦题库生成服务端只读内容包 content/pack.json（spec 范围第 3 条）。
//
// 用法（在 adapters/aya 下）：
//   AYA_LEGACY_ROOT=/path/to/ayaheshui npm run build:pack
// 默认 legacy 根目录是仓库里的 legacy/aya（只读）。legacy 工作区有未提交改动时拒绝生成，保证可追溯到提交号。
//
// 格式 1 只含判分需要的字段：题型、选项 key 与陷阱、标准答案、典型错误答案、主测节点、审核等级。
// 格式 2（specs/adapter-aya-methods-sprint4 设计要点第 0 节）另加：题目用途 usage、预估用时 estMinutes、提示阶梯 hintPath；
// 节点板块 board；板块中考占比（Q1 推导值，待教研校准）；“阿鸦节点 → KGE 知识节点”对应表（KGE-01 之前为空）。
// 格式 3（specs/release-gate-sprint4 设计要点第 7 节）另加：逐题来源与准入依据（按平台导出的准入决定文件重建）、
// 提示原文的 C9 词表检查。收尾与 rebuild-content-pack.ts 共用 scripts/pack-cli.ts（参数见那里：--decisions、--c9、--report、--out）。
// 题干与选项内容（specs/aya-item-stems，2026-12-27 用户决定题目不需要授权、全部放行）：按 content/stem-edits.json 改写后转成受限富文本；
// 选择题按题号打乱选项并重新标字母（src/pack/option-order.ts）。解析、图形、前置关系（prerequisites）仍不进内容包。答案只在适配器进程内使用，任何接口都不返回（decisions #4）。
// 同一 legacy 提交、同一决定文件、同一词表：两次生成逐字节相同（规范化序列化，不读时钟）。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PACK_FORMAT, type ContentPack, type PackItem, type SkillLinks } from "../src/content.ts";
import { DEFAULT_SOURCE, packVersionFor } from "../src/pack/admission.ts";
import { optionKeyMap, relabelHint } from "../src/pack/option-order.ts";
import { applyEdits, checkHint, convertRuns, convertStem, GIVEAWAY, stripNote, stripTags, type StemEditFile } from "../src/pack/stem-convert.ts";
import { finishPack, packCliOptions, runCli } from "./pack-cli.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = process.env.AYA_LEGACY_ROOT ?? resolve(HERE, "../../../legacy/aya");
process.env.AYA_LEGACY_ROOT = ROOT;

const opts = packCliOptions();
const git = (...args: string[]) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
if (git("status", "--porcelain") !== "") {
  console.error(`build-content-pack: legacy 工作区 ${ROOT} 有未提交改动，拒绝生成（内容包必须能追溯到提交号）`);
  process.exit(1);
}

type LegacyQuestion = Omit<PackItem, "stem" | "options"> & { stem: string; options?: { key: string; text: string; traps?: string[] }[] };
const topics = await import(pathToFileURL(`${ROOT}/content/topics.ts`).href);
const abilities = await import(pathToFileURL(`${ROOT}/content/abilities.ts`).href);
const examweights = await import(pathToFileURL(`${ROOT}/content/examweights.ts`).href);
const questions = [...(topics.allQuestionById as Map<string, LegacyQuestion>).values()];
const nodes = [...(topics.allNodeById as Map<string, { id: string; kind: string; cluster: string }>).values()];
const boardOfNode = topics.boardOfNode as Map<string, string>;

// 阿鸦节点 → KGE 知识节点：平台导出的 kge.skill_link（带地图版本）。KGE-01 导入阿鸦图谱之前没有，保持为空（spec 待人确认 #2）。
// 有导出文件时用 AYA_SKILL_LINKS=/path/to/export.json 指定，格式同 SkillLinks。
const skillLinks: SkillLinks = process.env.AYA_SKILL_LINKS
  ? (JSON.parse(readFileSync(process.env.AYA_SKILL_LINKS, "utf8")) as SkillLinks)
  : { map_ref: null, links: [] };

const editFile = JSON.parse(readFileSync(resolve(HERE, "../content/stem-edits.json"), "utf8")) as StemEditFile;
const edits = editFile.edits;
const strip = new Set(editFile.strip_option_notes);
for (const e of edits) {
  const q = (topics.allQuestionById as Map<string, LegacyQuestion>).get(e.id);
  const hint = /^hint(\d)$/.exec(e.field)?.[1];
  if (!q || (hint ? q.hintPath[Number(hint)] === undefined : e.field !== "stem" && !q.options?.some((o) => o.key === e.field))) throw new Error(`题面修改清单里的 ${e.id} ${e.field} 在旧题库里不存在`);
}
const editsOf = (id: string, field: string) => edits.filter((e) => e.id === id && e.field === field);
const optionText = (id: string, key: string, text: string): string => {
  const out = applyEdits(strip.has(id) ? stripNote(text) : text, editsOf(id, key));
  if (GIVEAWAY.test(out)) throw new Error(`题目 ${id} 的选项 ${key} 自己写明了错在哪里，请加进 content/stem-edits.json：${out}`);
  return out;
};

const pack: ContentPack = {
  format: PACK_FORMAT,
  pack_name: "aya-pack",
  // 0.5.0 起题干不带内部标签（specs/aya-item-cleanup）；0.4.0 起带题面、选项重新标了字母（六段标识的 content_version 不变，见 specs/aya-item-stems/lessons.md）；套用准入决定时由 finishPack 加 .d<摘要>
  pack_version: packVersionFor(commit, null),
  legacy_commit: commit,
  // 六段标识。textbook_version、grade 待人确认（specs/adapter-aya-sprint1/lessons.md）
  curriculum: {
    region: "nanjing",
    exam_year: 2027,
    grade: 9,
    textbook_version: "suke-2024",
    subject: "aya",
    content_version: "0.1.0",
  },
  // 来源待核（decisions #3）：legacy 里没有来源信息，逐题来源只来自平台导出的准入决定文件
  admission_decisions: null,
  nodes: nodes
    .map((n) => ({ id: n.id, kind: n.kind, cluster: n.cluster, board: boardOfNode.get(n.id) ?? "综合实践" }))
    .sort((a, b) => a.id.localeCompare(b.id)),
  items: questions
    .map((q): PackItem => {
      const keys = optionKeyMap(q.id, (q.options ?? []).map((o) => o.key));
      const item: PackItem = {
        id: q.id,
        format: q.format,
        answer: q.options ? q.answer.map((k) => keys.get(k) ?? k).sort() : q.answer,
        stem: convertStem(stripTags(applyEdits(q.stem, editsOf(q.id, "stem")), `题目 ${q.id} 的题干`), `题目 ${q.id} 的题干`),
        mainNodes: q.mainNodes,
        reviewStatus: q.reviewStatus,
        admission: "source_unverified",
        source: { ...DEFAULT_SOURCE },
        usage: q.usage,
        estMinutes: q.estMinutes,
        hintPath: q.hintPath.map((h, i) => {
          const hint = checkHint(applyEdits(h, editsOf(q.id, `hint${i}`)), `题目 ${q.id} 的第 ${i} 级提示`);
          return q.options ? relabelHint(q.id, hint, keys) : hint;
        }),
      };
      if (q.options) {
        const options = q.options.map((o) => ({ ...o, old: o.key, key: keys.get(o.key)! })).sort((a, b) => (a.key < b.key ? -1 : 1));
        item.options = options.map((o) => (o.traps ? { key: o.key, traps: o.traps } : { key: o.key }));
        item.option_content = Object.fromEntries(options.map((o) =>
          [o.key, convertRuns(optionText(q.id, o.old, o.text), `题目 ${q.id} 的选项 ${o.old}`)]));
      }
      if (q.wrongAnswerTraps) item.wrongAnswerTraps = q.wrongAnswerTraps;
      return item;
    })
    .sort((a, b) => a.id.localeCompare(b.id)),
  traps: (abilities.ERROR_TRAPS as { code: string; rootCause: string }[])
    .map((t) => ({ code: t.code, rootCause: t.rootCause }) as ContentPack["traps"][number])
    .sort((a, b) => a.code.localeCompare(b.code)),
  board_exam_share: { status: "q1_derived_uncalibrated", shares: { ...(examweights.BOARD_EXAM_SHARE as Record<string, number>) } },
  skill_links: skillLinks,
  // 占位：finishPack 做完 C9 后写入
  hint_scan: { check: "C9", persona: "aya", lexicon_version: "", guard_version: "", mode: "strict", texts: 0, flagged_items: [] },
};

runCli(() => {
  console.log(`build-content-pack: ${pack.items.length} 道题、${pack.nodes.length} 个节点、${pack.traps.length} 个陷阱码（legacy ${commit.slice(0, 7)}）`);
  finishPack(pack, opts, "build-content-pack");
}, "build-content-pack");
