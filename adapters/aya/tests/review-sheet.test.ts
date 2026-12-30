// 老师核题表（specs/aya-review-sheet）：用真实内容包配合成的“旧题库”内容检查生成结果，不需要旧仓库。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { optionKeyMap } from "../src/pack/option-order.ts";
import type { StemEditFile } from "../src/pack/stem-convert.ts";
import { hintLevelFor, teachHint } from "../src/methods/teach.ts";
import { scanHints } from "../src/pack/hint-scan.ts";
import { buildSheet, checkHintDraft, isEdited, warningsOf, type HintDraft, type SheetDraft, type SheetLegacy, type SheetQuestion } from "../scripts/review-sheet/sheet.ts";
import { realPack } from "./helpers.ts";

const { pack, itemById } = realPack;
const file = JSON.parse(readFileSync(new URL("../content/stem-edits.json", import.meta.url), "utf8")) as StemEditFile;
const MARK = `</script><img src=x onerror="alert(1)">`;
const fake = (id: string): SheetQuestion => {
  const it = itemById.get(id)!;
  return {
    id, stem: `合成题干 ${MARK}`, analysis: "合成解析：选 A。",
    ...(it.options ? { options: it.options.map((o) => ({ key: o.key, text: `合成选项${o.key}（合成说明${o.key}）` })) } : {}),
  };
};
const nodeIds = [...new Set(pack.items.flatMap((i) => i.mainNodes))];
const ids = pack.items.map((i) => i.id);
const legacy: SheetLegacy = {
  chapters: [
    { id: "one", semester: "七年级上", name: "第一章", label: "合成", nodes: [...nodeIds.map((id) => ({ id, name: `点 ${id} $x^2$` })), { id: "K-NONE-0001", name: "没有题的点" }], questionIds: ids.slice(0, 700) },
    { id: "two", semester: "中考专题", name: "专项", label: "合成", nodes: [], questionIds: ids.slice(700) },
  ],
  questions: new Map(ids.map((id) => [id, fake(id)])),
  traps: new Map(),
};
const html = buildSheet(pack, file, legacy);
const article = (id: string) => html.slice(html.indexOf(`<article id="${id}"`), html.indexOf("</article>", html.indexOf(`<article id="${id}"`)));

test("每道题恰好出现一次，标准答案与内容包一致；改写过的排在每章最前", () => {
  const seen = [...html.matchAll(/<article id="([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...seen].sort(), [...ids].sort());
  for (const it of pack.items.filter((i) => i.options)) assert.deepEqual([...article(it.id).matchAll(/class="right"><b>(\w)/g)].map((m) => m[1]), it.answer, it.id);
  const edited = seen.slice(0, 700).map((id) => isEdited(id, file));
  assert.equal(edited.lastIndexOf(true) + 1, edited.filter(Boolean).length);
});

test("文字按文本转义；占位全部换掉；没有题的知识点不能选", () => {
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;/script&gt;&lt;img"));
  assert.equal(html.match(/<\/script>/g)!.length, 1);
  assert.ok(!/\{\{[A-Z]+\}\}/.test(html));
  assert.ok(html.includes("另有 1 个知识点没有题"));
  assert.ok(!html.includes('value="K-NONE-0001"'));
  assert.ok(html.includes('<span class="m">x²</span>'));
});

test("页面不联网：没有外部脚本、样式、图片和请求", () => {
  assert.ok(!/<(?:script|link|img|iframe)[^>]+(?:src|href)=|fetch\(|XMLHttpRequest|[:\s]url\(/.test(html));
});

test("解析里的选项字母、去掉的括号说明，都按学生看到的新字母写", () => {
  const id = file.strip_option_notes.find((x) => (optionKeyMap(x, itemById.get(x)!.options!.map((o) => o.key)).get("A") ?? "A") !== "A")!;
  const key = optionKeyMap(id, itemById.get(id)!.options!.map((o) => o.key)).get("A")!;
  assert.ok(article(id).includes(`合成解析：选 ${key}。`));
  assert.ok(article(id).includes(`<b>选项 ${key}</b>：去掉了 <del>（合成说明A）</del>`));
});

test("章节里少一道、多一道或重复一道都不生成", () => {
  const [one, two] = legacy.chapters as [SheetLegacy["chapters"][0], SheetLegacy["chapters"][0]];
  for (const q of [two.questionIds.slice(1), [...two.questionIds, "Q-NONE"], [...two.questionIds.slice(1), ids[0]!]]) {
    assert.throws(() => buildSheet(pack, file, { ...legacy, chapters: [one, { ...two, questionIds: q }] }), /对不上/);
  }
});

test("疑点：前几级提示含答案时，按适配器的同一判断写明平台不给看；第 4 级以后不提醒；选择题按“选 X”提醒", () => {
  const it = itemById.get("Q-ALG-U02-D-001")!;
  const leak = "可能已有答案";
  const hints = (hintPath: string[]) => warningsOf({ ...it, hintPath }, fake(it.id)).filter((w) => w.includes("答案"));
  assert.deepEqual(hints(["", "", "", "得 $3x+3$"]), ["第 3 级提示里有答案，平台不给学生看，学生会少看到提示"]);
  assert.deepEqual(hints(["", "", "", "", "得 $3x+3$"]), []);
  // 写法不同、适配器的原文比对认不出、但排出来一样的：提醒老师
  const degree = { ...it, answer: ["90°"], stem: [{ type: "paragraph" as const, runs: [{ type: "text" as const, text: "求角" }] }], hintPath: ["得 $90\\degree$"] };
  assert.ok(warningsOf(degree, fake(it.id)).some((w) => w.includes(leak)));
  // 真实内容包：被标“平台不给看”的，正是适配器不给原文的那些题
  const hidden = pack.items.filter((i) => [0, 1, 2, 3].some((l) => l < i.hintPath.length && teachHint(realPack, { skill_node: `aya:${i.mainNodes[0]}`, item_ref: `aya:${i.id}`, allowed_hint_level: l }).withheld));
  assert.deepEqual(pack.items.filter((i) => article(i.id).includes("平台不给学生看，")).map((i) => i.id), hidden.map((i) => i.id));
  const choice = pack.items.find((i) => i.format === "single")!;
  const chosen = (k: string) => warningsOf({ ...choice, hintPath: [`选 ${k}。`] }, fake(choice.id)).some((w) => w.includes(leak));
  assert.equal(chosen(choice.answer[0]!), true);
  assert.equal(chosen(choice.options!.find((o) => o.key !== choice.answer[0])!.key), false);
});

const draft = JSON.parse(readFileSync(new URL("../../../tools/kge-import/drafts/aya-fun.json", import.meta.url), "utf8")) as SheetDraft;

test("有草稿的章：说明卡先填好、按文本转义；每道题带知识点与要求选择；选第一批用草稿的知识点", () => {
  const nodes = draft.nodes.map((n, i) => (i === 0 ? { ...n, includes: [MARK] } : n));
  const funIds = Object.keys(draft.items), rest = ids.filter((id) => !(id in draft.items));
  const page = buildSheet(pack, file, { ...legacy, chapters: [
    { ...legacy.chapters[0]!, id: "fun", questionIds: funIds }, { ...legacy.chapters[1]!, nodes: legacy.chapters[0]!.nodes, questionIds: rest }] }, [{ ...draft, nodes }]);
  assert.equal(page.match(/class="card point"/g)!.length, draft.nodes.length);
  assert.ok(!page.includes("<img src=x") && page.match(/<\/script>/g)!.length === 1 && !/\{\{[A-Z]+\}\}/.test(page));
  const part = (id: string) => page.slice(page.indexOf(`<article id="${id}"`), page.indexOf("</article>", page.indexOf(`<article id="${id}"`)));
  for (const [id, t] of Object.entries(draft.items)) {
    assert.deepEqual([...part(id).matchAll(/<option value="([^"]+)" selected>/g)].map((m) => m[1]), [t.node, t.level], id);
    assert.ok(part(id).includes(`data-nodes="${t.node}"`), id);
  }
  assert.ok(!part(rest[0]!).includes("t-node"));
  const picker = page.slice(page.indexOf('data-pick="fun"') >= 0 ? page.indexOf('data-pick="fun"') : page.indexOf("data-pick"));
  assert.deepEqual([...picker.slice(0, picker.indexOf("</details>")).matchAll(/name="node" value="([^"]+)"/g)].map((m) => m[1]).sort(), draft.nodes.map((n) => n.id).sort());
});

test("草稿里的题不在内容包，或归到草稿外的知识点：不生成", () => {
  for (const items of [{ "Q-NONE": { node: draft.nodes[0]!.id, level: "apply" } }, { [ids[0]!]: { node: "K-NONE-0001", level: "apply" } }]) {
    assert.throws(() => buildSheet(pack, file, legacy, [{ chapter: "one", nodes: draft.nodes, items }]), /对不上题目或知识点/);
  }
});

const hints = (JSON.parse(readFileSync(new URL("../content/hint-drafts.json", import.meta.url), "utf8")) as { drafts: HintDraft[] }).drafts;

test("提示建议：平台扣下的每一级都有；每条都过检查；页面上改前改后和选择都在，没有建议的题不出现", () => {
  const held = pack.items.flatMap((i) => [0, 1, 2, 3].filter((l) => l < i.hintPath.length && teachHint(realPack, { skill_node: `aya:${i.mainNodes[0]}`, item_ref: `aya:${i.id}`, allowed_hint_level: l }).withheld).map((l) => `${i.id}/${l}`));
  assert.deepEqual(hints.filter((d) => d.reason === "answer_withheld").map((d) => `${d.id}/${d.level}`).sort(), held.sort());
  const page = buildSheet(pack, file, legacy, [], hints);
  const levelsOf = (id: string) => hints.filter((d) => d.id === id).map((d) => d.level);
  for (const id of ids) {
    const part = page.slice(page.indexOf(`<article id="${id}"`), page.indexOf("</article>", page.indexOf(`<article id="${id}"`)));
    assert.deepEqual([...part.matchAll(/<select name="h-(\d)">/g)].map((m) => Number(m[1])), levelsOf(id), id);
    assert.equal(part.includes('data-hints="1"'), levelsOf(id).length > 0, id);
  }
  assert.ok(page.includes(`另有 ${hints.length} 级提示写了改写建议`));
});

test("提示建议：全部采用后，不再有被平台扣下的提示，也没有禁语", () => {
  const to = new Map(hints.map((d) => [`${d.id}/${d.level}`, d.to]));
  const items = pack.items.map((i) => ({ ...i, hintPath: i.hintPath.map((h, l) => to.get(`${i.id}/${l}`) ?? h) }));
  assert.deepEqual(items.filter((i) => i.hintPath.some((_, l) => l <= 3 && hintLevelFor(i, l) === -1)).map((i) => i.id), []);
  assert.deepEqual(scanHints({ ...pack, items }, "strict").hits, []);
});

test("提示建议：对不上原文、仍写出答案、公式排不出、重复：不生成", () => {
  const d = hints.find((x) => x.id === "Q-FUN-U13-R-001")!, it = itemById.get(d.id)!;
  const bad = (to: string) => () => checkHintDraft(it, { ...d, to });
  assert.throws(bad("最大是 $25$。"), /仍有答案/);
  assert.throws(bad("配方得 \\dfrac{1}{2}"), /没有放在/);
  assert.throws(() => checkHintDraft(it, { ...d, from: "别的" }), /对不上内容包/);
  assert.throws(() => checkHintDraft(undefined, d), /对不上内容包/);
  // 平台的原文比对认不出分数写法，这里按排出来的样子再比一遍
  const f = hints.find((x) => x.id === "Q-APP-U04-D-001")!;
  assert.throws(() => checkHintDraft(itemById.get(f.id), { ...f, to: "就是 $\\dfrac{1}{4}$，别约错。" }), /仍有答案/);
  assert.throws(() => buildSheet(pack, file, legacy, [], [d, d]), /写了两遍/);
});
