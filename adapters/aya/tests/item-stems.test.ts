// 题面进内容包（specs/aya-item-stems）：转换规则、选项重新标字母、修改清单，以及对真实内容包成品的核对。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runsPlain } from "../src/rich-text.ts";
import { NAMED_LETTER_ITEMS, optionKeyMap, relabelHint } from "../src/pack/option-order.ts";
import { applyEdits, checkHint, convertRuns, convertStem, GIVEAWAY, stripNote, stripTags, type StemEditFile } from "../src/pack/stem-convert.ts";
import { ANSWER_IS_A_GIVEN } from "../src/pack/stem-reviewed.ts";
import { realPack } from "./helpers.ts";

const text = (t: string) => ({ type: "text", text: t });
const math = (l: string) => ({ type: "math", latex: l });
const items = realPack.pack.items;
const choice = items.filter((i) => i.options);

test("转换：强调去掉、换行分段、空格线统一、公式原样保留", () => {
  assert.deepEqual(convertStem("解方程：$x(x-4)=5x$\n\n请填写**所有**的根", "t"), [
    { type: "paragraph", runs: [text("解方程："), math("x(x-4)=5x")] },
    { type: "paragraph", runs: [text("请填写所有的根")] },
  ]);
  assert.deepEqual(convertRuns("$y=$ ______。", "t"), [math("y="), text(" ____。")]);
});

test("转换：平台排不出的写法换成等价写法", () => {
  const cases: [string, unknown[]][] = [
    ["$\\angle C=90°$", [math("\\angle C=90\\degree")]],
    ["$45^\\circ$与$45^{\\circ}$", [math("45\\degree"), text("与"), math("45\\degree")]],
    ["$12℃$", [math("12\\degree\\mathrm{C}")]],
    ["$x\\tan50°$", [math("x\\mathrm{tan}50\\degree")]],
    ["$\\arctan0.75$", [math("\\mathrm{arctan}0.75")]],
    ["$\\odot O$ 的半径", [text("⊙"), math("O"), text(" 的半径")]],
    ["$AB=5\\ \\text{厘米}$，$BC$", [math("AB=5"), text("厘米，"), math("BC")]],
    ["$16\\ \\text{cm}^2$", [math("16\\ \\text{cm}^2")]],
    ["$[142,147)、[147,152)$", [math("[142,147)"), text("、"), math("[147,152)")]],
    ["$\\sum(x_i-\\bar x)$", [text("Σ"), math("(x_i-"), text("x\u0304"), math(")")]],
    ["$0.\\dot{3}$", [math("0."), text("3\u0307")]],
    ["$A\\leftrightarrow C$", [math("A"), text("↔"), math("C")]],
  ];
  for (const [src, want] of cases) assert.deepEqual(convertRuns(src, "t"), want, src);
});

test("转换：换不了的写法报错，不生成内容包", () => {
  assert.throws(() => convertRuns("$\\dfrac{对边}{邻边}$", "题 X"), /题 X.*修改清单/);
  assert.throws(() => convertRuns("$\\sqrt{\\square}$", "题 X"), /修改清单/);
  assert.throws(() => convertRuns("一个 $ 不成对", "题 X"), /不成对/);
});

test("修改清单：原文必须恰好出现一次；末尾括号说明只去最后一对", () => {
  const e = { id: "Q-X", field: "stem", from: "如图，", to: "", reason: "no_figure" } as const;
  assert.equal(applyEdits("如图，三角形", [e]), "三角形");
  assert.throws(() => applyEdits("三角形", [e]), /对不上原文/);
  assert.throws(() => applyEdits("如图，如图，", [e]), /对不上原文/);
  assert.equal(stripNote("宽为 $8$ 厘米（把长、宽的答案对应反了）"), "宽为 $8$ 厘米");
  assert.equal(stripNote("（甲）与（乙）相等"), "（甲）与（乙）相等");
  const file = JSON.parse(readFileSync(new URL("../content/stem-edits.json", import.meta.url), "utf8")) as StemEditFile;
  assert.equal(file.format, "aya-stem-edits/1");
  for (const id of [...file.strip_option_notes, ...file.edits.map((x) => x.id), ...NAMED_LETTER_ITEMS, ...ANSWER_IS_A_GIVEN]) assert.ok(realPack.itemById.has(id), id);
});

test("内部标签：题干里的去掉，正文的括号不动；认不出的标签报错，不生成内容包", () => {
  const cases: [string, string][] = [
    ["【复测】求 $k$。", "求 $k$。"],
    ["（延迟复测）化简：", "化简："],
    ["求 $x$ 的取值范围（延迟复测：请独立写出依据的性质并检验）。\n\n请填写", "求 $x$ 的取值范围。\n\n请填写"],
    ["阅读材料：甲。\n\n【切片① 读懂规则】依据是：", "阅读材料：甲。\n\n依据是："],
    ["【母题变式 · 改条件】抛物线（$a>0$）", "抛物线（$a>0$）"],
    ["下列做法（多选）", "下列做法（多选）"],
  ];
  for (const [src, want] of cases) assert.equal(stripTags(src, "t"), want, src);
  assert.throws(() => stripTags("【切片】求 $k$", "题 X"), /题 X.*认不出/);
  assert.throws(() => stripTags("求 $k$（限时复测）", "题 X"), /题 X.*认不出/);
});

test("提示：公式命令写在 $ 外面或 $ 不成对就报错", () => {
  assert.equal(checkHint("$\\dfrac12$ 直角", "t"), "$\\dfrac12$ 直角");
  assert.throws(() => checkHint("\\dfrac12 直角", "题 X"), /题 X.*修改清单/);
  assert.throws(() => checkHint("一个 $ 不成对", "题 X"), /修改清单/);
});

test("选项重新标字母：一一对应、只取决于题号；提示里的字母跟着换，点名和方案名不动", () => {
  const m = optionKeyMap("Q-X-1", ["A", "B", "C", "D"]);
  assert.deepEqual([...m.keys()].sort(), ["A", "B", "C", "D"]);
  assert.deepEqual([...m.values()].sort(), ["A", "B", "C", "D"]);
  assert.deepEqual([...optionKeyMap("Q-X-1", ["D", "C", "B", "A"])].sort(), [...m].sort());
  const swap = new Map([["A", "C"], ["B", "A"], ["C", "D"], ["D", "B"]]);
  assert.equal(relabelHint("Q-X-1", "结论：A。注意 $A$ 点；看选项B、C、D", swap), "结论：C。注意 $A$ 点；看选项A、B、D");
  assert.equal(relabelHint("Q-X-1", "选 AA 判定，∠A 与 A' 不动", swap), "选 AA 判定，∠A 与 A' 不动");
  assert.equal(relabelHint("Q-APP-U02-D-001", "看重稳定可选 B。结论要有条件。选 A。", swap), "看重稳定可选 B。结论要有条件。选 C。");
});

test("真实内容包：721 道题都有题面，选择题每个选项都有内容且互不相同", () => {
  assert.equal(items.filter((i) => i.stem).length, 721);
  for (const it of choice) {
    const texts = it.options!.map((o) => runsPlain(it.option_content![o.key]!));
    assert.equal(new Set(texts).size, texts.length, it.id);
  }
});

test("真实内容包：正确选项不集中在一个字母（旧题库 369 道单选里 349 道是 A）", () => {
  const single = choice.filter((i) => i.format === "single");
  const n: Record<string, number> = {};
  for (const it of single) n[it.answer[0]!] = (n[it.answer[0]!] ?? 0) + 1;
  assert.equal(single.length, 369);
  for (const k of ["A", "B", "C", "D"]) assert.ok(n[k]! / single.length > 0.15 && n[k]! / single.length < 0.35, `${k} ${n[k]}`);
});

test("真实内容包：提示里写明“选 X、结论 X、只有 X”的，X 就是标准答案", () => {
  let checked = 0;
  for (const it of choice) {
    for (const h of it.hintPath) {
      for (const m of h.matchAll(/(?<!可)(?:选|结论：?|只有|答案|步骤是)\s*([A-D](?:、[A-D])*)(?![A-Za-z、])/g)) {
        if (/^\s*了/.test(h.slice(m.index + 1))) continue;
        assert.deepEqual(m[1]!.split("、"), it.answer, `${it.id}：${h}`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 80, String(checked));
});

test("真实内容包：选项没有自己写明错在哪里；题面不提看不到的图，也不靠上一题，没有内部标签；提示的公式都排得出", () => {
  for (const it of items) {
    for (const runs of Object.values(it.option_content ?? {})) assert.ok(!GIVEAWAY.test(runsPlain(runs)), `${it.id}：${runsPlain(runs)}`);
    const stem = it.stem!.map((p) => runsPlain(p.runs)).join(" ");
    assert.ok(!/如图|下图|上图|右图|左图|图所示|接上题|承接上题/.test(stem), `${it.id}：${stem}`);
    assert.equal(stripTags(stem, it.id), stem, `${it.id} 的题干还带着内部标签`);
    it.hintPath.forEach((h, i) => checkHint(h, `${it.id} 第 ${i} 级提示`));
  }
});
