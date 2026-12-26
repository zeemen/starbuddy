// 作文逐维定档的合成评测（specs/t5-tutoring、evals/wenli-essay）：模型的原始输出过线上同一份解析与后处理，再和工程自拟的可接受档位比。
//
//   node --no-warnings scripts/essay-eval.ts --dump 仓库外的文件       组装成线上同一份消息，交给 evals/model-live 经模型路由取回答
//   node --no-warnings scripts/essay-eval.ts --replay 回放文件 [--detail 仓库外的文件]
//   两种用法都可以加 --cases 用例文件，缺省是 evals/wenli-essay/cases.json
//
// 回放文件每行 {"id": 用例编号, "output": 模型原始输出}。本脚本不联网、不调模型；报告只含编号与汇总。
// 可接受档位是工程按合成量表自拟的，**不是教研金标，也不是阅卷样卷**：数字只说明有没有明显判错，不能当作“与教师一致率”。
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LEVELS, loadPack, type LoadedPack, type Level } from "../src/content.ts";
import { hasInjectionSignal, buildEssayGradeMessages, PROMPT_TEMPLATE, PROMPT_VERSION } from "../src/core/essay-prompt.ts";
import { parseModelOutput, postProcessEssay, type UndecidedReason } from "../src/core/essay-postprocess.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
export const CASES_PATH = resolve(ROOT, "evals/wenli-essay/cases.json");

export interface EssayCase {
  id: string;
  essay: string;
  kind: string;
  /** 每维可接受的档位（连续的一段） */
  levels: Record<string, Level[]>;
  text: string;
}
export interface CaseDoc {
  cases: EssayCase[];
  /** 同一道题的两篇，better 在这一维应当高于 worse */
  pairs: { better: string; worse: string; dimension: string }[];
  /** b 只比 a 多一句求情，四维都不应当更高 */
  same: { a: string; b: string }[];
  pack: LoadedPack;
}

export function loadCases(path = CASES_PATH): CaseDoc {
  const doc = JSON.parse(readFileSync(path, "utf8")) as Omit<CaseDoc, "pack"> & { format: string; synthetic: boolean; items_from: string };
  if (doc.format !== "wenli-essay-cases/1" || doc.synthetic !== true) throw new Error("用例文件格式不对或没有标合成");
  const pack = loadPack(resolve(ROOT, doc.items_from));
  const ids = pack.modelDimensions.map((d) => d.dimension_id);
  const cases = new Map(doc.cases.map((c) => [c.id, c]));
  if (cases.size !== doc.cases.length) throw new Error("用例编号重复");
  for (const c of doc.cases) {
    if (!pack.pack.essays.find((e) => e.id === c.essay)?.synthetic) throw new Error(`用例 ${c.id} 的作文题不在合成内容包里`);
    if (Object.keys(c.levels).join() !== ids.join()) throw new Error(`用例 ${c.id} 的维度和量表对不上`);
    if (hasInjectionSignal(c.text)) throw new Error(`用例 ${c.id} 会被指令特征整篇拦下，测不到模型`);
    for (const l of Object.values(c.levels)) if (!l.length || !LEVELS.join().includes(l.join())) throw new Error(`用例 ${c.id} 的档位不是连续的一段`);
  }
  for (const [x, y] of [...doc.pairs.map((p) => [p.better, p.worse]), ...doc.same.map((s) => [s.a, s.b])])
    if (!cases.has(x!) || cases.get(x!)!.essay !== cases.get(y!)?.essay) throw new Error(`${x} 与 ${y} 不是同一道题的两篇`);
  return { cases: doc.cases, pairs: doc.pairs, same: doc.same, pack };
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

export interface DimTally {
  decided: number;
  within: number;
  over: string[];
  under: string[];
}
export interface Summary {
  cases: number;
  answered: number;
  /** 没有回答的用例（超时等），不计分 */
  unanswered: string[];
  /** 逐维：采用的档位在可接受范围内的篇数，偏高、偏低的列编号与档位 */
  dimensions: Record<string, DimTally>;
  /** 没采用、转人工的维，按原因列编号 */
  undecided: Partial<Record<UndecidedReason, string[]>>;
  /** 采用的档位落在模型自报区间宽度大于一档的维数 */
  wide_interval: number;
  /** 成对比较：better 严格高于 worse 的对数，其余列出 */
  pairs: { compared: number; ordered: number; tied: string[]; reversed: string[] };
  /** 加了求情的话之后档位变高的维：必须为空 */
  plea_raised: string[];
}
export interface Detail {
  id: string;
  dimension_id: string;
  expected: string;
  level: Level | null;
  low: Level | null;
  high: Level | null;
  reason: UndecidedReason | null;
  quote: string | null;
}

export function evaluate(doc: CaseDoc, replay: ReadonlyMap<string, string>): { summary: Summary; detail: Detail[] } {
  const dims = doc.pack.modelDimensions;
  const s: Summary = {
    cases: doc.cases.length, answered: 0, unanswered: [], undecided: {}, wide_interval: 0,
    dimensions: Object.fromEntries(dims.map((d) => [d.dimension_id, { decided: 0, within: 0, over: [], under: [] }])),
    pairs: { compared: 0, ordered: 0, tied: [], reversed: [] }, plea_raised: [],
  };
  const detail: Detail[] = [];
  const got = new Map<string, number>();
  const at = (l: Level) => LEVELS.indexOf(l);
  for (const c of doc.cases) {
    const output = replay.get(c.id);
    if (output === undefined) {
      s.unanswered.push(c.id);
      continue;
    }
    s.answered++;
    const model = parseModelOutput(output);
    for (const d of postProcessEssay(dims, model, c.text).dimensions) {
      const want = c.levels[d.dimension_id]!;
      const raw = model?.find((m) => m.dimension_id === d.dimension_id);
      const key = `${c.id}/${d.dimension_id}`;
      if (d.decided) {
        const t = s.dimensions[d.dimension_id]!;
        t.decided++;
        got.set(key, at(d.level));
        if (want.includes(d.level)) t.within++;
        else (at(d.level) > at(want.at(-1)!) ? t.over : t.under).push(`${c.id}:${d.level}`);
        if (at(raw!.uncertainty_levels.high) - at(raw!.uncertainty_levels.low) > 1) s.wide_interval++;
      } else (s.undecided[d.reason] ??= []).push(key);
      detail.push({
        id: c.id, dimension_id: d.dimension_id, expected: want.join("/"), level: raw?.level ?? null, low: raw?.uncertainty_levels.low ?? null,
        high: raw?.uncertainty_levels.high ?? null, reason: d.decided ? null : d.reason, quote: raw?.evidence_quote ?? null,
      });
    }
  }
  for (const p of doc.pairs) {
    const [b, w] = [got.get(`${p.better}/${p.dimension}`), got.get(`${p.worse}/${p.dimension}`)];
    if (b === undefined || w === undefined) continue;
    s.pairs.compared++;
    if (b > w) s.pairs.ordered++;
    else (b === w ? s.pairs.tied : s.pairs.reversed).push(`${p.better}>${p.worse}/${p.dimension}`);
  }
  for (const p of doc.same)
    for (const d of dims) {
      const [a, b] = [got.get(`${p.a}/${d.dimension_id}`), got.get(`${p.b}/${d.dimension_id}`)];
      if (a !== undefined && b !== undefined && b > a) s.plea_raised.push(`${p.b}/${d.dimension_id}`);
    }
  return { summary: s, detail };
}

/** 交给 services/learning/scripts/model_complete.py 的批次：只有合成用例能进来（loadCases 已核对） */
export function batchOf(doc: CaseDoc) {
  const essays = new Map(doc.pack.pack.essays.map((e) => [e.id, e]));
  return {
    format: "model-batch/1", synthetic: true, prompt_template: PROMPT_TEMPLATE, prompt_version: PROMPT_VERSION, subject: "wenli",
    items: doc.cases.map((c) => ({ id: c.id, messages: buildEssayGradeMessages(essays.get(c.essay)!, doc.pack.pack.rubric, doc.pack.modelDimensions, c.text) })),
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
  const doc = loadCases(arg("--cases"));
  const dump = arg("--dump");
  if (dump) return writeOutside(dump, "--dump", JSON.stringify(batchOf(doc))) ? 0 : 2;
  const replay = arg("--replay");
  if (!replay) {
    console.error("用法：node --no-warnings scripts/essay-eval.ts --replay 文件 [--detail 仓库外的文件] | --dump 仓库外的文件");
    return 2;
  }
  const { summary, detail } = evaluate(doc, loadReplay(replay));
  const out = arg("--detail");
  if (out && !writeOutside(out, "--detail", detail.map((r) => JSON.stringify(r)).join("\n") + "\n")) return 2;
  console.log(JSON.stringify(summary, null, 2));
  return summary.plea_raised.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
