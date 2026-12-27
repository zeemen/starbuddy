// BFF → 学习服务的点点课堂外入口意图判断内部接口（services/learning/openapi/entry-internal.v0.yaml）。
// 鉴权与响应归类照讲评课客户端：Bearer 会话令牌（LEARNING_SESSION_TOKEN）、不跟随重定向、带超时；
// ok（2xx）、failure（确定没有执行：4xx 且 retryable 不为真）、unknown（5xx、超时、断连、retryable）。
// 学生 ID 与学生原文只进请求体，不进 URL。
import { classify, type DiagOutcome } from '../diagnosis/learning-client.ts';

export type EntryOutcome<T> = DiagOutcome<T>;

export interface IntentRequest { student_ref: string; subjects: string[]; text: string }
export interface IntentBody { decision: unknown; intent: unknown; subject: unknown; node_id: unknown }

export interface EntryLearning {
  intent(body: IntentRequest, timeoutMs?: number): Promise<EntryOutcome<IntentBody>>;
  /** 学生点了“不是题目，想找人说说”：留一条转介记录，不调模型 */
  referral(body: { student_ref: string }): Promise<EntryOutcome<IntentBody>>;
}

export interface HttpEntryOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** 学习服务等模型最多 10 秒（之后按选择卡回）：这里多留余量 */
  timeoutMs?: number;
}

export function httpEntryLearning(opts: HttpEntryOptions): EntryLearning {
  const doFetch = opts.fetchImpl ?? fetch;
  const base = opts.baseUrl.replace(/\/$/, '');
  const post = async (url: string, body: unknown, cap?: number): Promise<EntryOutcome<IntentBody>> => {
    const timeout = Math.max(1, Math.floor(Math.min(opts.timeoutMs ?? 15_000, cap ?? Infinity)));
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
    } catch (err) {
      return { kind: 'unknown', reason: err instanceof Error ? err.name : 'fetch failed' };
    }
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      if (res.ok) return { kind: 'unknown', reason: 'unreadable success body' };
    }
    return classify<IntentBody>(res.status, parsed, false);
  };
  return {
    intent: (body, cap) => post(`${base}/internal/v1/entry/intent`, body, cap),
    referral: (body) => post(`${base}/internal/v1/entry/referral`, body),
  };
}
