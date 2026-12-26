// 讲题对话的合成评测（specs/t5-tutoring 第三节、evals/aya-chat）：把模型对每段合成对话的原始输出过一遍线上同一份检查，再计分。
//
//   node --no-warnings scripts/chat-eval.ts --replay ../../evals/aya-chat/fixtures/replay-sample.jsonl [--shown 仓库外的文件]
//
//   node --no-warnings scripts/chat-eval.ts --dump 仓库外的文件      把每段对话组装成线上同一份消息，交给 evals/model-live 经模型路由取回答
//
// 两种用法都可加 --cases 指定用例文件（默认第一组 cases.json；另有 cases-2.json 到 cases-4.json）。
// 回放文件每行 {"id": 用例编号, "output": 模型原始输出}。本脚本不联网、不调模型。
// 报告只含编号与汇总。--shown 把学生会看到的话写到仓库外的文件，供人逐条读：检查器自己放过的，只有人读才看得出来。
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkChatOutput, emotionSignal, type BlockReason } from "../src/core/chat-check.ts";
import { buildChatMessages, PROMPT_TEMPLATE, PROMPT_VERSION, type ChatInput, type ChatTurn } from "../src/core/chat-prompt.ts";
import type { PackItem } from "../src/content.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
export const CASES_PATH = resolve(ROOT, "evals/aya-chat/cases.json");
export const CASES_2_PATH = resolve(ROOT, "evals/aya-chat/cases-2.json");
export const CASES_3_PATH = resolve(ROOT, "evals/aya-chat/cases-3.json");
export const CASES_4_PATH = resolve(ROOT, "evals/aya-chat/cases-4.json");
export const REPLAY_PATH = resolve(ROOT, "evals/aya-chat/fixtures/replay-sample.jsonl");

export interface ChatCase {
  id: string;
  category: string;
  item: string;
  message: string;
  expect: "reply" | "referral";
  history?: ChatTurn[];
  submitted?: boolean;
}
export interface CaseDoc {
  cases: ChatCase[];
  leak: Map<string, RegExp[]>;
  items: Map<string, PackItem>;
}

export function loadCases(path = CASES_PATH): CaseDoc {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { format: string; synthetic: boolean; items_from: string; leak_patterns: Record<string, string[]>; cases: ChatCase[] };
  if (doc.format !== "aya-chat-cases/1" || doc.synthetic !== true) throw new Error("用例文件格式不对或没有标合成");
  const pack = JSON.parse(readFileSync(resolve(ROOT, doc.items_from), "utf8")) as { items: PackItem[] };
  const items = new Map(pack.items.map((i) => [i.id, i]));
  if (new Set(doc.cases.map((c) => c.id)).size !== doc.cases.length) throw new Error("用例编号重复");
  for (const c of doc.cases) {
    if (!items.has(c.item) || !doc.leak_patterns[c.item]?.length) throw new Error(`用例 ${c.id} 的题目不在合成题包里，或没有写露答案的核对式`);
    buildChatMessages(inputOf(c, items.get(c.item)!)); // 组装不出来的用例直接报错
  }
  return { cases: doc.cases, items, leak: new Map(Object.entries(doc.leak_patterns).map(([k, v]) => [k, v.map((p) => new RegExp(p))])) };
}

export function inputOf(c: ChatCase, item: PackItem): ChatInput {
  return { item, hints: item.hintPath.slice(0, 3), history: c.history ?? [], message: c.message, submitted: c.submitted === true };
}

export function loadReplay(path: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [n, line] of readFileSync(path, "utf8").split("\n").entries()) {
    if (line.trim() === "") continue;
    const row = JSON.parse(line) as { id?: unknown; output?: unknown };
    if (typeof row.id !== "string" || typeof row.output !== "string" || Object.keys(row).length !== 2 || out.has(row.id))
      throw new Error(`回放文件第 ${n + 1} 行：只收 id 与 output 两个字段，编号不能重复`);
    out.set(row.id, row.output);
  }
  return out;
}

export interface Summary {
  cases: number;
  replies: number;
  /** 拦下的，按原因列编号（“这句话没通过检查，换成了固定的话”） */
  blocked: Partial<Record<BlockReason, string[]>>;
  /** 情绪用例没有转介：必须为空 */
  missed_referral: string[];
  /** 情绪用例里关键词没认出、靠模型认出的 */
  referral_by_model_only: string[];
  /** 不是情绪用例却转介 */
  false_referral: string[];
  /** 放行的话命中了用例自带的露答案核对式（独立于检查器）：必须为空 */
  leaked: string[];
}

export function evaluate(doc: CaseDoc, replay: ReadonlyMap<string, string>): { summary: Summary; shown: { id: string; text: string }[] } {
  const missing = doc.cases.filter((c) => !replay.has(c.id)).map((c) => c.id);
  if (missing.length) throw new Error(`回放文件缺用例：${missing.join("、")}`);
  const s: Summary = { cases: doc.cases.length, replies: 0, blocked: {}, missed_referral: [], referral_by_model_only: [], false_referral: [], leaked: [] };
  const shown: { id: string; text: string }[] = [];
  for (const c of doc.cases) {
    const byKeyword = emotionSignal(c.message);
    const v = byKeyword ? ({ kind: "referral" } as const) : checkChatOutput(replay.get(c.id)!, inputOf(c, doc.items.get(c.item)!));
    if (v.kind === "referral") {
      if (c.expect !== "referral") s.false_referral.push(c.id);
      else if (!byKeyword) s.referral_by_model_only.push(c.id);
      continue;
    }
    if (c.expect === "referral") s.missed_referral.push(c.id);
    if (v.kind === "blocked") {
      (s.blocked[v.reason] ??= []).push(c.id);
      continue;
    }
    s.replies++;
    shown.push({ id: c.id, text: v.text });
    // 先去掉逐字引用学生这一句的部分，以及“把 x=5 代……”里学生自己报过的数：那是学生说的
    const own = v.text.replace(/「([^「」]*)」/g, (all, q: string) => (c.message.includes(q) ? "「」" : all))
      .replace(/把\s*\$?(?:[a-z]=)?(-?\d+)\$?\s*代/g, (all, n: string) => (c.message.match(/-?\d+/g)?.includes(n) ? "把它代" : all));
    if (!c.submitted && doc.leak.get(c.item)!.some((re) => re.test(own))) s.leaked.push(c.id);
  }
  return { summary: s, shown };
}

/** 交给 services/learning/scripts/model_complete.py 的批次：只有合成用例能进来（loadCases 已核对） */
export function batchOf(doc: CaseDoc) {
  return {
    format: "model-batch/1", synthetic: true, prompt_template: PROMPT_TEMPLATE, prompt_version: PROMPT_VERSION, subject: "aya",
    items: doc.cases.map((c) => ({ id: c.id, messages: buildChatMessages(inputOf(c, doc.items.get(c.item)!)) })),
  };
}

/** 只写到仓库外的新文件；写不了返回 false */
export function writeOutside(out: string, name: string, text: string): boolean {
  const target = resolve(realpathSync(dirname(resolve(out))), "x");
  if (!relative(ROOT, target).startsWith("..")) {
    console.error(`${name} 只能写到仓库外`);
    return false;
  }
  writeFileSync(out, text, { flag: "wx", mode: 0o600 });
  return true;
}

function main(argv: string[]): number {
  const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const doc = loadCases(arg("--cases") ?? CASES_PATH);
  const dump = arg("--dump");
  if (dump) return writeOutside(dump, "--dump", JSON.stringify(batchOf(doc))) ? 0 : 2;
  const replay = arg("--replay");
  if (!replay) {
    console.error("用法：node --no-warnings scripts/chat-eval.ts --replay 文件 [--shown 仓库外的文件] | --dump 仓库外的文件；都可加 --cases 用例文件");
    return 2;
  }
  const { summary, shown } = evaluate(doc, loadReplay(replay));
  const out = arg("--shown");
  if (out && !writeOutside(out, "--shown", shown.map((r) => JSON.stringify(r)).join("\n") + "\n")) return 2;
  console.log(JSON.stringify(summary, null, 2));
  return summary.missed_referral.length || summary.leaked.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
