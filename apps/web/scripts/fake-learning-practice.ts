// 端到端用的合成学习服务桩（specs/practice-loop-stage1 PR 4：错题再练学生端页面，e2e/practice.spec.ts）：只在 scripts/e2e.sh 的一次性环境里起，
// 只监听 127.0.0.1，只认 BFF 的服务间令牌（会话令牌 FAKE_LEARNING_TOKEN、写入令牌 FAKE_LEARNING_WRITE_TOKEN，PLT-24；每次随机生成、只经环境变量传）。
// 只实现错题再练的五个内部接口（services/learning/openapi/practice-internal.v0.yaml）：queue、next、hint、chat、answer，按该文件的响应形状返回；
// 另实现复测与验证题的内部接口（retest-internal.v0.yaml，specs/retest-delivery-kge05：queue、next、answer 与只读的 check、replay，
// 剧本见文件后部）与今日计划跨科编排的只读接口（today-internal.v0.yaml，PLT-11：/internal/v1/today，剧本见文件后部）；
// 另实现讲评课的三个内部接口（lesson-internal.v0.yaml，specs/stage-lesson-session ③b-5：open、ask；specs/lesson-catalog PR D：catalog，剧本见文件后部）；
// 另实现道法诊断会话的内部接口（diagnosis-internal.v0.yaml，specs/zhixing-diagnosis-session PR 3：只认 P1 的道法会话，剧本见文件后部）；
// 其余路径（今日计划、数学诊断、星图等）一律 501（BFF 按“暂无安排 / 暂时无法获取”处理）。
// 不是学习服务的实现：错题判定、选题、票据验签、经 grade 写入落库与掌握重算在 services/learning，有它自己的单测与库上集成测试；
// 这里的条目、题面、判分全是合成的固定剧本（学生 P1、P2、P3 见 db/seeds/dev/practice-synthetic.sql），状态只在进程内存里。
// 响应故意带上内部接口合法的内部字段（原题与再练题的题目引用、复测标记、同族限定标记、空原因编码）：端到端断言它们不出现在页面上。
//
// 剧本（学生 P1，数学 aya；道法 zhixing 只有下面两条简答条目；语文 wenli 400 SUBJECT_NOT_SUPPORTED，与学习服务默认配置一致）：
//   E1 due 单选：B 判对 → closed；其余判错 → waiting（下一轮 48 小时后）    E2 waiting    E3 closed    E4 exhausted
//   E5 unavailable（no_admitted_candidate）    E6 hint_followup 填空：判分待复核（pending_review），条目仍 due
//   E7 due 多选：作答 409 PRACTICE_NOT_DUE（条目在出题之后变了）    E8 due：票据 10 秒后过期（BFF 本地判 410，不计次）
//   E9 due：取题 501（BFF 503 PRACTICE_UNAVAILABLE）    E10 due：取题 200 unavailable（all_excluded）
//   E11 due 填空：同一个键前 4 次作答 503（BFF 自己重试 3 次后回 UPSTREAM_UNAVAILABLE），第 5 次起判错 → waiting；
//       同一个键换了作答 409 IDEMPOTENCY_CONFLICT（页面再提交必须原样发首次作答）
//   10d due 单选、不进列表：自报的把握度（specs/practice-unsure），猜的或没把握做对仍 due；别的条目同样按这个口径
//   E12（10c）due 单选、不进列表：一级提示、可以讲题对话；B 判对，其余判错
// 学生 P2（宵禁 09:00–06:00）、P3（没有权益）各一个 due 单选条目：BFF 在调桩之前就回 402，所以桩的作答剧本只是兜底。
// 道法简答进再练（specs/zhixing-practice-subjective PR 3，学生 P1，zhixing）：
//   ED1 due 简答（max_length 300）：作答后判分待复核（verdict needs_review、pending_review），条目变 waiting / pending_review
//   ED2 waiting / pending_review（列表显示“等复核”，不显示下一轮时间）
//   复测 RD1 due 简答：作答后同样待复核，条目变 waiting / pending_review
//   BFF 对简答预留 ai_active_time（每次 1 分钟），桩只核对请求带了 usage_id 与幂等键
// 请求记录（做法同短信捕获桩的收件箱）：每收到一个请求（不论令牌对不对、路径认不认）就往 FAKE_LEARNING_REQUEST_LOG 追加一行
// {"method","path"}（不记请求体、令牌与票据）；端到端读行数，核对开关关时桩收到 0 个请求（e2e/practice-off.spec.ts）。
import { appendFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

const PORT = Number(process.env['FAKE_LEARNING_PORT'] ?? 0);
// PLT-24：同真实学习服务，再练、复测、今日编排只认会话令牌（FAKE_LEARNING_TOKEN）；写入令牌（FAKE_LEARNING_WRITE_TOKEN）只到其余路径（一律 501）
const TOKEN = process.env['FAKE_LEARNING_TOKEN'] ?? '';
const WRITE_TOKEN = process.env['FAKE_LEARNING_WRITE_TOKEN'] ?? '';
const REQUEST_LOG = process.env['FAKE_LEARNING_REQUEST_LOG'] ?? '';
if (!PORT || TOKEN.length < 32 || WRITE_TOKEN.length < 32 || WRITE_TOKEN === TOKEN) {
  console.error('fake-learning-practice: 需要 FAKE_LEARNING_PORT 与两枚互不相同、至少 32 个字符的 FAKE_LEARNING_TOKEN、FAKE_LEARNING_WRITE_TOKEN');
  process.exit(2);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const P1 = '59000000-0000-4000-8000-0000000000c1';
const P2 = '59000000-0000-4000-8000-0000000000c2';
const P3 = '59000000-0000-4000-8000-0000000000c3';
const id = (n: string) => `59000000-0000-4000-8000-000000000${n}`;
/** e2e 的合成讲评课（讲评课剧本见文件后部）：目录、再练 106 与复测 402 的原题都指向它 */
const LESSON_E2E_REF = { lesson_id: 'syn.lesson.e2e', lesson_version: '0.1.0' };

type Format = 'single' | 'multi' | 'fill' | 'text';
type Status = 'due' | 'waiting' | 'closed' | 'exhausted' | 'unavailable';
interface Entry {
  entry_id: string; node_id: string; cognitive_level: 'know' | 'understand' | 'apply' | 'synthesize'; source: 'wrong' | 'hint_followup';
  status: Status; round: number; max_rounds: number; next_round_at: string | null; empty_reason: string | null;
  /** 只在 waiting 时可能有（specs/zhixing-practice-subjective） */
  waiting_reason?: 'round_delay' | 'pending_review';
  /** 剧本；review：简答作答判分待复核，条目变 waiting / pending_review */
  play: { format?: Format; correct?: string[]; next?: 'ready' | 'unavailable' | 'error501'; nextReason?: string;
          answer?: 'grade' | 'pending' | 'not_due' | 'flaky' | 'review'; ttlMs?: number;
          /** 再练提示（specs/t5-tutoring）：按级给原文；null = 这一级含答案、没有给；数组之后的级别 = 没有更多提示。不设 = 这道题不能要提示 */
          hints?: (string | null)[];
          /** 讲题对话（specs/t5-tutoring 第三节）：看完提示才能聊；回话按学生那句话里的记号走（见 chat） */
          chat?: true;
          /** 不进列表：只能按条目编号打开（列表的行数与视觉基线不受影响） */
          unlisted?: true };
}
/** 道法简答的合成题面（材料与设问两段，字数上限 300） */
const ZX_TEXT_ITEM = (node: string) => ({ format: 'text', stem: `【合成材料】${node} 的一段合成材料。\n【合成设问】结合材料，说说你的看法。`, max_length: 300 });

const OPTIONS = [{ key: 'A', text: '【合成选项】甲' }, { key: 'B', text: '【合成选项】乙' }, { key: 'C', text: '【合成选项】丙' }, { key: 'D', text: '【合成选项】丁' }];
const LATER = '2026-12-01T10:00:00+08:00';

function entry(n: string, node: string, status: Status, play: Entry['play'], extra: Partial<Entry> = {}): Entry {
  return { entry_id: id(n), node_id: node, cognitive_level: 'apply', source: 'wrong', status, round: 1, max_rounds: 3,
           next_round_at: null, empty_reason: null, play, ...extra };
}

/** 三级合成提示：第 0 级带公式，第 1 级没有给，第 2 级之后没有更多 */
const HINTS = ['【合成提示】先看 $x^2+1$ 里的 $x$。', null, '【合成提示】再把两边同时减 $\\dfrac{1}{2}$。'];

const STATE: Record<string, Entry[]> = {
  [P1]: [
    // 102、103 与复测 404 用合成数学地图 0.9.0（已发布，db/seeds/dev/star-map-v1-synthetic.sql）里的节点：列表显示节点名；其余不在任何地图里，显示编号
    // （specs/practice-retest-list-polish）
    entry('101', 'MATH.SYN.P1.N1', 'due', { format: 'single', correct: ['B'], next: 'ready', answer: 'grade' }),
    entry('102', 'MATH.SV1A.T1.N002', 'waiting', {}, { round: 2, next_round_at: LATER }),
    entry('103', 'MATH.SV1A.T1.N003', 'closed', {}, { cognitive_level: 'understand' }),
    entry('104', 'MATH.SYN.P1.N4', 'exhausted', {}, { round: 3 }),
    entry('105', 'MATH.SYN.P1.N5', 'unavailable', {}, { empty_reason: 'no_admitted_candidate', cognitive_level: 'know' }),
    entry('106', 'MATH.SYN.P1.N6', 'due', { format: 'fill', next: 'ready', answer: 'pending', hints: HINTS }, { source: 'hint_followup', cognitive_level: 'synthesize' }),
    entry('107', 'MATH.SYN.P1.N7', 'due', { format: 'multi', correct: ['A', 'C'], next: 'ready', answer: 'not_due' }),
    entry('108', 'MATH.SYN.P1.N8', 'due', { format: 'single', correct: ['A'], next: 'ready', answer: 'grade', ttlMs: 10_000 }),
    entry('109', 'MATH.SYN.P1.N9', 'due', { next: 'error501' }),
    entry('10a', 'MATH.SYN.P1.NA', 'due', { next: 'unavailable', nextReason: 'all_excluded' }),
    entry('10b', 'MATH.SYN.P1.NB', 'due', { format: 'fill', correct: ['42'], next: 'ready', answer: 'flaky' }),
    entry('10c', 'MATH.SYN.P1.NC', 'due', { format: 'single', correct: ['B'], next: 'ready', answer: 'grade', hints: HINTS.slice(0, 1), chat: true, unlisted: true }),
    entry('10d', 'MATH.SYN.P1.ND', 'due', { format: 'single', correct: ['B'], next: 'ready', answer: 'grade', unlisted: true }),
  ],
  [P2]: [entry('201', 'MATH.SYN.P2.N1', 'due', { format: 'single', correct: ['B'], next: 'ready', answer: 'grade' })],
  [P3]: [entry('301', 'MATH.SYN.P3.N1', 'due', { format: 'single', correct: ['B'], next: 'ready', answer: 'grade' })],
};
/** 道法（zhixing）的再练条目：只有 P1 的两条简答（specs/zhixing-practice-subjective PR 3） */
const ZX_STATE: Record<string, Entry[]> = {
  [P1]: [
    entry('1d1', 'ZX.SYN.P1.N1', 'due', { format: 'text', next: 'ready', answer: 'review' }),
    entry('1d2', 'ZX.SYN.P1.N2', 'waiting', {}, { waiting_reason: 'pending_review' }),
  ],
};

interface Ticket { student: string; subject: string; entry: string; expiresAt: number; round: number }
const TICKETS = new Map<string, Ticket>();
interface Done { student: string; answer: string; status: number; body: unknown }
const KEYS = new Map<string, Done>();
const FLAKY = new Map<string, number>();
const FLAKY_ANSWER = new Map<string, string>();

const problem = (status: number, code: string, retryable = false) => ({ status, body: { type: `/problems/${code.toLowerCase()}`, title: code, status, code, retryable } });
const wire = (e: Entry) => ({
  entry_id: e.entry_id, node_id: e.node_id, cognitive_level: e.cognitive_level, source: e.source, status: e.status, round: e.round,
  max_rounds: e.max_rounds, source_item_ref: `aya:item-SYN-${e.entry_id.slice(-3)}-src`, next_round_at: e.next_round_at,
  retest_due: e.entry_id === id('101'), same_family_only: e.entry_id === id('106'), empty_reason: e.empty_reason,
  // 讲评课目录（specs/lesson-catalog PR D）：106 的原题有讲评课（判分待复核、条目仍 due，可以反复作答，e2e/lesson.spec.ts 用它看判分之后的入口）
  ...(e.entry_id === id('106') ? { lesson_ref: LESSON_E2E_REF } : {}),
  ...(e.waiting_reason ? { waiting_reason: e.waiting_reason } : {}),
});
const short = (e: Entry) => ({ entry_id: e.entry_id, status: e.status as Exclude<Status, 'unavailable'>, round: e.round, next_round_at: e.next_round_at,
                               ...(e.waiting_reason ? { waiting_reason: e.waiting_reason } : {}) });

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 65_536) return null;
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const exact = (b: Record<string, unknown>, keys: string[]) => keys.every((k) => k in b) && Object.keys(b).every((k) => keys.includes(k));

function subjectCheck(b: Record<string, unknown>): { status: number; body: unknown } | null {
  if (typeof b['student_ref'] !== 'string' || !UUID.test(b['student_ref'])) return problem(400, 'INVALID_REQUEST');
  if (b['subject'] === 'wenli') return problem(400, 'SUBJECT_NOT_SUPPORTED');
  if (b['subject'] !== 'aya' && b['subject'] !== 'zhixing') return problem(400, 'INVALID_REQUEST');
  return null;
}

const entriesOf = (b: Record<string, unknown>): Entry[] =>
  (b['subject'] === 'aya' ? STATE : b['subject'] === 'zhixing' ? ZX_STATE : {})[b['student_ref'] as string] ?? [];

function queue(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject'])) return problem(400, 'INVALID_REQUEST');
  return subjectCheck(b) ?? { status: 200, body: { subject: b['subject'], entries: entriesOf(b).filter((e) => !e.play.unlisted).map(wire) } };
}

function next(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'entry_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const e = entriesOf(b).find((x) => x.entry_id === b['entry_id']);
  if (!e) return problem(404, 'ENTRY_NOT_FOUND');
  if (e.status !== 'due') return problem(409, 'PRACTICE_NOT_DUE');
  if (e.play.next === 'error501') return problem(501, 'PRACTICE_UNAVAILABLE');
  if (e.play.next === 'unavailable') return { status: 200, body: { status: 'unavailable', empty_reason: e.play.nextReason ?? 'no_candidate' } };
  const ticket = `pt1.${randomBytes(24).toString('base64url')}.${randomBytes(16).toString('base64url')}`;
  const expiresAt = Date.now() + (e.play.ttlMs ?? 3_600_000);
  TICKETS.set(ticket, { student: b['student_ref'] as string, subject: b['subject'] as string, entry: e.entry_id, expiresAt, round: e.round });
  const format = e.play.format ?? 'single';
  return {
    status: 200,
    body: {
      status: 'ready', entry_id: e.entry_id, round: e.round, item_ref: `aya:item-SYN-${e.entry_id.slice(-3)}-var`,
      item: format === 'text' ? ZX_TEXT_ITEM(e.node_id)
        : { format, stem: `【合成题面】${e.node_id} 的一道同类占位题`, ...(format === 'fill' ? {} : { options: OPTIONS }) },
      ticket, expires_at: new Date(expiresAt).toISOString(), same_family_only: false, ...(e.play.hints ? { hints: true } : {}), ...(e.play.chat ? { chat: true } : {}),
    },
  };
}

/** 看到第几级（学生 + 条目）：真实服务按学生 × 题目落库；桩只核对页面一级一级地要，没有跳级 */
const HINTED = new Map<string, number>();
function hint(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'ticket', 'level', 'idempotency_key', 'usage_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const t = typeof b['ticket'] === 'string' ? TICKETS.get(b['ticket']) : undefined;
  if (!t || t.student !== b['student_ref'] || t.subject !== b['subject']) return problem(403, 'TICKET_INVALID');
  if (KEYS.has(String(b['idempotency_key']))) return problem(409, 'TICKET_USED');
  const hints = entriesOf(b).find((x) => x.entry_id === t.entry)?.play.hints;
  const level = b['level'] as number;
  if (!hints) return problem(501, 'HINT_UNAVAILABLE');
  const seen = `${t.student}:${t.entry}`;
  if (level > (HINTED.get(seen) ?? -1) + 1) return problem(409, 'HINT_SKIPPED');
  if (level + 1 >= hints.length) HINTS_DONE.add(seen);
  if (level >= hints.length) return { status: 200, body: { status: 'none', level, next_level: null } };
  HINTED.set(seen, Math.max(level, HINTED.get(seen) ?? -1));
  const text = hints[level]!;
  return { status: 200, body: { status: text === null ? 'withheld' : 'given', level, next_level: level < 3 ? level + 1 : null, ...(text === null ? {} : { text }) } };
}

/** 问到“没有更多提示”的票据：真实服务看库里的等级，桩按学生 × 条目记 */
const HINTS_DONE = new Set<string>();
const CHAT_FLAKY = new Map<string, number>();
/** 同 E11：BFF 自己先重试 3 次，再回 UPSTREAM_UNAVAILABLE */
const CHAT_DROPS = 4;
/**
 * 讲题对话的一轮。记号：SYN-BLOCK 回话没过检查；SYN-FEEL 转介；SYN-DROP 同一个键先 503，页面原样再发才回；其余回第几轮（按带来的历史数，
 * 端到端借此核对历史确实一轮一轮带了回来）
 */
function chat(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'ticket', 'answer_key', 'message', 'history', 'idempotency_key', 'usage_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const t = typeof b['ticket'] === 'string' ? TICKETS.get(b['ticket']) : undefined;
  if (!t || t.student !== b['student_ref'] || t.subject !== b['subject']) return problem(403, 'TICKET_INVALID');
  if (!entriesOf(b).find((x) => x.entry_id === t.entry)?.play.chat) return problem(501, 'CHAT_UNAVAILABLE');
  const done = KEYS.get(String(b['answer_key']));
  if (done) {
    if ((done.body as { verdict?: string }).verdict !== 'incorrect') return problem(409, 'CHAT_NOT_ALLOWED');
  } else if (!HINTS_DONE.has(`${t.student}:${t.entry}`)) {
    return problem(409, 'HINT_FIRST');
  }
  const said = String(b['message']);
  if (said.includes('SYN-DROP')) {
    const key = String(b['idempotency_key']);
    const n = (CHAT_FLAKY.get(key) ?? 0) + 1;
    CHAT_FLAKY.set(key, n);
    if (n <= CHAT_DROPS) return problem(503, 'UPSTREAM_UNAVAILABLE', true);
  }
  if (said.includes('SYN-BLOCK')) return { status: 200, body: { status: 'blocked', text: '【合成固定话】换个问法。' } };
  if (said.includes('SYN-FEEL')) return { status: 200, body: { status: 'referral', text: '【合成转介】去找你信任的大人。' } };
  const round = (b['history'] as unknown[]).length / 2 + 1;
  return { status: 200, body: { status: 'reply', text: `【合成回话】第 ${round} 轮，先看 $x^2$ 这一项。` } };
}

function answer(body: Record<string, unknown>) {
  // 自报的把握度可选（specs/practice-unsure）：同真实学习服务，猜的或没把握做对不闭环；幂等比较含它
  const { self_report: report, ...b } = body;
  if ('self_report' in body && !['confident', 'unsure', 'guessed'].includes(String(report))) return problem(400, 'INVALID_REQUEST');
  if (!exact(b, ['student_ref', 'subject', 'ticket', 'answer', 'idempotency_key', 'usage_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const key = b['idempotency_key'];
  if (typeof key !== 'string' || !UUID_V4.test(key) || typeof b['usage_id'] !== 'string' || !UUID.test(b['usage_id'])) return problem(400, 'INVALID_REQUEST');
  const student = b['student_ref'] as string;
  const answerJson = JSON.stringify([b['answer'], report ?? null]);
  const done = KEYS.get(key);
  if (done) {
    if (done.student !== student || done.answer !== answerJson) return problem(409, 'IDEMPOTENCY_CONFLICT');
    return { ...done, replayed: true };
  }
  const t = typeof b['ticket'] === 'string' ? TICKETS.get(b['ticket']) : undefined;
  if (!t || t.student !== student || t.subject !== b['subject']) return problem(403, 'TICKET_INVALID');
  if (Date.now() >= t.expiresAt) return problem(410, 'TICKET_EXPIRED');
  const e = entriesOf(b).find((x) => x.entry_id === t.entry);
  if (!e) return problem(403, 'TICKET_INVALID');
  if (e.status !== 'due' || e.round !== t.round) return problem(409, 'PRACTICE_NOT_DUE');
  if (e.play.answer === 'not_due') return problem(409, 'PRACTICE_NOT_DUE');
  if (e.play.answer === 'flaky') {
    // 同一个键第一次带来的作答记下来：之后（页面“再提交一次”）换了作答就按幂等冲突拒绝，端到端借此核对页面原样重发首次作答
    const first = FLAKY_ANSWER.get(key) ?? answerJson;
    FLAKY_ANSWER.set(key, first);
    if (first !== answerJson) return problem(409, 'IDEMPOTENCY_CONFLICT');
    const n = (FLAKY.get(key) ?? 0) + 1;
    FLAKY.set(key, n);
    if (n <= 4) return problem(503, 'UPSTREAM_UNAVAILABLE', true);
  }
  const a = b['answer'] as Record<string, unknown>;
  const given = Array.isArray(a?.['choice']) ? [...(a['choice'] as string[])].sort() : typeof a?.['text'] === 'string' ? [String(a['text']).trim()] : null;
  if (!given) return problem(422, 'INVALID_ANSWER');
  let out: Record<string, unknown>;
  if (e.play.answer === 'review') {
    // 道法简答：只收文本；判分待复核，条目进入 waiting / pending_review（复核结案前不出新题）
    if (typeof a?.['text'] !== 'string') return problem(422, 'INVALID_ANSWER');
    e.status = 'waiting';
    e.waiting_reason = 'pending_review';
    out = { verdict: 'needs_review', pending_review: true, entry: short(e) };
  } else if (e.play.answer === 'pending') {
    out = { verdict: 'correct', pending_review: true, entry: short(e) };
  } else {
    const correct = JSON.stringify(given) === JSON.stringify([...(e.play.correct ?? [])].sort());
    if (correct) {
      if (report !== 'unsure' && report !== 'guessed') e.status = 'closed';
    } else if (e.round >= e.max_rounds) {
      e.status = 'exhausted';
    } else {
      e.status = 'waiting';
      e.round += 1;
      e.next_round_at = new Date(Date.now() + 48 * 3_600_000).toISOString();
    }
    out = { verdict: correct ? 'correct' : 'incorrect', entry: short(e) };
  }
  const res = { status: 200, body: out };
  KEYS.set(key, { student, answer: answerJson, ...res });
  return res;
}

// ---------- 复测与验证题（specs/retest-delivery-kge05；e2e/retest.spec.ts）：retest 的三个内部接口（retest-internal.v0.yaml 的响应形状） ----------
// 剧本（学生 P1，数学 aya；道法空列表；语文 400）：
//   R1 复测 due 单选：作答（对错都一样）→ done（KGE-04 关闭复测轮）    R2 验证 due 填空：判分待复核，条目仍 due
//   R3 验证 unavailable（no_new_family）    R4 复测 due：取题 200 unavailable（no_source_item）
// 响应故意带上任务原因（reason）、作答用途（purpose）、题目引用与空原因编码：端到端断言它们不出现在页面上。
interface RetestEntry { entry_id: string; node_id: string; kind: 'retest' | 'verify'; status: 'due' | 'waiting' | 'unavailable'; reason: string;
                        empty_reason: string | null; waiting_reason?: 'pending_review';
                        play: { format?: Format; next?: 'ready' | 'unavailable'; answer?: 'done' | 'pending' | 'review' } }
const RETEST: Record<string, RetestEntry[]> = {
  [P1]: [
    { entry_id: id('401'), node_id: 'MATH.SYN.P1.R1', kind: 'retest', status: 'due', reason: 'scheduled', empty_reason: null,
      play: { format: 'single', next: 'ready', answer: 'done' } },
    { entry_id: id('402'), node_id: 'MATH.SYN.P1.R2', kind: 'verify', status: 'due', reason: 'verify_self_report', empty_reason: null,
      play: { format: 'fill', next: 'ready', answer: 'pending' } },
    { entry_id: id('403'), node_id: 'MATH.SYN.P1.R3', kind: 'verify', status: 'unavailable', reason: 'verify_in_platform', empty_reason: 'no_new_family', play: {} },
    { entry_id: id('404'), node_id: 'MATH.SV1A.T1.N004', kind: 'retest', status: 'due', reason: 'decay', empty_reason: null, play: { next: 'unavailable' } },
  ],
};
const RETEST_TICKETS = new Map<string, { student: string; subject: string; entry: string; expiresAt: number }>();
/** 道法（zhixing）的复测条目：只有 P1 的一条简答（specs/zhixing-practice-subjective PR 3；任务原因 decay，衰减复测） */
const RETEST_ZX: Record<string, RetestEntry[]> = {
  [P1]: [{ entry_id: id('4d1'), node_id: 'ZX.SYN.P1.R1', kind: 'retest', status: 'due', reason: 'decay', empty_reason: null,
           play: { format: 'text', next: 'ready', answer: 'review' } }],
};
const retestOf = (b: Record<string, unknown>): RetestEntry[] =>
  (b['subject'] === 'aya' ? RETEST : b['subject'] === 'zhixing' ? RETEST_ZX : {})[b['student_ref'] as string] ?? [];
const DONE_RETEST = new Set<string>();

function rqueue(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject'])) return problem(400, 'INVALID_REQUEST');
  return subjectCheck(b) ?? { status: 200, body: { subject: b['subject'], entries: retestOf(b).filter((e) => !DONE_RETEST.has(e.entry_id)).map((e) => ({
    entry_id: e.entry_id, node_id: e.node_id, cognitive_level: 'apply', kind: e.kind, status: e.status, empty_reason: e.empty_reason, reason: e.reason,
    ...(e.waiting_reason ? { waiting_reason: e.waiting_reason } : {}),
    ...(e.entry_id === id('402') ? { lesson_ref: LESSON_E2E_REF } : {}) })) } };  // 402（待复核、仍 due）的原题有讲评课
}

function rnext(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'entry_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const e = retestOf(b).find((x) => x.entry_id === b['entry_id']);
  if (!e) return problem(404, 'ENTRY_NOT_FOUND');
  if (DONE_RETEST.has(e.entry_id)) return problem(409, 'RETEST_NOT_DUE');
  if (e.status !== 'due' || e.play.next === 'unavailable') return { status: 200, body: { status: 'unavailable', empty_reason: e.empty_reason ?? 'no_source_item' } };
  const ticket = `rt1.${randomBytes(24).toString('base64url')}.${randomBytes(16).toString('base64url')}`;
  const expiresAt = Date.now() + 3_600_000;
  RETEST_TICKETS.set(ticket, { student: b['student_ref'] as string, subject: b['subject'] as string, entry: e.entry_id, expiresAt });
  const format = e.play.format ?? 'single';
  return { status: 200, body: {
    status: 'ready', entry_id: e.entry_id, kind: e.kind, reason: e.reason, item_ref: `aya:item-SYN-${e.entry_id.slice(-3)}-rt`,
    item: format === 'text' ? ZX_TEXT_ITEM(e.node_id)
      : { format, stem: `【合成题面】${e.node_id} 的一道复测占位题`, ...(format === 'fill' ? {} : { options: OPTIONS }) },
    ticket, expires_at: new Date(expiresAt).toISOString() } };
}

function ranswer(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'ticket', 'answer', 'idempotency_key', 'usage_id'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const key = b['idempotency_key'];
  if (typeof key !== 'string' || !UUID_V4.test(key) || typeof b['usage_id'] !== 'string' || !UUID.test(b['usage_id'])) return problem(400, 'INVALID_REQUEST');
  const student = b['student_ref'] as string;
  const answerJson = JSON.stringify(b['answer']);
  const done = KEYS.get(key);
  if (done) {
    if (done.student !== student || done.answer !== answerJson) return problem(409, 'IDEMPOTENCY_CONFLICT');
    return { ...done, replayed: true };
  }
  const t = typeof b['ticket'] === 'string' ? RETEST_TICKETS.get(b['ticket']) : undefined;
  if (!t || t.student !== student || t.subject !== b['subject']) return problem(403, 'TICKET_INVALID');
  if (Date.now() >= t.expiresAt) return problem(410, 'TICKET_EXPIRED');
  const e = retestOf(b).find((x) => x.entry_id === t.entry);
  if (!e || DONE_RETEST.has(e.entry_id)) return problem(409, 'RETEST_NOT_DUE');
  const a = b['answer'] as Record<string, unknown>;
  const given = Array.isArray(a?.['choice']) ? [...(a['choice'] as string[])].sort() : typeof a?.['text'] === 'string' ? [String(a['text']).trim()] : null;
  if (!given) return problem(422, 'INVALID_ANSWER');
  let out: Record<string, unknown>;
  if (e.play.answer === 'review') {
    if (typeof a?.['text'] !== 'string') return problem(422, 'INVALID_ANSWER');
    e.status = 'waiting';
    e.waiting_reason = 'pending_review';
    out = { verdict: 'needs_review', pending_review: true, entry: { entry_id: e.entry_id, status: 'waiting', waiting_reason: 'pending_review' },
            purpose: 'retest' };
  } else if (e.play.answer === 'pending') {
    out = { verdict: 'correct', pending_review: true, entry: { entry_id: e.entry_id, status: 'due' }, purpose: 'transfer_check' };
  } else {
    DONE_RETEST.add(e.entry_id);
    out = { verdict: JSON.stringify(given) === '["B"]' ? 'correct' : 'incorrect', entry: { entry_id: e.entry_id, status: 'done' }, purpose: 'retest' };
  }
  const res = { status: 200, body: out };
  KEYS.set(key, { student, answer: answerJson, ...res });
  return res;
}

/** 计次前的只读预检：票据是这个学生这一科的、没过期、条目还没做完 */
function rcheck(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'ticket'])) return problem(400, 'INVALID_REQUEST');
  const bad = subjectCheck(b);
  if (bad) return bad;
  const t = typeof b['ticket'] === 'string' ? RETEST_TICKETS.get(b['ticket']) : undefined;
  if (!t || t.student !== b['student_ref'] || t.subject !== b['subject']) return problem(403, 'TICKET_INVALID');
  if (Date.now() >= t.expiresAt) return problem(410, 'TICKET_EXPIRED');
  if (DONE_RETEST.has(t.entry)) return problem(409, 'RETEST_NOT_DUE');
  return { status: 200, body: { status: 'ok' } };
}

/** 宵禁时只找回原结果：这个键已有结果就原样回，否则 404（不执行） */
function rreplay(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'ticket', 'idempotency_key', 'usage_id'])) return problem(400, 'INVALID_REQUEST');
  const done = typeof b['idempotency_key'] === 'string' ? KEYS.get(b['idempotency_key']) : undefined;
  if (!done || done.student !== b['student_ref']) return problem(404, 'REPLAY_NOT_FOUND');
  return { ...done, replayed: true };
}

// ---------- 今日计划跨科编排（PLT-11；e2e/today-orch.spec.ts）：POST /internal/v1/today（today-internal.v0.yaml 的响应形状） ----------
// 剧本（学生 P1；其余学生空列表）：R2 验证 due（复测页）、E6 再练 due（再练页）、一条没有节点的计划任务（科目页）；截掉 2 条；
// 有一个来源不可用（partial）。条目引用对得上上面两份剧本里仍可作答的条目（R2、E6 作答后仍是 due）。
// 响应故意带上内部字段（优先级、单元层次、掌握、置信度、证据 ID、任务原因、预算与来源状态编码）：端到端断言它们不出现在页面上。
function today(b: Record<string, unknown>) {
  const keys = Object.keys(b).sort().join(',');
  if (keys !== 'request_id,student_ref,subjects' || typeof b['student_ref'] !== 'string' || !UUID.test(b['student_ref'])
      || !Array.isArray(b['subjects'])) return problem(400, 'INVALID_REQUEST');
  const internal = { priority: 0.9, cognitive_level: 'apply', p_mastery: 0.42, confidence: 0.77, evidence_ids: [id('9e1')], reason: 'verify_self_report' };
  // 今日计划快照（PLT-15 PR2，e2e/today-orch.spec.ts）：P1 当天快照已冻结，每条带任务 ID（7a1–7a3；端到端在库里以超级用户写同 ID 的快照行，
  // 写入方本是学习服务）；P3 有一条计划任务但没冻结（not_frozen，不带任务 ID，页面不显示“完成”“先跳过”）；P2 没有条目、没冻结
  const items = b['student_ref'] === P1 ? [
    { subject: 'aya', kind: 'verify', node_id: 'MATH.SYN.P1.R2', estimated_minutes: 5, source: 'retest', entry_id: id('402'), rationale_code: null, task_id: id('7a1'), ...internal },
    { subject: 'aya', kind: 'practice', node_id: 'MATH.SYN.P1.N6', estimated_minutes: 8, source: 'practice', entry_id: id('106'), rationale_code: null, task_id: id('7a2'), ...internal },
    { subject: 'aya', kind: 'lesson', node_id: null, estimated_minutes: 5, source: 'plan', entry_id: null, rationale_code: 'high_exam_weight', task_id: id('7a3'), ...internal },
  ] : b['student_ref'] === P3 ? [
    { subject: 'aya', kind: 'lesson', node_id: null, estimated_minutes: 5, source: 'plan', entry_id: null, rationale_code: 'high_exam_weight', ...internal },
  ] : [];
  const snapshot = b['student_ref'] === P1 ? 'frozen' : 'not_frozen';
  // 各科计划（与 /internal/v1/plan 同形状）：P1 的数学有一条没有节点的微课任务（BFF 用它排按科 sections，跨科列表里那条沿用它的理由）
  const plan = b['student_ref'] !== P1 ? null : { subjects: [{ subject: 'aya', status: 'ok', tasks: [
    { kind: 'lesson', target_node_ids: [], priority: 0.3, estimated_minutes: 5, rationale_code: 'high_exam_weight' }] }] };
  // P1：有一个启用了但失败的来源（partial）；其余学生只有未启用的来源（source_disabled，不算 partial）
  const sources = b['student_ref'] === P1
    ? [{ source: 'retest', subject: 'aya', status: 'ok' }, { source: 'plan', subject: 'aya', status: 'source_unavailable' }]
    : [{ source: 'retest', subject: 'aya', status: 'source_disabled' }, { source: 'plan', subject: 'aya', status: 'ok' }];
  return { status: 200, body: { snapshot, items, truncated_count: b['student_ref'] === P1 ? 2 : 0, budget_minutes: 30, sources, plan } };
}

// ---------- 讲评课会话（specs/stage-lesson-session ③b-5；e2e/lesson.spec.ts）：POST /internal/v1/lesson/open、/ask（lesson-internal.v0.yaml 的响应形状） ----------
// 剧本：讲评课 syn.lesson.e2e 下发一份合成讲解（三步，两句字幕台词，不带预制答疑）；syn.lesson.broken 422 LESSON_NOT_AVAILABLE（BFF 释放预留）。
// 每节最多 3 问：why_step、where_from 回一句合成答疑，what_is 回“不答”（not_available）；同一个提问键是重放（不加次数）；第 4 问起 limit。
// 票据是桩自己的不透明串（lt1. 开头），只认签发给的学生；会话状态只在进程内存里。
const LESSON_DSL = {
  dsl_version: '0.3.0', title: '（合成）讲评课', canvas: { width: 960, height: 440 }, roles: ['teacher', 'buddy'], narrated: true,
  steps: [
    { id: 's1', say: 'l1', actions: [{ type: 'speaker', role: 'teacher' }, { type: 'write_text', id: 't1', x: 40, y: 64, text: '（合成）第一行' }] },
    { id: 's2', say: 'l2', actions: [{ type: 'write_text', id: 't2', x: 40, y: 140, text: '（合成）第二行' }] },
    { id: 's3', actions: [{ type: 'speaker', role: 'none' }] },
  ],
};
const LESSON_SCRIPT = { dsl_version: '0.3.0', lines: [{ id: 'l1', role: 'teacher', text: '（合成台词）先看第一行。' },
                                                      { id: 'l2', role: 'teacher', text: '（合成台词）再看第二行。' }] };
const LESSON_ANSWER = '（合成答疑）因为这样写能看清楚每一步。';
const LESSON_LIMIT = 3;
interface LessonSession { student: string; count: number; lastKey: string | null; usage: string; expiresAt: string }
const LESSONS = new Map<string, LessonSession>();   // 票据 → 会话
const LESSON_BY_KEY = new Map<string, string>();     // 预留键 → 票据（同一个键重放同一个会话）

// 讲评课目录（specs/lesson-catalog PR D）：POST /internal/v1/lesson/catalog（lesson-internal.v0.yaml 的 LessonCatalog 形状：只有编号、版本、标题与步数）
const LESSON_CATALOG = [
  { lesson_ref: LESSON_E2E_REF, title: '（合成）配方法讲评课', step_count: 3 },
  { lesson_ref: { lesson_id: 'syn.lesson.broken', lesson_version: '0.1.0' }, title: '（合成）暂时打不开的讲评课', step_count: 2 },
];
function lessonCatalog(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject']) || typeof b['student_ref'] !== 'string' || !UUID.test(b['student_ref'])) return problem(400, 'INVALID_REQUEST');
  return b['subject'] === 'aya' ? { status: 200, body: { subject: 'aya', lessons: LESSON_CATALOG } } : problem(422, 'SUBJECT_NOT_SUPPORTED');
}

function lessonOpen(b: Record<string, unknown>) {
  const ref = b['lesson_ref'] as Record<string, unknown> | undefined;
  // BFF 只带讲评课引用（specs/lesson-catalog PR C）：节点与题由学习服务按目录补全，带来了就是 BFF 的请求不合格
  if (!exact(b, ['student_ref', 'subject', 'lesson_ref', 'usage_id', 'idempotency_key'])
      || b['subject'] !== 'aya' || !ref || typeof ref['lesson_id'] !== 'string' || typeof b['idempotency_key'] !== 'string'
      || typeof b['student_ref'] !== 'string' || typeof b['usage_id'] !== 'string') return problem(400, 'INVALID_REQUEST');
  if (ref['lesson_id'] === 'syn.lesson.broken') return problem(422, 'LESSON_NOT_AVAILABLE');
  if (ref['lesson_id'] !== 'syn.lesson.e2e') return problem(404, 'SESSION_NOT_FOUND');
  let ticket = LESSON_BY_KEY.get(b['idempotency_key']);
  const replayed = ticket !== undefined;
  if (!ticket) {
    ticket = `lt1.${randomBytes(24).toString('base64url')}.${randomBytes(16).toString('base64url')}`;
    LESSON_BY_KEY.set(b['idempotency_key'], ticket);
    LESSONS.set(ticket, { student: b['student_ref'], count: 0, lastKey: null, usage: b['usage_id'],
                          expiresAt: new Date(Date.now() + 80 * 60_000).toISOString() });
  }
  const s = LESSONS.get(ticket)!;
  return { status: replayed ? 200 : 201, replayed, body: {
    session_id: id('a01'), usage_id: s.usage, dsl_version: '0.3.0', dsl: LESSON_DSL, script: LESSON_SCRIPT, ticket, expires_at: s.expiresAt,
    question_limit: LESSON_LIMIT, question_count: s.count } };
}

function lessonAsk(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'ticket', 'question', 'idempotency_key']) || typeof b['idempotency_key'] !== 'string') return problem(400, 'INVALID_REQUEST');
  const s = typeof b['ticket'] === 'string' ? LESSONS.get(b['ticket']) : undefined;
  if (!s || s.student !== b['student_ref']) return problem(422, 'TICKET_INVALID');
  const q = b['question'] as Record<string, unknown>;
  let replayed = false;
  if (s.lastKey === b['idempotency_key']) replayed = true;
  else if (s.count >= LESSON_LIMIT) return { status: 200, body: { outcome: 'no_answer', reason: 'limit', question_seq: null, questions_left: 0 } };
  else { s.count += 1; s.lastKey = b['idempotency_key']; }
  const left = LESSON_LIMIT - s.count;
  const body = q['intent'] === 'what_is' ? { outcome: 'no_answer', reason: 'not_available', question_seq: s.count, questions_left: left }
    : { outcome: 'answered', text: LESSON_ANSWER, question_seq: s.count, questions_left: left };
  return { status: 200, replayed, body };
}

// ---------- 道法诊断会话（diagnosis-internal.v0.yaml，specs/zhixing-diagnosis-session PR 3；e2e/diagnosis-entry.spec.ts） ----------
// 剧本：只认学生 P1、学科 zhixing（其余学生与学科照旧 501）。开始 → 建一个会话（第 1 步是一道合成简答：材料、设问两段，字数上限 4000）→
// 作答一道（只收非空、不超过 4000 字的文本）→ 会话结束（一道即止；真实的题数、用时上限与覆盖式选题在 services/learning 的测试里）。
// BFF 核对会话归属读的是 platform.diagnosis_session（只由学习服务写），所以桩开始时像学习服务一样用 psql 写这一行、结束时改成 finished
// （一次性测试库，连接参数来自 scripts/e2e.sh 导出的 PG* 环境变量）。会话状态另存在进程内存里，同一个幂等键重放回同一个会话。
// 探针（BFF 先写 insight 再转来）回 ok；暂停、放弃只回状态。
const ZX_ITEM = { format: 'text', stem: '【合成材料】某合成社区开展志愿服务活动。\n【合成设问】结合材料，说说参与这类活动的意义。', max_length: 4000 };
interface ZxSession { id: string; student: string; usage: string; key: string; answered: boolean; probe: boolean }
const ZX: Map<string, ZxSession> = new Map();
const zxOpen = (student: string) => [...ZX.values()].find((z) => z.student === student && !z.answered);
const sqlq = (q: string, ...args: string[]) => {
  // 只拼经过 UUID 校验的值（psql -v 变量 + :'name' 引用，不手拼字符串）
  const vars = args.flatMap((v, i) => ['-v', `a${i}=${v}`]);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...vars], { input: q, encoding: 'utf8' });
};

function zxView(z: ZxSession) {
  return { session_id: z.id, status: z.answered ? 'finished' : 'active', state: z.answered ? 'finished' : 'awaiting_answer', usage_id: z.usage,
           elapsed_sec: 0, time_budget_sec: 2100, item_count: z.answered ? 1 : 0, item_limit: 8, process_tasks: false, abandon_reason: null,
           step: z.answered ? null : { seq: 1, kind: 'adaptive', subject: 'zhixing', item_id: 'zx-syn-e2e-1', item: ZX_ITEM, probe_recorded: z.probe,
                                       step_elapsed_sec: 0 } };
}

function zxStart(b: Record<string, unknown>) {
  if (!exact(b, ['student_ref', 'subject', 'usage_id', 'idempotency_key'])) return problem(400, 'INVALID_REQUEST');
  const student = b['student_ref'], usage = b['usage_id'], key = b['idempotency_key'];
  if (b['subject'] !== 'zhixing' || student !== P1 || typeof usage !== 'string' || !UUID.test(usage) || typeof key !== 'string' || !UUID.test(key)) {
    return problem(501, 'NOT_IMPLEMENTED');
  }
  const open = zxOpen(student);
  if (open) return { status: 200, replayed: open.key === key, body: { session_id: open.id, usage_id: open.usage, status: 'active', created: false } };
  const z: ZxSession = { id: randomUUID(), student, usage, key, answered: false, probe: false };
  sqlq(`INSERT INTO platform.diagnosis_session (id, student_id, subject, algorithm_version, map_version, usage_id, idempotency_key, time_budget_sec, item_limit)
        VALUES (:'a0'::uuid, :'a1'::uuid, 'zhixing', 'zhixing-diag-cover@0.1.0', '0.1.0', :'a2'::uuid, :'a3'::uuid, 2100, 8);`, z.id, student, usage, key);
  ZX.set(z.id, z);
  return { status: 201, replayed: false, body: { session_id: z.id, usage_id: z.usage, status: 'active', created: true } };
}

function zxStep(z: ZxSession, op: string, b: Record<string, unknown>) {
  if (b['student_ref'] !== z.student) return problem(404, 'NOT_FOUND');
  if (op === 'probe') {
    if (z.answered || b['seq'] !== 1) return problem(409, 'STEP_NOT_CURRENT');
    z.probe = true;
    return { status: 200, body: { status: 'ok' } };
  }
  if (op === 'pause') return { status: 200, body: { status: z.answered ? 'finished' : 'paused' } };
  if (op === 'abandon') return problem(501, 'NOT_IMPLEMENTED');
  // 作答：只收非空、不超过 4000 字的文本
  const a = b['answer'] as Record<string, unknown> | undefined;
  const text = a && typeof a === 'object' && Object.keys(a).length === 1 ? a['text'] : undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > 4000 || typeof b['idempotency_key'] !== 'string') return problem(400, 'INVALID_REQUEST');
  if (z.answered) return { status: 200, replayed: true, body: { attempt_id: id('9a1'), probe_id: null, status: 'finished', usage_id: z.usage } };
  if (b['seq'] !== 1) return problem(409, 'STEP_NOT_CURRENT');
  z.answered = true;
  sqlq(`UPDATE platform.diagnosis_session SET status = 'finished', finished_at = now(), item_count = 1 WHERE id = :'a0'::uuid;`, z.id);
  return { status: 200, replayed: false, body: { attempt_id: id('9a1'), probe_id: null, status: 'finished', usage_id: z.usage } };
}

// 点点课堂外入口（specs/diandian-entry-intent PR 4；e2e/entry.spec.ts）：按原文里的合成标记回固定的结构化决定，不调任何模型。
// 科目只从 BFF 给的开通科目里挑（P1 只开数学，即 aya）；知识点是合成编码（前端不用）。
//   E2E-HINT → 直接路由“要提示”；E2E-LEARN → 直接路由“好好学”；E2E-CHOOSE → 带科目的选择卡；E2E-OTHER → 引回学习；
//   E2E-FEEL → 转介；E2E-DOWN → 503（BFF 回 503，前端出不带科目的选择卡）；
//   E2E-LEAK → 多带一个答案字段（BFF 白名单不认、回 503，答案到不了浏览器）；其余 → 不带科目的选择卡。
const LEAKED_ANSWER = '合成答案 4217';
function entryIntent(b: Record<string, unknown>): { status: number; body: unknown } {
  const subjects = Array.isArray(b['subjects']) ? b['subjects'].filter((x): x is string => typeof x === 'string') : [];
  const text = b['text'];
  if (typeof b['student_ref'] !== 'string' || typeof text !== 'string' || subjects.length === 0) return problem(400, 'INVALID_REQUEST');
  const subject = subjects.includes('aya') ? 'aya' : subjects[0]!;
  const d = (decision: string, intent: string | null = null, subj: string | null = null, node: string | null = null) =>
    ({ status: 200, body: { decision, intent, subject: subj, node_id: node } });
  if (text.includes('E2E-HINT')) return d('route', 'hint', subject, 'syn.entry.node');
  if (text.includes('E2E-LEARN')) return d('route', 'learn', subject, 'syn.entry.node');
  if (text.includes('E2E-CHOOSE')) return d('choose', null, subject);
  if (text.includes('E2E-OTHER')) return d('back_to_study');
  if (text.includes('E2E-FEEL')) return d('referral');
  if (text.includes('E2E-DOWN')) return problem(503, 'MODEL_UNAVAILABLE', true);
  if (text.includes('E2E-LEAK')) return { status: 200, body: { decision: 'route', intent: 'hint', subject, node_id: null, answer: LEAKED_ANSWER } };
  return d('choose');
}

const SLOW_ANSWER = 'SLOW-SYN';
const SLOW_MS = 5_000;  // 比过程状态显示秒数的 3 秒阈值长（specs/process-status），也够第二页在占位期间被拒
const DIAG_BASE = '/internal/v1/diagnosis/sessions';
const PRACTICE_PATHS = ['/internal/v1/practice/queue', '/internal/v1/practice/next', '/internal/v1/practice/answer', '/internal/v1/practice/hint',
                        '/internal/v1/practice/chat'];
const RETEST_PATHS = ['/internal/v1/retest/queue', '/internal/v1/retest/next', '/internal/v1/retest/answer', '/internal/v1/retest/check',
                      '/internal/v1/retest/replay'];

createServer((req, res) => {
  void (async () => {
    let out: { status: number; body: unknown; replayed?: boolean };
    const path = req.url ?? '';
    if (REQUEST_LOG) appendFileSync(REQUEST_LOG, `${JSON.stringify({ method: req.method ?? '', path: path.slice(0, 200) })}\n`);
    const sessionPath = /^\/internal\/v1\/(diagnosis|practice|retest|today|lesson|entry)(\/|\?|$)/.test(path);  // 与学习服务的会话接口一致（③b-4 起含讲评课，点点入口同用会话令牌）
    const auth = req.headers['authorization'];
    if (auth !== `Bearer ${sessionPath ? TOKEN : WRITE_TOKEN}`) out = problem(401, 'UNAUTHENTICATED');
    else if (req.method === 'POST' && path === '/internal/v1/entry/intent') {
      const b = await readBody(req);
      out = b ? entryIntent(b) : problem(400, 'INVALID_REQUEST');
    } else if (req.method === 'POST' && path === '/internal/v1/entry/referral') {
      const b = await readBody(req);
      out = b && exact(b, ['student_ref']) ? { status: 200, body: { decision: 'referral', intent: null, subject: null, node_id: null } } : problem(400, 'INVALID_REQUEST');
    } else if (req.method === 'POST' && path === '/internal/v1/today') {
      const b = await readBody(req);
      out = b ? today(b) : problem(400, 'INVALID_REQUEST');
    } else if (req.method === 'POST' && (path === '/internal/v1/lesson/open' || path === '/internal/v1/lesson/ask' || path === '/internal/v1/lesson/catalog')) {
      const b = await readBody(req);
      out = !b ? problem(400, 'INVALID_REQUEST') : path.endsWith('/open') ? lessonOpen(b) : path.endsWith('/ask') ? lessonAsk(b) : lessonCatalog(b);
    } else if (path === DIAG_BASE || path.startsWith(`${DIAG_BASE}/`)) {
      // 道法诊断会话（剧本见上）
      const m = /^\/internal\/v1\/diagnosis\/sessions\/([0-9a-f-]{36})(?:\/(probe|answer|pause|abandon))?$/.exec(path);
      const z = m ? ZX.get(m[1]!) : undefined;
      if (req.method === 'POST' && path === DIAG_BASE) {
        const b = await readBody(req);
        out = b ? zxStart(b) : problem(400, 'INVALID_REQUEST');
      } else if (!m || !z) {
        out = problem(m ? 404 : 501, m ? 'NOT_FOUND' : 'NOT_IMPLEMENTED');
      } else if (req.method === 'GET' && !m[2]) {
        out = req.headers['x-student-ref'] === z.student ? { status: 200, body: zxView(z) } : problem(404, 'NOT_FOUND');
      } else if (req.method === 'POST' && m[2]) {
        const b = await readBody(req);
        out = b ? zxStep(z, m[2], b) : problem(400, 'INVALID_REQUEST');
      } else {
        out = problem(405, 'METHOD_NOT_ALLOWED');
      }
    } else if (req.method !== 'POST' || ![...PRACTICE_PATHS, ...RETEST_PATHS].includes(path)) {
      out = problem(501, 'NOT_IMPLEMENTED');
    } else {
      const b = await readBody(req);
      const retest = RETEST_PATHS.includes(path);
      // 作答被拒后的冷却（specs/retry-after-cooldown）：填空作答 SLOW-SYN 让桩晚 5 秒才答（specs/process-status 起由 3 秒改为 5 秒），第一页占着闸门名额时第二页的作答被 BFF 拒
      const given = b && typeof b['answer'] === 'object' && b['answer'] !== null ? (b['answer'] as Record<string, unknown>)['text'] : undefined;
      if (path === '/internal/v1/practice/answer' && given === SLOW_ANSWER) await new Promise((r) => setTimeout(r, SLOW_MS));
      out = !b ? problem(400, 'INVALID_REQUEST')
        : path.endsWith('/hint') ? hint(b) : path.endsWith('/chat') ? chat(b) : path.endsWith('/check') ? rcheck(b) : path.endsWith('/replay') ? rreplay(b)
        : path.endsWith('/queue') ? (retest ? rqueue(b) : queue(b)) : path.endsWith('/next') ? (retest ? rnext(b) : next(b)) : (retest ? ranswer(b) : answer(b));
    }
    const headers: Record<string, string> = { 'content-type': out.status === 200 ? 'application/json' : 'application/problem+json' };
    if ((path.endsWith('/answer') || path.endsWith('/replay') || path.endsWith('/probe') || path.endsWith('/pause') || path === DIAG_BASE
         || path === '/internal/v1/lesson/open' || path === '/internal/v1/lesson/ask') && out.status < 300) {
      headers['idempotent-replayed'] = out.replayed ? 'true' : 'false';
    }
    res.writeHead(out.status, headers);
    res.end(JSON.stringify(out.body));
  })();
}).listen(PORT, '127.0.0.1');
