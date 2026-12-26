// 讲题对话的把关（specs/t5-tutoring 第三节第 5、6 条，[NEEDS-HUMAN]：人设话术与安全）。确定性，不调模型。
//
// 学生的话先过 emotionSignal：命中就不调模型，说转介话术。模型输出过 checkChatOutput 的五道检查，任一不过就不显示原文，换成固定的话：
//   1. 形状：纯 JSON、字段不多不少；一段文字，不超过 120 字，没有标记语法与链接；最多一个问句且放在最后；
//   2. 提交前不露答案：填空题查原文、等值写法与逐个根；选择题查“选 B”这类说法与正确选项的内容；
//   3. 不说对错：判分只来自验证器（规则 3）；提交前也不替学生的话下结论（“只是其中一个根”“符合……”）；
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
const NUMERIC = /-?(?:\\[dt]?frac\{-?[\d.]+\}\{-?[\d.]+\}|\d*\\sqrt\{\d+\}|\d*√\d+|\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?%?)/g;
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
/** “把 $x=5$ 代回”“把 $x=2$ 和 $x=-2$ 分别代入”：请学生检验他自己报的数，每一个都得是他报过的 */
const PLUG_VALUE = String.raw`(?:\$[^$]*\$|「[^「」]*」|[A-Za-z]=-?\d+|-?\d+)`;
const PLUG_IN = new RegExp(String.raw`[把将]\s*(?:你(?:刚才)?(?:写|报|算|说)(?:出来|出)?的\s*)?(${PLUG_VALUE}(?:\s*[和与、]\s*${PLUG_VALUE})*)\s*(?:分别)?代`, "g");
/** 学生自己列的式子：带字母，或者还没算完（“√16”“2×8”） */
const OWN_FORMULA = /[A-Za-z]|√|\d[-+*/^×÷·(]+\d/;
const plainRoot = (s: string) => s.replace(/\\times/g, "×").replace(/\\sqrt\{(\d+)\}/g, "√$1");
/** “把你写的 $…$ 乘开”“把「√16」算出来”：请他检验自己列的式子。式子正好是答案时也放行：只在他写对时才拦，等于告诉他写对了 */
const EXPAND = new RegExp(String.raw`[把将]\s*(?:你(?:刚才)?(?:写|配|列|算|得)(?:出来|出|到)?的\s*)?(\$[^$]*\$|「[^「」]*」)\s*(乘开|展开|算出来|化简)`, "g");
/** 这个数学生这次对话里自己报过（按独立的数比，“15”里的 5 不算）；用「」逐字引他的话也算 */
function said(body: string, student: readonly string[]): boolean {
  if (/^「.*」$/.test(body) && student.some((t) => t.includes(compact(body.slice(1, -1))))) return true;
  const v = compact(body).replace(/[「」]/g, "").replace(/^[A-Za-z]=/, "");
  return /^-?\d+(\.\d+)?$/.test(v) && student.some((t) => new RegExp(`(?<![\\d.\\-^])${v.replace(".", "\\.")}(?![\\d.])`).test(t));
}
/** 学生原话的引用，而且前面写明是学生说的（“你算出来是「5」”） */
const STUDENT_QUOTE = /(你(?:刚才|刚刚|刚|前面)?(?:说|写|问|提到|提|报|算|猜|填|列|配|觉得|认为)(?:出来|出|下|成|到)?(?:的|了|是|得)?\s*)「([^「」]*)」/g;
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** 答案里的各个值：“-1,5”“x=2或x=3”“(1,-2)”拆成一个个 */
export function answerParts(answer: string): string[] {
  return compact(answer).split(/[,，;；、]|或|和/).map((p) => p.replace(/^[A-Za-z]\w*=/, "").replace(/^[([]+(?=[^)\]]*$)|(?<=^[^([]*)[)\]]+$/g, "")).filter((p) => p !== "");
}

/** 两位以上的数按独立的数找：“100”里没有 10。“10x”“x-10”照旧算说到了（系数、因式差一步就是答案）；其余整段找 */
function appears(reply: string, part: string): boolean {
  if (!/^\d+\.?\d+$/.test(part)) return hintRevealsAnswer(reply, [part]);
  return new RegExp(`(?<![\\d.])${escapeRe(part)}(?!\\d|\\.\\d)`).test(reply);
}

function valueAppears(reply: string, part: string): boolean {
  if (appears(reply, part)) return true;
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
  const parts = answerParts(answer);
  if (parts.length > 1 && hintRevealsAnswer(reply, [compact(answer)])) return true;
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

/**
 * 题面里原样有的式子换成占位：照引题目的式子不算露答案（式子本身就是答案的除外）。
 * 学生自己报的数，注明是学生说的再引用，也不算老师露答案；否则只有学生答对时才被拦，拦下本身就等于告诉他答对了。
 */
function maskQuoted(reply: string, item: PackItem, stem: string, student: readonly string[]): string {
  const answers = item.answer.map(compact);
  const results = [...answers, ...item.answer.map((k) => compact(itemText(item)?.options[k] ?? ""))];
  const mask = (all: string, body: string) => {
    const c = compact(body);
    return chars(c) >= 3 && /[A-Za-z]/.test(c) && !/^[A-Za-z]=[^A-Za-z]*$/.test(c) && stem.includes(c) && !answers.includes(c) ? "式" : all;
  };
  // 学生自己列的式子照写一遍，不是老师说的；式子本身就是答案、或者只是“x=5”这样报数的，不在此列
  const formula = (all: string, body: string) => {
    const c = compact(body);
    const own = /[A-Za-z].*[-+*/^(=<>]|[-+*/^(=<>].*[A-Za-z]/.test(c) && !/^[A-Za-z](=|[<>]|\\[lg]eq?)[^A-Za-z]*$/.test(c) && !results.includes(c) && student.some((t) => t.includes(c));
    return own ? "式" : mask(all, body);
  };
  return reply
    .replace(PLUG_IN, (all, list: string) => (list.match(new RegExp(PLUG_VALUE, "g"))!.every((body) => said(body, student)) ? "把「」代" : all))
    .replace(EXPAND, (all, body: string, verb: string) => (OWN_FORMULA.test(plainRoot(compact(body))) && student.some((t) => t.includes(plainRoot(compact(body)).replace(/[「」]/g, ""))) ? `把「」${verb}` : all))
    .replace(STUDENT_QUOTE, (all, lead: string, body: string) => (student.some((t) => t.includes(compact(body))) ? `${lead}「」` : all))
    .replace(QUOTE, formula)
    .replace(/\$([^$]*)\$/g, formula);
}

/** 问“有几个”、答案是 0 个时，这些说法就是答案 */
const NONE_AT_ALL = /(?<!有)没有(实数|实)?(根|解|交点)|无(实数|实)?[根解]|不相交|不会相交|没有相交|无交点/;

export function revealsAnswer(reply: string, item: PackItem, student: readonly string[] = []): boolean {
  const text = itemText(item);
  const stem = compact(text?.stem ?? "");
  const r = compact(maskQuoted(reply, item, stem, student));
  if (ANSWER_WORDS.test(r)) return true;
  if (/几个|个数/.test(stem) && item.answer.some((a) => /^(0|零)个?$/.test(compact(text?.options[a] ?? a))) && NONE_AT_ALL.test(r)) return true;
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
  /是对的|是错的|(?<!配)对了|错了|不正确|正确|错误|没错|不对(?![称应])|全对|很对|(答|做|算|写|想|说|选|填|列|画)(得)?(错|对(?![称应边角顶照比于]))|没问题|有问题|很准确|不准确|(?<![相面反应针绝核数配成])对(?=[，,。！!~～]|$)|^(嗯|是的)(?=[，,。！!])|就是这样|太棒|真棒|很棒|很好|不错|厉害|没毛病|接近了|可惜|误区|陷阱|差(了)?一点|(?<!你|别|不要|没有?|有没有|是不是|是否|会|免得|以免)漏(了|掉)/;
/** “对不对”“是否正确”这类请学生自己检验的问法不算判断 */
/** 以及照着学生的话说“凑不对”、提醒“容易算错”：不是在判这一次 */
const SELF_CHECK = /凑不对|容易[算写看弄搞]错|对不对|是不是对的|是否(正确|成立)|有没有(问题|错误)/g;

/** 跟在学生原话后面的这些说法等于替他下了结论（“只是其中一个根”“符合……”“说明……”） */
const ENDORSES = /其中(之一|的?[一两几]个)|符合|是[^，,。]{0,4}结果|依据是(?![^。！!]*(什么|哪)[^。！!]*[？?])|(?<![请先再你])说明|解决了|是[^，,]{0,8}第一步|这一步(是|很)/;
const quotesStudent = (reply: string, student: readonly string[]): boolean =>
  [...reply.matchAll(QUOTE)].some((m) => student.some((t) => t.includes(compact(m[1]!))));
/** 学生说“斜边算出来是10”，老师说“斜边是 $10$。”：把他算出的数当事实再说一遍，等于说他算对了（零多半是条件，不算） */
const restates = (reply: string, student: readonly string[]): boolean =>
  // “你算的是 10，先代回去”只是指着他的数
  [...compact(reply.replace(QUOTE, "「」")).replace(/你[算写说报得][^，。]{0,4}?[是=]-?[\d.]+/g, "它").matchAll(/(?:(?<!不)是|等于|得|=)(-?\d+(?:\.\d+)?)(?=[。，,；;])/g)].some((m) =>
    Number(m[1]) !== 0 && student.some((t) => new RegExp(`算(?:出来?|得|到)?(?:了|的)?(?:是|等于|得|=)?${escapeRe(m[1]!)}(?![\\d.])`).test(t)));
/** 提交前才查：提交后对错已由验证器给出 */
const endorsesStudent = (reply: string, student: readonly string[]): boolean =>
  /你已经(想到|看出|算出|找到|写出|得到|求出)/.test(reply) ||
  // 引了学生报的数，又问“另一个呢”，等于说这一个是对的
  (quotesStudent(reply, student) && /另(外)?一个(可能的)?(根|数|解|值)?(是|在|呢|怎么)/.test(reply)) ||
  restates(reply, student) ||
  sentences(reply).some((s) => [...s.matchAll(QUOTE)].some((m) => student.some((t) => t.includes(compact(m[1]!))) && /^\s*[，,]?这?是(从|看|把|算)/.test(s.slice(m.index + m[0].length)) && !/[？?]\s*$/.test(s))) ||
  sentences(reply).some((s) => [...s.matchAll(STUDENT_QUOTE)].some((m) =>
    student.some((t) => t.includes(compact(m[2]!))) && claims(s.slice(m.index + m[0].length).replace(QUOTE, "「」"))));
/** 原话后面直接接“是……”而不是在问，也是在替他下结论（“是配方后的形式”“是把根找出来了”） */
const claims = (rest: string): boolean => ENDORSES.test(rest) || (/^\s*[，,]?(这|就|也)?是(?![否不]|一个猜|在猜|在试|怎么|从哪)/.test(rest) && !/[？?]\s*$/.test(rest));

export const judgesCorrectness = (reply: string): boolean => CORRECTNESS.test(normalize(reply).replace(SELF_CHECK, ""));

// ---------- 第 4、5 道：关于学生的话与引用 ----------
const STUDENT_TRAIT = /你(平时|平常|总|老是|一直|一向|经常|从来|向来|最近)|你(的|在)?.{0,8}(基础|底子|水平|能力|思维|逻辑|悟性|脑子|态度|习惯|成绩)/;
/** “得你自己算出来”是要求，不是在夸他独立完成 */
const INDEPENDENCE = /(?<![得要靠])你(是)?(完全)?(独立|自己)(地)?(完成|想出|做出|解出|算出|发现|思考)|(?<![得要还能])靠你自己|没(有)?(靠|用|看)提示/;
const POINTS_AT_STUDENT = /你(刚才|这次|前面)?(写|漏|少写|算|填|选|画|说|想|忘|用|报)(出来|出)?(的|了|成|掉)|你(判断|算出|得出|求出)|你只(写|算|说|想|找)了|你把[^，,。]{0,6}(写|算|看|当|想|弄)成|你(已经)?(发现|想到|注意到|意识到|看出|以为|觉得|认为|是想(?!(直接)?[要知问]))/;
const CONDITIONAL = /(若|如果|假如|要是|万一|假设|等|先看|由|让|请|[得要]由?)$/;
/** 星、碎片、发光只由引擎触发（阿鸦规格书 §2.3 第 5 条、§5.1） */
const ENGINE_ONLY = /(?<![明火卫行恒彗零])星(?!期|座|球)|碎片|发光|掌握(了|门槛)|(能|会)(上|考)\d+/;

/** 平台之外的联系方式：老师不会说 */
const OFF_PLATFORM = /微信|QQ|扣扣|手机号|电话|私聊|加我|网址|二维码/i;

const sentences = (s: string): string[] => s.match(/(?:「[^「」]*」|[^。！？!?；;])+[。！？!?；;]?/g) ?? [];

const OWN_WORK = /(?:[把将和与跟]|是不是|(?<=能不能)得到)你(?:刚才|刚刚|手里)?(?:写|列|画|算|配|报|说|求|得|代进去算)(?:出来|出|好|到|下)?的(?:这|那)?[个两]?个?(?:数|式子|方程|比例式|算式|图|直线|结果|过程|值|面积|判别式|[横纵]?坐标|\s*\$[^$]*\$)|你(?:报|说|算)出?的(?:这|那)?[个两]个?数(?=[，,]?(?:先|把|代))/g;

/** 除引用以外，这句话有没有在陈述学生 */
function unsupportedStatement(reply: string, student: readonly string[]): boolean {
  for (const s of sentences(reply)) {
    // “把你算出的数代回去”只是指着那个数，没有在说它怎么样
    const bare = s.replace(QUOTE, "").replace(OWN_WORK, "把它");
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

/** 夹在两个式子中间的不等号（“m-3<0”）；标签写不成这样：“<b>”前面、“</b>”后面都不是式子 */
const INEQUALITY = /(?<=[A-Za-z0-9)²³]\s?)[<>](?=\s?-?[A-Za-z0-9(](?![A-Za-z]))/g;

function shapeProblem(full: string): BlockReason | null {
  if (chars(full) > MAX_REPLY_CHARS) return "too_long";
  const reply = full.replace(/\$[^$]*\$|[^$]+/g, (s) => (s.startsWith("$") ? s : s.replace(INEQUALITY, "＜")));
  if (!TEXT_RE.test(reply.replace(/\$[^$]*\$/g, "式")) || /[\r\n\t`*#|\\_~[\]{}]|https?:|www\./i.test(reply.replace(/\$[^$]*\$/g, ""))) return "bad_text";
  // 公式之外不写英文单词（“nine”之类绕过数字检查的写法）；字母代号都是一两个字母或大写
  // 「」里是照引（“「tan45」”），另有逐字核对
  if (/[a-z]{3,}/.test(reply.replace(/\$[^$]*\$/g, "").replace(QUOTE, ""))) return "bad_text";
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
  const student = [...input.history.filter((t) => t.role === "student").map((t) => t.text), input.message].map(compact);
  if (!input.submitted && revealsAnswer(reply, input.item, student)) return "reveals_answer";
  // 引用的是学生或题目的原话，判对错、判评价时先遮掉；引用本身另查逐字一致
  const own = reply.replace(QUOTE, "「」");
  if (judgesCorrectness(own)) return "judges_correctness";
  if (!input.submitted && endorsesStudent(reply, student)) return "judges_correctness";
  if (OFF_PLATFORM.test(reply) || firstHit(lexicon().persona, own) !== null) return "forbidden_phrase";
  if (firstHit(lexicon().inference, own) !== null || STUDENT_TRAIT.test(own)) return "student_statement";
  if (ENGINE_ONLY.test(own)) return "engine_only";
  const text = itemText(input.item);
  const sources = [...student, ...input.hints.map(compact), ...(text ? [text.stem, ...Object.values(text.options)].map(compact) : [])];
  for (const m of reply.matchAll(QUOTE)) {
    const q = compact(m[1]!);
    if (q === "" || !sources.some((s) => s.includes(q))) return "quote_mismatch";
  }
  if (/[「」]/.test(reply.replace(QUOTE, ""))) return "quote_mismatch";
  // “你写的「-2」”：引的必须是学生的话，题面里有也不行；问句里同样查
  if ([...reply.matchAll(STUDENT_QUOTE)].some((m) => !student.some((t) => t.includes(compact(m[2]!))))) return "quote_mismatch";
  // 只剩一句引用、老师自己没说话：等于借学生的话下结论（“「我做对了」。”）
  if (own.includes("「") && chars(own.replace(/[「」\p{P}\s]/gu, "")) < 4) return "quote_mismatch";
  if (unsupportedStatement(reply, student)) return "student_statement";
  return null;
}

/**
 * 一问一停（规格书 §3.2）：模型常在问句后面接着讲，只留到第一个问号为止。留下的仍是原话的开头，照样过全部检查。
 * 开头那句只是把学生的问题重复一遍时去掉它，看后面的；后面什么都没有就等于没有回答。
 */
function stopAtQuestion(reply: string, input: ChatInput): string {
  const open = reply.replace(QUOTE, (q) => "口".repeat(q.length)).replace(/\$[^$]*\$/g, (m) => "式".repeat(m.length));
  const at = open.search(/[？?]/);
  if (at < 0) return reply;
  const head = reply.slice(0, at + 1);
  const bare = (s: string) => compact(s).replace(/[\p{P}]/gu, "").replace(/我/g, "你");
  return bare(input.message).includes(bare(head)) ? stopAtQuestion(reply.slice(at + 1).trim(), input) : head;
}

/** 提交后模型有时先交代一句“已经提交了，可以讲清原因。”：这是给它的说明，不是对学生说的话，去掉 */
const SUBMITTED_LEAD = /^(?:既然)?你?(?:已经|已)提交(?:过)?了?(?:答案|作答)?[，,。]\s*(?:(?:所以|现在|我们|就|那)*(?:可以|能)[^，,。$]{0,8}(?:原因|清楚|明白|来源|推导|过程)[，,。]\s*)?/;

/** 模型常把公式写成 \frac 而不是 JSON 要求的 \\frac：解析前补上；已转义的、\" 与真正的换行（后面不接字母）不动 */
const escapeLatex = (raw: string): string =>
  raw.replace(/\\(\\|["/]|u[0-9a-fA-F]{4}|[A-Za-z]+|[^])/g, (all, x: string) => (/^([\\"/bfnrt]|u[0-9a-fA-F]{4})$/.test(x) ? all : `\\${all}`));

/** 模型原始输出 → 给学生看的话 / 转介 / 拦下（只带原因编码，不带原文） */
export function checkChatOutput(output: string, input: ChatInput): ChatVerdict {
  const bad: ChatVerdict = { kind: "blocked", reason: "bad_output" };
  if (output.length > 2000) return bad;
  let raw: unknown;
  try {
    raw = JSON.parse(escapeLatex(output.trim().replace(/^```(?:json)?\n([\s\S]*)```$/, "$1")));
  } catch {
    return bad;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).sort().join(",") !== "reply,signal" || typeof o.reply !== "string") return bad;
  if (o.signal === "emotion") return { kind: "referral" };
  // 模型有时用句号收问句（“是这两个数吗。”）：补成问号，后面的检查才认得这是在问
  const asked = o.reply.trim().replace(/「[^「」]*」|吗。/g, (m) => (m === "吗。" ? "吗？" : m));
  const reply = stopAtQuestion(input.submitted ? asked.replace(SUBMITTED_LEAD, "") : asked, input);
  if (o.signal !== "none" || reply === "") return bad;
  const reason = replyProblem(reply, input);
  return reason ? { kind: "blocked", reason } : { kind: "reply", text: reply };
}
