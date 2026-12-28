// 老师核题表导出的结果 → 地图草稿、题目标签（specs/math-content-opening 第四节第 2 条）。
// 纯函数、确定性；不连库、不需要旧题库。知识点骨架的转换沿用 KGE-01 的 build()，这里只把老师确认过的内容交给它。
// 标签写成“已批准”：它们属于草稿版本，要两位老师在审核台批准整张地图才对外生效（迁移 0019：草稿上的原子随整个版本签字发布）。
// 老师没确认的一律不导入；对不上的整份拒绝，不猜、不部分生成。
import { build, stableUuid, type BuildResult, type KgeKind, type LegacyNode, type NodeOverride } from "../../../kge-inventory/src/import/build.ts";
import { insert, ITEM_FAMILY_COLUMNS, nodeArray, q } from "../items/sql.ts";

export const DRAFT_FORMAT = "kge-teacher-draft/1";
export const RESULT_FORMAT = "aya-review-result/2";

export interface DraftNode {
  id: string; name: string; kind: "kp" | "ability_kp"; cluster: string; cluster_name: string;
  levels: string[]; includes: string[]; excludes: string[]; examples: string[]; prerequisites: string[];
}
export interface TeacherDraft {
  format: string; chapter: string; map_version: string; domain: { segment: string; name: string };
  nodes: DraftNode[]; items: Record<string, { node: string; level: string }>;
}
export interface TeacherBuild { map: BuildResult; tagsSql: string; bindSql: string; skipped: string[]; notes: string[]; items: { id: string; node: string; level: string }[] }

export class TeacherError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) { super(`核题结果还不能生成地图：\n- ${problems.join("\n- ")}`); this.problems = problems; }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const FIELDS = ["includes", "excludes", "examples", "levels", "prerequisites"] as const;
const FIELD_NAME = { includes: "包含", excludes: "不包含", examples: "典型题例", levels: "要求到哪一步" } as const;

export interface PackInfo { pack_version: string; curriculum: Record<string, string | number>; items: { id: string }[] }

export function buildFromReview(draft: TeacherDraft, result: unknown, pack: PackInfo): TeacherBuild {
  if (draft.format !== DRAFT_FORMAT) throw new TeacherError([`草稿格式应为 ${DRAFT_FORMAT}`]);
  if (!isObj(result) || result.format !== RESULT_FORMAT) throw new TeacherError([`结果文件格式应为 ${RESULT_FORMAT}（旧版核题表导出的没有知识点说明，请用新表载入后再导出）`]);
  if (result.pack_version !== pack.pack_version) throw new TeacherError([`结果文件是题库 ${String(result.pack_version)} 的，现在是 ${pack.pack_version}`]);
  const { points, tags, items } = result;
  if (!isObj(points) || !isObj(tags) || !isObj(items)) throw new TeacherError(["结果文件缺 points、tags 或 items"]);

  const problems: string[] = [];
  // 老师写的意见（例如要改名称）工具不会自动照办，列出来由人处理
  const note = (name: string, v: unknown): string[] => (isObj(v) && typeof v.n === "string" && v.n.trim() ? [`${name}：${v.n.trim().replace(/\s+/g, " ")}`] : []);
  const notes = [...draft.nodes.flatMap((n) => note(n.name, points[n.id])), ...Object.keys(draft.items).sort(cmp).flatMap((id) => note(id, items[id]))];
  const known = new Map(draft.nodes.map((n) => [n.id, n]));
  for (const id of Object.keys(points)) if (!known.has(id)) problems.push(`结果里的知识点 ${id} 不在草稿里`);
  for (const id of Object.keys(tags)) if (!Object.hasOwn(draft.items, id)) problems.push(`结果里的题目 ${id} 不在草稿里`);
  const registered = new Set(pack.items.map((i) => i.id));

  // 1. 知识点：只收老师选了“说明没问题”的
  const kept = new Map<string, DraftNode>();
  const skipped: string[] = [];
  for (const n of draft.nodes) {
    const p = points[n.id];
    if (!isObj(p) || p.v !== "ok") { skipped.push(`${n.id} ${n.name}：${isObj(p) && p.v === "drop" ? "老师选了不要" : "老师还没确认"}`); continue; }
    if (!FIELDS.every((f) => texts(p[f]))) { problems.push(`${n.name}：说明的格式不对`); continue; }
    const got = { ...n, ...Object.fromEntries(FIELDS.map((f) => [f, p[f]])) } as DraftNode;
    for (const [f, name] of Object.entries(FIELD_NAME)) if (got[f as keyof typeof FIELD_NAME].length === 0) problems.push(`${n.name}：“${name}”空着`);
    kept.set(n.id, got);
  }
  for (const n of kept.values()) for (const p of n.prerequisites) if (!kept.has(p)) problems.push(`${n.name}：要先会的“${known.get(p)?.name ?? p}”没有确认，请确认它或去掉这一条`);

  // 2. 题目：只收“可以用”的；考的知识点必须确认过，要求必须在它勾选的里面
  const used: TeacherBuild["items"] = [];
  for (const id of Object.keys(draft.items).sort(cmp)) {
    const verdict = items[id];
    if (!isObj(verdict) || verdict.v !== "ok") { skipped.push(`${id}：${isObj(verdict) && verdict.v === "fix" ? "要改" : isObj(verdict) && verdict.v === "drop" ? "老师选了不用" : "老师还没核"}`); continue; }
    if (!registered.has(id)) { problems.push(`${id} 不在题库里`); continue; }
    const t = tags[id];
    const node = isObj(t) && typeof t.node === "string" ? kept.get(t.node) : undefined;
    if (!isObj(t) || !node) { problems.push(`${id}：考的知识点没有确认`); continue; }
    if (typeof t.level !== "string" || !node.levels.includes(t.level)) { problems.push(`${id}：要求（${String(t.level)}）不在“${node.name}”勾选的里面`); continue; }
    used.push({ id, node: node.id, level: t.level });
  }
  const withItems = new Set(used.map((u) => u.node));
  for (const n of kept.values()) if (!withItems.has(n.id)) problems.push(`${n.name}：没有一道可以用的题，请补题或选“不要这个知识点”`);
  if (kept.size === 0) problems.push("没有确认过的知识点");
  if (problems.length > 0) throw new TeacherError(problems);

  // 3. 交给 KGE-01 的转换：编号、主题、前置边（环拒绝、传递边丢弃）、旧编码迁移、能力视图挂接、文本检查都在那里
  const legacy: LegacyNode[] = [...kept.values()].map((n) => ({
    id: n.id, name: n.name, kind: n.id.split("-")[0]!.slice(0, 1), cluster: n.cluster, clusterName: n.cluster_name, core: "", prerequisites: n.prerequisites }));
  const nodes = Object.fromEntries([...kept.values()].map((n): [string, NodeOverride] => [n.id, {
    kind: n.kind as KgeKind, includes: n.includes, excludes: n.excludes, examples: n.examples, cognitive_levels: n.levels }]));
  const map = build(legacy, { topic: draft.chapter, version: draft.map_version, edgeEvidence: "teacher:aya-review prerequisites" }, { domain: draft.domain, nodes });
  const idOf = new Map(map.nodes.filter((n) => n.oldId).map((n) => [n.oldId!, n.id]));

  // 4. 题组：压轴专项里母题的切片、变式、挑战是一组（Q-SPR-DP-S1 → dp），同组的题不当作彼此独立的证据
  const groups = new Map<string, string[]>();
  for (const u of used) {
    const g = /^Q-SPR-([A-Z]+)-/.exec(u.id)?.[1]?.toLowerCase();
    if (g) groups.set(g, [...(groups.get(g) ?? []), u.id]);
  }
  const usedNode = new Map(used.map((u) => [u.id, idOf.get(u.node)!]));
  const families = [...groups].sort((a, b) => cmp(a[0], b[0])).map(([g, ids]) => {
    const n = new Map<string, number>();
    for (const id of ids) n.set(usedNode.get(id)!, (n.get(usedNode.get(id)!) ?? 0) + 1);
    const main = [...n].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0]![0];
    return { code: `aya-sprint-${g}`, id: stableUuid(`kge:aya:${draft.map_version}:item_family:aya-sprint-${g}`), main, ids: new Set(ids) };
  });

  const mv = q(map.mapVersionId);
  const head = (what: string) => [`-- 生成文件，勿手改：${what}（地图版本 aya ${draft.map_version}，由老师的核题结果生成，specs/math-content-opening）`,
    "-- 由 tools/kge-import/src/teacher 生成；文件自带事务，用 psql -X -v ON_ERROR_STOP=1 执行。不含题干、答案，不含任何学生数据。", "BEGIN;",
    "SET LOCAL standard_conforming_strings = on;"];
  const tagsSql = [...head("题目标签"),
    "-- 前提：import.sql 已执行；题目已由 tools/content-register/aya.ts 登记。标签随地图草稿一起由两位老师批准后才生效",
    "SET LOCAL ROLE starbuddy_kge;",
    ...insert("kge.item_family", ITEM_FAMILY_COLUMNS, families.map((f) => [q(f.id), mv, q(f.main), q(f.code)])),
    ...insert("kge.item_tag", ["map_version_id", "subject", "item_id", "main_node_id", "node_ids", "cognitive_level", "family_id", "source_kind", "license_state", "tag_review_status"],
      used.map((u) => { const f = families.find((x) => x.ids.has(u.id)); const n = idOf.get(u.node)!;
        return [mv, "'aya'", q(u.id), q(n), nodeArray([n]), q(u.level), f ? q(f.id) : "NULL", "'legacy'", "'unverified'", "'approved'"]; })),
    "COMMIT;", ""].join("\n");

  const c = pack.curriculum;
  const where = ["region", "exam_year", "grade", "textbook_version", "subject", "content_version"].map((k) => `${k} = ${typeof c[k] === "number" ? c[k] : q(String(c[k]))}`).join(" AND ");
  const bindSql = [...head("内容版本用哪张地图"),
    "-- 前提：地图已在审核台发布。执行后再到审核台提交、批准、发布内容版本",
    "SET LOCAL ROLE starbuddy_learning;",
    "DO $$ BEGIN",
    `  IF NOT EXISTS (SELECT 1 FROM platform.curriculum_version WHERE ${where} AND status = 'draft') THEN`,
    "    RAISE EXCEPTION '没有这个草稿内容版本：还没登记，或已经发布';",
    "  END IF;",
    "END $$;",
    `UPDATE platform.curriculum_version SET map_version_id = ${mv} WHERE ${where} AND status = 'draft';`,
    "COMMIT;", ""].join("\n");
  return { map, tagsSql, bindSql, skipped, notes, items: used };
}
