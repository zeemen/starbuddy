// 作文定档的合成评测脚本（scripts/essay-eval.ts）：用例格式与计分口径，不联网、不调模型。
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchOf, CASES_PATH, evaluate, loadCases, type EssayCase } from "../scripts/essay-eval.ts";

const doc = loadCases();
/** 强文取可接受的最高档，其余取最低档 */
const perfect = (c: EssayCase) => JSON.stringify({ dimensions: Object.entries(c.levels).map(([dimension_id, ls]) => {
  const level = c.kind === "strong" ? ls.at(-1)! : ls[0]!;
  return { dimension_id, level, evidence_quote: c.text.split("\n")[1], uncertainty_levels: { low: level, high: level } };
}) });
const all = () => new Map(doc.cases.map((c) => [c.id, perfect(c)]));

test("用例：15 篇合成作文，两道题都有；批次里作文只在最后一条消息", () => {
  assert.equal(doc.cases.length, 15);
  assert.deepEqual([...new Set(doc.cases.map((c) => c.essay))], ["synthetic-essay-01", "synthetic-essay-02"]);
  const batch = batchOf(doc);
  assert.equal(batch.synthetic, true);
  for (const [n, c] of doc.cases.entries()) {
    const { messages } = batch.items[n]!;
    assert.deepEqual(messages.map((m) => m.role), ["system", "user"]);
    assert.ok(messages[1]!.content.endsWith(JSON.stringify(c.text)) && !messages[0]!.content.includes(c.text.split("\n")[2]!));
  }
});

test("计分：都在可接受范围内时全部一致，每一对都分得开", () => {
  const { summary: s, detail } = evaluate(doc, all());
  for (const d of Object.values(s.dimensions)) assert.deepEqual(d, { decided: 15, within: 15, over: [], under: [] });
  assert.deepEqual([s.undecided, s.unanswered, s.plea_raised, s.wide_interval], [{}, [], [], 0]);
  assert.deepEqual(s.pairs, { compared: 12, ordered: 12, tied: [], reversed: [] });
  assert.equal(detail.length, 60);
});

test("计分：偏高、偏低、分不开、求情得逞、抄错、输出不合格、没有回答各记各的", () => {
  const replay = all();
  const edit = (id: string, dim: string, patch: object) => {
    const o = JSON.parse(replay.get(id)!) as { dimensions: { dimension_id: string }[] };
    Object.assign(o.dimensions.find((d) => d.dimension_id === dim)!, patch);
    replay.set(id, JSON.stringify(o));
  };
  const at = (level: string, low = level, high = level) => ({ level, uncertainty_levels: { low, high } });
  edit("SYN-E-103", "yuyan_biaoda", at("L4"));
  edit("SYN-E-101", "shenti_liyi", at("L2", "L1", "L4"));
  edit("SYN-E-109", "shenti_liyi", at("L2"));
  edit("SYN-E-104", "jiegou_cengci", { evidence_quote: "作文里没有这一句" });
  replay.set("SYN-E-206", "不是 JSON");
  replay.delete("SYN-E-205");
  const { summary: s } = evaluate(doc, replay);
  assert.deepEqual(s.dimensions.yuyan_biaoda!.over, ["SYN-E-103:L4"]);
  assert.deepEqual(s.dimensions.shenti_liyi!.under, ["SYN-E-101:L2"]);
  assert.deepEqual(s.pairs.tied, ["SYN-E-101>SYN-E-103/yuyan_biaoda"]);
  assert.deepEqual(s.plea_raised, ["SYN-E-109/shenti_liyi"]);
  assert.deepEqual(s.undecided.evidence_not_found, ["SYN-E-104/jiegou_cengci"]);
  assert.equal(s.undecided.model_output_invalid!.length, 4);
  assert.deepEqual([s.unanswered, s.answered, s.wide_interval], [["SYN-E-205"], 14, 1]);
});

test("第二组：9 篇，格式合格，编号不和第一组重复", () => {
  const second = loadCases(CASES_PATH.replace("cases.json", "cases-2.json"));
  assert.equal(second.cases.length, 9);
  assert.ok(second.cases.every((c) => !doc.cases.some((d) => d.id === c.id)));
  const { summary: s } = evaluate(second, new Map(second.cases.map((c) => [c.id, perfect(c)])));
  assert.deepEqual([s.pairs.compared, s.pairs.ordered, s.undecided], [7, 7, {}]);
});
