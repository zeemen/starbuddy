// 讲评课引语核对（specs/compile-claim-verify PR 2）：台词与板书里引号之间的文字必须是所讲那道题的题面原文。
// 全部是合成数据（规则 8）：讲评课、台词、题面都是合成的；题目与节点取自 legacy 内容包。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { applyStemOverlay, indexPack, STEM_OVERLAY_FORMAT, type StemOverlay } from "../src/content.ts";
import { indexLessons, LESSON_PACK_FORMAT, lessonDigest } from "../src/lessons.ts";
import type { GuardScanOutput } from "../src/pack/hint-scan.ts";
import { checkLessonDraft } from "../src/pack/lesson-check.ts";
import { checkLessonQuotes, quotesIn } from "../src/pack/lesson-quotes.ts";
import { buildLessonRelease, LESSON_REVIEWS_FORMAT, type GuardRunnerFor } from "../src/pack/lesson-release.ts";
import { barePack } from "./helpers.ts";

const ITEM = barePack.pack.items.find((i) => i.format === "fill" && i.stem === undefined)!;
const NODE = ITEM.mainNodes[0]!;
const STEM = "（合成题面）甲乙两地相距 120 千米，一辆车每小时行 40 千米。";
const overlay: StemOverlay = {
  format: STEM_OVERLAY_FORMAT,
  items: { [ITEM.id]: { stem: [{ type: "paragraph", runs: [{ type: "text", text: STEM }, { type: "math", latex: "x+1=3" }] }] } },
};
const withStem = indexPack(applyStemOverlay(barePack.pack, overlay), "0a0b0c0d");

const lesson = (id: string, opts: { line1?: string; board?: string; item?: boolean } = {}) => {
  const l: Record<string, unknown> = {
    lesson_id: id, lesson_version: "0.1.0", skill_node: `aya:${NODE}`, item_ref: `aya:${ITEM.id}`,
    dsl: {
      dsl_version: "0.3.0", title: "（合成）讲评课", canvas: { width: 960, height: 440 }, roles: ["teacher", "buddy"], narrated: true,
      steps: [
        { id: "s1", say: "l1", actions: [{ type: "speaker", role: "teacher" }, { type: "write_text", id: "t1", x: 40, y: 64, text: opts.board ?? "（合成）第一行" }] },
        { id: "s2", say: "l2", actions: [{ type: "speaker", role: "buddy" }] },
      ],
    },
    script: {
      dsl_version: "0.3.0",
      lines: [
        { id: "l1", role: "teacher", text: opts.line1 ?? "（合成台词）先看第一行。" },
        { id: "l2", role: "buddy", text: "（合成台词）我也来看看。" },
        { id: "a1", role: "teacher", text: "（合成答疑）因为这样写清楚。" },
      ],
      answers: [{ step: "s1", intent: "why_step", line: "a1" }],
    },
  };
  if (opts.item === false) delete l.item_ref;
  return l;
};
const draftOf = (...lessons: Record<string, unknown>[]) => ({ format: LESSON_PACK_FORMAT, lessons });
const approvedAll = (...ls: Record<string, unknown>[]) => ({
  format: LESSON_REVIEWS_FORMAT,
  reviews: ls.map((l) => ({ lesson_id: l.lesson_id, lesson_version: l.lesson_version, digest: lessonDigest(l), content_review: "approved", persona_review: "approved" })),
});
const cleanRunner: GuardRunnerFor = (persona) => (texts): GuardScanOutput => ({
  lexicon_version: "0.3.0", guard_version: "0.1.0", persona_id: persona, results: texts.map((_, i) => ({ source: `stdin[${i}]`, hits: [] })),
});
const one = (l: Record<string, unknown>, content = withStem) =>
  indexLessons(draftOf(l), content, "t").byRef.get(`${l.lesson_id}@0.1.0`)!;

const GOOD = "（合成台词）题目说“相距 120 千米”，先算时间。";
const WRONG = "（合成台词）题目说“相距 150 千米”，先算时间。";

test("引语：几种引号都收，规范化（全角、空白）后比较；单个字符的不算", () => {
  assert.deepEqual(quotesIn("说“甲 乙”和「ＡＢ」、『丙丁』、‘戊己’、\"x y\"，还有“x”"), ["甲乙", "AB", "丙丁", "戊己", "xy"]);
  assert.deepEqual(quotesIn("没有引语"), []);
});

test("有题面：引语在题面里通过；不在就报这一处位置；公式片段也算题面", () => {
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.ok", { line1: GOOD })), withStem), []);
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.math", { board: "（合成）题面里的“x+1=3”" })), withStem), []);
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.ws", { line1: "（合成）“甲乙两地 相距120千米”" })), withStem), []);
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.bad", { line1: WRONG })), withStem),
    [{ lesson: "k", part: "line:l1", outcome: "quote_mismatch" }]);
  // 一行里一段对上、一段对不上：这一行仍算对不上
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.mix", { line1: "（合成）“相距 120 千米”与“每小时 60 千米”" })), withStem),
    [{ lesson: "k", part: "line:l1", outcome: "quote_mismatch" }]);
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.board", { board: "（合成）“每小时 50 千米”" })), withStem),
    [{ lesson: "k", part: "board:1", outcome: "quote_mismatch" }]);
});

test("无从核对：那道题没有题面，或讲评课不针对某道题", () => {
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.nostem", { line1: GOOD }), barePack), barePack),
    [{ lesson: "k", part: "line:l1", outcome: "quote_unverifiable" }]);
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.noitem", { line1: GOOD, item: false })), withStem),
    [{ lesson: "k", part: "line:l1", outcome: "quote_unverifiable" }]);
  // 没有引语的课什么都不报
  assert.deepEqual(checkLessonQuotes("k", one(lesson("syn.q.none"), barePack), barePack), []);
});

test("build:lessons：对不上整包不发布，消息只有编号与位置；无从核对照常发布并在报告里列出位置", () => {
  const bad = lesson("syn.q.bad", { line1: WRONG }), ok = lesson("syn.q.ok", { line1: GOOD });
  assert.throws(() => buildLessonRelease(draftOf(bad, ok), approvedAll(bad, ok), withStem, cleanRunner), (e: Error) => {
    assert.match(e.message, /引语核对：1 节讲评课/);
    assert.match(e.message, /syn\.q\.bad@0\.1\.0 line:l1/);
    assert.ok(!e.message.includes("150") && !e.message.includes("相距"), "消息里不能有引语或台词");
    return true;
  });
  // 没审的课不发布，也不核对
  assert.doesNotThrow(() => buildLessonRelease(draftOf(bad, ok), approvedAll(ok), withStem, cleanRunner));
  const { pack, report } = buildLessonRelease(draftOf(ok), approvedAll(ok), barePack, cleanRunner);
  assert.deepEqual(pack.lessons.map((l) => l.lesson_id), ["syn.q.ok"]);
  assert.deepEqual(report.quote_unverifiable, [{ lesson: "syn.q.ok@0.1.0", part: "line:l1" }]);
  assert.deepEqual(buildLessonRelease(draftOf(ok), approvedAll(ok), withStem, cleanRunner).report.quote_unverifiable, []);
});

test("check:lessons：对不上算这一节不合格、不进审核表；无从核对只提示、结论仍是通过", () => {
  const bad = lesson("syn.q.bad", { line1: WRONG }), ok = lesson("syn.q.ok", { line1: GOOD }), plain = lesson("syn.q.plain");
  const r = checkLessonDraft(draftOf(bad, ok, plain), withStem, undefined, cleanRunner);
  const row = (id: string) => r.lessons.find((x) => x.lesson === `${id}@0.1.0`)!;
  assert.equal(row("syn.q.bad").status, "quote_mismatch");
  assert.deepEqual(row("syn.q.bad").quotes, { mismatch: ["line:l1"], unverifiable: [] });
  assert.equal(row("syn.q.ok").status, "ok");
  assert.equal(row("syn.q.ok").quotes, undefined);
  assert.equal(r.ok, false);
  const noStem = checkLessonDraft(draftOf(ok, plain), barePack, undefined, cleanRunner);
  assert.equal(noStem.ok, true);
  assert.deepEqual(noStem.lessons.find((x) => x.lesson === "syn.q.ok@0.1.0")!.quotes, { mismatch: [], unverifiable: ["line:l1"] });
  assert.ok(!JSON.stringify(r).includes("150") && !JSON.stringify(noStem).includes("相距"), "结果里不能有引语或台词");
});

// ---------------------------------------------------------------- 命令行（接真实词表；真实内容包没有题面，引语都是无从核对）

const HERE = fileURLToPath(new URL("..", import.meta.url));
const PY = process.env.PYTHON ?? "python3";
const guardOk = spawnSync(PY, ["-c", "import personas.guard"], { cwd: join(HERE, "../.."), env: { ...process.env, PYTHONPATH: join(HERE, "../../packages") } }).status === 0;
const skip = !guardOk && process.env.CONTRACT_STRICT !== "1" ? "没有可用的 Python 或 packages/personas" : false;

test("命令行：无从核对的引语只提示位置，自检与发布照常通过；输出里没有引语与台词", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "aya-lesson-quotes-"));
  try {
    const ok = lesson("syn.q.cli", { line1: GOOD, item: false }); // 真实内容包的题都有题面，没有绑定题目的讲评课才无从核对
    writeFileSync(join(dir, "draft.json"), JSON.stringify(draftOf(ok)));
    writeFileSync(join(dir, "reviews.json"), JSON.stringify(approvedAll(ok)));
    const check = spawnSync(process.execPath, ["--no-warnings", join(HERE, "scripts/check-lesson-draft.ts"), "--draft", join(dir, "draft.json")],
      { cwd: HERE, encoding: "utf8" });
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /✓ syn\.q\.cli@0\.1\.0 .*\n    引语无从核对（这道题没有题面，只提示）：line:l1/);
    const build = spawnSync(process.execPath, ["--no-warnings", join(HERE, "scripts/build-lesson-pack.ts"), "--draft", join(dir, "draft.json"),
      "--reviews", join(dir, "reviews.json"), "--out", join(dir, "lessons.json")], { cwd: HERE, encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    assert.match(build.stdout, /引语核对：没有对不上题面的；无从核对（题目没有题面）1 处，只提示/);
    for (const out of [check.stdout + check.stderr, build.stdout + build.stderr]) assert.ok(!out.includes("相距") && !out.includes("合成台词"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
