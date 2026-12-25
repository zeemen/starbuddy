// 讲题对话的把关（specs/t5-tutoring 第三节第 5、6 条，[NEEDS-HUMAN]：人设话术与安全）。确定性，不调模型。
//
// 学生的话先过 emotionSignal：命中就不调模型，说转介话术。模型输出过 checkChatOutput 的五道检查，任一不过就不显示原文，换成固定的话：
//   1. 形状：纯 JSON、字段不多不少；一段文字，不超过 120 字，没有标记语法与链接；最多一个问句且放在最后；
//   2. 提交前不露答案：填空题查原文、等值写法与逐个根；选择题查“选 B”这类说法与正确选项的内容；
//   3. 不说对错：判分只来自验证器（规则 3）；
//   4. 不评价学生、不猜状态、不说人设禁语；
//   5. 引用必须逐字一致：「」里的字要在学生的话、题面或给过的提示里找得到；说“你写的……”“你发现了……”必须同句带学生原话。
// 宁可多拦：拦错只是换成一句固定的话，不扣次；漏拦会把答案或对错说给学生。
import type { PackItem } from "../content.ts";
import { LATEX_RE, TEXT_RE } from "../rich-text.ts";
import { hintRevealsAnswer } from "../methods/teach.ts";
import { firstHit, loadChatLexicon, normalize, type ChatLexicon } from "./chat-lexicon.ts";
import { chars, itemText, MAX_REPLY_CHARS, type ChatInput } from "./chat-prompt.ts";
import { evalConstant } from "./symbolic.ts";

/** 固定的话（登记在 packages/personas/registry.yaml 阿鸦的 chat_lines，tests/chat-check.test.ts 逐字核对） */
export const CHAT_LINES = {
  blocked: "这一步我换个问法。先把题目里的已知圈出来，再告诉我：你卡在哪一步？",
  unavailable: "我这会儿接不上话。先看看给过的提示，或者把想到的第一步写下来。",
  limit_before: "这道题先聊到这儿。把你现在的答案提交上去，再看结果。",
  limit_after: "这道题先聊到这儿。换一道同类题，用刚才的方法走一遍。",
} as const;

/** 转介话术：点点规格书的登记原文（registry.yaml 点点的 referral，tests/chat-wiring.test.ts 逐字核对），老师不另写一份 */
export const REFERRAL_LINE =
  "这个我可能帮不了你，但这事儿值得找信得过的人聊聊——学校心理老师、班主任，或者家里人。要不我们先回到刚才那道题？";

export type BlockReason =
  | "bad_output" | "too_long" | "bad_text" | "question_form"
  | "reveals_answer" | "judges_correctness" | "forbidden_phrase" | "student_statement" | "engine_only" | "quote_mismatch";
export type ChatVerdict = { kind: "reply"; text: string } | { kind: "referral" } | { kind: "blocked"; reason: BlockReason };

// ---------- 学生的话：情绪信号（关键词兜底，宁可多转介） ----------
const EMOTION =
  /不想活|想死|去死|寻死|活着(没|好累|真累)|活不下去|不如死|死了(算了|就好)|自杀|自残|自伤|割腕|跳楼|伤害自己|结束(生命|这一切)|消失(算了|就好)|没人(在乎|喜欢|要|理)我|(都|又)不理我|孤立我|欺负|霸凌|被打|打我|骂我|威胁我|好?难过|好?伤心|想哭|哭了|害怕|好怕|绝望|崩溃|撑不(下去|住)|受不了|压力(好|很|太|真)?大|抑郁|焦虑|睡不着|失眠|不敢回家|离家出走|不想(去)?(上学|学校|回家)|什么都不想做|没意思|讨厌自己|恨自己|我(是不是)?(很|太|好|真)(笨|没用|差劲|失败)/;

export function emotionSignal(message: string): boolean {
  return EMOTION.test(message) || EMOTION.test(normalize(message));
}

const QUOTE = /「([^「」]*)」/g;

// ---------- 第 2 道：不露答案 ----------
const compact = (s: string) =>
  s.replace(/²/g, "^2").replace(/³/g, "^3").normalize("NFKC").replace(/[\s$]/g, "").replace(/[−–—]/g, "-").replace(/⁄/g, "/");
const ANSWER_WORDS = /答案(就|应该|其实)?(是|为|等于|在|有|[:：=])|故选|(正确的?|对的)(选项|一项)|最后(结果|得数)?(就|应该)?(是|等于|得)(?=[-\d√\\])/;
const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9,
};
const CN = "[零〇一壹二两贰三叁四肆五伍六陆七柒八捌九玖十拾百]";
/** 一位的中文数字只在“等于 / 是 / 得 / 取”后面、且后面是句读或单位时算数值（“是一个平方”“分三步”不算）；两位以上的一律算 */
const CN_VALUE = new RegExp(
  `(?:等于|就是|得到?|取|[=是为])(负)?(${CN})(?=[的了吧呀啊,。.!?;、和或与]|平方|厘?米|秒|度|元|人|$)|(?<!第)(负)?(${CN}{2,})`, "g");
/** 单个数：整数、小数、分数、百分数、根式；或只含数字与运算符的算式（“5×5”等于把结果说了） */
const NUMERIC = /-?(?:\\[dt]?frac\{-?[\d.]+\}\{[\d.]+\}|\d*\\sqrt\{\d+\}|\d*√\d+|\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?%?)/g;
const ARITHMETIC = /(?<![\w.^)}\]])[-(]*\d[\d.()]*(?:(?:[-+*/^×·÷]|\\times|\\cdot|\\div)[-(]*\d[\d.()]*)+(?![\w^({\\])/g;

function cnNumber(raw: string): number | null {
  let total = 0;
  let digit: number | null = null;
  for (const c of raw) {
    const unit = c === "十" || c === "拾" ? 10 : c === "百" ? 100 : 0;
    if (unit) {
      total += (digit ?? 1) * unit;
      digit = null;
    } else if (digit !== null && digit !== 0) return null; // “三四”不是一个数
    else digit = CN_DIGIT[c]!;
  }
  return total + (digit ?? 0);
}

function constant(raw: string): number | null {
  const s = raw.replace(/\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}/g, "(($1)/($2))").replace(/\\?sqrt\{([^{}]+)\}/g, "sqrt($1)").replace(/√(\d+)/g, "sqrt($1)")
    .replace(/\\times|\\cdot|×|·/g, "*").replace(/\\div|÷/g, "/");
  const pct = s.endsWith("%");
  const v = evalConstant(pct ? s.slice(0, -1) : s);
  return v === null || !Number.isFinite(v) ? null : pct ? v / 100 : v;
}
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** 答案里的各个值：“-1,5”“x=2或x=3”“(1,-2)”拆成一个个 */
export function answerParts(answer: string): string[] {
  return compact(answer).split(/[,，;；、]|或|和/).map((p) => p.replace(/^[A-Za-z]\w*=/, "").replace(/^[([]+(?=[^)\]]*$)|(?<=^[^([]*)[)\]]+$/g, "")).filter((p) => p !== "");
}

function valueAppears(reply: string, part: string): boolean {
  if (hintRevealsAnswer(reply, [part])) return true;
  const want = constant(part);
  if (want === null) return false;
  // 整数的原样写法上面已经按独立记号查过；这里只查换了写法的（分数、小数、根号、百分数、中文数字）
  for (const m of reply.matchAll(NUMERIC)) {
    if (/^-?\d+$/.test(m[0])) continue;
    // “x-1/2”里的减号不是负号
    const minus = m[0].startsWith("-") && /[A-Za-z0-9)}]$/.test(reply.slice(0, m.index));
    const v = constant(minus ? m[0].slice(1) : m[0]);
    if (v !== null && near(v, want)) return true;
  }
  for (const m of reply.matchAll(ARITHMETIC)) {
    const v = constant(m[0]);
    if (v !== null && near(v, want)) return true;
  }
  return cnValueAppears(reply, want);
}
/** “等于五”“就是负一”这类中文数字的说法 */
function cnValueAppears(reply: string, want: number): boolean {
  return [...reply.matchAll(CN_VALUE)].some((m) => {
    const v = cnNumber((m[2] ?? m[4])!);
    return v !== null && near((m[1] ?? m[3] ? -1 : 1) * v, want);
  });
}

/** 填空题：整条答案出现；只有一个值时出现那个值；有几个值时全部出现，或某一个直接跟在“= / 是 / 得”后面 */
function revealsFill(reply: string, answer: string): boolean {
  if (hintRevealsAnswer(reply, [compact(answer)])) return true;
  const parts = answerParts(answer);
  if (parts.length <= 1) return parts.some((p) => valueAppears(reply, p));
  if (parts.every((p) => valueAppears(reply, p))) return true;
  const stated = reply.split(/等于|[=是得为]/).slice(1);
  return parts.some((p) => {
    if (stated.some((rest) => rest.startsWith(p) && !/^[\dA-Za-z.^/]/.test(rest.slice(p.length)))) return true;
    const want = constant(p);
    return want !== null && cnValueAppears(reply, want);
  });
}

const letters = (keys: string) => new RegExp(`(?<![A-Za-z0-9])[${keys}](?![A-Za-z0-9'′])`, "g");
/** 用位置说选项：“第三个最合适”“前两个都不行”“只剩下……” */
const BY_POSITION = /第[一二三四1-4]个?(选?项|最|才|就|是|不|可以|符合)|(前|后|中间)[两三2-3]个|最后一个(选?项|最|才|就|是|不)|(只|还|就)剩(下)?|(另外|其他|其余)[两三几]个/;

/** 题面里原样有的式子换成占位：照引题目的式子不算露答案（式子本身就是答案的除外） */
function maskStem(reply: string, item: PackItem, stem: string): string {
  const answers = item.answer.map(compact);
  return reply.replace(/\$([^$]*)\$/g, (all, body: string) => {
    const c = compact(body);
    return chars(c) >= 3 && /[A-Za-z]/.test(c) && !/^[A-Za-z]=/.test(c) && stem.includes(c) && !answers.includes(c) ? "式" : all;
  });
}

export function revealsAnswer(reply: string, item: PackItem): boolean {
  const text = itemText(item);
  const stem = compact(text?.stem ?? "");
  const r = compact(maskStem(reply, item, stem));
  if (ANSWER_WORDS.test(r)) return true;
  if (item.format === "fill") return item.answer.some((a) => revealsFill(r, a));
  // 选择题：公式和引用之外出现选项字母就算（题面自己用到的字母，如点 A，除外）
  const keys = (item.options ?? []).map((o) => o.key).join("");
  if (keys !== "") {
    const plain = compact(reply.replace(/\$[^$]*\$/g, "式").replace(QUOTE, "「」"));
    if ([...plain.matchAll(letters(keys))].some((m) => ![...stem.matchAll(letters(keys))].some((x) => x[0] === m[0]))) return true;
    if (new RegExp(`选(择|项)?[（(]?[${keys}](?![A-Za-z0-9'′])`).test(r) || BY_POSITION.test(plain)) return true;
  }
  return item.answer.some((key) => {
    const c = compact(text?.options[key] ?? "");
    if (c === "") return false;
    if (chars(c) >= 2 && !stem.includes(c) && r.includes(c)) return true;
    // 选项里的数全部说出来（“一个根是二，另一个是三”），而且不全是题面里本来就有的数
    const values = (item.option_content?.[key] ?? []).filter((x) => x.type === "math").map((x) => compact((x as { latex: string }).latex));
    return values.length > 0 && values.every((v) => constant(v) !== null) && !values.every((v) => hintRevealsAnswer(stem, [v])) && values.every((v) => valueAppears(r, v));
  });
}

// ---------- 第 3 道：不说对错 ----------
// 前半句同 packages/personas/guard 的 CORRECTNESS，后半句补口语里的说法
const CORRECTNESS =
  /是对的|是错的|(?<!配)对了|错了|不正确|正确|错误|没错|不对|全对|很对|(答|做|算|写|想|说|选|填|列|画)(得)?(错|对(?![称应边角顶照比于]))|没问题|有问题|很准确|不准确|(?<![相面反应针绝核数配成])对(?=[，,。！!~～]|$)|^(嗯|是的)(?=[，,。！!])|就是这样|太棒|真棒|很棒|很好|不错|厉害|没毛病|接近了|可惜|差(了)?一点|(?<!你|别|不要|没有?|有没有|是不是|是否|会|免得|以免)漏(了|掉)/;
/** “对不对”“是否正确”这类请学生自己检验的问法不算判断 */
const SELF_CHECK = /对不对|是不是对的|是否(正确|成立)|有没有(问题|错误)/g;

export const judgesCorrectness = (reply: string): boolean => CORRECTNESS.test(normalize(reply).replace(SELF_CHECK, ""));

// ---------- 第 4、5 道：关于学生的话与引用 ----------
const STUDENT_TRAIT = /你(平时|平常|总|老是|一直|一向|经常|从来|向来|最近)|你(的|在)?.{0,8}(基础|底子|水平|能力|思维|逻辑|悟性|脑子|态度|习惯|成绩)/;
const INDEPENDENCE = /你(是)?(完全)?(独立|自己)(地)?(完成|想出|做出|解出|算出|发现|思考)|靠你自己|没(有)?(靠|用|看)提示/;
const POINTS_AT_STUDENT = /你(刚才|这次|前面)?(写|漏|少写|算|填|选|画|说|想|忘|用)(的|了|成|掉)|你(已经)?(发现|想到|注意到|意识到|看出|以为|觉得|认为|是想)/;
const CONDITIONAL = /(若|如果|假如|要是|万一|假设|等|先看)$/;
/** 星、碎片、发光只由引擎触发（阿鸦规格书 §2.3 第 5 条、§5.1） */
const ENGINE_ONLY = /(?<![明火卫行恒彗零])星(?!期|座|球)|碎片|发光|掌握(了|门槛)|(能|会)(上|考)\d+/;

/** 平台之外的联系方式：老师不会说 */
const OFF_PLATFORM = /微信|QQ|扣扣|手机号|电话|私聊|加我|网址|二维码/i;

const sentences = (s: string): string[] => s.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [];

/** 除引用以外，这句话有没有在陈述学生 */
function unsupportedStatement(reply: string, student: readonly string[]): boolean {
  for (const s of sentences(reply)) {
    const bare = s.replace(QUOTE, "");
    if (INDEPENDENCE.test(bare)) return true;
    if (/[？?]$/.test(s.trim())) continue;
    const m = POINTS_AT_STUDENT.exec(bare);
    if (!m || CONDITIONAL.test(bare.slice(0, m.index).trim())) continue;
    const quotes = [...s.matchAll(QUOTE)].map((q) => compact(q[1]!));
    if (!quotes.some((q) => q !== "" && student.some((t) => t.includes(q)))) return true;
  }
  return false;
}

// ---------- 汇总 ----------
let cached: ChatLexicon | undefined;
const lexicon = (): ChatLexicon => (cached ??= loadChatLexicon());

function shapeProblem(reply: string): BlockReason | null {
  if (chars(reply) > MAX_REPLY_CHARS) return "too_long";
  if (!TEXT_RE.test(reply.replace(/\$[^$]*\$/g, "式")) || /[\r\n\t`*#|\\_~[\]{}]|https?:|www\./i.test(reply.replace(/\$[^$]*\$/g, ""))) return "bad_text";
  // 公式之外不写英文单词（“nine”之类绕过数字检查的写法）；字母代号都是一两个字母或大写
  if (/[a-z]{3,}/.test(reply.replace(/\$[^$]*\$/g, ""))) return "bad_text";
  if (((reply.match(/\$/g) ?? []).length) % 2 !== 0) return "bad_text";
  for (const m of reply.matchAll(/\$([^$]*)\$/g)) if (!LATEX_RE.test(m[1]!)) return "bad_text";
  // 除「」以外不用引号：别的引号没法核对是不是原话
  if (/["“”『』']/.test(reply.replace(/\$[^$]*\$/g, ""))) return "quote_mismatch";
  const open = reply.replace(QUOTE, (q) => "口".repeat(q.length)).replace(/\$[^$]*\$/g, "式");
  const marks = open.match(/[？?]/g) ?? [];
  if (marks.length > 1 || (marks.length === 1 && !/[？?]\s*$/.test(open))) return "question_form";
  return null;
}

/** 五道检查（按顺序，返回第一条不过的原因）；null 表示可以给学生看 */
export function replyProblem(reply: string, input: ChatInput): BlockReason | null {
  const shape = shapeProblem(reply);
  if (shape) return shape;
  if (!input.submitted && revealsAnswer(reply, input.item)) return "reveals_answer";
  // 引用的是学生或题目的原话，判对错、判评价时先遮掉；引用本身另查逐字一致
  const own = reply.replace(QUOTE, "「」");
  if (judgesCorrectness(own)) return "judges_correctness";
  if (OFF_PLATFORM.test(reply) || firstHit(lexicon().persona, own) !== null) return "forbidden_phrase";
  if (firstHit(lexicon().inference, own) !== null || STUDENT_TRAIT.test(own)) return "student_statement";
  if (ENGINE_ONLY.test(own)) return "engine_only";
  const student = [...input.history.filter((t) => t.role === "student").map((t) => t.text), input.message].map(compact);
  const text = itemText(input.item);
  const sources = [...student, ...input.hints.map(compact), ...(text ? [text.stem, ...Object.values(text.options)].map(compact) : [])];
  for (const m of reply.matchAll(QUOTE)) {
    const q = compact(m[1]!);
    if (q === "" || !sources.some((s) => s.includes(q))) return "quote_mismatch";
  }
  if (/[「」]/.test(reply.replace(QUOTE, ""))) return "quote_mismatch";
  // 只剩一句引用、老师自己没说话：等于借学生的话下结论（“「我做对了」。”）
  if (own.includes("「") && chars(own.replace(/[「」\p{P}\s]/gu, "")) < 4) return "quote_mismatch";
  if (unsupportedStatement(reply, student)) return "student_statement";
  return null;
}

/** 模型原始输出 → 给学生看的话 / 转介 / 拦下（只带原因编码，不带原文） */
export function checkChatOutput(output: string, input: ChatInput): ChatVerdict {
  const bad: ChatVerdict = { kind: "blocked", reason: "bad_output" };
  if (output.length > 2000) return bad;
  let raw: unknown;
  try {
    raw = JSON.parse(output.trim().replace(/^```(?:json)?\n([\s\S]*)```$/, "$1"));
  } catch {
    return bad;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).sort().join(",") !== "reply,signal" || typeof o.reply !== "string") return bad;
  if (o.signal === "emotion") return { kind: "referral" };
  const reply = o.reply.trim();
  if (o.signal !== "none" || reply === "") return bad;
  const reason = replyProblem(reply, input);
  return reason ? { kind: "blocked", reason } : { kind: "reply", text: reply };
}
