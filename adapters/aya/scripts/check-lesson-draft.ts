// 讲评课草稿自检与审核表（specs/lesson-authoring-check PR 1；做法见 src/pack/lesson-check.ts，手册见 content/LESSONS.md）。
//
// 用法（在 adapters/aya 下）：
//   npm run check:lessons -- --draft <讲评课草稿 aya-lesson-pack/1> [--reviews <审核记录>] [--sheet <审核表输出文件>] [--verify-published [--published <文件>]]
//   --published 缺省是 content/lessons.json（复现核对比对的那份发布包）。
// 不写 content/lessons.json、不联网；C9 词表检查调用本仓 packages/personas 的 guard（需要 Python，PYTHON 可指定解释器）。
// 输出只有讲评课编号、摘要、条数、错误码与位置、规则编号，没有讲解文字。
// 退出码：全部通过（且复现核对一致）为 0；有任何一节不合格、审核记录里有草稿中没有的课、复现核对不一致为 1。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPack } from "../src/content.ts";
import { PUBLISHED_LESSONS } from "../src/lessons.ts";
import {
  checkLessonDraft, reviewSheet, serializeReviewSheet, verifyPublished, type LessonCheckRow, type LessonReviewState,
} from "../src/pack/lesson-check.ts";

const { values } = parseArgs({
  options: {
    draft: { type: "string" }, reviews: { type: "string" }, sheet: { type: "string" }, "verify-published": { type: "boolean" }, published: { type: "string" },
  },
  strict: true,
});
const fail = (msg: string): never => {
  console.error(`check-lessons: ${msg}`);
  process.exit(1);
};
if (!values.draft) fail("需要 --draft <讲评课草稿>");
if (values["verify-published"] && !values.reviews) fail("--verify-published 要同时给 --reviews <审核记录>");

const REVIEW_LABEL: Record<LessonReviewState, string> = {
  approved: "已审，教研与人设都通过",
  pending: "审核表里还有结论没填",
  digest_mismatch: "审过，但审核之后内容改了（要重审）",
  not_reviewed: "没有审核记录",
  content_rejected: "教研退回",
  persona_rejected: "人设退回",
};
const line = (r: LessonCheckRow): string => {
  if (r.status === "invalid") return `✗ ${r.lesson}  不合格：${r.error}`;
  const head = `${r.status === "ok" ? "✓" : "✗"} ${r.lesson}  ${r.digest}  步骤 ${r.steps}，台词 阿鸦 ${r.lines!.aya} / 点点 ${r.lines!.diandian}，答疑 ${r.answers}`;
  const hits = r.hits?.length ? `\n    C9 命中：${r.hits.map((h) => `${h.part} ${h.rule_id}`).join("、")}` : "";
  const mismatch = r.quotes?.mismatch.length ? `\n    引语对不上题面：${r.quotes.mismatch.join("、")}` : "";
  const unverifiable = r.quotes?.unverifiable.length
    ? `\n    引语无从核对（这道题没有题面，只提示）：${r.quotes.unverifiable.join("、")}` : "";
  const review = r.review ? `\n    审核：${REVIEW_LABEL[r.review]}` : "";
  return head + hits + mismatch + unverifiable + review;
};

try {
  const read = (p: string) => JSON.parse(readFileSync(resolve(p), "utf8")) as unknown;
  const content = loadPack();
  const draft = read(values.draft!);
  const reviews = values.reviews ? read(values.reviews) : undefined;
  const report = checkLessonDraft(draft, content, reviews);
  for (const r of report.lessons) console.log(line(r));
  if (report.unknown_reviews.length) console.log(`✗ 审核记录里有草稿中没有的讲评课：${report.unknown_reviews.join("、")}`);
  const passed = report.lessons.filter((r) => r.status === "ok").length;
  console.log(`check-lessons: ${report.lessons.length} 节讲评课，自检通过 ${passed} 节（C9 词表 ${report.lexicon_version}，严格）`);
  let ok = report.ok;

  if (values.sheet) {
    const sheet = reviewSheet(report, reviews);
    writeFileSync(resolve(values.sheet), serializeReviewSheet(sheet));
    const blank = sheet.reviews.filter((r) => r.content_review === "" || r.persona_review === "").length;
    console.log(`check-lessons: 审核表 → ${resolve(values.sheet)}（${sheet.reviews.length} 节，其中 ${blank} 节结论待填；没通过自检的不进审核表）`);
  }
  if (values["verify-published"]) {
    const published = values.published ? resolve(values.published) : PUBLISHED_LESSONS;
    if (!existsSync(published)) fail(`复现核对：没有已发布的讲评课内容包（${published}）`);
    const v = verifyPublished(draft, reviews, content, readFileSync(published, "utf8"));
    if (v.ok) console.log("check-lessons: 复现核对一致（同一草稿与审核记录重建的发布包与提交的发布包逐字节相同）");
    else console.log(`✗ 复现核对不一致：${v.error ? `重建失败（${v.error}）` : v.differing.join("、")}`);
    ok &&= v.ok;
  }
  console.log("check-lessons: 人设审核前可再跑家族级自检：cd evals/persona && python -m governance lessons --draft <草稿的绝对路径>");
  process.exit(ok ? 0 : 1);
} catch (e) {
  fail((e as Error).message.split("\n")[0]!);
}
