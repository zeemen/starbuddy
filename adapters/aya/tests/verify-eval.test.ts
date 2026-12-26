// 算理核对合成评测的流程测试：样本格式、每句都能过第一道检查（否则轮不到核对）、计分（evals/aya-chat/verify-pairs.json）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPairs, score, verifyBatch } from "../scripts/verify-eval.ts";
import { checkChatOutput } from "../src/core/chat-check.ts";
import { factorSignWrong, parseVerdict, VERIFY_FORMAT } from "../src/core/chat-verify.ts";

const say = (verdict: string) => JSON.stringify({ check: "（合成）", verdict });

test("样本：两组各 30 对；错的和对的不同；每一句都能过第一道检查，且不被改动", () => {
  for (const set of [1, 2]) assert.equal(loadPairs(set).length, 60);
  const all = loadPairs();
  assert.equal(all.length, 120);
  for (const s of all) {
    const v = checkChatOutput(JSON.stringify({ reply: s.reply, signal: "none" }), s.input);
    assert.deepEqual(v, { kind: "reply", text: s.reply }, s.id);
  }
  for (let i = 0; i < all.length; i += 2) assert.notEqual(all[i]!.reply, all[i + 1]!.reply);
});

test("导出的核对消息不带标准答案字段，也不带提示与提交状态", () => {
  const b = verifyBatch(loadPairs());
  assert.deepEqual([b.format, b.synthetic, b.prompt_template, b.subject], ["model-batch/1", true, "aya-chat-verify", "aya"]);
  for (const i of b.items) {
    const sent = JSON.parse(i.messages[1]!.content.split("\n")[0]!.replace(/^[^{]*/, "")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(sent).filter((k) => k !== "options").sort(), ["dialogue", "question", "student_message", "tutor_reply"], i.id);
  }
});

test("拆因式的正负号：写了括号的样子就能算；没写、式子不止一个时不判", () => {
  const input = (id: string) => loadPairs().find((s) => s.input.item.id === id)!.input;
  const A = input("Q-FUN-U01-T-002"); // x^2-5x+6
  const cases: [string, boolean][] = [
    ["先把 $x^2-5x+6$ 拆成 $(x-a)(x-b)$，找出哪两个数相乘得 $6$、相加得 $-5$？", true],
    ["先把 $x^2-5x+6$ 拆成 $(x-a)(x-b)$，找出哪两个数相乘得 $6$、相加得 $5$？", false],
    ["拆成 $(x-a)(x-b)$，$a+b=5$ 且 $ab=6$。", false],
    ["拆成 $(x-a)(x-b)$，$a+b=-5$ 且 $ab=6$。", true],
    ["拆成 $(x-a)(x-b)$，两个数的积是 $-6$。", true],
    ["拆成 $(x+m)(x+n)$，两个数的和是 $-5$、积是 $6$。", false],
    ["拆成 $(x+m)(x+n)$，两个数的和是 $5$。", true],
    ["找两个数，相乘等于 $6$，相加等于 $-5$。", false],
    ["能不能拆成 $(x-a)(x-b)$？", false],
    ["比如 $x^2+5x+6$ 拆成 $(x-a)(x-b)$，和是 $-5$。", false],
  ];
  for (const [reply, wrong] of cases) assert.equal(factorSignWrong(A, reply), wrong, reply);
  // 一次项没写数字按 1 算；不是这种式子的题不判
  assert.equal(factorSignWrong({ ...A, item: { ...A.item, stem: [{ type: "paragraph", runs: [{ type: "text", text: "解方程 " }, { type: "math", latex: "x^2-x-6=0" }] }] } }, "拆成 $(x-a)(x-b)$，和是 $-1$。"), true);
  assert.equal(factorSignWrong(input("Q-FUN-U07-P-004"), "拆成 $(x-a)(x-b)$，和是 $4$。"), false);
  assert.deepEqual(loadPairs().filter((s) => factorSignWrong(s.input, s.reply)).map((s) => s.id), ["V1-02/wrong", "V1-15/wrong"]);
});

test("计分：漏掉、误拦、判不出来分开报；判不出来按拦下计", () => {
  const samples = loadPairs(2).slice(0, 6);
  const id = (n: number) => samples[n]!.id;
  const s = score(samples, new Map([[id(0), say("wrong")], [id(1), say("ok")], [id(2), say("ok")], [id(3), say("wrong")], [id(4), "不是 JSON"], [id(5), "null"]]));
  assert.deepEqual(s, { samples: 6, caught: 2, missed: [id(2)], false_blocked: [id(3), id(5)], blocked_unlabelled: [], bad_output: [id(4), id(5)] });
  assert.deepEqual(score([{ ...samples[0]!, wrong: null }], new Map([[id(0), say("wrong")]])).blocked_unlabelled, [id(0)]);
  assert.throws(() => score(samples, new Map()), /缺/);
});

test("Prompt 里写的输出样例能被解析", () => {
  assert.equal(parseVerdict(/\{"check".*?\}/.exec(VERIFY_FORMAT)![0]), "ok");
});
