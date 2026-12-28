// 用法（在 tools/kge-import 下）：
//   node src/teacher/main.ts --result <核题表导出的文件.json> --out <输出目录> [--draft drafts/aya-fun.json]
// 输出 import.sql（地图草稿）、tags.sql（题目标签）、bind-content.sql（内容版本用哪张地图）、summary.md（收了什么、没收什么）。
// 只生成文件，不连库。执行顺序：登记题目 → import.sql → tags.sql → 审核台发布地图 → bind-content.sql → 审核台发布内容版本。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ImportError } from "../../../kge-inventory/src/import/build.ts";
import { buildFromReview, TeacherError, type PackInfo, type TeacherDraft } from "./build.ts";

const TOOL = fileURLToPath(new URL("../..", import.meta.url));
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));

export function main(argv = process.argv.slice(2)): number {
  const { values } = parseArgs({ args: argv, options: { result: { type: "string" }, out: { type: "string" }, draft: { type: "string", default: join(TOOL, "drafts/aya-fun.json") } } });
  if (!values.result || !values.out) { console.error("kge-teacher: 需要 --result <核题结果> 与 --out <输出目录>"); return 2; }
  try {
    const draft = readJson(values.draft!) as TeacherDraft;
    const r = buildFromReview(draft, readJson(values.result), readJson(join(TOOL, "../../adapters/aya/content/pack.json")) as PackInfo);
    const out = resolve(values.out);
    mkdirSync(out, { recursive: true });
    // 同一知识点、同一要求只有一道题时，答错以后没有别的题可以再练
    const perUnit = new Map<string, number>();
    for (const u of r.items) perUnit.set(`${u.node} ${u.level}`, (perUnit.get(`${u.node} ${u.level}`) ?? 0) + 1);
    const lone = [...perUnit].filter(([, n]) => n < 2).map(([k]) => draft.nodes.find((n) => n.id === k.split(" ")[0])!.name);
    writeFileSync(join(out, "import.sql"), r.map.sql);
    writeFileSync(join(out, "tags.sql"), r.tagsSql);
    writeFileSync(join(out, "bind-content.sql"), r.bindSql);
    writeFileSync(join(out, "summary.md"), [`# 地图草稿 aya ${draft.map_version}`, "", `知识点 ${String(r.map.report.imported_nodes)} 个，前置关系 ${r.map.edges.length} 条，题目 ${r.items.length} 道。`, "",
      `只有 1 道题的（答错后没有别的题可再练）：${lone.length ? lone.join("、") : "无"}`, "", "可以签准入的题（审核台内容版本页照这份勾选）：", ...r.items.map((u) => `- ${u.id}`), "", "没有收进来的：", ...(r.skipped.length ? r.skipped.map((s) => `- ${s}`) : ["- 无"]), "",
      "老师写的意见（工具不会自动照办，导入前逐条处理）：", ...(r.notes.length ? r.notes.map((s) => `- ${s}`) : ["- 无"]), ""].join("\n"));
    console.log(`kge-teacher: 知识点 ${String(r.map.report.imported_nodes)} 个、题目 ${r.items.length} 道，没收 ${r.skipped.length} 项，老师意见 ${r.notes.length} 条 → ${out}`);
    return 0;
  } catch (e) {
    if (e instanceof TeacherError || e instanceof ImportError) { console.error(`kge-teacher: ${e.message}`); return 1; }
    throw e;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
