// 统一壳 v0 路由表（specs/unified-shell-sprint4/spec.md 第 3 节）：H1 的认证、会话、/me、建档、同意、打开学生模式，
// 加 H2 迁进来的星图、建档问卷、行为事件与探针、数学诊断（feature-routes.ts）。
// 分发只查这张表；表外路径一律 404（BFF 只有 server.ts 的 createShellServer 一个入口）。
// 每条路由声明：方法、路径模板、auth（public / session / guardian / student）、csrf（改变状态的一律开）、限流、是否读请求体、handler。
// handler 拿到的账号只来自会话（ctx.session），请求参数、请求体、请求头里的 account_id 一律不读（第二轮 N3）。
// 路径里的 student_id 只作查询条件，授权交给数据库（RLS 与 SECURITY DEFINER 函数）；无权与不存在同一个 404。
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { DiagnosisDeps } from '../diagnosis/service.ts';
import type { SubjectGate } from '../gate/subject-gate.ts';
import type { ShellConfig } from '../shell/config.ts';
import type { InsightClient } from '../shell/insight-client.ts';
import type { PlanClient } from '../shell/plan-client.ts';
import type { TodayOrchClient } from '../shell/today-orch.ts';
import type { AuthConfig, Keys, RunEnv } from './config.ts';
import { FEATURE_ROUTES } from './feature-routes.ts';
import { asOf, SHELL_ROUTES } from './shell-routes.ts';
import { TRUST_ROUTES } from './trust-routes.ts';
import { STAR_MAP_V1_ROUTES } from './star-map-v1-routes.ts';
import { PRACTICE_CHAT_ROUTES, PRACTICE_ROUTES } from './practice-routes.ts';
import { RETEST_ROUTES } from './retest-routes.ts';
import { LESSON_ROUTES } from './lesson-routes.ts';
import { ENTRY_ROUTES } from './entry-routes.ts';
import { FAMILY_GOALS_ROUTES } from './family-goals-routes.ts';
import { MONTHLY_PLAN_ROUTES } from './monthly-plan-routes.ts';
import { INTERNAL_TEST_ROUTES } from './internal-test-routes.ts';
import { withAccount } from '../metering/db.ts';
import type { MonthlyPlanClient, TemplateLibrary } from '../family/monthly-plan.ts';
import type { ExamDeletedClient } from '../onboarding/exam-deleted.ts';
import type { Lexicon } from '../trust/lexicon.ts';
import type { PracticeOptions } from '../practice/service.ts';
import type { RetestOptions } from '../retest/service.ts';
import type { LessonOptions } from '../lesson/service.ts';
import type { EntryOptions } from '../entry/service.ts';
import type { TrustFeature } from '../trust/features.ts';
import type { StarMapFeature } from '../star-map/features.ts';
import type { StarMapNodesClient } from '../star-map/nodes-client.ts';
import type { DisputeClient, ExamViewClient } from '../trust/clients.ts';
import type { ExportStore } from '../trust/exports.ts';
import type { InsightReadClient } from '../trust/report.ts';
import { P } from './problems.ts';
import { codeMac, csrfFor, E164, newCode } from './secrets.ts';
import type { SmsSender } from './sms.ts';
import type { StagingOtp } from './staging-otp.ts';

export type AuthLevel = 'public' | 'session' | 'guardian' | 'student';
/** none：不改变状态；origin：只核对 Origin（登录前没有会话）；session：Origin + 与会话绑定的 CSRF 令牌 */
export type CsrfMode = 'none' | 'origin' | 'session';
/** link：（会话账号、路径里的学生）一对——每个家长对每个孩子单独计数；按学生单独计数会让别的家长替这个孩子把次数用光 */
export type RateDim = 'ip' | 'phone' | 'account' | 'session' | 'link';
export interface RateLimit { bucket: string; dim: RateDim }

export interface Session { token: string; accountId: string; kind: 'guardian' | 'student'; origin: string }

export interface ShellDeps {
  pool: Pool;
  config: AuthConfig;
  keys: Keys;
  env: RunEnv;
  sms: SmsSender;
  /** 壳的来源（例如 https://app.example.cn），改变状态的请求 Origin 必须恰好等于它 */
  shellOrigin: string;
  /** 为 true 时客户端 IP 取 apps/web 转交的 x-sb-client-ip（BFF 只对 apps/web 开放时才能打开） */
  trustClientIpHeader?: boolean;
  /** 访问日志；只收到请求 ID、路由模板、状态码、耗时、账号类型、student_id 的 HMAC */
  log?: (line: Record<string, unknown>) => void;
  /** 数学自适应诊断：学习服务客户端等（不配时诊断路由一律 503） */
  diagnosis?: Omit<DiagnosisDeps, 'pool'>;
  /** 星图的生成时间、推算当前年级（platform.current_grade 的时刻）的时钟（测试注入；连续使用提醒用库里的时钟，迁移 0080） */
  now?: () => Date;
  /** 统一壳 H4（shell-routes.ts）：显示规则（缺省读 config/shell.json）、学习服务的今日计划、洞察服务的 insight.explain、
   *  不配 plan 时每一科“今天暂无安排”；不配 insight 时不显示任何判断陈述。
   *  orch：今日计划跨科编排（PLT-11，开关 STARBUDDY_TODAY_ORCH，缺省关）：打开且配了客户端时，学生本人的 today 只调 /internal/v1/today
   *  （按科 sections 用它附带的各科计划）并另带 ordered；打开但没配客户端时仍调 plan 排按科 sections，ordered 为 null */
  shell?: { config?: ShellConfig; plan?: PlanClient; insight?: InsightClient;
            orch?: { enabled: boolean; client?: TodayOrchClient } };
  /** 建档（feature-routes.ts）：考试记录删除后通知洞察服务撤回相关判断（specs/sie-guardian-item-deletion 第九节第 1 条）；
   *  不配时照常删除，由洞察服务每天的扫描兜底 */
  onboarding?: { examDeleted?: ExamDeletedClient };
  /** SIE-03 PR③ 信任界面（trust-routes.ts）：打开的开关（缺省全关，路由不注册）、洞察服务的异议工具、预测与对账卡的读取
   *  （契约没有 BFF 可用的工具，缺省不配，路由 503）、导出包暂存（缺省进程内） */
  trust?: { features?: ReadonlySet<TrustFeature>; dispute?: DisputeClient; exams?: ExamViewClient; exports?: ExportStore;
            /** SIE-02b 第二步 PR 2：insight.report 与 insight.explain 的读取（开关 report / why；不配时这两条路由 503） */
            read?: InsightReadClient };
  /** H5 星图 v1（star-map-v1-routes.ts）：打开的开关（缺省全关，v1 路由不注册）、学习服务 star-map/nodes 客户端
   *  （不配时打开开关也只画中性底星） */
  starMap?: { features?: ReadonlySet<StarMapFeature>; nodes?: StarMapNodesClient };
  /** 错题再练（practice-routes.ts，specs/practice-loop-stage1 PR 3）：开关 practice（缺省关，路由不注册）、学习服务再练客户端
   *  （开关打开但不配时三条路由 503） */
  practice?: PracticeOptions;
  /** 复测与验证题（retest-routes.ts，specs/retest-delivery-kge05）：开关 retest（STARBUDDY_RETEST_UI，缺省关，路由不注册）、
   *  学习服务复测客户端（开关打开但不配时三条路由 503） */
  retest?: RetestOptions;
  /** 讲评课会话（lesson-routes.ts，specs/stage-lesson-session ③b-4b）：开关 lesson（STARBUDDY_LESSON，缺省关，路由不注册）、
   *  学习服务讲评课客户端（开关打开但不配时两条路由 503） */
  lesson?: LessonOptions;
  /** 点点课堂外入口意图判断（entry-routes.ts，specs/diandian-entry-intent PR 3b）：开关 entry_intent（STARBUDDY_ENTRY_INTENT，缺省关，路由不注册）、
   *  学习服务意图判断客户端（开关打开但不配时 503）；不计量 */
  entry?: EntryOptions;
  /** 家长诉求（family-goals-routes.ts，PLT-14 第 1 步）：开关 family_goals（STARBUDDY_FAMILY_GOALS，缺省关，路由不注册） */
  familyGoals?: { enabled: boolean };
  /** 月度计划（monthly-plan-routes.ts，PLT-14 第 3 步）：开关 monthly_plan（STARBUDDY_MONTHLY_PLAN，缺省关，路由不注册）、洞察服务生成接口
   *  客户端（不配时家长端本月没有快照就 503）；templates / lexicon / noPromise 只为测试注入（缺省读模板库与两张词表的文件） */
  monthlyPlan?: { enabled: boolean; client?: MonthlyPlanClient; templates?: () => TemplateLibrary; lexicon?: () => Lexicon; noPromise?: () => Lexicon;
                  /** 洞察服务“不可用”回答的进程内负缓存时长（缺省 5 分钟；测试注入） */
                  negativeTtlMs?: number };
  /** 分学科并发闸门（src/gate/subject-gate.ts，PLT-16 第一步，开关 STARBUDDY_SUBJECT_GATE，缺省关）：不配时诊断、再练、复测的接入点
   *  直接执行原来的代码，响应与访问日志逐字节不变 */
  subjectGate?: SubjectGate;
  /** staging 由人登记的同意文本版本（BFF_CONSENT_VERSIONS，LT-01 决定记录第 10 条）；staging 下不配 = 一律不收 */
  consentVersions?: ReadonlySet<string>;
  /** staging 白名单固定码 OTP（BFF_STAGING_OTP_FILE，LT-01 决定记录第 6 条）：配了时签发与核验经它（src/http/staging-otp.ts） */
  stagingOtp?: StagingOtp;
  /** 内部成员测试运营（internal-test-routes.ts，LT-06）：开关 internal_test（STARBUDDY_INTERNAL_TEST，缺省关）：打开时注册问题反馈、
   *  退出测试与退出状态三条路由，学生模式另要求两份文书都已签；依赖迁移 0059 */
  internalTest?: { enabled: boolean };
  /** 已退出档案的统一判据（server.ts）：库里有 platform.internal_test_exited 且本角色能执行时为 true（main.ts 启动时核对，迁移 0059
   *  执行之后无条件生效，不挂内测开关；决定记录（续）第 4 条） */
  exitGuard?: boolean;
}

export type Query = <R extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }>;

export interface Ctx {
  deps: ShellDeps;
  params: Record<string, string>;
  body: Record<string, unknown> | null;
  session: Session | null;
  /** 会话路由：本次请求的事务（app.account_id 已设为会话账号）；公开路由：连接池 */
  q: Query;
  /** 请求头里原样带来的会话令牌（格式合法才有）：登录时用来作废本设备旧会话 */
  presentedToken: string | null;
  /** handler 可以记日志的额外字段（只放不含个人信息的枚举值） */
  note: (k: string, v: string) => void;
  /** 请求方断开（响应写完之前连接关闭）时触发；只在分学科并发闸门打开时有（PLT-16：排队中断开即离队） */
  signal?: AbortSignal;
  /** 登记“本次响应是否写完”的回调（server.ts，specs/export-download-voucher）：每个请求恰好调用一次——handler 的回复写出且 res 触发
   *  finish 为 true；close 早于 finish、没写出、handler 之后的事务提交失败或异常转成错误回复为 false。只是进程内回调，不改响应 */
  onDelivered?: (cb: (delivered: boolean) => void) => void;
}

export interface Reply { status: number; body: string; headers?: Record<string, string> }
export type Handler = (ctx: Ctx) => Promise<Reply>;

export interface Route {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  auth: AuthLevel;
  csrf: CsrfMode;
  rateLimits: readonly RateLimit[];
  body: boolean;
  /** handler 自己按会话账号开事务（复用的查询模块都在 withAccount 里执行）；中间件不另开事务，ctx.q 不可用 */
  ownTx?: boolean;
  /** 挂在哪个信任界面开关上（SIE-03 PR③）：开关关闭时不注册，与表外路径同一个 404 */
  feature?: TrustFeature;
  /** 只给家长、学生会话一律 404（家长诉求与月度计划家长端，PLT-14）：auth 仍是 session（学生不能从 403 得知接口存在），
   *  server.ts 在请求体错误、CSRF、限流之前对学生会话回与“不存在”逐字节相同的 404 */
  guardianOnly404?: true;
  /** 只给学生本人、家长会话一律 404（学生本人的导出与删除，specs/b16-student-self-data-rights PR 2）：与 guardianOnly404 对称——
   *  auth 仍是 session（家长不能从 403 得知接口存在），server.ts 在请求体错误、CSRF、限流之前对家长会话回与“不存在”逐字节相同的 404 */
  studentOnly404?: true;
  handler: Handler;
}

const json = (status: number, v: unknown): Reply => ({ status, body: JSON.stringify(v) });
const problem = (body: string): Reply => ({ status: (JSON.parse(body) as { status: number }).status, body });
const OK = json(200, { status: 'ok' });
const pgCode = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');

/** 请求体只能有这些键（未知键 422，不静默忽略） */
const onlyKeys = (b: Record<string, unknown> | null, allowed: string[]): b is Record<string, unknown> =>
  b !== null && Object.keys(b).every((k) => allowed.includes(k));

// ---------------------------------------------------------------- 认证

const otpRequest: Handler = async (ctx) => {
  const b = ctx.body;
  if (!onlyKeys(b, ['phone']) || typeof b['phone'] !== 'string' || !E164.test(b['phone'])) return problem(P.INVALID);
  const phone = b['phone'];
  // staging 白名单固定码（LT-01）：有有效条目用条目的码，否则与现状相同（随机码；staging 不投递，等同发送失败）。
  // 库写成功之后才记签发账（契约审查 3）
  const picked = ctx.deps.stagingOtp?.pick(phone) ?? null;
  const code = picked?.code ?? newCode();
  const { config, keys } = ctx.deps;
  await ctx.q('SELECT platform.auth_otp_issue($1, $2, $3, $4)', [phone, codeMac(keys, phone, code), config.otp.ttl_seconds, config.otp.max_attempts]);
  if (picked) ctx.deps.stagingOtp!.markIssued(phone, picked.entry);
  try {
    await ctx.deps.sms.sendLoginCode(phone, code);
  } catch {
    ctx.note('sms', 'send_failed');  // 不告诉请求方：注册与否、发没发成功，响应都相同
  }
  return json(202, { status: 'accepted' });
};

const otpVerify: Handler = async (ctx) => {
  const b = ctx.body;
  if (!onlyKeys(b, ['phone', 'code'])) return problem(P.INVALID);
  const phone = b['phone'];
  const code = b['code'];
  // 号码或验证码格式不对：与码错同一个 401（不区分原因）
  if (typeof phone !== 'string' || !E164.test(phone) || typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return problem(P.LOGIN_FAILED);
  const life = ctx.deps.config.session.guardian;
  const { rows } = await ctx.q<{ outcome: string; session_token: string | null }>(
    'SELECT outcome, session_token FROM platform.auth_otp_login($1, $2, $3, $4, $5)',
    [phone, codeMac(ctx.deps.keys, phone, code), life.absolute_seconds, life.idle_seconds, ctx.presentedToken]);
  const r = rows[0];
  ctx.note('outcome', r?.outcome ?? 'none');
  const ok = r?.outcome === 'ok' && !!r.session_token;
  if (ctx.deps.stagingOtp) {
    // 成功即作废条目，失败计数（只对用条目签发的号码）；成功时把条目与登录的家长账号对应（LT-06 决定记录（续）第 5 条：退出测试按账号作废）
    let account: string | undefined;
    if (ok) {
      const { rows: who } = await ctx.q<{ account_id: string }>('SELECT account_id FROM platform.auth_session_resolve($1)', [r!.session_token]);
      account = who[0]?.account_id;
    }
    ctx.deps.stagingOtp.onVerify(phone, ok, account);
  }
  if (r?.outcome === 'ok' && r.session_token) {
    return json(200, { account_kind: 'guardian', session_token: r.session_token, csrf_token: csrfFor(ctx.deps.keys, r.session_token) });
  }
  if (r?.outcome === 'contact_support') return problem(P.CONTACT_SUPPORT);
  return problem(P.LOGIN_FAILED);
};

const logout: Handler = async (ctx) => {
  await ctx.q('SELECT platform.auth_session_revoke($1)', [ctx.session!.token]);
  return OK;
};

const logoutAll: Handler = async (ctx) => {
  await ctx.q('SELECT platform.auth_session_revoke_all($1)', [ctx.session!.token]);
  return OK;
};

// ---------------------------------------------------------------- 账号

const me: Handler = async (ctx) => {
  const s = ctx.session!;
  if (s.kind === 'student') {
    // 学生本人的当前年级同样由届别推算（PR3：不在 7–9 时今日计划处显示“不在初中年级，今日计划暂不安排”）
    const { rows } = await ctx.q<{ id: string; grade: number | null }>(
      `SELECT p.id, platform.current_grade(p.exam_cohort, $1::timestamptz) AS grade FROM platform.student_profile p
        WHERE p.account_id = platform.current_account_id()`, [asOf(ctx.deps)]);
    return json(200, { account_kind: 'student', student_id: rows[0]?.id ?? null, grade: rows[0]?.grade ?? null });
  }
  // 家长：已绑定孩子的档案 ID 与年级（档案没有姓名，界面按“孩子 1 · 八年级”区分，待人确认 #12）。
  // 年级是当前年级，由届别推算（迁移 0045：platform.current_grade(届别, 请求时钟)），不读存下的建档年级；
  // 不在 7–9 时为 null，孩子照常列出（界面显示“不在初中年级”，不按年级区分）
  const { rows } = await ctx.q<{ student_id: string; grade: number | null }>(
    `SELECT l.student_id, platform.current_grade(s.exam_cohort, $1::timestamptz) AS grade FROM platform.guardian_student_link l
       JOIN platform.student_profile s ON s.id = l.student_id
      WHERE l.status = 'active' AND l.guardian_account_id = platform.current_account_id()
      ORDER BY l.created_at, l.student_id`, [asOf(ctx.deps)]);
  return json(200, { account_kind: 'guardian', children: rows.map((r) => ({ student_id: r.student_id, grade: r.grade })) });
};

// ---------------------------------------------------------------- 家长：建档、同意、打开学生模式

const REGION = /^[a-z][a-z0-9-]{1,31}$/;
const TEXTBOOK = /^[a-z0-9][a-z0-9-]{1,31}$/;
const YEAR_MONTH = /^(19|20)[0-9]{2}-(0[1-9]|1[0-2])$/;

const createStudent: Handler = async (ctx) => {
  const b = ctx.body;
  if (!onlyKeys(b, ['grade', 'region', 'textbook_version', 'birth_year_month'])) return problem(P.INVALID);
  const grade = b['grade'];
  const region = b['region'];
  const textbook = b['textbook_version'] ?? null;
  const birth = b['birth_year_month'] ?? null;
  if (typeof grade !== 'number' || !Number.isInteger(grade) || grade < 7 || grade > 9 || typeof region !== 'string' || !REGION.test(region)
      || (textbook !== null && (typeof textbook !== 'string' || !TEXTBOOK.test(textbook)))
      || (birth !== null && (typeof birth !== 'string' || !YEAR_MONTH.test(birth)))) {
    return problem(P.INVALID);
  }
  try {
    // 第二个孩子建在自己创建的家庭里；还没有家庭时由函数新建
    const { rows } = await ctx.q<{ id: string }>(
      `SELECT platform.create_student(
         (SELECT h.id FROM platform.household h WHERE h.created_by_account = platform.current_account_id() ORDER BY h.created_at, h.id LIMIT 1),
         $1::smallint, $2, $3, $4::date) AS id`, [grade, region, textbook, birth === null ? null : `${birth as string}-01`]);
    return json(201, { student_id: rows[0]!.id });
  } catch (e) {
    if (/^2[23]/.test(pgCode(e))) return problem(P.INVALID);
    throw e;
  }
};

const CONSENT_TYPES = ['privacy_policy', 'guardian_consent_under14', 'voice_processing', 'pilot_participation'];
const VERSIONED = /^[a-z0-9][a-z0-9-]{0,47}@[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
/** 合成的同意文本版本号（synthetic-*）只在 dev / test 可用（LT-01 决定记录第 10 条起 staging 也拒绝）；
 *  pilot 与生产在合规交付前不能记同意，也就打不开学生模式（待人确认 #13） */
export const syntheticConsentAllowed = (env: RunEnv): boolean => env === 'dev' || env === 'test';

/** staging 只收由人登记的真实版本（BFF_CONSENT_VERSIONS，逗号分隔的 同意类型=文本版本；不设 = 一律不收，fail closed）。其余环境不经这一步 */
/** 合成的同意文本版本（@ 之后以 synthetic- 开头，不区分大小写；安全审查 S6） */
export const isSyntheticConsentVersion = (version: string): boolean => (version.split('@')[1] ?? '').toLowerCase().startsWith('synthetic-');

export function consentVersionAllowed(env: RunEnv, registered: ReadonlySet<string> | undefined, type: string, version: string): boolean {
  if (isSyntheticConsentVersion(version) && !syntheticConsentAllowed(env)) return false;
  if (env !== 'staging') return true;
  return registered !== undefined && registered.has(`${type}=${version}`);
}

/** 解析 BFF_CONSENT_VERSIONS：只在 staging 可设；每项须是 同意类型=文本版本（类型在同意类型表里、版本合格式、不是合成版本） */
export function parseConsentVersions(env: RunEnv, raw: string | undefined): ReadonlySet<string> | undefined {
  if (raw === undefined || raw.trim() === '') return env === 'staging' ? new Set() : undefined;
  if (env !== 'staging') throw new Error('BFF_CONSENT_VERSIONS 只在 staging 设置');
  const items = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  for (const item of items) {
    const [type, version, ...rest] = item.split('=');
    if (rest.length > 0 || type === undefined || version === undefined || !CONSENT_TYPES.includes(type) || !VERSIONED.test(version)
        || isSyntheticConsentVersion(version)) {
      throw new Error('BFF_CONSENT_VERSIONS 每项须是 同意类型=文本版本（不收合成版本）');
    }
  }
  return new Set(items);
}

const recordConsent: Handler = async (ctx) => {
  const b = ctx.body;
  if (!onlyKeys(b, ['consent_type', 'document_version', 'decision'])) return problem(P.INVALID);
  const type = b['consent_type'];
  const version = b['document_version'];
  const decision = b['decision'];
  if (typeof type !== 'string' || !CONSENT_TYPES.includes(type) || typeof version !== 'string' || !VERSIONED.test(version)
      || (decision !== 'granted' && decision !== 'revoked')) {
    return problem(P.INVALID);
  }
  if (!consentVersionAllowed(ctx.deps.env, ctx.deps.consentVersions, type, version)) return problem(P.INVALID);
  try {
    await ctx.q(
      `INSERT INTO platform.consent_record (student_id, guardian_account_id, consent_type, document_version, decision)
       VALUES ($1, platform.current_account_id(), $2, $3, $4)`, [ctx.params['student_id'], type, version, decision]);
  } catch (e) {
    // RLS 拒绝（未绑定、已解除绑定）与学生不存在：同一个 404
    if (pgCode(e) === '42501' || pgCode(e) === '23503') return problem(P.NOT_FOUND);
    throw e;
  }
  return json(201, { status: 'recorded' });
};

/** 两份文书（隐私政策与监护人同意书）都要签（LT-06 范围第 2 条“未签两份文书不能进入学习”）：只在内测开关 internal_test 打开时生效
 *  （决定记录（续）第 6 条；开关关时保持原口径：库函数 auth_issue_student_session（0029）要隐私政策，不满 14 周岁另要监护人同意）。
 *  开关打开时，BFF 在同一事务里、库的授权核对通过之后再核一次两份的最新一条都是 granted（同一时刻撤回优先，与 0029 同口径），
 *  不满足就回滚整个事务（学生会话不签发、家长会话不作废）。 */
export const REQUIRED_CONSENTS = ['guardian_consent_under14', 'privacy_policy'] as const;
class ConsentMissing extends Error {}

const openStudentMode: Handler = async (ctx) => {
  const student = ctx.params['student_id']!;
  const life = ctx.deps.config.session.student;
  try {
    const token = await withAccount(ctx.deps.pool, ctx.session!.accountId, async (c) => {
      const { rows } = await c.query<{ token: string }>('SELECT platform.auth_issue_student_session($1, $2, $3, $4) AS token',
        [student, ctx.session!.token, life.absolute_seconds, life.idle_seconds]);
      if (ctx.deps.internalTest?.enabled === true) {
        const { rows: latest } = await c.query<{ t: string; d: string }>(
          `SELECT DISTINCT ON (cr.consent_type) cr.consent_type AS t, cr.decision AS d FROM platform.consent_record cr
            WHERE cr.student_id = $1 AND cr.consent_type = ANY ($2::text[])
            ORDER BY cr.consent_type, cr.decided_at DESC, (cr.decision = 'revoked') DESC`, [student, REQUIRED_CONSENTS]);
        if (!REQUIRED_CONSENTS.every((t) => latest.some((r) => r.t === t && r.d === 'granted'))) throw new ConsentMissing();
      }
      return rows[0]!.token;
    });
    return json(200, { account_kind: 'student', student_id: student, session_token: token, csrf_token: csrfFor(ctx.deps.keys, token) });
  } catch (e) {
    if (e instanceof ConsentMissing) return problem(P.CONSENT_REQUIRED);  // 只有库的授权核对通过（已绑定的家长）才走到这一步
    if (pgCode(e) === '42501') return problem(P.NOT_FOUND);  // 未绑定、已解除、学生不存在或停用：同一个 404
    if (pgCode(e) === '55000') return problem(P.CONSENT_REQUIRED);  // 只有已绑定的家长能走到这一步
    throw e;
  }
};

// ---------------------------------------------------------------- 路由表

export const PREFIX = '/bff/v0';

export const ROUTES: readonly Route[] = [
  { method: 'POST', path: '/auth/otp/request', auth: 'public', csrf: 'origin', body: true, handler: otpRequest,
    rateLimits: [{ bucket: 'otp_request.ip.hour', dim: 'ip' }, { bucket: 'otp_request.phone.minute', dim: 'phone' },
                 { bucket: 'otp_request.phone.day', dim: 'phone' }] },
  { method: 'POST', path: '/auth/otp/verify', auth: 'public', csrf: 'origin', body: true, handler: otpVerify,
    rateLimits: [{ bucket: 'otp_verify.ip.hour', dim: 'ip' }, { bucket: 'otp_verify.phone.quarter', dim: 'phone' }] },
  { method: 'POST', path: '/auth/logout', auth: 'session', csrf: 'session', body: false, handler: logout, rateLimits: [] },
  { method: 'POST', path: '/auth/logout-all', auth: 'session', csrf: 'session', body: false, handler: logoutAll, rateLimits: [] },
  { method: 'GET', path: '/me', auth: 'session', csrf: 'none', body: false, handler: me, rateLimits: [] },
  { method: 'POST', path: '/students', auth: 'guardian', csrf: 'session', body: true, handler: createStudent,
    rateLimits: [{ bucket: 'student_create.account.day', dim: 'account' }] },
  { method: 'POST', path: '/students/{student_id}/consents', auth: 'guardian', csrf: 'session', body: true, handler: recordConsent, rateLimits: [] },
  { method: 'POST', path: '/students/{student_id}/student-session', auth: 'guardian', csrf: 'session', body: false, handler: openStudentMode,
    ownTx: true, rateLimits: [{ bucket: 'student_session.account.hour', dim: 'account' }] },
  ...FEATURE_ROUTES,
  ...SHELL_ROUTES,
];

/** 本次部署实际注册的路由：固定路由表 + 已打开开关的信任界面路由 + 星图 v1（starmap_v1）+ 错题再练（practice）+ 复测（retest）
 *  + 家长诉求（family_goals，PLT-14）+ 月度计划（monthly_plan，PLT-14 第 3 步）+ 讲评课（lesson，③b-4b）
 *  + 点点课堂外入口（entry_intent，specs/diandian-entry-intent PR 3b）+ 讲题对话（practice_chat，specs/t5-tutoring）（开关缺省全关） */
export function activeRoutes(features: ReadonlySet<TrustFeature> = new Set(), starMap: ReadonlySet<StarMapFeature> = new Set(),
                             practice = false, retest = false, familyGoals = false, monthlyPlan = false, internalTest = false,
                             lesson = false, entry = false, practiceChat = false): readonly Route[] {
  return [...ROUTES, ...TRUST_ROUTES.filter((r) => r.feature !== undefined && features.has(r.feature)),
          ...(starMap.has('starmap_v1') ? STAR_MAP_V1_ROUTES : []), ...(practice ? PRACTICE_ROUTES : []), ...(retest ? RETEST_ROUTES : []),
          ...(familyGoals ? FAMILY_GOALS_ROUTES : []), ...(monthlyPlan ? MONTHLY_PLAN_ROUTES : []),
          ...(internalTest ? INTERNAL_TEST_ROUTES : []), ...(lesson ? LESSON_ROUTES : []), ...(entry ? ENTRY_ROUTES : []),
          ...(practice && practiceChat ? PRACTICE_CHAT_ROUTES : [])];
}

/** 路由模板编译成正则：路径参数（student_id、session_id、probe_id、claim_id、dispute_id、exam_id、export_job_id、request_id、entry_id）一律只匹配小写 UUID；学科码 {subject} 只匹配小写字母（H4） */
export interface Compiled { route: Route; re: RegExp; names: string[] }
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PARAM: Record<string, string> = { subject: '[a-z]{2,16}' };

export function compile(routes: readonly Route[] = ROUTES): Compiled[] {
  return routes.map((route) => {
    const names: string[] = [];
    const src = (PREFIX + route.path).split('/').map((seg) => {
      const m = /^\{([a-z_]+)\}$/.exec(seg);
      if (!m) return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(m[1]!);
      return `(${PARAM[m[1]!] ?? UUID})`;
    }).join('/');
    return { route, re: new RegExp(`^${src}$`), names };
  });
}

/** 路径是否落在路由表的某个模板“形状”上（参数位置接受任意段）：用来区分“表内路径但参数不合法（404）”与“表外路径” */
export function templateShapes(routes: readonly Route[] = ROUTES): RegExp[] {
  return routes.map((r) => new RegExp('^' + (PREFIX + r.path).split('/').map((seg) =>
    /^\{[a-z_]+\}$/.test(seg) ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '$'));
}

export type { PoolClient };
