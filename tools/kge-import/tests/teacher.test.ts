// 老师核题结果 → 地图草稿（specs/math-content-opening）：用仓库里的真实草稿加合成的“老师结果”，不需要旧题库。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildFromReview, TeacherError, type PackInfo, type TeacherDraft } from "../src/teacher/build.ts";

const read = (p: string) => JSON.parse(readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8"));
const draft = read("../drafts/aya-fun.json") as TeacherDraft;
const pack = read("../../../adapters/aya/content/pack.json") as PackInfo & { nodes: { id: string }[]; items: { id: string; mainNodes: string[] }[] };

type Point = { v: string; n: string; includes: string[]; excludes: string[]; examples: string[]; levels: string[]; prerequisites: string[] };
interface Result { format: string; pack_version: string; points: Record<string, Point>; tags: Record<string, { node: string; level: string }>; items: Record<string, { v: string; n: string }> }
/** 每个知识点、每道题都确认的合成结果 */
const approveAll = (): Result => structuredClone({
  format: "aya-review-result/2", pack_version: pack.pack_version, tags: draft.items,
  points: Object.fromEntries(draft.nodes.map((n) => [n.id, { v: "ok", n: "", includes: n.includes, excludes: n.excludes, examples: n.examples, levels: n.levels, prerequisites: n.prerequisites }])),
  items: Object.fromEntries(Object.keys(draft.items).map((id) => [id, { v: "ok", n: "" }])),
});
const run = (change: (r: Result) => void = () => {}) => { const r = approveAll(); change(r); return buildFromReview(draft, r, pack); };
const fails = (change: (r: Result) => void, re: RegExp) => assert.throws(() => run(change), (e: Error) => e instanceof TeacherError && re.test(e.message));

test("草稿自洽：知识点都在题库里登记过，二次函数的题一道不漏，每个知识点、每项要求都有题", () => {
  const registered = new Set(pack.nodes.map((n) => n.id));
  assert.deepEqual(draft.nodes.filter((n) => !registered.has(n.id)), []);
  const fun = pack.items.filter((i) => i.id.startsWith("Q-FUN-") || /^Q-SPR-(DP|QF)-/.test(i.id)).map((i) => i.id);
  assert.deepEqual(Object.keys(draft.items).sort(), fun.sort());
  const units = new Set(Object.values(draft.items).map((t) => `${t.node} ${t.level}`));
  assert.deepEqual([...units].sort(), draft.nodes.flatMap((n) => n.levels.map((l) => `${n.id} ${l}`)).sort());
});

test("全部确认：没有丢弃的前置、没有缺边界；标签全部带要求、状态已批准；同样输入两次结果相同", () => {
  const a = run(), b = run();
  assert.equal(a.map.nodes.filter((n) => n.level === "node").length, draft.nodes.length);
  assert.deepEqual(a.map.droppedTransitive, []);
  assert.deepEqual(a.map.report.expected_missing_boundary, []);
  assert.equal(a.map.edges.length, draft.nodes.flatMap((n) => n.prerequisites).length);
  const rows = [...a.tagsSql.matchAll(/'aya', '(Q-[^']+)', '([^']+)', ARRAY\['([^']+)'\]::kge\.node_id\[\], '(\w+)', (?:NULL|'[0-9a-f-]+'), 'legacy', 'unverified', 'approved'\)/g)];
  assert.equal(rows.length, Object.keys(draft.items).length);
  assert.ok(rows.every((r) => r[2] === r[3]));
  assert.deepEqual([a.map.sql, a.tagsSql, a.bindSql], [b.map.sql, b.tagsSql, b.bindSql]);
  assert.ok(a.map.sql.includes("'teacher:aya-review prerequisites'") && !a.map.sql.includes("legacy:aya"));
});

test("老师改过的内容照写；没确认的知识点和题目不收，并逐条列出", () => {
  const r = run((x) => {
    x.points["K-FUN-0902"]!.includes = ["老师改写的一条"];
    x.points["S-FUN-0968"]!.v = "drop"; x.items["Q-FUN-U12-D-001"]!.v = "";
    x.items["Q-FUN-U11-R-001"]!.v = "fix"; x.items["Q-FUN-U06-R-001"]!.v = "drop";
    x.points["K-FUN-0907"]!.n = "名称改成\n自变量的范围";
    x.tags["Q-FUN-U13-T-003"] = { node: "MD-FUN-0980", level: "apply" };
  });
  assert.ok(r.map.sql.includes("ARRAY['老师改写的一条']"));
  assert.ok(!r.map.sql.includes("S_FUN_0968"));
  for (const id of ["Q-FUN-U12-D-001", "Q-FUN-U11-R-001", "Q-FUN-U06-R-001"]) assert.ok(!r.tagsSql.includes(id), id);
  assert.match(r.tagsSql, /'Q-FUN-U13-T-003', 'MATH\.FUNC\.FUN_MOD\.MD_FUN_0980'/);
  assert.deepEqual(r.notes, ["二次函数的自变量：名称改成 自变量的范围"]);
  assert.deepEqual(r.skipped, ["S-FUN-0968 解二次函数正负区间：老师选了不要", "Q-FUN-U06-R-001：老师选了不用", "Q-FUN-U11-R-001：要改", "Q-FUN-U12-D-001：老师还没核"]);
});

test("对不上的整份拒绝：题目的知识点没确认、要求没勾、栏目空着、先会的没确认、没有可用的题", () => {
  fails((r) => { r.points["S-FUN-0968"]!.v = ""; }, /Q-FUN-U12-D-001：考的知识点没有确认/);
  fails((r) => { r.tags["Q-FUN-U12-D-001"]!.level = "know"; }, /要求（know）不在/);
  fails((r) => { r.points["K-FUN-0902"]!.excludes = []; }, /“不包含”空着/);
  fails((r) => { r.points["K-FUN-0907"]!.v = "drop"; r.items["Q-FUN-U01-T-002"]!.v = "drop"; }, /要先会的“二次函数的自变量”没有确认/);
  fails((r) => { r.items["Q-FUN-U12-D-001"]!.v = "drop"; }, /解二次函数正负区间：没有一道可以用的题/);
  fails((r) => { for (const p of Object.values(r.points)) p.v = ""; for (const i of Object.values(r.items)) i.v = ""; }, /没有确认过的知识点/);
});

test("认不出的文件拒绝：旧格式、别的题库版本、草稿外的知识点或题目、互为前提", () => {
  fails((r) => { r.format = "aya-review-result/1"; }, /旧版核题表/);
  fails((r) => { r.pack_version = "0.0.0"; }, /现在是/);
  fails((r) => { r.points["K-FUN-9999"] = r.points["K-FUN-0902"]!; }, /不在草稿里/);
  fails((r) => { r.tags["Q-ALG-U01-D-001"] = { node: "K-FUN-0902", level: "understand" }; }, /不在草稿里/);
  assert.throws(() => run((r) => { r.points["K-FUN-0902"]!.prerequisites = ["S-FUN-0908"]; }), /成环/);
  assert.throws(() => run((r) => { r.points["K-FUN-0902"]!.examples = ["小明同学写的 y=x²"]; }), /个人信息/);
});
