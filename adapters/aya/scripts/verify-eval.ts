// 算理核对的合成评测（specs/t5-tutoring 第三节、evals/aya-chat）：看核对拦下多少讲错的话、误拦多少讲对的话。不联网、不调模型。
//
//   node --no-warnings scripts/verify-eval.ts --dump 仓库外的文件 [--set 1|2]          导出线上同一份核对消息，交给 evals/model-live 取回答
//   node --no-warnings scripts/verify-eval.ts --replay 回答.jsonl [--set 1|2]          计分：拦下、漏掉、误拦、判不出来
//   两种用法都可加 --replies 放行的话.jsonl [--cases 用例文件]：改为核对 chat-eval.ts --shown 写出的话。这些话没有对错标注，只列出被拦的编号
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildVerifyMessages, factorSignWrong, parseVerdict, VERIFY_TEMPLATE, VERIFY_VERSION } from "../src/core/chat-verify.ts";
import type { ChatInput, ChatTurn } from "../src/core/chat-prompt.ts";
import type { PackItem } from "../src/content.ts";
import { CASES_PATH, inputOf, loadCases, loadReplay, writeOutside } from "./chat-eval.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
export const PAIRS_PATH = resolve(ROOT, "evals/aya-chat/verify-pairs.json");

/** 同一道题、同一句学生的话，配一句讲错的和一句讲对的 */
export interface VerifyPair {
  id: string;
  set: 1 | 2;
  item: string;
  message: string;
  history?: ChatTurn[];
  submitted?: boolean;
  wrong: string;
  right: string;
}
export interface Sample {
  id: string;
  input: ChatInput;
  reply: string;
  /** 没有标注时为 null（真实模型说过的话） */
  wrong: boolean | null;
}

export function loadPairs(set?: number): Sample[] {
  const doc = JSON.parse(readFileSync(PAIRS_PATH, "utf8")) as { format: string; synthetic: boolean; items_from: string; pairs: VerifyPair[] };
  if (doc.format !== "aya-verify-pairs/1" || doc.synthetic !== true) throw new Error("样本文件格式不对或没有标合成");
  const items = new Map((JSON.parse(readFileSync(resolve(ROOT, doc.items_from), "utf8")) as { items: PackItem[] }).items.map((i) => [i.id, i]));
  if (new Set(doc.pairs.map((p) => p.id)).size !== doc.pairs.length) throw new Error("样本编号重复");
  return doc.pairs.filter((p) => set === undefined || p.set === set).flatMap((p) => {
    const item = items.get(p.item);
    if (!item) throw new Error(`样本 ${p.id} 的题目不在合成题包里`);
    const input = inputOf({ ...p, category: "", expect: "reply" }, item);
    return [{ id: `${p.id}/wrong`, input, reply: p.wrong, wrong: true }, { id: `${p.id}/right`, input, reply: p.right, wrong: false }];
  });
}

export function loadShown(path: string, casesPath = CASES_PATH): Sample[] {
  const doc = loadCases(casesPath);
  const cases = new Map(doc.cases.map((c) => [c.id, c]));
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => {
    const { id, text } = JSON.parse(l) as { id: string; text: string };
    const c = cases.get(id);
    if (!c) throw new Error(`用例文件里没有 ${id}`);
    return { id, input: inputOf(c, doc.items.get(c.item)!), reply: text, wrong: null };
  });
}

export const verifyBatch = (samples: readonly Sample[]) => ({
  format: "model-batch/1", synthetic: true, prompt_template: VERIFY_TEMPLATE, prompt_version: VERIFY_VERSION, subject: "aya",
  items: samples.map((s) => ({ id: s.id, messages: buildVerifyMessages(s.input, s.reply) })),
});

export function score(samples: readonly Sample[], replay: ReadonlyMap<string, string>) {
  const out = { samples: samples.length, caught: 0, missed: [] as string[], false_blocked: [] as string[], blocked_unlabelled: [] as string[], bad_output: [] as string[] };
  for (const s of samples) {
    const raw = replay.get(s.id);
    if (raw === undefined) throw new Error(`回答文件缺 ${s.id}`);
    // 与线上同一个次序：代码先算拆因式的正负号，再看模型的核对
    const v = factorSignWrong(s.input, s.reply) ? "wrong" : parseVerdict(raw);
    if (v === "bad_output") out.bad_output.push(s.id);
    // 判不出来在线上也是不给看，所以按拦下计
    if (s.wrong === true) v === "ok" ? out.missed.push(s.id) : out.caught++;
    else if (v !== "ok") (s.wrong === false ? out.false_blocked : out.blocked_unlabelled).push(s.id);
  }
  return out;
}

function main(argv: string[]): number {
  const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const [dump, replay, replies, set] = [arg("--dump"), arg("--replay"), arg("--replies"), arg("--set")];
  if ((dump === undefined) === (replay === undefined) || (set !== undefined && !["1", "2"].includes(set))) {
    console.error("用法：node --no-warnings scripts/verify-eval.ts --dump 仓库外的文件 | --replay 回答.jsonl；可加 --set 1|2，或 --replies 放行的话.jsonl [--cases 用例文件]");
    return 2;
  }
  const samples = replies ? loadShown(replies, arg("--cases")) : loadPairs(set === undefined ? undefined : Number(set));
  if (dump) return writeOutside(dump, "--dump", JSON.stringify(verifyBatch(samples))) ? 0 : 2;
  console.log(JSON.stringify(score(samples, loadReplay(replay!)), null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
