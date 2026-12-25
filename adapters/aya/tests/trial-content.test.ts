// 试用环境的合成内容（deploy/compose/trial-content，specs/t2-trial-data）：改题、改讲评课后在这里先发现问题，不等到起环境。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeAnswer } from "../src/core/grading.ts";
import { loadPackFrom } from "../src/content.ts";
import { loadLessonsFrom } from "../src/lessons.ts";
import { hintTexts } from "../src/pack/hint-scan.ts";
import { realPack } from "./helpers.ts";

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

test("合成题库盖住诊断夹具的全部题目，题型与选项键一致；再练判分登记与题库逐题对应", () => {
  const fixture = read(new URL("../../../services/learning/learning/diagnosis/fixtures/quad-synthetic.json", import.meta.url));
  for (const f of fixture.items) {
    const it = loaded.itemById.get(f.item_id);
    assert.ok(it, f.item_id);
    assert.equal(it.format, f.format, f.item_id);
    assert.deepEqual(it.options?.map((o) => o.key), f.options?.map((o: { key: string }) => o.key), f.item_id);
  }
  const reg = read(new URL("practice-items.synthetic.json", dir));
  assert.deepEqual(reg.items.map((r: { item_id: string }) => r.item_id).sort(), items.map((i) => i.id).sort());
});

test("试用种子登记的题型与题库一致（掌握的“稳定”门槛按它数题型）", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../../db/seeds/dev/trial-synthetic.sql", import.meta.url)), "utf8");
  const ids = [...sql.matchAll(/\('((?:Q|SYNP)-[A-Z0-9-]+)', 'MATH/g)].map((m) => m[1]!);
  const single = new Set([...sql.match(/CASE WHEN t\.item_id IN \(([^)]*)\) THEN 'single_choice' ELSE 'fill_blank' END/)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!));
  assert.ok(ids.length > 0 && [...single].every((id) => ids.includes(id)));
  for (const id of ids) assert.equal(loaded.itemById.get(id)?.format, single.has(id) ? "single" : "fill", id);
});

test("合成讲评课能读入，绑定的题在题库里；没开候选版开关时题库与讲评课都拒绝加载", () => {
  const lessons = loadLessonsFrom(path("aya-lessons.synthetic.json"), loaded, true);
  assert.equal(lessons.byRef.size, 3);
  assert.throws(() => loadPackFrom({ packPath: path("aya-pack.synthetic.json"), candidateAllowed: false }));
  assert.throws(() => loadLessonsFrom(path("aya-lessons.synthetic.json"), loaded, false));
});
