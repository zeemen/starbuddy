// 移植的纯函数：模型输出校验、确定性后处理（clamp、0.5 倍数、重算、证据位置、矛盾复核）、
// m3ToDimensionRates、scoreLocate（去掉 coaching 文案）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { m3ToDimensionRates } from "../src/core/ability-signal.ts";
import { locateSignalRate, scoreLocate } from "../src/core/locate.ts";
import type { PackItem } from "../src/content.ts";
import { JUDGMENT_CONSISTENCY, locateQuote, parseModelOutput, postProcess, roundHalf, type ModelPoint } from "../src/core/m3-postprocess.ts";
import { itemOf } from "./helpers.ts";

const item = itemOf("synthetic-m3-01"); // 三点各 2 分，满分 6；allowed_scores [0, 1, 2]
/** 合成作答：三个采分点的核心术语依次排列 */
const ANSWER = "参与民主决策基层群众自治增强规则意识";
const QUOTES: Record<string, string> = { p1: "参与民主决策", p2: "基层群众自治", p3: "增强规则意识" };
const mp = (point_id: string, over: Partial<ModelPoint> = {}): ModelPoint => ({
  point_id,
  judgment: "full",
  score_awarded: 2,
  evidence_quote: QUOTES[point_id] ?? "参与",
  attribution: "none",
  ...over,
});
/** 同一道题，但 p2 的给分规则允许 0.5 步长（测 clamp 与取 0.5 倍数） */
const halfStepItem: PackItem = {
  ...item,
  points: item.points.map((p) => (p.point_id === "p2" ? { ...p, partial_credit_rule: { ...p.partial_credit_rule, allowed_scores: [0, 0.5, 1, 1.5, 2] } } : p)),
};

test("parseModelOutput：只收约定结构；多字段、重复点、非 JSON、过长都返回 null；允许一层 ```json 代码块", () => {
  const good = { points: [mp("p1")] };
  assert.deepEqual(parseModelOutput(JSON.stringify(good)), good.points);
  assert.deepEqual(parseModelOutput("```json\n" + JSON.stringify(good) + "\n```"), good.points);
  for (const bad of [
    "not json",
    JSON.stringify({ points: [] }),
    JSON.stringify({ points: [mp("p1")], total_score: 2 }),
    JSON.stringify({ points: [{ ...mp("p1"), comment: "x" }] }),
    JSON.stringify({ points: [mp("p1"), mp("p1")] }),
    JSON.stringify({ points: [{ ...mp("p1"), judgment: "完整命中" }] }),
    JSON.stringify({ points: [{ ...mp("P1") }] }),
    JSON.stringify({ points: [{ ...mp("p1"), evidence_quote: 1 }] }),
    "前缀 " + JSON.stringify(good),
    JSON.stringify(good) + " ".repeat(40_000),
  ]) {
    assert.equal(parseModelOutput(bad), null, bad.slice(0, 60));
  }
});

test("postProcess：clamp 到 [0, 分值]、取 0.5 倍数、重算总分；满分标记", () => {
  assert.equal(roundHalf(1.3), 1.5);
  assert.equal(roundHalf(1.2), 1);
  const pts = [mp("p1", { score_awarded: 9 }), mp("p2", { judgment: "partial", score_awarded: 1.3, attribution: "guifan_cuo" }), mp("p3", { judgment: "miss", score_awarded: -1, attribution: "shenti_cuo", evidence_quote: null })];
  const r = postProcess(halfStepItem, pts, ANSWER);
  assert.deepEqual(r.points.map((p) => (p.decided ? p.score : null)), [2, 1.5, 0]);
  assert.equal(r.total, 3.5);
  assert.equal(r.fullScore, false);
  const full = postProcess(item, ["p1", "p2", "p3"].map((id) => mp(id)), ANSWER);
  assert.equal(full.total, 6);
  assert.equal(full.fullScore, true);
});

test("postProcess：clamp 与取 0.5 倍数之后不在 allowed_scores 里 → 该点转复核，不采用模型分数", () => {
  const r = postProcess(item, [mp("p1"), mp("p2", { judgment: "partial", score_awarded: 1.3, attribution: "guifan_cuo" }), mp("p3")], ANSWER);
  assert.deepEqual(r.points[1], { point_id: "p2", decided: false, max: 2, reason: "score_not_allowed" });
  assert.equal(r.total, null);
  // all_or_nothing：只允许 0 与满分，1 分转复核
  const aon: PackItem = {
    ...item,
    points: item.points.map((p) => (p.point_id === "p1" ? { ...p, partial_credit_rule: { mode: "all_or_nothing", allowed_scores: [0, 2], description: "合成：全对才给分" } } : p)),
  };
  const r2 = postProcess(aon, [mp("p1", { judgment: "partial", score_awarded: 1, attribution: "guifan_cuo" }), mp("p2"), mp("p3")], ANSWER);
  assert.equal((r2.points[0] as { reason?: string }).reason, "score_not_allowed");
  const r3 = postProcess(aon, [mp("p1"), mp("p2"), mp("p3")], ANSWER);
  assert.ok(r3.points[0]!.decided);
});

test("postProcess：证据必须是作答里逐字存在的一段；得分却没有片段 → 待复核；0 分点的片段不记为证据", () => {
  const cases: [Partial<ModelPoint>, string][] = [
    [{ evidence_quote: "" }, "evidence_not_found"],
    [{ evidence_quote: "参与民主决策。" }, "evidence_not_found"], // 多抄了一个标点
    [{ evidence_quote: "参与民主决策增强规则意识" }, "evidence_not_found"], // 把两处拼在一起
    [{ evidence_quote: "行使民主权利" }, "evidence_not_found"], // 是关键词，但作答里没有
    [{ evidence_quote: null }, "evidence_missing"],
  ];
  for (const [over, reason] of cases) {
    const r = postProcess(item, [mp("p1", over), mp("p2"), mp("p3")], ANSWER);
    assert.deepEqual(r.points[0], { point_id: "p1", decided: false, max: 2, reason });
    assert.equal(r.total, null);
  }
  const zero = postProcess(item, [mp("p1", { judgment: "miss", score_awarded: 0, attribution: "dingwei_cuo", evidence_quote: "与民主" }), mp("p2"), mp("p3")], ANSWER);
  assert.ok(zero.points[0]!.decided && zero.points[0]!.span === null);
});

test("locateQuote：按码点给出位置，重复出现取第一处，只认逐字相同", () => {
  assert.deepEqual(locateQuote("民主", "😀参与民主，行使民主权利"), [3, 5]);
  assert.deepEqual(locateQuote("😀参", "😀参与"), [0, 2]);
  for (const q of ["", "民 主", "民主，权利"]) assert.equal(locateQuote(q, "参与民主，行使民主权利"), null);
  const r = postProcess(item, [mp("p1"), mp("p2"), mp("p3")], `😀${ANSWER}`);
  assert.deepEqual(r.points.map((p) => (p.decided ? p.span : null)), [[1, 7], [7, 13], [13, 19]]);
});

test("postProcess：得分 > 0 的点，证据片段必须包含该点关键词族（core / accepted / colloquial）任一词", () => {
  // 片段在作答里，但只抄了半个术语 → 转复核
  const half = postProcess(item, [mp("p1", { evidence_quote: "参与民" }), mp("p2"), mp("p3")], ANSWER);
  assert.deepEqual(half.points[0], { point_id: "p1", decided: false, max: 2, reason: "evidence_keyword_miss" });
  // 片段指向别的采分点的术语 → 转复核
  const other = postProcess(item, [mp("p1", { evidence_quote: "基层群众自治" }), mp("p2"), mp("p3")], ANSWER);
  assert.equal((other.points[0] as { reason?: string }).reason, "evidence_keyword_miss");
  // 口语表述也算命中（按 partial 给 1 分）
  const colloquial = "大家一起商量";
  const r = postProcess(item, [mp("p1", { judgment: "partial", score_awarded: 1, attribution: "guifan_cuo", evidence_quote: colloquial }), mp("p2", { judgment: "miss", score_awarded: 0, attribution: "dingwei_cuo", evidence_quote: null }), mp("p3", { judgment: "miss", score_awarded: 0, attribution: "dingwei_cuo", evidence_quote: null })], colloquial);
  assert.ok(r.points[0]!.decided);
  assert.equal(r.total, 1);
});

test("postProcess：判定档、得分、归因按一致性表执行，矛盾 → 该点待复核", () => {
  assert.deepEqual(JUDGMENT_CONSISTENCY.full, { score: "full", attributions: ["none"] });
  assert.deepEqual(JUDGMENT_CONSISTENCY.material_unconverted, { score: "between", attributions: ["zhuanhua_cuo"] });
  assert.equal(JUDGMENT_CONSISTENCY.miss.score, "zero");
  assert.equal(JUDGMENT_CONSISTENCY.partial.score, "between");
  const conflicts: [Partial<ModelPoint>, string][] = [
    [{ judgment: "full", score_awarded: 1, attribution: "none" }, "judgment_score_conflict"],
    [{ judgment: "miss", score_awarded: 1, attribution: "dingwei_cuo" }, "judgment_score_conflict"],
    [{ judgment: "partial", score_awarded: 2, attribution: "guifan_cuo" }, "judgment_score_conflict"],
    [{ judgment: "partial", score_awarded: 0, attribution: "guifan_cuo" }, "judgment_score_conflict"],
    [{ judgment: "material_unconverted", score_awarded: 2, attribution: "zhuanhua_cuo" }, "judgment_score_conflict"],
    [{ judgment: "full", score_awarded: 2, attribution: "zhuanhua_cuo" }, "judgment_attribution_conflict"],
    [{ judgment: "miss", score_awarded: 0, attribution: "none", evidence_quote: null }, "judgment_attribution_conflict"],
    [{ judgment: "partial", score_awarded: 1, attribution: "none" }, "judgment_attribution_conflict"],
    [{ judgment: "material_unconverted", score_awarded: 1, attribution: "guifan_cuo" }, "judgment_attribution_conflict"],
  ];
  for (const [over, reason] of conflicts) {
    const r = postProcess(item, [mp("p1", over), mp("p2"), mp("p3")], ANSWER);
    assert.equal((r.points[0] as { reason?: string }).reason, reason, JSON.stringify(over));
  }
  const ok = postProcess(item, [mp("p1", { judgment: "material_unconverted", score_awarded: 1, attribution: "zhuanhua_cuo" }), mp("p2"), mp("p3")], ANSWER);
  assert.ok(ok.points[0]!.decided);
});

test("postProcess：模型输出不合格 → 全部待复核；缺点 → 该点待复核；多出的点忽略", () => {
  assert.ok(postProcess(item, null, ANSWER).points.every((p) => !p.decided && p.reason === "model_output_invalid"));
  const r = postProcess(item, [mp("p1"), mp("p2"), mp("p9")], ANSWER);
  assert.deepEqual(r.points.map((p) => p.decided), [true, true, false]);
  assert.equal((r.points[2] as { reason: string }).reason, "point_missing");
});

test("m3ToDimensionRates（legacy 移植）：整体率为基线，失分维度按比例下拉，最多 50%", () => {
  const s = m3ToDimensionRates(
    [
      { score_awarded: 2, attribution: null },
      { score_awarded: 1, attribution: "guifan_cuo" },
      { score_awarded: 0, attribution: "dingwei_cuo" },
    ],
    6,
  );
  assert.equal(s.overallRate, 0.5);
  assert.deepEqual(s.rates, { shenti: 0.5, dingwei: 0.417, zhuanhua: 0.5, guifan: 0.417 });
  assert.deepEqual(m3ToDimensionRates([], 0), { overallRate: 0, rates: { shenti: 0, dingwei: 0, zhuanhua: 0, guifan: 0 } });
});

test("scoreLocate（legacy 移植，去掉 coaching 与快慢比较）：只给对错", () => {
  assert.deepEqual(scoreLocate({ answer_node_id: "n3" }, "n3"), { correct: true });
  assert.deepEqual(scoreLocate({ answer_node_id: "n3" }, "l6"), { correct: false });
  assert.equal(locateSignalRate(true), 1);
  assert.equal(locateSignalRate(false), 0);
});
