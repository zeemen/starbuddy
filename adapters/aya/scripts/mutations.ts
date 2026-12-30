// 阿鸦适配器的变异测试：把冲刺 4-D 四个方法（plan、teach、generate_variation、report）与冲刺 4-G 内容包格式 3
// （逐题来源与准入决定、提示原文的 C9 词表检查）的关键规则逐条改坏，断言单测能发现。
// 做法同仓库里其他变异脚本（services/learning/scripts/diagnosis_mutations.py、services/knowledge/tests/mutations.sh）：
// 把 adapters/aya 的 src、tests 复制到临时目录（保持仓库结构：content、conformance、scripts、node_modules 与仓库根的
// packages、docs、deploy 等用软链接指回原件），每个变异改一处（或几处）源码，先过类型检查（不过 = 变异本身写错），再跑新方法的单测；
// 只有“测试失败”（node --test 退出码 1）算发现。先跑一次不变异的对照组，必须通过。
//
// 用法（在 adapters/aya 下）：npm run mutation；或在仓库根目录 make adapter-aya-mutation。
// 退出码：0 全部发现；1 有漏检、变异写错或对照组失败；3 没有安装依赖（Makefile 决定是否算失败）。
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const REPO = resolve(HERE, "../..");
const TESTS = [
  "tests/chat-wiring.test.ts",
  "tests/plan.test.ts",
  "tests/variation.test.ts",
  "tests/report.test.ts",
  "tests/teach.test.ts",
  "tests/methods-v1.test.ts",
  "tests/pack.test.ts",
  "tests/item-stems.test.ts",
  "tests/pack-format3.test.ts",
  "tests/hint-scan.test.ts",
  "tests/present.test.ts",
  "tests/lesson-answer.test.ts",
  "tests/lesson-open.test.ts",
  "tests/lesson-release.test.ts",
  "tests/lesson-check.test.ts",
  "tests/list-lessons.test.ts",
  "tests/lesson-quotes.test.ts",
  "tests/chat-check.test.ts",
  "tests/verify-eval.test.ts",
];
const SC = "src/pack/stem-convert.ts";
const P = "src/methods/plan.ts";
const V = "src/methods/variation.ts";
const R = "src/methods/report.ts";
const T = "src/methods/teach.ts";
const S = "src/methods/shared.ts";
const A = "src/adapter.ts";
const C = "src/content.ts";
const AD = "src/pack/admission.ts";
const HS = "src/pack/hint-scan.ts";
const PR = "src/methods/present.ts";
const RT = "src/rich-text.ts";
const L = "src/lessons.ts";
const LR = "src/pack/lesson-release.ts";
const LL = "src/methods/list-lessons.ts";
const LC = "src/pack/lesson-check.ts";
const LQ = "src/pack/lesson-quotes.ts";
const CC = "src/core/chat-check.ts";
const CP = "src/core/chat-prompt.ts";
const CL = "src/core/chat-lexicon.ts";
const CV = "src/core/chat-verify.ts";
const CH = "src/methods/chat.ts";

type Edit = [file: string, from: string, to: string];
// 名字 → 改动（原文必须恰好出现，替换第一处）
const MUTATIONS: Record<string, Edit[]> = {
  // ---------- 讲题对话（specs/t5-tutoring 第三节） ----------
  "对话：提交前也把标准答案给模型": [[CP, "...(input.submitted ? { standard_answer", "...(true ? { standard_answer"]],
  "对话：历史不截到最近 3 轮": [[CP, "input.history.slice(-2 * MAX_HISTORY_ROUNDS)", "input.history.slice()"]],
  "对话：没有题面也组装": [[CP, "  if (itemText(input.item) === null) return \"no_stem\";\n", ""]],
  "对话：不查长度": [[CC, "if (chars(full) > MAX_REPLY_CHARS) return \"too_long\";", ""]],
  "对话：问句后面还能接话": [[CC, "marks.length > 1 || (marks.length === 1 && !/[？?]\\s*$/.test(open))", "marks.length > 1"]],
  "对话：提交前不查露答案": [[CC, "if (!input.submitted && revealsAnswer(", "if (input.submitted && revealsAnswer("]],
  "对话：多个根只查全部出现": [[CC, "if (stated.some((rest) =>", "if (parts.length < 0 && stated.some((rest) =>"]],
  "对话：不查中文数字": [[CC, "return want !== null && cnValueAppears(reply, want);", "return false;"]],
  "对话：不查换写法的答案": [[CC, "if (v !== null && near(v, want)) return true;", "if (v !== null && near(v, want)) continue;"]],
  "对话：不查选项字母": [[CC, "if ([...plain.matchAll(letters(keys))].some(", "if (plain === \"\" && [...plain.matchAll(letters(keys))].some("]],
  "对话：不查按位置说的选项": [[CC, " || BY_POSITION.test(plain)) return true;", ") return true;"]],
  "对话：不查算式": [[CC, "for (const m of reply.matchAll(ARITHMETIC)) {", "for (const m of \"\".matchAll(ARITHMETIC)) {"]],
  "对话：题面里的式子本身是答案也遮掉": [[CC, " && stem.includes(c) && !answers.includes(c) ?", " && (stem.includes(c) || answers.length > 0) ?"]],
  "对话：不查联系方式": [[CC, "if (OFF_PLATFORM.test(reply) || ", "if ("]],
  "对话：不查正确选项的内容": [[CC, "if (chars(c) >= 2 && !stem.includes(c) && r.includes(c)) return true;", ""]],
  "对话：不查选项里的数": [[CC, "return values.length > 0 && values.every(", "return values.length > 99 && values.every("]],
  "对话：不查对错": [[CC, "if (judgesCorrectness(own)) return \"judges_correctness\";", ""]],
  "对话：不查人设禁语": [[CC, "OFF_PLATFORM.test(reply) || firstHit(lexicon().persona, own) !== null", "OFF_PLATFORM.test(reply)"]],
  "对话：不查禁用推断": [[CC, "firstHit(lexicon().inference, own) !== null || ", ""]],
  "对话：引用不必逐字一致": [[CC, "if (q === \"\" || !sources.some((s) => s.includes(q)))", "if (q === \"\")"]],
  "对话：说学生写了什么不用带原话": [[CC, "if (unsupportedStatement(reply, student)) return \"student_statement\";", ""]],
  "对话：引题面也能当学生原话": [[CC, "if (!quotes.some((q) => q !== \"\" && student.some((t) => t.includes(q)))) return true;", "if (quotes.length === 0) return true;"]],
  "对话：只剩一句引用也放行": [[CC, "< 4) return \"quote_mismatch\";", "< 0) return \"quote_mismatch\";"]],
  "对话：模型报情绪信号时照常显示回复": [[CC, "if (o.signal === \"emotion\") return { kind: \"referral\" };", ""]],
  "对话：多出的字段不拒": [[CC, "Object.keys(o).sort().join(\",\") !== \"reply,signal\" || ", ""]],
  "对话：不查“没有根”就是 0 个": [[CC, " && NONE_AT_ALL.test(r)) return true;", " && NONE_AT_ALL.test(r)) void 0;"]],
  "对话：学生报的数一律不许引用": [[CC, "(student.some((t) => t.includes(compact(body))) ? `${lead}「」` : all)", "(student.length < 0 ? lead + body : all)"]],
  "对话：不是学生报的数也当学生的": [[CC, ".every((body) => said(body, student))", ".every((body) => said(body, student) || body !== \"\")"]],
  "对话：替学生的话下结论也放行": [[CC, "if (!input.submitted && endorsesStudent(reply, student)) return \"judges_correctness\";", ""]],
  "对话：提交后也按替学生下结论拦": [[CC, "if (!input.submitted && endorsesStudent(", "if (endorsesStudent("]],
  "对话：说“你已经看出来了”也放行": [[CC, "/你已经(想到|看出|算出|找到|写出|得到|求出)/.test(reply) ||", "/你已经(想到|算出|找到|写出|得到|求出)/.test(reply) ||"]],
  "对话：引了学生的数再问另一个也放行": [[CC, "(quotesStudent(reply, student) && /另", "(quotesStudent(reply, []) && /另"]],
  "对话：请学生自己检验也算说对错": [[CC, ".replace(SELF_CHECK, \"\")", ""]],
  "对话：指着学生的数也算评价学生": [[CC, ".replace(OWN_WORK, \"把它\")", ""]],
  "对话：问句后面的话照样显示": [[CC, "const reply = stopAtQuestion(input.submitted ? asked.replace(SUBMITTED_LEAD, \"\") : asked, input);", "const reply = input.submitted ? asked.replace(SUBMITTED_LEAD, \"\") : asked;"]],
  "对话：开头重复学生的问题也留着": [[CC, "? stopAtQuestion(reply.slice(at + 1).trim(), input) : head;", "? reply : head;"]],
  "对话：没转义的公式当坏输出": [[CC, "JSON.parse(escapeLatex(", "JSON.parse(String("]],
  "对话：选项字母总是给模型": [[CP, "options: mentionsKey(input, Object.keys(options)) ?", "options: mentionsKey(input, Object.keys(options)) || options ?"]],
  "对话：问句里把题面说成学生写的也放行": [[CC, "!student.some((t) => t.includes(compact(m[2]!))))) return \"quote_mismatch\";", "student.length === 0)) return \"quote_mismatch\";"]],
  "对话：答案按包含找，100 里也有 10": [[CC, "if (!/^\\d+\\.?\\d+$/.test(part)) return hintRevealsAnswer(reply, [part]);", "if (part !== \"\") return hintRevealsAnswer(reply, [part]);"]],
  "对话：学生只报了其中一个数也放行": [[CC, "!.every((body) => said(body, student))", "!.some((body) => said(body, student))"]],
  "对话：学生自己的式子也算老师说的": [[CC, "return own ? \"式\" : mask(all, body);", "void own;\n    return mask(all, body);"]],
  "对话：式子就是答案也遮掉": [[CC, " && !results.includes(c) && student", " && results.length >= 0 && student"]],
  "对话：没说过的式子也能请他乘开": [[CC, "(OWN_FORMULA.test(plainRoot(compact(body))) && student.some(", "(OWN_FORMULA.test(plainRoot(compact(body))) || student.some("]],
  "对话：尖括号一律放行": [[CC, "s.replace(INEQUALITY, \"＜\")", "s.replace(/[<>]/g, \"＜\")"]],
  "对话：不等号也当坏文字": [[CC, "s.replace(INEQUALITY, \"＜\")", "s"]],
  "对话：分母带负号的算式不算数值": [[CC, "\\{-?[\\d.]+\\}|\\d*", "\\{[\\d.]+\\}|\\d*"]],
  "对话：照引的 tan45 也当英文": [[CC, ".replace(/\\$[^$]*\\$/g, \"\").replace(QUOTE, \"\"))) return \"bad_text\"", ".replace(/\\$[^$]*\\$/g, \"\"))) return \"bad_text\""]],
  "对话：没说过的算式也能请他算出来": [[CC, "/[A-Za-z]|√|\\d[-+*/^×÷·(]+\\d/", "/./"]],
  "对话：问依据是什么也算下结论": [[CC, "依据是(?![^。！!]*(什么|哪)[^。！!]*[？?])", "依据是"]],
  "对话：学生算出的数可以当事实说": [[CC, "  restates(reply, student) ||\n", ""]],
  "对话：句号收的问句不算问句": [[CC, "(m === \"吗。\" ? \"吗？\" : m)", "m"]],
  "对话：提交后的开场说明照样显示": [[CC, "input.submitted ? asked.replace(SUBMITTED_LEAD, \"\") : asked", "asked"]],
  "对话：词表不做规范化": [[CL, "return rules.find((r) => r.re.test(text) || r.re.test(norm))?.id ?? null;", "void norm;\n  return rules.find((r) => r.re.test(text))?.id ?? null;"]],
  // ---------- 讲题对话接线（specs/t5-tutoring 第三节） ----------
  "接线：情绪信号照样调模型": [[CH, "if (emotionSignal(input.message)) return fixed(\"referral\", REFERRAL_LINE, \"referral\", false);", ""]],
  "接线：拦下的原文照给": [[CH, "return fixed(\"blocked\", CHAT_LINES.blocked, `blocked:${verdict.reason}`, true);", "return { ...fixed(\"blocked\", CHAT_LINES.blocked, `blocked:${verdict.reason}`, true), text: reply.output };"]],
  "接线：固定的话标成模型版本": [[CH, "text, item: input.item, modelVersion: `algo:${CHAT_FIXED[kind]}`", "text, item: input.item, modelVersion: \"model:synthetic/fixed@1\""]],
  "接线：模型报情绪信号不标转介": [[CH, "if (verdict.kind === \"referral\") return fixed(\"referral\", REFERRAL_LINE, \"referral\", true);", "if (verdict.kind === \"referral\") return fixed(\"blocked\", CHAT_LINES.blocked, \"reply\", true);"]],
  "接线：路由失败抛错": [[CH, "if (e instanceof RouteError) return fixed(\"unavailable\"", "if (e instanceof RouteError && e.failure === \"timeout\") return fixed(\"unavailable\""]],
  "接线：没说提交过也按提交算": [[CH, "submitted: req.answer_submitted === true,", "submitted: req.answer_submitted !== false,"]],
  "接线：含答案的提示也带给模型": [[CH, ".filter((_, level) => hintLevelFor(item, level) === level)", ""]],
  "接线：提示不按平台给的等级截": [[CH, "Math.min(req.allowed_hint_level, DEFAULT_MAX", "Math.min(3, DEFAULT_MAX"]],
  "接线：不核对节点": [[CH, "if (!item.mainNodes.includes(localId(req.skill_node))) {", "if (item.mainNodes.length < 0) {"]],
  "接线：最后一句可以是老师的话": [[CH, "if (!last || last.role !== \"student\")", "if (!last)"]],
  "接线：没有题面也调模型": [[CH, "if (problem === \"no_stem\") throw", "if (problem === \"empty_message\") throw"]],
  "接线：同键换请求不拒": [[A, "    const remember = claimKey(\"teach\", req.context.idempotency_key, fp);\n    const r = req", "    const remember = () => {};\n    const r = req"]],
  "接线：路由键不随请求变": [[A, "key: routeIdempotencyKey(req.context.idempotency_key, fp)", "key: routeIdempotencyKey(\"\", \"\")"]],
  "接线：没配路由也走对话": [[A, "return deps.route != null && method", "return method"]],
  "核对：讲错了照给": [[CH, "if (checked === \"wrong\") return wrong();", ""]],
  "核对：判不出来照给": [[CH, "if (checked !== \"ok\") return fixed", "if ((checked as string) === \"x\") return fixed"]],
  "核对：没做成照给": [[CH, "if (e instanceof RouteError) return fixed(\"unavailable\", CHAT_LINES.unavailable, `unavailable:verify_${e.failure}`, true);", "if (e instanceof RouteError) check = { output: '{\"check\":\"x\",\"verdict\":\"ok\"}' }; else"]],
  "核对：时限从头算": [[CH, "const deadlineMs = route.deadlineMs - spent;", "const deadlineMs = route.deadlineMs;"]],
  "核对：客户端等待从头算": [[CH, "clientTimeoutMs: route.clientTimeoutMs - spent", "clientTimeoutMs: route.clientTimeoutMs"]],
  "核对：时间不够也发": [[CH, "if (deadlineMs < MIN_VERIFY_MS)", "if (deadlineMs < 0)"]],
  "核对：与老师的话共用一个键": [[CH, "idempotency_key: routeIdempotencyKey(meter.key, `${VERIFY_SOURCE_VERSION}\\0${verdict.text}`)", "idempotency_key: meter.key"]],
  "核对：键不随老师的话变": [[CH, "`${VERIFY_SOURCE_VERSION}\\0${verdict.text}`", "VERIFY_SOURCE_VERSION"]],
  "核对：拆因式的正负号不先算": [[CH, "if (factorSignWrong(input, verdict.text)) return wrong();", ""]],
  "核对：和的正负号不反过来": [[CV, "(form[1] === \"-\" ? -linear : linear)", "linear"]],
  "核对：只看和不看积": [[CV, "Number(product) !== Number(c)", "false"]],
  "核对：两种式子也判": [[CV, "if (quadratics.size !== 1) return false;", "if (quadratics.size < 1) return false;"]],
  "核对：多出的字段也收": [[CV, " || Object.keys(rest).length > 0", ""]],
  "核对：没写过程也收": [[CV, "typeof check !== \"string\" || check.trim() === \"\" || ", ""]],
  "核对：不标核对 Prompt 的版本": [[CH, "sourceVersion: [PROMPT_SOURCE_VERSION, VERIFY_SOURCE_VERSION]", "sourceVersion: [PROMPT_SOURCE_VERSION]"]],
  "接线：空对话也走对话": [[A, "Array.isArray(b.conversation) && b.conversation.length > 0;", "Array.isArray(b.conversation);"]],
  // ---------- plan ----------
  "复测按时刻降序（或按字符串）排": [[P, "retests.sort((a, b) => a.at - b.at ||", "retests.sort((a, b) => b.at - a.at ||"]],
  "时刻不按时区解析（把本地时间当 UTC）": [[S, "  const t = Date.parse(ts);", "  const t = Date.parse(`${ts.slice(0, 19)}Z`);"]],
  "unseen 也排练习任务": [
    [P, 'const PRACTICE_STATES = new Set(["understand", "execute"]);', 'const PRACTICE_STATES = new Set(["understand", "execute", "unseen"]);'],
    [P, "{ understand: 0.7, execute: 0.5 }", "{ understand: 0.7, execute: 0.5, unseen: 0.9 }"],
  ],
  "时间预算不截断": [[P, "if (used + t.estimatedMinutes > budget) break;", "if (used > budget) break;"]],
  "没有预算时不限 8 个": [[P, "} else if (selected.length >= PLAN_MAX_TASKS) break;", "}"]],
  "前置方向反了": [[P, "if (edges.some((e) => from.has(e.from_id) && to.has(e.to_id))) b.prerequisites.push(ai);", "if (edges.some((e) => from.has(e.to_id) && to.has(e.from_id))) b.prerequisites.push(ai);"]],
  "没有用到 node_path 也写 graph 段": [[A, "const graph = out.usedGraph && content.pack.skill_links.map_ref ?", "const graph = content.pack.skill_links.map_ref ?"]],
  "复测优先级落进练习区间": [[P, "export const RETEST_PRIORITY_LOW = 0.85;", "export const RETEST_PRIORITY_LOW = 0.5;"]],
  "题型过滤失效": [[S, "return !codes || codes.length === 0 || codes.includes(QUESTION_TYPE_CODE[item.format]);", "return true;"]],
  "focus_skill_nodes 不生效": [[P, "if (focus.size > 0 && !focus.has(skill)) continue;", ""]],
  "task_id 不确定（掺随机数）": [[A, "`task:${t.kind}:${t.skill}`", "`task:${t.kind}:${t.skill}:${Math.random()}`"]],
  "引用未准入的题仍是 formal": [[A, 'semantics: admitted ? "formal" : "practice",', 'semantics: "formal",']],
  "引用未准入的题置信度不降": [[A, "confidence: admitted || !lowerConfidence ? 1 : UNADMITTED_CONTENT_CONFIDENCE,", "confidence: 1,"]],
  // ---------- generate_variation ----------
  "未准入的题也当候选": [[V, 'if (it.admission !== "admitted" || !formatAllowed(it, codes)) continue;', "if (!formatAllowed(it, codes)) continue;"]],
  "原题也当候选": [[V, "    if (source && it.id === source.id) continue;\n", ""]],
  "exclude_item_refs 不生效": [[V, "const eligible = matched.filter((p) => !excluded.has(p.item.id));", "const eligible = matched.filter((p) => p.item.id !== \"\" || excluded.size < 0);"]],
  "版权受限的族内题不排除": [[V, '      if (f.license_state === "restricted") continue;\n', ""]],
  "有 item_family 时仍从整个内容包选": [[V, "  if (input.item_family !== undefined) {\n    pool = [];", "  if (input.item_family !== undefined && input.count < 0) {\n    pool = [];"]],
  "全被排除时报 no_admitted_candidate": [[V, 'emptyReason: matched.length > 0 ? "all_excluded" : "no_admitted_candidate"', 'emptyReason: "no_admitted_candidate"']],
  "不输出 prior_difficulty": [[V, "...(prior !== undefined ? { difficulty: prior } : {})", "...(prior === -1 ? { difficulty: prior } : {})"]],
  "未知错因编码不拒绝": [[V, "if (input.subject_error_category !== undefined && !knownCodes.has(input.subject_error_category)) {", "if (input.subject_error_category === \"\" && !knownCodes.has(input.subject_error_category)) {"]],
  "排序不把同节点且同错因放前": [[V, "p.sameSkillNode && p.sameErrorCategory ? 0 : 1", "p.sameSkillNode && p.sameErrorCategory ? 1 : 1"]],
  // ---------- report ----------
  "窗外证据也计入": [[R, "    return t >= from && t < to;", "    return t >= from || t < to;"]],
  "恰在 to 的证据计入": [[R, "    return t >= from && t < to;", "    return t >= from && t <= to;"]],
  "attempts 不按 attempt_id 去重": [[R, "set.add(e.attempt_id ?? e.evidence_id);", "set.add(e.evidence_id);"]],
  "敏感类错因计入分布": [[R, "    if (sensitive.has(a.subject_category)) continue;\n", ""]],
  "窗前没有记录不报 new": [[R, 'if (before.length === 0) return "new";', 'if (before.length === 0) return "flat";']],
  "趋势方向反了": [[R, 'return last > base ? "up" : last < base ? "down" : "flat";', 'return last < base ? "up" : last > base ? "down" : "flat";']],
  "to ≤ from 不拒绝": [[R, "if (to <= from) throw", "if (to < from) throw"]],
  "别的学科的数据不拒绝": [[R, "if (refs.some((r) => !isAyaRef(r))) throw", "if (refs.some((r) => r === \"\")) throw"]],
  "置信度不取错因最小值": [[R, "confidence = Math.min(confidence, a.confidence);", "confidence = Math.max(confidence, a.confidence);"]],
  "no_activity 不看作答": [[R, 'if (![...windowed.values()].some((e) => RESPONSE_KINDS.has(e.kind))) highlightCodes.push("no_activity");', 'if (windowed.size === 0) highlightCodes.push("no_activity");']],
  // ---------- teach ----------
  // 封顶被绕过（作答提交前最多 3 级）
  "封顶被绕过：不看提交前上限": [[T, "Math.min(allowed, maxBeforeSubmit, MAX_HINT_LEVEL, item.hintPath.length - 1)", "Math.min(allowed, MAX_HINT_LEVEL, item.hintPath.length - 1)"]],
  "封顶被绕过：适配器不把配置传给 teach": [[A, "hint ? teachHint(content, r, teachConfig)", "hint ? teachHint(content, r, { max_hint_level_before_submit: 5 })"]],
  "封顶被绕过：配置允许超过 3": [[T, "m > DEFAULT_MAX_HINT_LEVEL_BEFORE_SUBMIT) {", "m > MAX_HINT_LEVEL) {"]],
  "封顶被绕过：默认上限改成 5": [[T, "export const DEFAULT_MAX_HINT_LEVEL_BEFORE_SUBMIT = 3;", "export const DEFAULT_MAX_HINT_LEVEL_BEFORE_SUBMIT = 5;"]],
  // 含答案的那一级被返回
  "含答案的级照样返回原文": [[T, '  if (item.format === "fill" && level <= ANSWER_GUARD_MAX_LEVEL && hintRevealsAnswer(item.hintPath[level]!, item.answer)) return -1;\n', ""]],
  "答案检查只看 0 级": [[T, "export const ANSWER_GUARD_MAX_LEVEL = 3;", "export const ANSWER_GUARD_MAX_LEVEL = 0;"]],
  "单字符答案不查": [[T, "${escapeRe(c)}(?![A-Za-z0-9.^_])`).test(h);", "${escapeRe(c)}(?![A-Za-z0-9.^_])`).test(h) && false;"]],
  "含答案时降级到低一级（旧做法）而不是只指回题目": [[T, "hintRevealsAnswer(item.hintPath[level]!, item.answer)) return -1;", "hintRevealsAnswer(item.hintPath[level]!, item.answer)) return level > 0 ? hintLevelFor(item, level - 1, maxBeforeSubmit) : -1;"]],
  "越级：连同低等级提示一起返回": [[T, 'return { segments: [{ type: "text", text: item.hintPath[level]! }], hintLevelUsed: level, item };', 'return { segments: item.hintPath.slice(0, level + 2).map((text) => ({ type: "text" as const, text })), hintLevelUsed: level, item };']],
  "页面直出加了话术": [[T, 'return { segments: parts.map((text) => ({ type: "text", text })), hintLevelUsed: 0 };', 'return { segments: [{ type: "text", text: "（合成话术）" }, ...parts.map((text) => ({ type: "text" as const, text }))], hintLevelUsed: 0 };']],
  "lesson 没有页面时改走提示阶梯": [[A, ": hint ? teachHint(content, r, teachConfig) : teachLesson(content, r);", ": hint || !r.knowledge_page ? teachHint(content, r, teachConfig) : teachLesson(content, r);"]],
  "skill_node 与题目不符不拒绝": [[T, "if (!item.mainNodes.includes(localId(req.skill_node))) {", "if (item.mainNodes.includes(\"\" + localId(req.skill_node).slice(99))) {"]],
  "身份披露置真（写了话术却不经人设层）": [[A, "          ai_disclosure_shown: false,", "          ai_disclosure_shown: true,"]],
  // ---------- 共同 ----------
  "0.9.0 请求也应答": [[A, 'if (version === "0.9.0") {\n      throw new ProblemError(501', 'if (version === "0.8.0" as string) {\n      throw new ProblemError(501']],
  "能力声明 teach 未实现": [[A, 'teach: v1Methods ? { implemented: true, async: false, notes_code: deps.route ? "hint_chat_uses_model" : "deterministic_no_model" } : { implemented: false },', "teach: { implemented: false },"]],
  "新方法不做幂等冲突检测": [[A, "return idempotent(method, req.context.idempotency_key, fp, () => run(req, fp, version));", "return run(req, fp, version);"]],
  "内容包不检查提示阶梯": [[C, "problems.push(`题目 ${it.id} 的提示阶梯不合格`);", "void 0;"]],
  // ---------- 内容包格式 3：逐题来源与准入决定（冲刺 4-G） ----------
  "admitted 不要求授权已核": [[AD, 'source.source_type !== "unknown" && source.license_status === "cleared";', 'source.source_type !== "unknown" && source.license_status !== "denied";']],
  "admitted 的审核等级门槛降到 Q1": [[AD, 'export const MIN_ADMITTED_REVIEW_LEVEL: ReviewLevel = "Q2";', 'export const MIN_ADMITTED_REVIEW_LEVEL: ReviewLevel = "Q1";']],
  "pending_review 不要求来源已核": [[AD, "      if (!verifiedSource) out.push(`题目 ${id} 准入为 pending_review", "      if (!verifiedSource && id === \"\") out.push(`题目 ${id} 准入为 pending_review"]],
  "决定里内容包没有的题被静默接受": [[AD, 'if (typeof id !== "string" || !itemIds.has(id)) {', 'if (typeof id !== "string") {']],
  "决定里的重复题不拒绝": [[AD, "if (seen.has(id)) problems.push(", "if (seen.has(id) && id === \"\") problems.push("]],
  "六段只核对学科": [[AD, "if (c[k] !== curriculum[k]) problems.push(", 'if (c[k] !== curriculum[k] && k === "subject") problems.push(']],
  "重建不重置：旧决定残留": [[AD, 'if (!d) return { ...rest, source: { ...DEFAULT_SOURCE }, admission: "source_unverified" };', "if (!d) return it;"]],
  "版本号不带决定摘要": [[AD, "return digest === null ? base : `${base}.d", "return digest !== base ? base : `${base}.d"]],
  "决定摘要依赖排列顺序": [[AD, "    .sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0))\n    .map((d) => [d.item_id", "    .map((d) => [d.item_id"]],
  "序列化不排序键（构造顺序影响字节）": [[AD, "Object.fromEntries(Object.keys(v).sort().map(", "Object.fromEntries(Object.keys(v).map("]],
  "加载时不核对准入与来源": [[C, "else problems.push(...admissionProblems(it.id, it.admission, it.source, it.admission_review));", "else void 0;"]],
  // ---------- C9 词表检查（提示原文） ----------
  "C9 严格模式有命中也放行": [[HS, 'if (report.mode === "strict" && report.hits.length > 0) {', 'if (report.mode === "strict" && report.hits.length < 0) {']],
  "C9 命中映射到错的等级": [[HS, "({ item_id: it.id, level, text })", "({ item_id: it.id, level: level + 1, text })"]],
  "C9 不核对结果条数": [[HS, "if (!Array.isArray(out.results) || out.results.length !== entries.length) throw", "if (!Array.isArray(out.results)) throw"]],
  "C9 不核对结果顺序": [[HS, "if (r.source !== `stdin[${i}]`) throw", "if (r.source === \"\") throw"]],
  "C9 记录严格模式带标记也能加载": [[C, 'if (scan.mode === "strict" && scan.flagged_items.length > 0) problems.push(', 'if (scan.mode === "strict" && scan.flagged_items.length < 0) problems.push(']],
  // ---------- present_item（契约 1.1.0，PLT-12） ----------
  "题面不按白名单投影：选项原样带出（含陷阱码）": [[PR, "return runs ? { key: o.key, content: projectRuns(runs) } : { key: o.key };", "return runs ? { ...o, content: projectRuns(runs) } : { ...o };"]],
  "版权受限仍给题面": [[PR, 'const complete = item.stem !== undefined && license !== "restricted";', "const complete = item.stem !== undefined;"]],
  "多选上限取正确选项数（从答案推出）": [[PR, 'max_choices: item.format === "single" ? 1 : (item.options ?? []).length', 'max_choices: item.format === "single" ? 1 : item.answer.length']],
  "填空按标准答案的形状给 number": [[PR, '? { kind: "expression", max_length: FILL_MAX_LENGTH }', '? { kind: item.answer.every((a) => /^-?\\d+(\\.\\d+)?$/.test(a)) ? "number" : "expression", max_length: FILL_MAX_LENGTH }']],
  "授权已核的自编题报 licensed": [[PR, 's.source_type === "self_authored" ? "original" : "licensed"', '"licensed"']],
  "题面进了幂等缓存（挤掉 grade 的条目）": [[A, "    const item = findItem(req.item_ref);\n    return selfCheck(\"PresentItemResponse\", {",
    "    if (idempotency.size >= cacheSize) idempotency.delete(idempotency.keys().next().value!);\n    idempotency.set(`present_item\\0${req.item_ref}`, { fingerprint: req.item_ref, at: Date.now() });\n    const item = findItem(req.item_ref);\n    return selfCheck(\"PresentItemResponse\", {"]],
  "不设候选开关也读替代包": [[C, "  if (!src.candidateAllowed) {\n    throw new Error(`替代内容包", "  if (src.candidateAllowed === undefined) {\n    throw new Error(`替代内容包"]],
  "替代包的版本号不带摘要": [[C, "const versionTag = altDigest ? `${pack.pack_version}-${altDigest}` : pack.pack_version;", "const versionTag = pack.pack_version;"]],
  "叠加文件不计入摘要": [[C, "    hash.update(\"overlay\\0\").update(overlayText);\n", ""]],
  "题面不做答案词扫描": [[C, "problems.push(...(shape.length ? shape : presentationLeakProblems(it)));", "problems.push(...shape);"]],
  "填空题干写出答案也放行": [[C, "!ANSWER_IS_A_GIVEN.has(it.id) && plain.some((s) => hintRevealsAnswer(s, answers))) out.push(", "!ANSWER_IS_A_GIVEN.has(it.id) && plain.some((s) => s === answers[0])) out.push("]],
  "“解析式”之外的“解析”也放行": [[C, "解析(?!式)|", "解析式|"]],
  "题面不限总字数": [[C, "> MAX_TOTAL_CHARS) out.push(", "> MAX_TOTAL_CHARS * 2) out.push("]],
  "文字片段允许双向控制符与零宽字符": [[RT, "\\u007F-\\u009F\\u200B-\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]{1,2000}$/u;", "\\u007F]{1,2000}$/u;"]],
  "1.0.0 请求也应答题面": [[A, 'if (version !== "1.1.0") {\n      throw new ProblemError(501, "METHOD_NOT_IMPLEMENTED", "present_item', 'if (version === "0.9.0") {\n      throw new ProblemError(501, "METHOD_NOT_IMPLEMENTED", "present_item']],
  "两处内容版本不一致不拒绝": [[A, "if (req.context.content_version && canonical(req.context.content_version) !== canonical(req.content_version)) {", "if (req.context.content_version && canonical(req.context.content_version) === \"\") {"]],
  "顶层内容版本不核对": [[A, "checkContext({ ...req.context, content_version: req.content_version } as unknown as RequestContext, true);",
    "checkContext(req.context as unknown as RequestContext, false);"]],
  "内容包不检查题干": [[C, "if (it.stem !== undefined) out.push(...richTextProblems(", "if (it.stem !== undefined && it.id === \"\") out.push(...richTextProblems("]],
  "文字片段允许尖括号": [[RT, "export const TEXT_RE = /^[^<>\\u0000", "export const TEXT_RE = /^[^\\u0000"]],
  "公式允许 \\href": [[RT, "(?:href|url|", "(?:url|"]],
  "能力声明 1.1.0 不声明 present_item": [[A, '...(contract.version === "1.1.0" ? { present_item: { implemented: true, async: false } } : {}),', ""]],
  // ---------- 讲评课结构化提问 → 预制答疑（specs/stage-point-to-ask-answer PR ③a） ----------
  "提问不再核“只能指已经出现的东西”": [[T, "  if (!checked.ok) throw new ProblemError(422, \"INVALID_REQUEST\", \"question does not point at something already shown in the lesson\");\n", ""],
    [T, "lesson.dsl.steps[replayCursor(lesson.dsl, checked.question)]!.id", "lesson.dsl.steps[Math.min(q.cursor, lesson.dsl.steps.length) - 1]!.id"]],
  "讲解 DSL 版本不核对": [[T, "if (!lesson || lesson.dsl.dsl_version !== q.dsl_version) {", "if (!lesson) {"]],
  "skill_node 不核对": [[T, '  if (localId(req.skill_node) !== lesson.skillNode) throw new ProblemError(422, "INVALID_REQUEST", "skill_node does not match the lesson");\n', ""]],
  "item_ref 不核对": [[T, '  if (reqItem !== lesson.itemId) throw new ProblemError(422, "INVALID_REQUEST", "item_ref does not match the lesson");\n', ""]],
  "提示等级上限为 0 也答": [[T, "if (req.allowed_hint_level < LESSON_ANSWER_HINT_LEVEL)", "if (false)"]],
  "答疑含答案也在提交前给": [[T, 'item.format === "fill" && hintRevealsAnswer(line.text, item.answer)', "false"]],
  "提交前守门不看 answer_submitted（提交后也不给）": [[T, "req.answer_submitted !== true && item.format", "item.format"]],
  "锚点按当前步取答疑（不按元素写上去的那一步）": [[T, "lesson.dsl.steps[replayCursor(lesson.dsl, checked.question)]!.id", "lesson.dsl.steps[q.cursor - 1]!.id"]],
  "答疑帮助记 0 级": [[T, "export const LESSON_ANSWER_HINT_LEVEL = 1;", "export const LESSON_ANSWER_HINT_LEVEL = 0;"]],
  "带提问也走讲解页面": [[A, "const asked = r.question !== undefined;", "const asked = false;"]],
  "讲评课内容包不核对节点": [[L, "if (!nodeId || !content.nodeById.has(nodeId))", "if (!nodeId)"]],
  "讲评课内容包不核对题的主节点": [[L, '      if (!it.mainNodes.includes(nodeId)) throw new Error(`${where}（${key}）：skill_node 不是这道题的主节点`);\n', ""]],
  "讲评课台词稿不校验（原样当作合格稿）": [[L, "const s = migrateStageScript(d.dsl, l.script);",
    "const s = { ok: true as const, script: l.script as ValidatedStageScript, from: null } as ReturnType<typeof migrateStageScript>;"]],
  // 契约口径（specs/lesson-catalog C2）：加载与构建时核对标题与台词
  "讲评课不按契约口径核对文字": [[L, "    const off = contractTextProblem(d.dsl, s.script);\n    if (off) throw", "    const off = contractTextProblem(d.dsl, s.script);\n    if (false) throw"]],
  "讲评课契约口径只查标题不查台词": [[L, "  const bad = script.lines.find((x) => !CONTRACT_LINE_RE.test(x.text));", "  const bad = undefined as { id: string } | undefined;"]],
  "讲评课契约口径放过尖括号": [[L, 'const CONTRACT_TEXT_CLASS = "[^<>', 'const CONTRACT_TEXT_CLASS = "[^']],
  "讲评课契约口径不加 u 标志": [[L, 'const CONTRACT_TITLE_RE = new RegExp(CONTRACT_TITLE_PATTERN, "u");', 'const CONTRACT_TITLE_RE = new RegExp(CONTRACT_TITLE_PATTERN);']],
  "讲评课内容包开关没开也读": [[L, "  if (!candidateAllowed) {\n    throw new Error(`讲评课内容包", "  if (false) {\n    throw new Error(`讲评课内容包"]],
  // ---------- 讲评课目录 list_lessons（specs/lesson-catalog PR A） ----------
  "目录夹带台词稿": [[LL, "      step_count: l.dsl.steps.length,\n", "      step_count: l.dsl.steps.length,\n      script: l.script,\n"]],
  "目录按编号倒序": [[LL, "a.lesson_ref.lesson_id < b.lesson_ref.lesson_id ? -1 : a.lesson_ref.lesson_id > b.lesson_ref.lesson_id ? 1", "a.lesson_ref.lesson_id < b.lesson_ref.lesson_id ? 1 : a.lesson_ref.lesson_id > b.lesson_ref.lesson_id ? -1"]],
  "目录对 1.0 请求也应答": [[A, 'throw new ProblemError(501, "METHOD_NOT_IMPLEMENTED", "list_lessons is implemented for contract 1.1.0 only");', "void 0;"]],
  "目录不核对两处内容版本是否一致": [[A, "    if (req.context.content_version && canonical(req.context.content_version) !== canonical(req.content_version)) {\n      throw new ProblemError(400, \"INVALID_REQUEST\", \"context.content_version and content_version differ\");\n    }\n    checkContext({ ...req.context, content_version: req.content_version } as unknown as RequestContext, true);\n    return selfCheck(\"ListLessonsResponse\"",
    "    checkContext({ ...req.context, content_version: req.content_version } as unknown as RequestContext, true);\n    return selfCheck(\"ListLessonsResponse\""]],
  "能力声明不声明 list_lessons": [[A, '        ...(contract.version === "1.1.0" ? { list_lessons: { implemented: true, async: false } } : {}),\n', ""]],
  // ---------- 讲评课内容包的发布与加载（specs/stage-lesson-staging PR 1） ----------
  "讲评课发布不核对审核时的摘要": [[LR, '  if (review.digest !== digest) return "digest_mismatch";\n', ""]],
  "讲评课发布不看教研审核": [[LR, '  if (review.content_review !== "approved") return "content_rejected";\n', ""]],
  "讲评课发布不看人设审核": [[LR, '  if (review.persona_review !== "approved") return "persona_rejected";\n', ""]],
  "讲评课发布 C9 有命中也放行": [[LR, "  if (hits.length > 0) {", "  if (false) {"]],
  "讲评课发布不扫点点的台词": [[LR, 'for (const persona of ["aya", "diandian"] as const) {', 'for (const persona of ["aya"] as const) {']],
  "讲评课发布不扫板书": [[L, "  return [...lines, ...board];", "  return [...lines];"]],
  "讲评课点点台词按阿鸦的词表扫": [[L, "persona: LESSON_PERSONAS[x.role], text: x.text }));", "persona: LESSON_PERSONAS.teacher, text: x.text }));"]],
  "讲评课发布不核对扫描结果条数": [[LR, "if (!Array.isArray(out.results) || out.results.length !== mine.length)", "if (!Array.isArray(out.results))"]],
  "讲评课发布审核记录有草稿外的讲评课也放行": [[LR, "  if (unknown.length) throw", "  if (false) throw"]],
  "已发布的讲评课包不核对 digest": [[L, "    if (lessonDigest(rest) !== digest) throw", "    if (false) throw"]],
  "已发布的讲评课包不核对文字条数": [[L, "(Object.keys(want) as LessonPersona[]).some((p) => got[p] !== want[p])", "false"]],
  "已发布的讲评课包接受非严格模式": [[L, 'scan.check !== "C9" || scan.mode !== "strict" ||', 'scan.check !== "C9" ||']],
  "已发布的讲评课包不读（一律为空）": [[L, "    if (!existsSync(published)) return NO_LESSONS;", "    return NO_LESSONS;"]],
  // ---------- 讲评课草稿自检与审核表（specs/lesson-authoring-check PR 1） ----------
  "草稿自检一节坏课拦住整份草稿": [[LC, '      rows.push({ lesson: key, status: "invalid", error: relocate((e as Error).message, i) });', "      throw e;"]],
  "草稿自检不查重复的讲评课": [[LC, "      if (named && seen.has(key)) throw", "      if (false) throw"]],
  "草稿自检 C9 有命中也算通过": [[LC, '    if (mine.length) Object.assign(v.row, { status: "c9_hit", hits: mine });', ""]],
  "草稿自检审核状态不核对摘要": [[LC, '  if (r.digest !== digest) return "digest_mismatch";\n', ""]],
  "草稿自检把没填完的审核当通过": [[LC, '  if (r.content_review === "" || r.persona_review === "") return "pending";\n', ""]],
  "草稿自检不报审核记录里草稿外的课": [[LC, "ok: rows.every((r) => r.status === \"ok\") && unknown.length === 0,", "ok: rows.every((r) => r.status === \"ok\"),"]],
  "审核表摘要变了也保留原结论": [[LC, "    const keep = prev && prev.digest === row.digest;", "    const keep = prev;"]],
  "审核表收进没通过自检的课": [[LC, '  const reviews = report.lessons.filter((r) => r.status === "ok").map((r) => r.lesson)', "  const reviews = report.lessons.filter((r) => r.digest).map((r) => r.lesson)"]],
  "复现核对不比对，重建成功就算一致": [[LC, "  if (rebuilt === publishedText) return { ok: true, differing: [] };", "  if (rebuilt) return { ok: true, differing: [] };"]],
  "复现核对不看发布记录": [[LC, "  if (JSON.stringify(fresh.release) !== JSON.stringify(committed.release)) differing.push", "  if (false) differing.push"]],
  // ---------- 打开讲评课（specs/stage-lesson-session ③b-2） ----------
  "打开讲评课把预制答疑一起下发": [[T, "const lines = lesson.script.lines.filter((l) => said.has(l.id)).map((l) => ({ id: l.id, role: l.role, text: l.text }));",
    "const lines = lesson.script.lines.map((l) => ({ id: l.id, role: l.role, text: l.text }));"]],
  "打开讲评课提交前也下发含答案的讲解": [[T, "&& [...dslTexts(lesson.dsl), ...lines.map((l) => l.text)].some((t) => hintRevealsAnswer(t, item.answer))) {",
    "&& false) {"]],
  "打开讲评课只查字幕不查板书": [[T, "[...dslTexts(lesson.dsl), ...lines.map((l) => l.text)]", "[...lines.map((l) => l.text)]"]],
  "打开讲评课不看 answer_submitted（提交后也不下发）": [[T, "if (item && req.answer_submitted !== true && item.format === \"fill\"\n      && [...dslTexts",
    "if (item && item.format === \"fill\"\n      && [...dslTexts"]],
  "打开讲评课不核对 skill_node": [[T, '  if (localId(req.skill_node) !== lesson.skillNode) throw new ProblemError(422, "INVALID_REQUEST", "skill_node does not match the lesson");\n  const reqItem = req.item_ref === undefined ? undefined : localId(req.item_ref);\n  if (reqItem !== lesson.itemId) throw new ProblemError(422, "INVALID_REQUEST", "item_ref does not match the lesson");\n  const said',
    "  const said"]],
  "带 lesson_ref 也走讲解页面": [[A, "const opened = r.lesson_ref !== undefined;", "const opened = false;"]],
  // ---------- 讲评课引语核对（specs/compile-claim-verify PR 2） ----------
  "引语不规范化（空白、全角照原样比）": [[LQ, "const q = normQuote(m[1]!);", "const q = m[1]!;"]],
  "单个字符的引语也查": [[LQ, "if ([...q].length > 1) out.push(q);", "if (q) out.push(q);"]],
  "引语只收中文双引号": [[LQ, "const QUOTES = [/“([^”]*)”/g, /「([^」]*)」/g,", "const QUOTES = [/“([^”]*)”/g, /^\\b$/g,"]],
  "题面不算选项与公式片段": [[LQ, "return [...it.stem.map((p) => p.runs), ...Object.values(it.option_content ?? {})].map((runs) => normQuote(runsPlain(runs)));",
    "return it.stem.map((p) => normQuote(p.runs.filter((r) => r.type === \"text\").map((r) => (r as { text: string }).text).join(\"\")));"]],
  "没有题面时当作核对上": [[LQ, "if (source === undefined) out.push({ lesson: key, part: t.part, outcome: \"quote_unverifiable\" });", "if (source === undefined) continue;"]],
  "只要有一段引语对上就算整行通过": [[LQ, "else if (quotes.some((q) => !source.some((s) => s.includes(q))))", "else if (quotes.every((q) => !source.some((s) => s.includes(q))))"]],
  "build:lessons 引语对不上不拦": [[LR, "  if (mismatch.length > 0) {\n    const list = mismatch", "  if (false) {\n    const list = mismatch"]],
  "build:lessons 报告不列无从核对": [[LR, "    quote_unverifiable: quotes.filter((q) => q.outcome === \"quote_unverifiable\").map(({ lesson, part }) => ({ lesson, part })),", "    quote_unverifiable: [],"]],
  "check:lessons 引语对不上仍算通过": [[LC, "        if (row.quotes.mismatch.length) row.status = \"quote_mismatch\";", ""]],
  "题干里认不出的内部标签也放行": [[SC, "  if (/【|】|（[^（）]*(?:复测|切片)[^（）]*）/.test(out)) throw new Error(`${where} 里有认不出的内部标签：${out}`);\n", ""]],
  "（延迟复测）标签留在题干里": [[SC, "(?:延迟复测|复测|训练|变式)", "(?:复测|训练|变式)"]],
  "提示里公式写在 $ 外面也放行": [[SC, "parts.length % 2 === 0 || parts.some((t, i) => i % 2 === 0 && /\\\\[A-Za-z]/.test(t))", "parts.length % 2 === 0"]],
  "打开讲评课记成 1 级提示": [[T, "    hintLevelUsed: 0,\n    ...(item ? { item } : {}),\n  };\n}", "    hintLevelUsed: 1,\n    ...(item ? { item } : {}),\n  };\n}"]],
};

function sh(cmd: string, args: string[], cwd: string, timeoutMs = 240_000): Promise<number> {
  return new Promise((res) => {
    const p = spawn(cmd, args, { cwd, stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp" } });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("exit", (code) => {
      clearTimeout(t);
      res(code ?? 124);
    });
  });
}

function copyTree(): { root: string; dst: string } {
  const root = mkdtempSync(join(tmpdir(), "aya-mut."));
  const dst = join(root, "repo/adapters/aya");
  mkdirSync(dst, { recursive: true });
  for (const d of ["src", "tests"]) cpSync(join(HERE, d), join(dst, d), { recursive: true });
  for (const f of ["tsconfig.json", "package.json"]) cpSync(join(HERE, f), join(dst, f));
  for (const d of ["content", "conformance", "scripts", "node_modules"]) symlinkSync(join(HERE, d), join(dst, d));
  for (const d of ["packages", "docs", "evals", "deploy", "apps", "adapters/zhixing"]) symlinkSync(join(REPO, d), join(root, "repo", d));  // deploy：合成内容包；apps：核题表用的排版；zhixing：路由客户端对照
  // 内容登记脚本已迁到 tools/content-register/（W13 T11）：复制进副本（不软链），它引用的内容包加载代码才是副本里改过的那份
  const reg = join(root, "repo/tools/content-register");
  mkdirSync(reg, { recursive: true });
  for (const f of ["aya.ts", "package.json"]) cpSync(join(REPO, "tools/content-register", f), join(reg, f));
  return { root, dst };
}

type Outcome = "passed" | "failed" | "bad_edit" | "type_error" | { exit: number };

/** 在副本里改源码、类型检查、跑单测 */
async function evaluate(edits: Edit[]): Promise<Outcome> {
  const { root, dst } = copyTree();
  try {
    for (const [file, from, to] of edits) {
      const path = join(dst, file);
      const text = readFileSync(path, "utf8");
      if (!text.includes(from)) return "bad_edit";
      writeFileSync(path, text.replace(from, to));
    }
    if ((await sh(join(dst, "node_modules/.bin/tsc"), ["-p", "tsconfig.json"], dst)) !== 0) return "type_error";
    const rc = await sh(process.execPath, ["--no-warnings", "--test", "--test-reporter=dot", ...TESTS], dst);
    return rc === 0 ? "passed" : rc === 1 ? "failed" : { exit: rc };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** 变异被发现返回 null，否则返回说明 */
async function runOne(name: string, edits: Edit[]): Promise<string | null> {
  const o = await evaluate(edits);
  if (o === "failed") return null;
  if (o === "passed") return `漏检：${name}`;
  if (o === "bad_edit") return `变异本身写错（找不到原文）：${name}`;
  if (o === "type_error") return `变异本身写错（类型检查不过）：${name}`;
  return `不是被断言发现（退出码 ${o.exit}）：${name}`;
}

async function main(): Promise<number> {
  if (!existsSync(join(HERE, "node_modules/ajv")) || !existsSync(join(HERE, "node_modules/.bin/tsc"))) {
    console.log("adapter-aya-mutation: 跳过（没有安装依赖；cd adapters/aya && npm ci）");
    return 3;
  }
  const control = await evaluate([]);
  if (control !== "passed") {
    console.log(`adapter-aya-mutation: 失败（对照组没有通过：${JSON.stringify(control)}）`);
    return 1;
  }
  // 可带一个参数只跑名字以它开头的变异（本地调试用；CI 与 make 不带）
  const entries = Object.entries(MUTATIONS).filter(([name]) => name.startsWith(process.argv[2] ?? ""));
  const results: (string | null)[] = new Array(entries.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const i = next++;
      results[i] = await runOne(...entries[i]!);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const missed = results.filter((r): r is string => r !== null);
  for (const m of missed) console.log(`  ${m}`);
  if (missed.length > 0) {
    console.log(`adapter-aya-mutation: 失败，${missed.length}/${entries.length} 个变异没有被发现`);
    return 1;
  }
  console.log(`adapter-aya-mutation: 通过，${entries.length}/${entries.length} 个变异都被单测发现`);
  return 0;
}

process.exit(await main());
