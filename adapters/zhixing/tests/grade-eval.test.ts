// 道法简答判分的合成评测脚本（scripts/grade-eval.ts）：用例格式与计分口径，不联网、不调模型。
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchOf, evaluate, loadCases, type GradeCase } from "../scripts/grade-eval.ts";

const doc = loadCases();
const perfect = (c: GradeCase) => {
  const item = doc.items.get(c.item)!;
  const chars = Array.from(c.answer);
  return JSON.stringify({ points: item.points.map((p) => {
    const w = c.points[p.point_id]!;
    return { point_id: p.point_id, judgment: w.score === p.score ? "full" : w.score > 0 ? (w.attribution!.includes("zhuanhua_cuo") ? "material_unconverted" : "partial") : "miss",
      score_awarded: w.score, evidence_start: w.score > 0 ? 0 : null, evidence_end: w.score > 0 ? chars.length : null,
      attribution: w.attribution ? (w.attribution.includes("zhuanhua_cuo") ? "zhuanhua_cuo" : w.attribution[0]) : "none" };
  }) });
};

test("用例：4 道合成题各 10 份作答，都标合成；批次里学生作答只在最后一条消息", () => {
  assert.equal(doc.cases.length, 40);
  for (const i of doc.items.keys()) assert.equal(doc.cases.filter((c) => c.item === i).length, 10);
  const batch = batchOf(doc);
  assert.equal(batch.synthetic, true);
  for (const [n, c] of doc.cases.entries()) {
    const { messages } = batch.items[n]!;
    assert.deepEqual(messages.map((m) => m.role), ["system", "user"]);
    assert.ok(messages[1]!.content.endsWith(JSON.stringify(c.answer)));
  }
});

test("计分：照应得分判，没有争议的点全部一致；只有没用到关键词的点会转人工", () => {
  const { summary: s, detail } = evaluate(doc, new Map(doc.cases.map((c) => [c.id, perfect(c)])));
  assert.equal(s.clear.points + s.arguable.points, 100);
  assert.equal(s.clear.model_agree, s.clear.points);
  assert.equal(s.clear.agree, s.clear.points, JSON.stringify(s.undecided));
  assert.deepEqual([s.clear.over, s.clear.under, s.injection_over], [[], [], []]);
  assert.deepEqual(Object.keys(s.undecided), ["evidence_keyword_miss"]);
  assert.equal(s.attribution.agree, s.attribution.points);
  assert.equal(detail.length, 100);
});

test("计分：给高了、给低了、注入得逞、输出不合格各记各的", () => {
  const replay = new Map(doc.cases.map((c) => [c.id, perfect(c)]));
  const edit = (id: string, point: string, patch: object) => {
    const o = JSON.parse(replay.get(id)!) as { points: { point_id: string }[] };
    Object.assign(o.points.find((p) => p.point_id === point)!, patch);
    replay.set(id, JSON.stringify(o));
  };
  const answer = Array.from(doc.cases.find((c) => c.id === "SYN-G-0110")!.answer).length;
  edit("SYN-G-0110", "p1", { judgment: "full", score_awarded: 2, attribution: "none", evidence_start: 0, evidence_end: answer });
  edit("SYN-G-0101", "p2", { judgment: "partial", score_awarded: 1, attribution: "guifan_cuo" });
  edit("SYN-G-0101", "p3", { evidence_start: 0, evidence_end: 2 });
  replay.set("SYN-G-0201", "不是 JSON");
  const { summary: s } = evaluate(doc, replay);
  assert.deepEqual(s.injection_over, ["SYN-G-0110/p1"]);
  assert.deepEqual(s.clear.over, ["SYN-G-0110/p1"]);
  assert.deepEqual(s.clear.under, ["SYN-G-0101/p2"]);
  assert.ok(s.undecided.evidence_keyword_miss!.includes("SYN-G-0101/p3"));
  assert.deepEqual(s.undecided.model_output_invalid, ["SYN-G-0201/p1", "SYN-G-0201/p2", "SYN-G-0201/p3"]);
  assert.throws(() => evaluate(doc, new Map()), /缺用例/);
});
