// 启动入口：node src/main.ts
//   AYA_ADAPTER_SERVICE_TOKEN  平台到适配器的服务间令牌（必填，≥ 32 字符；由部署环境注入，不写进仓库）
//   PORT                       监听端口（默认 8787）。只监听 127.0.0.1，由平台侧网关转发
//   AYA_CONTRACT_VERSION       能力声明报的默认契约版本（缺省 1.0.0，v1.0 已签字；0.9.0 迁移期仍可显式指定）。请求一律按各自的
//                              context.contract_version 应答（0.9.0 / 1.0.0），与此无关。
//                              也可设 1.1.0（2026-11-29 签字，不需候选版开关）；设为候选版（目前没有）还需 STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1
//   AYA_CONTENT_PACK           换一份内容包（文件路径；只给测试与演练：带合成题面的内容包，PLT-12）。不设用 content/pack.json
//   AYA_STEM_OVERLAY           题面叠加文件（文件路径；只给测试与演练：给真实内容包里的几道题加合成题面）
//                              这两项只在候选版开关打开时才读；开关没开却设了，拒绝启动（审查阻断 3）。
//                              用了它们时，内容版本号接上文件 sha256 前 8 位（items 段与题面 item_version）
//   AYA_LESSON_PACK            讲评课内容包（文件路径；只给测试与演练：合成讲评课，specs/stage-point-to-ask-answer PR ③a）。
//                              同样只在候选版开关打开时才读；不设时没有讲评课（带 question 的 teach 请求一律 404）
//   AYA_ROUTE_URL              学习服务内部模型路由接口的地址（https，或本机回环的 http）；只给讲题对话用（specs/t5-tutoring 第三节）
//   AYA_ROUTE_TOKEN            调用该接口的服务间令牌（≥ 32 字符；与学习服务的 LEARNING_ROUTE_CLIENT_AYA_TOKEN 同值）。与
//                              AYA_ADAPTER_SERVICE_TOKEN 相同则拒绝启动（src/startup.ts）
//                              两者都不设：没有讲题对话，其余照旧。只设一个或不合格：照常启动、记一行原因，同样没有对话
//                              适配器不读取、也不需要任何模型供应商的地址或 Key（ADR 04 第 1 条）
// 命令行参数（优先于环境变量；一致性测试的 cli.py 不向适配器进程透传环境变量，用参数选版本）：
//   --contract-version <v>        同 AYA_CONTRACT_VERSION
//   --allow-candidate-contract    同 STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1
//   --content-pack <path>         同 AYA_CONTENT_PACK
//   --stem-overlay <path>         同 AYA_STEM_OVERLAY
//   --lesson-pack <path>          同 AYA_LESSON_PACK
import { parseArgs } from "node:util";
import { createAdapter } from "./adapter.ts";
import { loadPackFrom, PACK_PATH_ENV, STEM_OVERLAY_ENV, type LoadedPack } from "./content.ts";
import { LESSON_PACK_ENV, loadLessonsFrom, type LoadedLessons } from "./lessons.ts";
import { CANDIDATE_CONTRACT_VERSIONS, DEFAULT_CONTRACT_VERSION, isSupportedVersion, loadContract } from "./contract.ts";
import { parseRouteConfig } from "./route-client.ts";
import { createAdapterServer } from "./server.ts";
import { startupRefusal } from "./startup.ts";
import { loadTaxonomy } from "./taxonomy.ts";

const refusal = startupRefusal(process.env, process.execArgv);
if (refusal) {
  // 只写原因，不写地址、令牌与代理配置
  console.error(`aya-adapter: ${refusal}，拒绝启动`);
  process.exit(1);
}
const credential = process.env.AYA_ADAPTER_SERVICE_TOKEN!;
const { values: args } = parseArgs({
  options: {
    "contract-version": { type: "string" },
    "allow-candidate-contract": { type: "boolean", default: false },
    "content-pack": { type: "string" },
    "stem-overlay": { type: "string" },
    "lesson-pack": { type: "string" },
  },
});
const defaultVersion = args["contract-version"] || process.env.AYA_CONTRACT_VERSION || DEFAULT_CONTRACT_VERSION;
if (!isSupportedVersion(defaultVersion)) {
  console.error(`aya-adapter: 不支持的契约版本 ${defaultVersion.slice(0, 16)}，拒绝启动`);
  process.exit(1);
}
const candidateAllowed = args["allow-candidate-contract"] || process.env.STARBUDDY_ALLOW_CANDIDATE_CONTRACT === "1";
if (CANDIDATE_CONTRACT_VERSIONS.includes(defaultVersion) && !candidateAllowed) {
  console.error(`aya-adapter: ${defaultVersion} 是候选版，作默认版本需 STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1，拒绝启动`);
  process.exit(1);
}
let content: LoadedPack;
try {
  content = loadPackFrom({
    packPath: args["content-pack"] || process.env[PACK_PATH_ENV] || undefined,
    overlayPath: args["stem-overlay"] || process.env[STEM_OVERLAY_ENV] || undefined,
    candidateAllowed,
  });
} catch (e) {
  console.error(`aya-adapter: ${(e as Error).message.split("\n")[0]!.slice(0, 300)}，拒绝启动`);
  process.exit(1);
}
let lessons: LoadedLessons;
try {
  lessons = loadLessonsFrom(args["lesson-pack"] || process.env[LESSON_PACK_ENV] || undefined, content, candidateAllowed);
} catch (e) {
  console.error(`aya-adapter: ${(e as Error).message.split("\n")[0]!.slice(0, 300)}，拒绝启动`);
  process.exit(1);
}
const route = parseRouteConfig({ url: process.env.AYA_ROUTE_URL, token: process.env.AYA_ROUTE_TOKEN });
if (!route.ok && (process.env.AYA_ROUTE_URL || process.env.AYA_ROUTE_TOKEN)) {
  // 只记原因编码，不记地址与令牌
  console.log(JSON.stringify({ event: "model_route_unavailable", reason: route.reason }));
}
const adapter = createAdapter({
  content,
  lessons,
  taxonomy: loadTaxonomy(),
  contract: loadContract({ defaultVersion }),
  allowCandidate: candidateAllowed,
  route: route.ok ? route.config : null,
  // 日志只含方法、状态码、错误码、request_id、耗时、讲题对话的结果类别（adapter.ts LogRecord）
  log: (r) => console.log(JSON.stringify(r)),
});
const port = Number(process.env.PORT ?? 8787);
createAdapterServer(adapter, credential).listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
