// 试用环境的内容（deploy/compose/trial-content，specs/t2-trial-data、specs/trial-real-items）：改题、改讲评课后在这里先发现问题，不等到起环境。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeAnswer } from "../src/core/grading.ts";
import { loadPackFrom } from "../src/content.ts";
import { loadLessonsFrom } from "../src/lessons.ts";
import { hintTexts } from "../src/pack/hint-scan.ts";
import { buildTrial, trialId, type RealItems } from "../scripts/build-trial-pack.ts";
import { realPack, unadmittedPack } from "./helpers.ts";

const dir = new URL("../../../deploy/compose/trial-content/", import.meta.url);
const path = (n: string) => fileURLToPath(new URL(n, dir));
const read = (u: URL) => JSON.parse(readFileSync(u, "utf8"));
const loaded = loadPackFrom({ packPath: path("aya-pack.synthetic.json"), candidateAllowed: true });
const items = loaded.pack.items;

test("合成题库：每题都有题面、已准入、自编来源；内容版本与真实内容包同一组；提示条数与 C9 检查记录一致", () => {
  assert.deepEqual(loaded.pack.curriculum, realPack.pack.curriculum);
  for (const it of items) {
    assert.ok(it.stem && it.stem.length > 0, it.id);
    assert.equal(it.admission, "admitted", it.id);
    assert.equal(it.source.source_type, "self_authored", it.id);
  }
  assert.equal(loaded.pack.hint_scan.mode, "strict");
  assert.equal(loaded.pack.hint_scan.texts, hintTexts(loaded.pack).length);
});

test("合成题库：标准答案判对，别的答案判错", () => {
  for (const it of items) {
    assert.equal(gradeAnswer(it, it.answer).correct, true, it.id);
    const wrong = it.format === "fill" ? ["12345"] : [it.options!.find((o) => !it.answer.includes(o.key))!.key];
    assert.equal(gradeAnswer(it, wrong).correct, false, it.id);
  }
});

test("自编题与诊断夹具同号的题，题型与选项键一致（讲题对话评测按它取题）", () => {
  const fixture = read(new URL("../../../services/learning/learning/diagnosis/fixtures/quad-synthetic.json", import.meta.url));
  for (const f of fixture.items) {
    const it = loaded.itemById.get(f.item_id);
    assert.ok(it, f.item_id);
    assert.equal(it.format, f.format, f.item_id);
    assert.deepEqual(it.options?.map((o) => o.key), f.options?.map((o: { key: string }) => o.key), f.item_id);
  }
});

// ---------- 试用环境实际用的那一份：诊断出真题，再练、复测出自编题（specs/trial-real-items） ----------
const trial = loadPackFrom({ packPath: path("aya-pack.trial.json"), candidateAllowed: true });
const map: RealItems = read(new URL("real-items.json", dir));
const realIds = Object.values(map.nodes).flat();

test("试用题库与诊断题单由脚本生成，没有手改（改了来源就重跑 npm run build:trial-pack）", () => {
  const out = buildTrial();
  assert.equal(readFileSync(new URL("aya-pack.trial.json", dir), "utf8"), out.pack);
  assert.equal(readFileSync(new URL("diagnosis.trial.json", dir), "utf8"), out.diagnosis);
});

test("真题原样照搬、照旧标着来源未核实；自编题全部换成 SYNP- 题号，同一题号只有一份内容", () => {
  assert.equal(new Set(realIds).size, realIds.length);
  for (const id of realIds) {
    assert.deepEqual(trial.itemById.get(id), unadmittedPack.itemById.get(id), id);
    assert.equal(trial.itemById.get(id)!.admission, "source_unverified", id);
  }
  for (const it of trial.pack.items) if (!realIds.includes(it.id)) assert.ok(it.id.startsWith("SYNP-") && it.admission === "admitted", it.id);
  assert.equal(trial.pack.items.length, realIds.length + items.length);
  for (const it of items) {
    const { id: _a, mainNodes: _b, ...got } = trial.itemById.get(trialId(it.id))!;
    const { id: _c, mainNodes: _d, ...want } = it;
    assert.deepEqual(got, want, it.id);
  }
  assert.equal(trial.pack.hint_scan.texts, hintTexts(trial.pack).length);
});

test("诊断题单只用试用地图里的知识点；目标及其全部强前置都有真题可出", () => {
  const d = read(new URL("diagnosis.trial.json", dir));
  const nodes = new Set(d.nodes.map((n: { node_id: string }) => n.node_id));
  for (const n of Object.keys(map.nodes)) assert.ok(nodes.has(n), n);
  const todo: string[] = Object.values(map.targets).flat();
  const seen = new Set<string>();
  while (todo.length) {
    const n = todo.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    assert.ok(map.nodes[n]?.length, `${n} 没有真题`);
    todo.push(...d.edges.filter((e: { to: string; strength: string }) => e.to === n && e.strength === "strong").map((e: { from: string }) => e.from));
  }
});

test("试用种子给真题挂的知识点与 real-items.json 逐条一致", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../../db/seeds/dev/trial-synthetic.sql", import.meta.url)), "utf8");
  const got = [...sql.matchAll(/\('(Q-[A-Z0-9-]+)', '(MATH\.SYN[A-Z_.]+)'\)/g)].map((m) => `${m[1]} ${m[2]}`).sort();
  assert.deepEqual(got, Object.entries(map.nodes).flatMap(([n, ids]) => ids.map((i) => `${i} ${n}`)).sort());
});

test("真题：标准答案判对，别的答案判错；同一知识点的自编题能接上做错的真题", () => {
  for (const id of realIds) {
    const it = trial.itemById.get(id)!;
    const right = it.format === "fill" ? [it.answer[0]!] : it.answer;
    assert.equal(gradeAnswer(it, right).correct, true, id);
    const wrong = it.format === "fill" ? ["12345"] : [it.options!.find((o) => !it.answer.includes(o.key))!.key];
    assert.equal(gradeAnswer(it, wrong).correct, false, id);
  }
  const sql = readFileSync(fileURLToPath(new URL("../../../db/seeds/dev/trial-synthetic.sql", import.meta.url)), "utf8");
  for (const [, id, node] of sql.matchAll(/\('(SYNP-(?:FUN|SPR)-[A-Z0-9-]+)', '(MATH\.SYN[A-Z_.]+)', /g)) {
    const own = new Set(trial.itemById.get(id!)!.mainNodes);
    for (const r of map.nodes[node!] ?? []) assert.ok(trial.itemById.get(r)!.mainNodes.some((n) => own.has(n)), `${r} → ${id}`);
  }
});

test("试用种子登记的题型与题库一致（掌握的“稳定”门槛按它数题型）", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../../db/seeds/dev/trial-synthetic.sql", import.meta.url)), "utf8");
  const ids = [...sql.matchAll(/\('(SYNP-[A-Z0-9-]+)', 'MATH/g)].map((m) => m[1]!);
  const single = new Set([...sql.match(/CASE WHEN t\.item_id IN \(([^)]*)\) THEN 'single_choice' ELSE 'fill_blank' END/)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!));
  assert.ok(ids.length > 0 && [...single].every((id) => ids.includes(id)));
  for (const id of ids) assert.equal(trial.itemById.get(id)?.format, single.has(id) ? "single" : "fill", id);
});

test("合成讲评课能读入，绑定的题在题库里；没开候选版开关时题库与讲评课都拒绝加载", () => {
  const lessons = loadLessonsFrom(path("aya-lessons.synthetic.json"), trial, true);
  assert.equal(lessons.byRef.size, 3);
  assert.throws(() => loadPackFrom({ packPath: path("aya-pack.trial.json"), candidateAllowed: false }));
  assert.throws(() => loadLessonsFrom(path("aya-lessons.synthetic.json"), trial, false));
});
