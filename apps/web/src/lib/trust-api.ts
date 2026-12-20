// 信任界面（冲刺 5-H）的 BFF 客户端（接口 services/bff/openapi/trust.v0.yaml，SIE-03 PR③）：只在服务端调用
// （服务端组件、server action、路由处理器），浏览器不直连 BFF。
// 每个调用先过前端开关（src/shell/features.ts）：开关关时不发任何请求，直接按 404 返回（4-H“信任界面预留”验收）。
// 前端不判断授权、不生成关于学生的文字：BFF 与数据库判断；这里只转交，返回值再由 src/trust/view.ts 挑字段、再断言。
import { trustEnabled, type TrustFeature } from '../shell/features.ts';
import { bffBaseUrl, bffFetch, bffHeaders, type BffSession } from './bff.ts';
import type { Api } from './shell-api.ts';

const OFF = { ok: false, status: 404, code: 'NOT_FOUND' } as const;

async function call<T>(feature: TrustFeature, s: BffSession, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Api<T>> {
  if (!trustEnabled(feature)) return OFF;
  const write = method !== 'GET';
  const headers: Record<string, string> = await bffHeaders(s, write);
  if (body !== undefined) headers['content-type'] = 'application/json';
  // 断连、超时（原来没有明确超时，内测前整改 P2）：503 UNAVAILABLE，页面显示“暂时无法获取”
  const r = await bffFetch(`${bffBaseUrl()}/bff/v0${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', redirect: 'error',
  });
  if (r === null) return { ok: false, status: 503, code: 'UNAVAILABLE' };
  let json: unknown = null;
  try { json = JSON.parse(r.text); } catch { /* 非 JSON：按错误处理 */ }
  if (r.ok) return { ok: true, value: json as T };
  const code = json && typeof json === 'object' && typeof (json as { code?: unknown }).code === 'string' ? (json as { code: string }).code : 'INTERNAL';
  return { ok: false, status: r.status, code };
}

const S = (student: string) => `/students/${student}`;

// ---------------------------------------------------------------- “为什么”（开关 why）

/**
 * 判断的“为什么”：陈述 + 证据链（不含逐句对话）。SIE-02b 第二步 PR 2 起 BFF 有这条读取路由（挂在 BFF 的 why 开关上，经
 * insight.explain，只转发 result 的子集：证据链没有证据 ID，也没有依据版本——信封外层不给前端，页面的“依据版本”一栏因此不显示）；
 * BFF 开关关或没配洞察服务时 404 / 503，页面显示“暂时无法获取”（不可见与不存在同一个结果，不暴露判断是否存在）。
 */
export const fetchWhy = (s: BffSession, student: string, claim: string) => call<unknown>('why', s, 'GET', `${S(student)}/claims/${claim}/explain`);

// ---------------------------------------------------------------- 异议（开关 dispute）

export const raiseDispute = (s: BffSession, student: string, claim: string, kind: string, idempotencyKey: string) =>
  call<{ dispute_id: string; kind: string; next_step: string; verify_by: string | null }>(
    'dispute', s, 'POST', `${S(student)}/claims/${claim}/disputes`, { kind, idempotency_key: idempotencyKey });
export const fetchDisputes = (s: BffSession, student: string) => call<unknown>('dispute', s, 'GET', `${S(student)}/disputes`);
/** 撤回自己提出、还没有结束的异议（sie-deletion-generation 3c） */
export const withdrawDispute = (s: BffSession, student: string, dispute: string, idempotencyKey: string) =>
  call<{ dispute_id: string; status: string; withdrawn_at: string }>(
    'dispute', s, 'POST', `${S(student)}/disputes/${dispute}/withdraw`, { idempotency_key: idempotencyKey });

// ---------------------------------------------------------------- 考试（开关 reconcile）

export const submitExamPlan = (s: BffSession, student: string, body: Record<string, unknown>) =>
  call<{ exam_id: string }>('reconcile', s, 'POST', `${S(student)}/exams`, body);
export const submitExamScore = (s: BffSession, student: string, exam: string, rawScore: number) =>
  call<{ score_id: string }>('reconcile', s, 'POST', `${S(student)}/exams/${exam}/score`, { raw_score: rawScore });
/** 删除一条考试安排或成绩（迁移 0072；走建档的删除路由，BFF 不挂信任开关，这里仍先过 reconcile 开关）：只能删本人录的，否则 404 */
export const deleteExamRecord = (s: BffSession, student: string, exam: string) =>
  call<unknown>('reconcile', s, 'POST', `${S(student)}/onboarding/exams/delete`, { exam_id: exam });
/** 考试范围的可选项：该学科已发布地图的 领域 → 主题 → 知识点（只有 ID 与名称）；学科是产品命名空间（aya / wenli / zhixing） */
export const fetchExamScopeOptions = (s: BffSession, student: string, subject: string) =>
  call<unknown>('reconcile', s, 'GET', `${S(student)}/exams/scope-options/${subject}`);
/** 一场考试安排的范围（BFF 按受众裁剪，看不到时 scope 为 null；名称取当前已发布地图，已调整的节点 name 为 null） */
export const fetchExamScope = (s: BffSession, student: string, exam: string) => call<unknown>('reconcile', s, 'GET', `${S(student)}/exams/${exam}/scope`);
export const fetchPrediction = (s: BffSession, student: string, exam: string) => call<unknown>('reconcile', s, 'GET', `${S(student)}/exams/${exam}/prediction`);
export const fetchReconciliation = (s: BffSession, student: string, exam: string) =>
  call<unknown>('reconcile', s, 'GET', `${S(student)}/exams/${exam}/reconciliation`);

// ---------------------------------------------------------------- 周报（开关 weekly）

/** 最近一周已生成的周报：学生会话得学生版“成长手记”，家长会话得家长版（BFF 按受众只读、每句在库里再核判断） */
export const fetchWeekly = (s: BffSession, student: string) => call<unknown>('weekly', s, 'GET', `${S(student)}/weekly-report`);

// ---------------------------------------------------------------- 首份报告开发演示页（开关 report，SIE-02b 第二步 PR 2）

/** 首份报告：学生会话得学生版、家长会话得家长版；BFF 只转发洞察服务 insight.report 的 result（或 null） */
export const fetchFirstReport = (s: BffSession, student: string) => call<unknown>('report', s, 'GET', `${S(student)}/first-report`);
/** 演示页的待验证虚线：同一条单条解释读取（BFF 开关 why），前端按演示页的开关 report 放行 */
export const fetchReportExplain = (s: BffSession, student: string, claim: string) =>
  call<unknown>('report', s, 'GET', `${S(student)}/claims/${claim}/explain`);

// ---------------------------------------------------------------- 家长数据权利（开关 data_rights，只给家长）

export const createExport = (s: BffSession, student: string) =>
  call<{ export_job_id: string; status: string; expires_at: string; download_ref: string }>('data_rights', s, 'POST', `${S(student)}/exports`);
export const fetchErasures = (s: BffSession, student: string) => call<unknown>('data_rights', s, 'GET', `${S(student)}/erasure`);
export const requestErasure = (s: BffSession, student: string) =>
  call<{ request_id: string; confirm_token: string }>('data_rights', s, 'POST', `${S(student)}/erasure`);
export const confirmErasure = (s: BffSession, student: string, request: string, confirmToken: string) =>
  call<{ request_id: string; cooling_off_until: string }>('data_rights', s, 'POST', `${S(student)}/erasure/${request}/confirm`, { confirm_token: confirmToken });
export const cancelErasure = (s: BffSession, student: string, request: string) =>
  call<{ request_id: string; status: string }>('data_rights', s, 'POST', `${S(student)}/erasure/${request}/cancel`);

// ---------------------------------------------------------------- 学生本人的数据权利（开关 self_data_rights，B16 本人入口）
// 路径里没有学生 ID：BFF 与库函数只从会话认本人（满 14 周岁、学生会话）。不满 14 周岁、家长会话、开关关：与表外路径同一个 404。
const ME = '/student/data';
/** 本人的删除申请（只列本人发起的）：页面与入口行用它判断“有没有本人入口”——200 才显示，404 一律不显示 */
export const fetchOwnErasures = (s: BffSession) => call<unknown>('self_data_rights', s, 'GET', `${ME}/erasure`);
export const createOwnExport = (s: BffSession) =>
  call<{ export_job_id: string; status: string; expires_at: string; download_ref: string }>('self_data_rights', s, 'POST', `${ME}/export`);
export const requestOwnErasure = (s: BffSession) => call<{ request_id: string; confirm_token: string }>('self_data_rights', s, 'POST', `${ME}/erasure`);
export const confirmOwnErasure = (s: BffSession, request: string, confirmToken: string) =>
  call<{ request_id: string; cooling_off_until: string }>('self_data_rights', s, 'POST', `${ME}/erasure/${request}/confirm`, { confirm_token: confirmToken });
export const cancelOwnErasure = (s: BffSession, request: string) =>
  call<{ request_id: string; status: string }>('self_data_rights', s, 'POST', `${ME}/erasure/${request}/cancel`);

/**
 * 导出包下载的时限（PR 28 合并前安全审查第 4 条）：包大或网络慢时按通用的 10 秒（src/lib/bff.ts）可能在读响应体时超时。
 * BFF 在响应写完时才作废凭据，中途中止会解除占用、有效期内可再试（每张凭据最多占用 3 次，specs/export-download-voucher），
 * 但次数有限，下载仍单独给 60 秒
 */
export const EXPORT_DOWNLOAD_TIMEOUT_MS = 60_000;

/** 兑换一次性下载凭据：原样取回导出包（JSON 文本），不解析、不缓存；凭据不对、已用过、过期一律 404 */
export async function downloadExport(s: BffSession, student: string, job: string, downloadRef: string)
  : Promise<{ ok: true; body: string } | { ok: false; status: number }> {
  if (!trustEnabled('data_rights')) return { ok: false, status: 404 };
  const headers: Record<string, string> = { ...(await bffHeaders(s, true)), 'content-type': 'application/json' };
  const r = await bffFetch(`${bffBaseUrl()}/bff/v0${S(student)}/exports/${job}/download`, {
    method: 'POST', headers, body: JSON.stringify({ download_ref: downloadRef }), cache: 'no-store', redirect: 'error',
  }, EXPORT_DOWNLOAD_TIMEOUT_MS);
  if (r === null) return { ok: false, status: 503 };
  return r.ok ? { ok: true, body: r.text } : { ok: false, status: r.status };
}

/** 本人导出包的兑换（同一套一次性凭据；BFF 另核满 14 周岁、发起账号是本人、没有已确认的删除） */
export async function downloadOwnExport(s: BffSession, job: string, downloadRef: string)
  : Promise<{ ok: true; body: string } | { ok: false; status: number }> {
  if (!trustEnabled('self_data_rights')) return { ok: false, status: 404 };
  const headers: Record<string, string> = { ...(await bffHeaders(s, true)), 'content-type': 'application/json' };
  const r = await bffFetch(`${bffBaseUrl()}/bff/v0${ME}/export/${job}/download`, {
    method: 'POST', headers, body: JSON.stringify({ download_ref: downloadRef }), cache: 'no-store', redirect: 'error',
  }, EXPORT_DOWNLOAD_TIMEOUT_MS);
  if (r === null) return { ok: false, status: 503 };
  return r.ok ? { ok: true, body: r.text } : { ok: false, status: r.status };
}
