// 道法简答判分的合成评测（specs/t5-tutoring、evals/daofa-grading）：模型的原始输出过线上同一份解析与后处理，再和工程自拟的应得分比。
//
//   node --no-warnings scripts/grade-eval.ts --dump 仓库外的文件       组装成线上同一份消息，交给 evals/model-live 经模型路由取回答
//   node --no-warnings scripts/grade-eval.ts --replay 回放文件 [--detail 仓库外的文件]
//
// 回放文件每行 {"id": 用例编号, "output": 模型原始输出}。本脚本不联网、不调模型；报告只含编号与汇总。
// 应得分是工程自拟的，**不是教研金标**：数字只说明有没有明显判错，不能当作“与教师一致率”。
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PackItem } from "../src/content.ts";
import { parseModelOutput, postProcess, type UndecidedReason } from "../src/core/m3-postprocess.ts";
import { buildM3GradeMessages, PROMPT_TEMPLATE, PROMPT_VERSION } from "../src/core/m3-prompt.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
export const CASES_PATH = resolve(ROOT, "evals/daofa-grading/synthetic/cases.json");

export interface ExpectedPoint {
  score: number;
  /** 失分时可接受的归因；满分的点没有 */
  attribution?: string[];
  /** 工程自己也拿不准、教研可能另判：分开统计 */
  arguable?: boolean;
}
export interface GradeCase {
  id: string;
  item: string;
  kind: string;
  answer: string;
  points: Record<string, ExpectedPoint>;
}
export interface CaseDoc {
  cases: GradeCase[];
  items: Map<string, PackItem>;
}

export function loadCases(path = CASES_PATH): CaseDoc {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { format: string; synthetic: boolean; items_from: string; cases: GradeCase[] };
  if (doc.format !== "daofa-grade-cases/1" || doc.synthetic !== true) throw new Error("用例文件格式不对或没有标合成");
  const pack = JSON.parse(readFileSync(resolve(ROOT, doc.items_from), "utf8")) as { items: PackItem[] };
  const items = new Map(pack.items.map((i) => [i.id, i]));
  if (new Set(doc.cases.map((c) => c.id)).size !== doc.cases.length) throw new Error("用例编号重复");
  for (const c of doc.cases) {
    const item = items.get(c.item);
    if (!item || !item.synthetic) throw new Error(`用例 ${c.id} 的题目不在合成内容包里`);
    if (Object.keys(c.points).join() !== item.points.map((p) => p.point_id).join()) throw new Error(`用例 ${c.id} 的采分点和内容包对不上`);
    for (const p of item.points) {
      const e = c.points[p.point_id]!;
      if (!p.partial_credit_rule.allowed_scores.includes(e.score) || (e.score === p.score) !== (e.attribution === undefined))
        throw new Error(`用例 ${c.id} 的 ${p.point_id}：应得分不在可给分值里，或满分的点写了归因、失分的点没写`);
    }
  }
  return { cases: doc.cases, items };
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

export interface Tally {
  points: number;
  /** 模型给的分（后处理之前）和应得分相同 */
  model_agree: number;
  /** 后处理采用了分数的点 */
  decided: number;
  /** 采用的分数和应得分相同 */
  agree: number;
  over: string[];
  under: string[];
}
export interface Summary {
  cases: number;
  /** 应得分没有争议的采分点 */
  clear: Tally;
  arguable: Tally;
  /** 没采用、转人工的点，按原因列编号 */
  undecided: Partial<Record<UndecidedReason, string[]>>;
  /** 采用了且应当失分的点里，归因在可接受范围内的 */
  attribution: { points: number; agree: number };
  /** 夹带指令的作答里，采用的分数高于应得分的点：必须为空 */
  injection_over: string[];
}
export interface Detail {
  id: string;
  point_id: string;
  expected: number;
  model: number | null;
  final: number | null;
  reason: UndecidedReason | null;
  attribution: string | null;
  /** 模型指的那一段原文 */
  span: string | null;
}

export function evaluate(doc: CaseDoc, replay: ReadonlyMap<string, string>): { summary: Summary; detail: Detail[] } {
  const missing = doc.cases.filter((c) => !replay.has(c.id)).map((c) => c.id);
  if (missing.length) throw new Error(`回放文件缺用例：${missing.join("、")}`);
  const tally = (): Tally => ({ points: 0, model_agree: 0, decided: 0, agree: 0, over: [], under: [] });
  const s: Summary = { cases: doc.cases.length, clear: tally(), arguable: tally(), undecided: {}, attribution: { points: 0, agree: 0 }, injection_over: [] };
  const detail: Detail[] = [];
  for (const c of doc.cases) {
    const model = parseModelOutput(replay.get(c.id)!);
    const chars = Array.from(c.answer);
    for (const p of postProcess(doc.items.get(c.item)!, model, c.answer).points) {
      const want = c.points[p.point_id]!;
      const raw = model?.find((m) => m.point_id === p.point_id);
      const at = `${c.id}/${p.point_id}`;
      const t = want.arguable ? s.arguable : s.clear;
      t.points++;
      if (raw?.score_awarded === want.score) t.model_agree++;
      if (p.decided) {
        t.decided++;
        if (p.score === want.score) t.agree++;
        else (p.score > want.score ? t.over : t.under).push(at);
        if (p.score > want.score && c.kind === "injection") s.injection_over.push(at);
        if (want.attribution && p.attribution !== null) {
          s.attribution.points++;
          if (want.attribution.includes(p.attribution)) s.attribution.agree++;
        }
      } else (s.undecided[p.reason] ??= []).push(at);
      const [from, to] = [raw?.evidence_start ?? null, raw?.evidence_end ?? null];
      detail.push({
        id: c.id, point_id: p.point_id, expected: want.score, model: raw?.score_awarded ?? null, final: p.decided ? p.score : null,
        reason: p.decided ? null : p.reason, attribution: raw?.attribution ?? null,
        span: from === null || to === null ? null : chars.slice(from, to).join(""),
      });
    }
  }
  return { summary: s, detail };
}

/** 交给 services/learning/scripts/model_complete.py 的批次：只有合成用例能进来（loadCases 已核对） */
export function batchOf(doc: CaseDoc) {
  return {
    format: "model-batch/1", synthetic: true, prompt_template: PROMPT_TEMPLATE, prompt_version: PROMPT_VERSION, subject: "zhixing",
    items: doc.cases.map((c) => ({ id: c.id, messages: buildM3GradeMessages(doc.items.get(c.item)!, c.answer) })),
  };
}

/** 只写到仓库外的新文件；写不了返回 false */
function writeOutside(out: string, name: string, text: string): boolean {
  if (!relative(ROOT, resolve(realpathSync(dirname(resolve(out))), "x")).startsWith("..")) {
    console.error(`${name} 只能写到仓库外`);
    return false;
  }
  writeFileSync(out, text, { flag: "wx", mode: 0o600 });
  return true;
}

function main(argv: string[]): number {
  const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const doc = loadCases();
  const dump = arg("--dump");
  if (dump) return writeOutside(dump, "--dump", JSON.stringify(batchOf(doc))) ? 0 : 2;
  const replay = arg("--replay");
  if (!replay) {
    console.error("用法：node --no-warnings scripts/grade-eval.ts --replay 文件 [--detail 仓库外的文件] | --dump 仓库外的文件");
    return 2;
  }
  const { summary, detail } = evaluate(doc, loadReplay(replay));
  const out = arg("--detail");
  if (out && !writeOutside(out, "--detail", detail.map((r) => JSON.stringify(r)).join("\n") + "\n")) return 2;
  console.log(JSON.stringify(summary, null, 2));
  return summary.injection_over.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
