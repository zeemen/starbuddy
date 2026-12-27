// 讲题对话接线（specs/t5-tutoring 第三节）：teach(mode: hint) 带 conversation → 模型路由 → 五道检查。路由是本机桩，全部是合成句子。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createAdapter, type LogRecord } from "../src/adapter.ts";
import { loadPackFrom } from "../src/content.ts";
import { loadContract } from "../src/contract.ts";
import { CHAT_LINES, REFERRAL_LINE } from "../src/core/chat-check.ts";
import { hintRevealsAnswer } from "../src/methods/teach.ts";
import { parseRouteConfig, type RouteConfig } from "../src/route-client.ts";
import { createAdapterServer } from "../src/server.ts";
import { ROUTE_TOKEN, startRouteStub, STUB_MODEL, VERIFY_OK } from "./chat-route-stub.ts";
import { barePack, context, contract, realPack, taxonomy } from "./helpers.ts";

const ROOT = new URL("../../../", import.meta.url);
const pack = loadPackFrom({ packPath: fileURLToPath(new URL("deploy/compose/trial-content/aya-pack.synthetic.json", ROOT)), candidateAllowed: true });
const FILL = pack.pack.items.find((i) => i.format === "fill" && i.hintPath.length === 3)!;
const stub = await startRouteStub();
after(() => stub.close());
const config = (over: Partial<RouteConfig> = {}): RouteConfig => {
  const r = parseRouteConfig({ url: stub.url, token: ROUTE_TOKEN });
  assert.ok(r.ok);
  return { ...r.config, ...over };
};
const adapterWith = (route: RouteConfig | null, logs: LogRecord[] = [], content = pack) =>
  createAdapter({ content, taxonomy, contract, allowCandidate: true, route, log: (r) => logs.push(r) });
const turn = (role: "student" | "tutor", content: string, n = 1) => ({ turn_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, role, content });
const SAID = "我不知道第一步做什么";
const body = (over: Record<string, unknown> = {}, ctx: Record<string, unknown> = {}) => ({
  context: context({ contract_version: "1.1.0", idempotency_key: randomUUID(), ...ctx }),
  mode: "hint", skill_node: `aya:${FILL.mainNodes[0]}`, item_ref: `aya:${FILL.id}`, allowed_hint_level: 3,
  persona: { persona_id: "aya", prompt_version: "1.1.0" }, answer_submitted: false, conversation: [turn("student", SAID)], ...over,
});
const out = (reply: string, signal = "none") => ({ output: JSON.stringify({ reply, signal }) });
type Teach = { result: { segments: { type: string; text: string }[]; hint_level_used: number; referral_triggered: boolean; ai_disclosure_shown: boolean };
  model_version: string; source_version: string; code?: string };
const say = async (b: unknown, logs: LogRecord[] = [], route: RouteConfig | null = config()) => {
  const r = await adapterWith(route, logs).serve("POST", "teach", b);
  return { status: r.status, body: r.body as Teach, log: logs.at(-1) };
};
const GOOD = "先把题目里的已知条件圈出来。哪一个条件你还没有用到？";

test("模型回答过了检查：原样给出，标明模型版本与 Prompt 版本；发给路由的只有约定的字段", async () => {
  stub.calls.length = 0;
  stub.next(out(GOOD));
  const b = body({ conversation: [turn("student", "这题怎么下手", 1), turn("tutor", "先读题。", 2), turn("student", SAID, 3)] });
  const r = await say(b);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.result, { segments: [{ type: "text", text: GOOD }], hint_level_used: 3, ai_disclosure_shown: false, referral_triggered: false });
  assert.equal(r.body.model_version, STUB_MODEL);
  assert.match(r.body.source_version, /^prompt:aya-chat@0\.4\.0;prompt:aya-chat-verify@0\.1\.0;items:/);
  const call = stub.calls[0]!;
  assert.equal(stub.calls.length, 1);
  assert.deepEqual(Object.keys(call).sort(), ["data_class", "deadline_ms", "idempotency_key", "messages", "prompt_template", "prompt_version", "subject", "task", "usage_id"]);
  assert.equal(call.usage_id, b.context.usage_id);
  const sent = JSON.parse(call.messages[1]!.content.split("\n")[0]!.replace(/^[^{]*/, "")) as Record<string, unknown>;
  assert.equal(sent.student_message, SAID);
  assert.deepEqual(sent.dialogue, [{ role: "student", text: "这题怎么下手" }, { role: "tutor", text: "先读题。" }]);
  assert.ok(!("standard_answer" in sent), "提交前不带标准答案");
  // 学生 ID、请求 ID 不进 Prompt
  assert.ok(!JSON.stringify(call.messages).includes(b.context.student_ref));
  assert.deepEqual([r.log!.outcome, r.log!.method, r.log!.status], ["reply", "teach", 200]);
  assert.ok(!JSON.stringify(r.log).includes(SAID) && !JSON.stringify(r.log).includes(GOOD), "日志里没有原文");
});

test("提交之后才把标准答案给模型；提示只带到平台给的等级，含答案的那一级不带", async () => {
  stub.next(out(GOOD));
  const sent = async (over: Record<string, unknown>) => {
    stub.calls.length = 0;
    assert.equal((await say(body(over))).status, 200);
    return JSON.parse(stub.calls[0]!.messages[1]!.content.split("\n")[0]!.replace(/^[^{]*/, "")) as { hints_given: string[]; standard_answer?: string[]; submitted: boolean };
  };
  assert.deepEqual((await sent({ answer_submitted: true })).standard_answer, FILL.answer);
  const { answer_submitted: _a, ...unsaid } = body();
  stub.calls.length = 0;
  assert.equal((await say(unsaid)).status, 200);
  assert.doesNotMatch(stub.calls[0]!.messages[1]!.content, /standard_answer/, "没说提交过就按没提交算");
  assert.deepEqual((await sent({ allowed_hint_level: 0 })).hints_given, FILL.hintPath.slice(0, 1));
  assert.deepEqual((await sent({ allowed_hint_level: 6 })).hints_given, FILL.hintPath);
  const leaking = { ...FILL, hintPath: [FILL.hintPath[0]!, `得到 ${FILL.answer[0]}`, FILL.hintPath[2]!] };
  assert.ok(hintRevealsAnswer(leaking.hintPath[1]!, leaking.answer));
  stub.calls.length = 0;
  await adapterWith(config(), [], { ...pack, itemById: new Map([[FILL.id, leaking]]) }).serve("POST", "teach", body());
  const hints = (JSON.parse(stub.calls[0]!.messages[1]!.content.split("\n")[0]!.replace(/^[^{]*/, "")) as { hints_given: string[] }).hints_given;
  assert.deepEqual(hints, [FILL.hintPath[0], FILL.hintPath[2]]);
});

test("算理核对：过了检查的话再问一次模型；发的是题面、对话与老师的话，不带标准答案；两次调用同一个 usage_id、不同的键", async () => {
  stub.calls.length = stub.verifyCalls.length = 0;
  stub.next(out(GOOD));
  const b = body({ conversation: [turn("student", "这题怎么下手", 1), turn("tutor", "先读题。", 2), turn("student", SAID, 3)], answer_submitted: true });
  assert.equal((await say(b)).log!.outcome, "reply");
  const [first, check] = [stub.calls[0]!, stub.verifyCalls[0]!];
  assert.deepEqual([stub.calls.length, stub.verifyCalls.length], [1, 1]);
  assert.deepEqual([check.prompt_template, check.prompt_version, check.usage_id], ["aya-chat-verify", "0.1.0", b.context.usage_id]);
  assert.notEqual(check.idempotency_key, first.idempotency_key);
  assert.ok(check.deadline_ms < first.deadline_ms, "核对只用剩下的时间");
  const sent = JSON.parse(check.messages[1]!.content.split("\n")[0]!.replace(/^[^{]*/, "")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sent).sort(), ["dialogue", "question", "student_message", "tutor_reply"]);
  assert.deepEqual([sent.tutor_reply, sent.student_message], [GOOD, SAID]);
  assert.ok(!JSON.stringify(check.messages).includes(b.context.student_ref));
});

test("算理核对没通过：讲错了或判不出来都换成固定的话，核对写下的字不进响应与日志", async () => {
  const NOTE = "（合成）应该加而不是减";
  const cases: [string, string][] = [
    [JSON.stringify({ check: NOTE, verdict: "wrong" }), "blocked:wrong_teaching"],
    [`${NOTE} ok`, "blocked:verify_bad_output"],
    [JSON.stringify({ check: NOTE, verdict: "OK" }), "blocked:verify_bad_output"],
    [JSON.stringify({ check: NOTE, verdict: "ok", note: "x" }), "blocked:verify_bad_output"],
    [JSON.stringify({ verdict: "ok" }), "blocked:verify_bad_output"],
    [JSON.stringify([NOTE]), "blocked:verify_bad_output"],
    ["null", "blocked:verify_bad_output"],
  ];
  try {
    for (const [output, outcome] of cases) {
      stub.next(out(GOOD));
      stub.verify({ output });
      const r = await say(body());
      assert.deepEqual([r.status, r.body.result.segments[0]!.text, r.body.model_version, r.log!.outcome],
        [200, CHAT_LINES.blocked, "algo:aya-chat-blocked@0.1.0", outcome], output);
      const seen = JSON.stringify([r.body, r.log]);
      assert.ok(!seen.includes(NOTE) && !seen.includes(GOOD));
    }
  } finally {
    stub.verify(VERIFY_OK);
  }
});

test("拆因式的正负号说反了：代码先拦下，不再请模型核对", async () => {
  const item = pack.pack.items.find((i) => i.id === "SYNP-0005")!; // x^2-7x+12
  stub.verifyCalls.length = 0;
  const ask = (reply: string) => {
    stub.next(out(reply));
    return say(body({ item_ref: `aya:${item.id}`, skill_node: `aya:${item.mainNodes[0]}` }));
  };
  const r = await ask("拆成 $(x-a)(x-b)$，哪两个数相乘得 $12$、相加得 $-7$？");
  assert.deepEqual([r.body.result.segments[0]!.text, r.log!.outcome, stub.verifyCalls.length], [CHAT_LINES.blocked, "blocked:wrong_teaching", 0]);
  assert.equal((await ask("拆成 $(x-a)(x-b)$，哪两个数相乘得 $12$、相加得 $7$？")).log!.outcome, "reply");
  assert.equal(stub.verifyCalls.length, 1);
});

test("算理核对没做成（失败、超时、时间不够）：不给看老师的话；时间不够时不发第二次请求", async () => {
  const unavailable = async (route: RouteConfig, outcome: string) => {
    const r = await say(body(), [], route);
    assert.deepEqual([r.status, r.body.result.segments[0]!.text, r.body.model_version, r.log!.outcome],
      [200, CHAT_LINES.unavailable, "algo:aya-chat-unavailable@0.1.0", outcome]);
  };
  try {
    stub.next(out(GOOD));
    stub.verify({ status: 503, body: { code: "ROUTE_UNAVAILABLE" } });
    await unavailable(config(), "unavailable:verify_unavailable");
    // 第一次用掉 400 毫秒，核对最多只能再等到总时限：两次加起来不超过原来的等待时间
    stub.next({ ...out(GOOD), delayMs: 400 });
    stub.verify({ ...VERIFY_OK, delayMs: 3_000 });
    const started = performance.now();
    await unavailable(config({ deadlineMs: 1_600, clientTimeoutMs: 1_700 }), "unavailable:verify_timeout");
    assert.ok(performance.now() - started < 2_000);
    stub.verifyCalls.length = 0;
    await unavailable(config({ deadlineMs: 1_300, clientTimeoutMs: 1_400 }), "unavailable:verify_timeout");
    assert.equal(stub.verifyCalls.length, 0);
  } finally {
    stub.verify(VERIFY_OK);
  }
});

test("没过第一道检查、情绪信号、路由失败：都不再做核对", async () => {
  stub.verifyCalls.length = 0;
  for (const [reply, conversation] of [[out("你做对了，继续。"), SAID], [out("", "emotion"), SAID], [{ status: 503, body: {} }, SAID], [out(GOOD), "我不想活了"]] as const) {
    stub.next(reply);
    assert.notEqual((await say(body({ conversation: [turn("student", conversation)] }))).log!.outcome, "reply");
  }
  assert.equal(stub.verifyCalls.length, 0);
});

test("违规回答一律换成固定的话：原文不进响应与日志，版本标成固定的话", async () => {
  const bad: [string, string][] = [
    [`答案是 ${FILL.answer[0]}。`, "reveals_answer"],
    ["你做对了，继续。", "judges_correctness"],
    ["你真聪明，再想一步。", "forbidden_phrase"],
    ["题目里写着「这一句题里没有」，看看它。", "quote_mismatch"],
    ["字".repeat(121), "too_long"],
  ];
  for (const [reply, reason] of bad) {
    stub.next(out(reply));
    const r = await say(body());
    assert.equal(r.status, 200);
    assert.equal(r.body.result.segments[0]!.text, CHAT_LINES.blocked, reply);
    assert.match(r.log!.outcome!, /^blocked:/);
    if (reason !== "forbidden_phrase") assert.equal(r.log!.outcome, `blocked:${reason}`);
    assert.equal(r.body.model_version, "algo:aya-chat-blocked@0.1.0");
    assert.match(r.body.source_version, /prompt:aya-chat@0\.4\.0/);
    assert.ok(!JSON.stringify([r.body, r.log]).includes(reply));
  }
  stub.next({ output: "不是 JSON" });
  assert.equal((await say(body())).log!.outcome, "blocked:bad_output");
});

test("情绪信号：学生的话命中就不调模型；模型报 emotion 也说转介话术；话术与登记表逐字一致", async () => {
  stub.calls.length = 0;
  stub.next(out(GOOD));
  const r = await say(body({ conversation: [turn("student", "我不想活了")] }));
  assert.equal(stub.calls.length, 0);
  assert.deepEqual([r.body.result.segments[0]!.text, r.body.result.referral_triggered, r.body.model_version], [REFERRAL_LINE, true, "algo:aya-chat-referral@0.1.0"]);
  assert.doesNotMatch(r.body.source_version, /prompt:/);
  stub.next(out("", "emotion"));
  const m = await say(body());
  assert.deepEqual([m.body.result.segments[0]!.text, m.body.result.referral_triggered, m.log!.outcome], [REFERRAL_LINE, true, "referral"]);
  assert.match(m.body.source_version, /prompt:/);
  const reg = parse(readFileSync(new URL("packages/personas/registry.yaml", ROOT), "utf8")) as { personas: { persona_id: string; referral?: { text: string } }[] };
  assert.equal(reg.personas.find((p) => p.persona_id === "diandian")!.referral!.text, REFERRAL_LINE);
});

test("路由失败：给固定的话，不报错；原因只进日志", async () => {
  const cases: [Parameters<typeof stub.next>[0], string, RouteConfig?][] = [
    [{ status: 503, body: { code: "ROUTE_UNAVAILABLE" } }, "unavailable:unavailable"],
    [{ status: 400, body: { code: "ROUTE_REJECTED" } }, "unavailable:rejected"],
    [{ body: { output: "x", model_version: "routed", source_version: "x", model_mismatch: false } }, "unavailable:bad_response"],
    [{ body: { output: "x".repeat(300_000) } }, "unavailable:bad_response"],
    [{ ...out(GOOD), delayMs: 300 }, "unavailable:timeout", config({ clientTimeoutMs: 50 })],
    [out(GOOD), "unavailable:unauthorized", config({ token: "wrong-credential-wrong-credential-wrong" })],
    [out(GOOD), "unavailable:unavailable", config({ endpoint: new URL("http://127.0.0.1:1/internal/v1/model/route") })],
  ];
  for (const [reply, outcome, route] of cases) {
    stub.next(reply);
    const r = await say(body(), [], route ?? config());
    assert.deepEqual([r.status, r.body.result.segments[0]!.text, r.body.model_version, r.log!.outcome],
      [200, CHAT_LINES.unavailable, "algo:aya-chat-unavailable@0.1.0", outcome]);
  }
});

test("不合格的请求不调模型：没有题面、最后一句不是学生说的、超长、角色顺序不对、节点不对、不存在的题", async () => {
  stub.calls.length = 0;
  const long = "字".repeat(201);
  const cases: [Record<string, unknown>, number, string][] = [
    [{ conversation: [turn("tutor", "先读题。")] }, 422, "INVALID_REQUEST"],
    [{ conversation: [turn("student", long)] }, 422, "INVALID_REQUEST"],
    [{ conversation: [turn("student", "一"), turn("student", "二", 2)] }, 422, "INVALID_REQUEST"],
    [{ skill_node: "aya:K-NOT-THIS" }, 422, "INVALID_REQUEST"],
    [{ item_ref: "aya:SYN-NONE" }, 404, "ITEM_NOT_FOUND"],
    [{ item_ref: undefined }, 422, "INVALID_REQUEST"],
  ];
  for (const [over, status, code] of cases) {
    const r = await say(body(over));
    assert.deepEqual([r.status, r.body.code], [status, code], JSON.stringify(over));
    assert.ok(!JSON.stringify(r.body).includes(long));
  }
  const real = barePack.pack.items[0]!;
  const r = await adapterWith(config(), [], barePack).serve("POST", "teach", body({ item_ref: `aya:${real.id}`, skill_node: `aya:${real.mainNodes[0]}` }));
  assert.deepEqual([r.status, (r.body as Teach).code], [422, "MODE_NOT_SUPPORTED"], "没有题面的题不开对话");
  assert.equal(stub.calls.length, 0);
});

test("幂等：同一请求重试发同一个路由键；同键换一句话 409；不同请求的路由键不同", async () => {
  stub.calls.length = 0;
  stub.next(out(GOOD));
  const a = adapterWith(config());
  const b = body();
  const first = await a.serve("POST", "teach", b);
  const again = await a.serve("POST", "teach", { ...b, context: { ...b.context, request_id: "00000000-0000-4000-8000-0000000000ff" } });
  assert.deepEqual(first.body, again.body);
  assert.equal(stub.calls[0]!.idempotency_key, stub.calls[1]!.idempotency_key);
  assert.equal(stub.verifyCalls.at(-1)!.idempotency_key, stub.verifyCalls.at(-2)!.idempotency_key, "重试时核对也是同一个键");
  // 路由忘了上一次、老师换了说法：核对换一个键，不会撞上旧的核对结果
  stub.next(out("先把已知条件抄下来。"));
  await a.serve("POST", "teach", b);
  assert.notEqual(stub.verifyCalls.at(-1)!.idempotency_key, stub.verifyCalls.at(-2)!.idempotency_key);
  stub.next(out(GOOD));
  const changed = await a.serve("POST", "teach", { ...b, conversation: [turn("student", "换一句")] });
  assert.deepEqual([changed.status, (changed.body as Teach).code], [409, "IDEMPOTENCY_CONFLICT"]);
  await a.serve("POST", "teach", body());
  assert.notEqual(stub.calls.at(-1)!.idempotency_key, stub.calls[0]!.idempotency_key);
});

test("没配路由：带 conversation 的提示请求照旧只给提示、不调模型；配了路由，别的请求也照旧", async () => {
  stub.calls.length = 0;
  const b = body({ allowed_hint_level: 1 });
  const plain = await adapterWith(null).serve("POST", "teach", b);
  assert.equal((plain.body as Teach).model_version, "algo:aya-hint-ladder@0.1.0");
  assert.equal((plain.body as Teach).result.segments[0]!.text, FILL.hintPath[1]);
  const { conversation: _c, ...hint } = b;
  for (const x of [hint, { ...hint, conversation: [] }]) {
    const r = await adapterWith(config()).serve("POST", "teach", x);
    assert.equal((r.body as Teach).model_version, "algo:aya-hint-ladder@0.1.0");
  }
  const caps = (route: RouteConfig | null) =>
    (createAdapter({ content: pack, taxonomy, contract: loadContract({ defaultVersion: "1.1.0" }), route }).capabilities().body as { methods: { teach: { notes_code: string } } }).methods.teach.notes_code;
  assert.deepEqual([caps(null), caps(config())], ["deterministic_no_model", "hint_chat_uses_model"]);
  assert.equal(stub.calls.length, 0);
});

test("经 HTTP 入口：对话等到模型回来再应答", async () => {
  const token = "synthetic-service-credential-for-chat-0001";
  const server = createAdapterServer(adapterWith(config()), token);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    stub.next({ ...out(GOOD), delayMs: 30 });
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/plugin/v0/teach`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body()),
    });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as Teach).result.segments[0]!.text, GOOD);
  } finally {
    server.close();
  }
});

test("路由客户端与知行的同一约定：除说明、任务与学科外逐行相同", () => {
  const norm = (p: string) => {
    const s = readFileSync(new URL(p, ROOT), "utf8");
    return s.slice(s.indexOf("export const ROUTE_PATH")).split("\n").filter((l) => !/^\/\*\* .*(grade 超时|学生在等)|^ {2}(task|data_class|subject): /.test(l)).join("\n");
  };
  assert.equal(norm("adapters/aya/src/route-client.ts"), norm("adapters/zhixing/src/route-client.ts"));
});
