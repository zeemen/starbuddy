// 讲评课草稿自检与审核表（specs/lesson-authoring-check PR 1）：逐节自检、审核状态、审核表、复现核对、命令行。
// 全部是合成数据（规则 8）：讲评课、台词与审核结论都是合成的；题目与节点取自 legacy 内容包（学科内容，不含学生数据）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LESSON_PACK_FORMAT, lessonDigest } from "../src/lessons.ts";
import type { GuardScanOutput } from "../src/pack/hint-scan.ts";
import {
  checkLessonDraft, parseReviewSheet, reviewSheet, serializeReviewSheet, verifyPublished,
} from "../src/pack/lesson-check.ts";
import { buildLessonRelease, LESSON_REVIEWS_FORMAT, parseLessonReviews, serializeLessonPack, type GuardRunnerFor } from "../src/pack/lesson-release.ts";
import { realPack } from "./helpers.ts";

const ITEM = realPack.pack.items.find((i) => i.format === "fill")!;
const NODE = ITEM.mainNodes[0]!;
const BAD = "（合成）含禁语-7c21";  // 假扫描器把含这个标记的文字判为命中

const lesson = (id: string, opts: { line1?: string; buddy?: string; answer?: string; title?: string; say2?: string; node?: string } = {}) => ({
  lesson_id: id, lesson_version: "0.1.0", skill_node: opts.node ?? `aya:${NODE}`, item_ref: `aya:${ITEM.id}`,
  dsl: {
    dsl_version: "0.3.0", title: opts.title ?? "（合成）讲评课", canvas: { width: 960, height: 440 }, roles: ["teacher", "buddy"], narrated: true,
    steps: [
      { id: "s1", say: "l1", actions: [{ type: "speaker", role: "teacher" }, { type: "write_text", id: "t1", x: 40, y: 64, text: "（合成）第一行" }] },
      { id: "s2", say: opts.say2 ?? "l2", actions: [{ type: "speaker", role: "buddy" }] },
    ],
  },
  script: {
    dsl_version: "0.3.0",
    lines: [
      { id: "l1", role: "teacher", text: opts.line1 ?? "（合成台词）先看第一行。" },
      { id: "l2", role: "buddy", text: opts.buddy ?? "（合成台词）我也来看看。" },
      { id: "a1", role: "teacher", text: opts.answer ?? "（合成答疑）因为这样写清楚。" },
    ],
    answers: [{ step: "s1", intent: "why_step", line: "a1" }],
  },
});
type L = ReturnType<typeof lesson>;
const draftOf = (...lessons: L[]) => ({ format: LESSON_PACK_FORMAT, lessons });
const review = (l: L, c = "approved", p = "approved", digest = lessonDigest(l)) => ({
  lesson_id: l.lesson_id, lesson_version: l.lesson_version, digest, content_review: c, persona_review: p,
});
const reviewsOf = (...reviews: ReturnType<typeof review>[]) => ({ format: LESSON_REVIEWS_FORMAT, reviews });

function fakeRunner(seen: Record<string, string[]> = {}, over: Partial<GuardScanOutput> = {}): GuardRunnerFor {
  return (persona) => (texts) => {
    (seen[persona] ??= []).push(...texts);
    return {
      lexicon_version: "0.3.0", guard_version: "0.1.0", persona_id: persona,
      results: texts.map((t, i) => ({ source: `stdin[${i}]`, hits: t.includes(BAD) ? [{ class: "E", rule_id: "E-99" }] : [] })),
      ...over,
    };
  };
}

/** 一份草稿里的全部讲解文字（台词、答疑、板书、标题），用来核对输出里一句都没有 */
const allTexts = (...ls: L[]) => ls.flatMap((l) => [l.dsl.title, "（合成）第一行", ...l.script.lines.map((x) => x.text)]);

test("逐节自检：一节坏课不拦住别的节；每节给出摘要、条数与结论；坏课只报位置与错误码", () => {
  const ok = lesson("syn.lesson.ok");
  const dsl = lesson("syn.lesson.dsl", { say2: "l9" });               // 步骤指向不存在的台词
  const node = lesson("syn.lesson.node", { node: "aya:no-such-node" }); // 节点不在内容包里
  const text = lesson("syn.lesson.text", { title: "（合成）x < y 的讲评课" }); // packages/stage 收、契约不收
  const c9 = lesson("syn.lesson.c9", { answer: `（合成答疑）${BAD}` });
  const r = checkLessonDraft(draftOf(ok, dsl, node, text, c9, ok), realPack, undefined, fakeRunner());
  assert.equal(r.ok, false);
  assert.deepEqual(r.lessons.map((x) => [x.lesson, x.status]), [
    ["syn.lesson.ok@0.1.0", "ok"], ["syn.lesson.dsl@0.1.0", "invalid"], ["syn.lesson.node@0.1.0", "invalid"],
    ["syn.lesson.text@0.1.0", "invalid"], ["syn.lesson.c9@0.1.0", "c9_hit"], ["syn.lesson.ok@0.1.0", "invalid"],
  ]);
  const [first, d, n, t, c, dup] = r.lessons;
  assert.deepEqual({ ...first }, { lesson: "syn.lesson.ok@0.1.0", status: "ok", digest: lessonDigest(ok), steps: 2, lines: { aya: 1, diandian: 1 }, answers: 1 });
  assert.match(d!.error!, /^lessons\[1\]（syn\.lesson\.dsl@0\.1\.0）：台词稿不合格（.*unknown_line/);
  assert.match(n!.error!, /^lessons\[2\].*skill_node 不在内容包里/);
  assert.match(t!.error!, /^lessons\[3\].*文字不合插件契约口径（title；/);
  assert.deepEqual(c!.hits, [{ part: "line:a1", persona: "aya", rule_id: "E-99", class: "E" }]);
  assert.match(dup!.error!, /^lessons\[5\].*重复/);
  assert.equal(r.lexicon_version, "0.3.0");
  const out = JSON.stringify(r);
  for (const s of allTexts(ok, dsl, node, text, c9)) assert.ok(!out.includes(s), `自检结果里有讲解文字：${s}`);
});

test("编号或版本本身不合格：按序号报，不影响别的节", () => {
  const ok = lesson("syn.lesson.ok");
  const r = checkLessonDraft({ format: LESSON_PACK_FORMAT, lessons: [{ ...ok, lesson_version: "v1" }, ok] }, realPack, undefined, fakeRunner());
  assert.deepEqual(r.lessons.map((x) => [x.lesson, x.status]), [["syn.lesson.ok@v1", "invalid"], ["syn.lesson.ok@0.1.0", "ok"]]);
  const r2 = checkLessonDraft({ format: LESSON_PACK_FORMAT, lessons: [{ title: "x" }, ok] }, realPack, undefined, fakeRunner());
  assert.deepEqual(r2.lessons.map((x) => [x.lesson, x.status]), [["lessons[0]", "invalid"], ["syn.lesson.ok@0.1.0", "ok"]]);
  assert.throws(() => checkLessonDraft({ format: "aya-lesson-pack/2", lessons: [] }, realPack, undefined, fakeRunner()), /format 应为/);
});

test("只有自检通过的课过 C9，按角色分词表；扫描器结果对不上一律失败", () => {
  const seen: Record<string, string[]> = {};
  checkLessonDraft(draftOf(lesson("syn.lesson.ok"), lesson("syn.lesson.dsl", { say2: "l9", line1: "（合成台词）坏课的台词。" })), realPack, undefined, fakeRunner(seen));
  assert.ok(seen.aya!.includes("（合成台词）先看第一行。") && seen.diandian!.includes("（合成台词）我也来看看。"));
  assert.ok(!seen.aya!.includes("（合成台词）坏课的台词。"), "不合格的课不过词表");
  assert.throws(() => checkLessonDraft(draftOf(lesson("syn.lesson.ok")), realPack, undefined, fakeRunner({}, { results: [] })), /结果条数/);
});

test("审核状态：通过、待填、内容改过、没审、教研退回、人设退回；审核记录里有草稿没有的课算不通过", () => {
  const [a, b, c, d, e, f] = ["a", "b", "c", "d", "e", "f"].map((x) => lesson(`syn.lesson.${x}`));
  const old = lesson("syn.lesson.c", { line1: "（合成台词）审核时的旧台词。" });
  const ghost = lesson("syn.lesson.ghost");
  const r = checkLessonDraft(draftOf(a!, b!, c!, d!, e!, f!), realPack,
    reviewsOf(review(a!), review(b!, "approved", ""), review(c!, "approved", "approved", lessonDigest(old)), review(e!, "rejected"),
              review(f!, "approved", "rejected"), review(ghost)),
    fakeRunner());
  assert.deepEqual(r.lessons.map((x) => x.review), ["approved", "pending", "digest_mismatch", "not_reviewed", "content_rejected", "persona_rejected"]);
  assert.deepEqual(r.unknown_reviews, ["syn.lesson.ghost@0.1.0"]);
  assert.equal(r.ok, false);
  assert.equal(checkLessonDraft(draftOf(a!), realPack, reviewsOf(review(a!)), fakeRunner()).ok, true);
});

test("审核表：只收自检通过的课，摘要填好；摘要没变的保留原结论，变了或没审过的留空；留空的审核表 build:lessons 不收", () => {
  const a = lesson("syn.lesson.a"), b = lesson("syn.lesson.b"), c = lesson("syn.lesson.c"), bad = lesson("syn.lesson.bad", { say2: "l9" });
  const hit = lesson("syn.lesson.hit", { answer: `（合成答疑）${BAD}` });  // 结构合格、有摘要，但 C9 命中：也不进审核表
  const oldC = lesson("syn.lesson.c", { line1: "（合成台词）审核时的旧台词。" });
  const prev = reviewsOf(review(a, "approved", "rejected"), review(c, "approved", "approved", lessonDigest(oldC)));
  const r = checkLessonDraft(draftOf(c, bad, hit, b, a), realPack, prev, fakeRunner());
  const sheet = reviewSheet(r, prev);
  assert.deepEqual(sheet, {
    format: LESSON_REVIEWS_FORMAT,
    reviews: [
      { lesson_id: "syn.lesson.a", lesson_version: "0.1.0", digest: lessonDigest(a), content_review: "approved", persona_review: "rejected" },
      { lesson_id: "syn.lesson.b", lesson_version: "0.1.0", digest: lessonDigest(b), content_review: "", persona_review: "" },
      { lesson_id: "syn.lesson.c", lesson_version: "0.1.0", digest: lessonDigest(c), content_review: "", persona_review: "" },
    ],
  });
  const text = serializeReviewSheet(sheet);
  assert.deepEqual(parseReviewSheet(JSON.parse(text)), sheet, "审核表能被自检读回");
  assert.throws(() => parseLessonReviews(JSON.parse(text)), /审核结论只能是 approved 或 rejected/, "结论没填完，发布时整份审核记录被拒");
  // 填上结论后能发布
  const filled = JSON.parse(text.replaceAll('""', '"approved"')) as unknown;
  const { pack } = buildLessonRelease(draftOf(a, b, c), filled, realPack, fakeRunner());
  assert.deepEqual(pack.lessons.map((l) => l.lesson_id), ["syn.lesson.b", "syn.lesson.c"]);  // a 的人设结论保留为 rejected
});

test("宽松读审核表：字段、结论、重复照样把关", () => {
  const a = lesson("syn.lesson.a");
  assert.throws(() => parseReviewSheet(reviewsOf({ ...review(a), content_review: "ok" })), /只能是 approved、rejected 或留空/);
  assert.throws(() => parseReviewSheet(reviewsOf(review(a), review(a))), /重复/);
  assert.throws(() => parseReviewSheet({ format: LESSON_REVIEWS_FORMAT, reviews: [{ lesson_id: "x" }] }), /字段应为/);
  assert.throws(() => parseReviewSheet({ format: "x", reviews: [] }), /format 应为/);
});

test("复现核对：同一草稿与审核记录重建逐字节一致才通过；改过哪一节、发布记录或排版都指出来", () => {
  const a = lesson("syn.lesson.a"), b = lesson("syn.lesson.b");
  const draft = draftOf(a, b), reviews = reviewsOf(review(a), review(b));
  const text = serializeLessonPack(buildLessonRelease(draft, reviews, realPack, fakeRunner()).pack);
  assert.deepEqual(verifyPublished(draft, reviews, realPack, text, fakeRunner()), { ok: true, differing: [] });
  const tampered = text.replace("（合成台词）我也来看看。", "（合成台词）偷偷改过。");  // 两节都有这句，改第一处（a）
  assert.deepEqual(verifyPublished(draft, reviews, realPack, tampered, fakeRunner()).differing, ["syn.lesson.a@0.1.0"]);
  const doc = JSON.parse(text) as { release: { reviews_digest: string } };
  doc.release.reviews_digest = `sha256:${"0".repeat(64)}`;
  assert.deepEqual(verifyPublished(draft, reviews, realPack, serializeLessonPack(doc as never), fakeRunner()).differing, ["发布记录（审核记录摘要或 C9 记录）"]);
  assert.match(verifyPublished(draft, reviews, realPack, JSON.stringify(JSON.parse(text)), fakeRunner()).differing[0]!, /排版不同/);
  const onlyA = verifyPublished(draftOf(a), reviewsOf(review(a)), realPack, text, fakeRunner());
  assert.ok(onlyA.differing.includes("syn.lesson.b@0.1.0"), "发布包里多出来的课");
  const broken = verifyPublished(draft, reviewsOf(review(a, "approved", "")), realPack, text, fakeRunner());
  assert.equal(broken.ok, false);
  assert.match(broken.error!, /审核结论/);
});

// ---------------------------------------------------------------- 命令行（接真实词表）

const HERE = fileURLToPath(new URL("..", import.meta.url));
const PY = process.env.PYTHON ?? "python3";
const guardOk = spawnSync(PY, ["-c", "import personas.guard"], { cwd: join(HERE, "../.."), env: { ...process.env, PYTHONPATH: join(HERE, "../../packages") } }).status === 0;
const skip = !guardOk && process.env.CONTRACT_STRICT !== "1" ? "没有可用的 Python 或 packages/personas" : false;
const cli = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", join(HERE, "scripts/check-lesson-draft.ts"), ...args],
  { cwd: HERE, encoding: "utf8", env: { ...process.env } });

test("命令行：写课 → 自检 → 审核表 → 填结论 → 发布 → 复现核对；输出里没有讲解文字", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "aya-lesson-check-"));
  try {
    const ok = lesson("syn.lesson.ok"), dsl = lesson("syn.lesson.dsl", { say2: "l9" }), c9 = lesson("syn.lesson.c9", { answer: "（合成答疑）你太粗心了。" });
    const p = (n: string) => join(dir, n);
    writeFileSync(p("draft.json"), JSON.stringify(draftOf(ok, dsl, c9)));
    const first = cli("--draft", p("draft.json"), "--sheet", p("sheet.json"));
    assert.equal(first.status, 1, first.stderr);
    assert.match(first.stdout, /✓ syn\.lesson\.ok@0\.1\.0  sha256:[0-9a-f]{64}  步骤 2，台词 阿鸦 1 \/ 点点 1，答疑 1/);
    assert.match(first.stdout, /✗ syn\.lesson\.dsl@0\.1\.0  不合格：lessons\[1\]/);
    assert.match(first.stdout, /✗ syn\.lesson\.c9@0\.1\.0 .*\n    C9 命中：line:a1 /);
    assert.match(first.stdout, /审核表 → .*（1 节，其中 1 节结论待填/);
    for (const s of allTexts(ok, dsl, c9)) assert.ok(!(first.stdout + first.stderr).includes(s), `输出里有讲解文字：${s}`);

    writeFileSync(p("draft1.json"), JSON.stringify(draftOf(ok)));
    writeFileSync(p("reviews.json"), readFileSync(p("sheet.json"), "utf8").replaceAll('""', '"approved"'));
    const build = spawnSync(process.execPath, ["--no-warnings", join(HERE, "scripts/build-lesson-pack.ts"), "--draft", p("draft1.json"),
      "--reviews", p("reviews.json"), "--out", p("lessons.json")], { cwd: HERE, encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const verify = cli("--draft", p("draft1.json"), "--reviews", p("reviews.json"), "--verify-published", "--published", p("lessons.json"));
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
    assert.match(verify.stdout, /审核：已审，教研与人设都通过[\s\S]*复现核对一致/);
    writeFileSync(p("lessons.json"), readFileSync(p("lessons.json"), "utf8").replace("（合成台词）先看第一行。", "（合成台词）改过了。"));
    const drift = cli("--draft", p("draft1.json"), "--reviews", p("reviews.json"), "--verify-published", "--published", p("lessons.json"));
    assert.equal(drift.status, 1);
    assert.match(drift.stdout, /✗ 复现核对不一致：syn\.lesson\.ok@0\.1\.0/);
    assert.equal(cli("--draft", p("draft1.json"), "--verify-published").status, 1, "复现核对要给审核记录");
    assert.equal(cli().status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
