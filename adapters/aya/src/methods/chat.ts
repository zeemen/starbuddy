// 讲题对话（specs/t5-tutoring 第三节，[NEEDS-HUMAN]）：teach(mode: hint) 带了 conversation、且配了模型路由时走这里；没配路由照旧只给提示。
// - conversation 从旧到新，学生与老师交替，最后一条是学生这一句；由平台从加密的历史里取出，适配器不存；
// - 学生的话先查情绪信号：命中就不调模型，说登记的转介话术；
// - 模型输出一律过 core/chat-check.ts：不过就换成固定的话。响应里只有给学生看的那一句，模型原文不进日志、不进响应；
// - 路由失败不报错，同样换成固定的话：对话接不上时学生还有提示可看。
// 平台靠 model_version 分清“模型的回答”（model:…，扣次）与固定的话（下面三个 algo:…，不扣次）。
import type { LoadedPack, PackItem } from "../content.ts";
import { checkChatOutput, CHAT_LINES, emotionSignal, REFERRAL_LINE, type BlockReason } from "../core/chat-check.ts";
import {
  buildChatMessages, chatInputProblem, PROMPT_SOURCE_VERSION, PROMPT_TEMPLATE, PROMPT_VERSION, type ChatInput, type ChatTurn,
} from "../core/chat-prompt.ts";
import { ProblemError } from "../problem.ts";
import { callRoute, RouteError, type FetchLike, type RouteConfig, type RouteFailure } from "../route-client.ts";
import { localId } from "./shared.ts";
import { DEFAULT_MAX_HINT_LEVEL_BEFORE_SUBMIT, hintLevelFor } from "./teach.ts";

/** 固定的话各自的“版本”：不是模型的回答 */
export const CHAT_FIXED = {
  blocked: "aya-chat-blocked@0.1.0",
  unavailable: "aya-chat-unavailable@0.1.0",
  referral: "aya-chat-referral@0.1.0",
} as const;

export interface ChatRequest {
  skill_node: string;
  item_ref?: string;
  allowed_hint_level: number;
  answer_submitted?: boolean;
  conversation: { role: "student" | "tutor"; content: string }[];
}
export interface ChatReply {
  text: string;
  item: PackItem;
  modelVersion: string;
  sourceVersion: string[];
  referral: boolean;
  /** 只进日志：编码，不含任何原文 */
  outcome: "reply" | "referral" | `blocked:${BlockReason}` | `unavailable:${RouteFailure}`;
}

/** 请求 → 对话输入；不合格就拒收（422），不调模型 */
export function chatInput(content: LoadedPack, req: ChatRequest): ChatInput {
  if (req.item_ref === undefined) throw new ProblemError(422, "INVALID_REQUEST", "hint mode needs item_ref");
  const item = content.itemById.get(localId(req.item_ref));
  if (!item) throw new ProblemError(404, "ITEM_NOT_FOUND", "item_ref is not in the content pack");
  if (!item.mainNodes.includes(localId(req.skill_node))) {
    throw new ProblemError(422, "INVALID_REQUEST", "skill_node is not a main node of item_ref");
  }
  const last = req.conversation.at(-1);
  if (!last || last.role !== "student") throw new ProblemError(422, "INVALID_REQUEST", "conversation must end with the student's message");
  const top = Math.min(req.allowed_hint_level, DEFAULT_MAX_HINT_LEVEL_BEFORE_SUBMIT, item.hintPath.length - 1);
  const input: ChatInput = {
    item,
    // 含答案原文的那一级当时没有给学生看，这里也不带（hintLevelFor 返回 -1）
    hints: item.hintPath.slice(0, top + 1).filter((_, level) => hintLevelFor(item, level) === level),
    history: req.conversation.slice(0, -1).map((t): ChatTurn => ({ role: t.role, text: t.content })),
    message: last.content,
    submitted: req.answer_submitted === true,
  };
  const problem = chatInputProblem(input);
  if (problem === "no_stem") throw new ProblemError(422, "MODE_NOT_SUPPORTED", "this item has no stem, so it cannot be discussed");
  if (problem) throw new ProblemError(422, "INVALID_REQUEST", `conversation is not acceptable: ${problem}`);
  return input;
}

export async function teachChat(input: ChatInput, meter: { usageId: string; key: string }, route: RouteConfig, fetchImpl?: FetchLike): Promise<ChatReply> {
  const fixed = (kind: keyof typeof CHAT_FIXED, text: string, outcome: ChatReply["outcome"], prompted: boolean): ChatReply => ({
    text, item: input.item, modelVersion: `algo:${CHAT_FIXED[kind]}`, referral: kind === "referral", outcome,
    sourceVersion: prompted ? [`algo:${CHAT_FIXED[kind]}`, PROMPT_SOURCE_VERSION] : [`algo:${CHAT_FIXED[kind]}`],
  });
  if (emotionSignal(input.message)) return fixed("referral", REFERRAL_LINE, "referral", false);
  let reply;
  try {
    reply = await callRoute(route, {
      task: "T1", data_class: "L2", subject: "aya", prompt_template: PROMPT_TEMPLATE, prompt_version: PROMPT_VERSION,
      messages: buildChatMessages(input), usage_id: meter.usageId, idempotency_key: meter.key, deadline_ms: route.deadlineMs,
    }, fetchImpl);
  } catch (e) {
    if (e instanceof RouteError) return fixed("unavailable", CHAT_LINES.unavailable, `unavailable:${e.failure}`, true);
    throw e;
  }
  const verdict = checkChatOutput(reply.output, input);
  if (verdict.kind === "referral") return fixed("referral", REFERRAL_LINE, "referral", true);
  if (verdict.kind === "blocked") return fixed("blocked", CHAT_LINES.blocked, `blocked:${verdict.reason}`, true);
  return { text: verdict.text, item: input.item, modelVersion: reply.model_version, sourceVersion: [PROMPT_SOURCE_VERSION], referral: false, outcome: "reply" };
}
