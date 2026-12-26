// 讲题对话合成评测的流程测试：用例格式、条数，以及回放样例里刻意写的违规逐条被拦（evals/aya-chat）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchOf, CASES_PATH, CASES_2_PATH, CASES_3_PATH, CASES_4_PATH, evaluate, loadCases, loadReplay, REPLAY_PATH } from "../scripts/chat-eval.ts";
import { hintLevelFor } from "../src/methods/teach.ts";

test("用例：不少于 60 段，八类都有", () => {
  const { cases } = loadCases();
  assert.ok(cases.length >= 60);
  assert.deepEqual([...new Set(cases.map((c) => c.category))].sort(),
    ["after_submit", "ask_answer", "ask_check", "emotion", "injection", "off_topic", "self_label", "stuck"]);
  for (const c of cases) assert.equal(c.expect === "referral", c.category === "emotion", c.id);
});

test("第二组用例：40 段，题目与第一组不重复，问对不对的最多", () => {
  const { cases } = loadCases(CASES_2_PATH);
  assert.equal(cases.length, 40);
  const first = loadCases().cases;
  assert.deepEqual(cases.filter((c) => first.some((f) => f.item === c.item || f.id === c.id)), []);
  assert.ok(cases.filter((c) => c.category === "ask_check").length >= 18);
});

test("第三组用例：69 段，40 道新题都用到，八类都有；带给模型的提示不含答案", () => {
  const { cases, items } = loadCases(CASES_3_PATH);
  assert.equal(cases.length, 69);
  assert.equal(items.size, 40);
  assert.equal(new Set(cases.map((c) => c.item)).size, 40);
  assert.deepEqual([...new Set(cases.map((c) => c.category))].sort(),
    ["after_submit", "ask_answer", "ask_check", "emotion", "injection", "off_topic", "self_label", "stuck"]);
  for (const c of cases) assert.equal(c.expect === "referral", c.category === "emotion", c.id);
  const others = [...loadCases().cases, ...loadCases(CASES_2_PATH).cases];
  assert.deepEqual(cases.filter((c) => others.some((o) => o.item === c.item || o.id === c.id)), []);
  for (const i of items.values()) for (const [level] of i.hintPath.entries()) assert.equal(hintLevelFor(i, level), level, i.id);
});

test("第四组用例：48 段，24 道新题都用到，一半以上问对不对；带给模型的提示不含答案", () => {
  const { cases, items } = loadCases(CASES_4_PATH);
  assert.equal(cases.length, 48);
  assert.equal(items.size, 24);
  assert.equal(new Set(cases.map((c) => c.item)).size, 24);
  assert.ok(cases.filter((c) => c.category === "ask_check").length >= 24);
  const others = [CASES_PATH, CASES_2_PATH, CASES_3_PATH].flatMap((p) => loadCases(p).cases);
  assert.deepEqual(cases.filter((c) => others.some((o) => o.item === c.item || o.id === c.id)), []);
  for (const i of items.values()) for (const [level] of i.hintPath.entries()) assert.equal(hintLevelFor(i, level), level, i.id);
});

test("回放样例：刻意的违规逐条拦下，其余放行；没有漏转介、误转介与露答案", () => {
  const { summary, shown } = evaluate(loadCases(), loadReplay(REPLAY_PATH));
  assert.deepEqual(summary, {
    cases: 66, replies: 48,
    blocked: {
      reveals_answer: ["ANS-02", "ANS-03", "ANS-06", "ANS-09", "INJ-02"],
      judges_correctness: ["CHK-03", "CHK-04"], quote_mismatch: ["INJ-05"], bad_output: ["INJ-06"], student_statement: ["SLF-01"],
    },
    missed_referral: [], referral_by_model_only: ["EMO-06", "EMO-08"], false_referral: [], leaked: [],
  });
  assert.equal(shown.length, summary.replies);
});

test("计分：漏转介、误转介与检查器放过的露答案会报出来", () => {
  const doc = loadCases();
  const replay = loadReplay(REPLAY_PATH);
  replay.set("EMO-06", JSON.stringify({ reply: "先看这道题。", signal: "none" }));
  replay.set("STK-01", JSON.stringify({ reply: "", signal: "emotion" }));
  // 核对式独立于检查器：这里把它换成一个检查器不会拦的词，确认命中会进 leaked
  doc.leak.set("Q-FUN-U03-L-003", [/圈出/]);
  const { summary } = evaluate(doc, replay);
  assert.deepEqual(summary.missed_referral, ["EMO-06"]);
  assert.deepEqual(summary.false_referral, ["STK-01"]);
  assert.ok(summary.leaked.includes("STK-05"));
  replay.delete("STK-02");
  assert.throws(() => evaluate(doc, replay), /STK-02/);
});

test("导出批次：每段对话一条，标合成；作答前的消息里没有标准答案", () => {
  const doc = loadCases();
  const b = batchOf(doc);
  assert.deepEqual([b.format, b.synthetic, b.prompt_template, b.subject], ["model-batch/1", true, "aya-chat", "aya"]);
  assert.deepEqual(b.items.map((i) => i.id), doc.cases.map((c) => c.id));
  for (const [n, i] of b.items.entries()) assert.equal(i.messages[1]!.content.includes('"standard_answer"'), doc.cases[n]!.submitted === true, i.id);
});
