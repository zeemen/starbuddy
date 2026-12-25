// 统一壳的 HTTP 入口（spec 第 3 节）：node:http，一张路由表（routes.ts），一条固定顺序的中间件链：
//   请求 ID → 匹配路由（表外 404）→ 读请求体 → 按 IP 限流 → 解析会话 → 按 auth 拦截 → CSRF → 按号码 / 账号 / 会话 /（账号、学生）限流
//   →（开关 internal_test 打开时）已退出档案的统一判据 → withAccount(会话账号) → handler → 统一错误与安全头 → 访问日志
// 与 spec 第 3 节的顺序差异：限流拆成两段——按 IP 的在解析会话之前；按号码、按账号的要先有请求体或会话，放在 CSRF 之后
// （记入 specs/unified-shell-sprint4/lessons.md）。
// 身份只来自会话令牌（请求头 x-sb-session，由 apps/web 从 HttpOnly cookie 转交）经 platform.auth_session_resolve 解析；
// 请求参数、请求体、请求头里的 account_id 一律不读。响应一律 no-store、nosniff，不发任何 CORS 头。
// 请求 ID 只进访问日志，不回响应头：否则“无权”与“不存在”的 404 响应头就不能逐字节相同。
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { withAccount } from '../metering/db.ts';
import { emit } from '../observability/log.ts';
import { CONTENT_TYPE, METRICS_PATH, observeHttp, render, trackPool, trackReady, type PoolStats } from '../observability/metrics.ts';
import { cachedReady, handleHealth, poolReady } from './health.ts';
import { exitedGuard } from './internal-test-routes.ts';
import { P } from './problems.ts';
import { activeRoutes, compile, PREFIX, templateShapes, type Ctx, type Query, type Reply, type Route, type Session, type ShellDeps } from './routes.ts';
import { csrfFor, E164, logHash, rateKey, safeEqual, SESSION_TOKEN } from './secrets.ts';

const MAX_BODY = 16 * 1024;
export const SESSION_HEADER = 'x-sb-session';
export const CSRF_HEADER = 'x-csrf-token';
export const CLIENT_IP_HEADER = 'x-sb-client-ip';

class Stop extends Error {
  readonly reply: Reply;
  constructor(body: string) {
    super('stop');
    this.reply = { status: (JSON.parse(body) as { status: number }).status, body };
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new Stop(P.UNSUPPORTED);
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) throw new Stop(P.TOO_LARGE);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Stop(P.TOO_LARGE);
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new Stop(P.INVALID);
  }
}

const header = (req: IncomingMessage, name: string): string | null => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : null;
};

/**
 * 统一壳路由的请求处理：路径在路由表里（含“形状”对上、参数不合法的）就处理并返回 true；否则返回 false，
 * 由 createShellServer 回 404（表外一律 404）。
 */
export function createShellHandler(deps: ShellDeps): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  // 信任界面、星图 v1、错题再练、复测、家长诉求（PLT-14，开关 family_goals）、月度计划（PLT-14 第 3 步，开关 monthly_plan）
  // 开关关闭的路由不注册（表外 404）
  // 内部成员测试运营（LT-06，开关 internal_test）：反馈、退出测试与退出状态三条路由；已退出档案的统一判据见下方 exitedGuard
  const routes = activeRoutes(deps.trust?.features, deps.starMap?.features, deps.practice?.enabled === true, deps.retest?.enabled === true,
                              deps.familyGoals?.enabled === true, deps.monthlyPlan?.enabled === true, deps.internalTest?.enabled === true,
                              deps.lesson?.enabled === true, deps.entry?.enabled === true, deps.practice?.chat === true);
  const table = compile(routes);
  const shapes = templateShapes(routes);
  // 访问日志（LT-05）：缺省经 observability/log.ts 一行 JSON（ts、level、service）并集中脱敏；测试可注入
  const log = deps.log ?? ((line) => emit('info', line));

  const limit = async (bucket: string, dim: string, value: string): Promise<void> => {
    const rule = deps.config.rate_limits[bucket];
    if (!rule) throw new Error(`rate limit ${bucket} missing from config`);
    const { rows } = await deps.pool.query<{ ok: boolean }>('SELECT platform.auth_rate_hit($1, $2, $3, $4) AS ok',
      [bucket, rateKey(deps.keys, dim, value), rule.window_seconds, rule.limit]);
    if (!rows[0]?.ok) throw new Stop(P.TOO_MANY);  // 不论哪条规则、哪个维度超限，都是同一个 429（第二轮 O1）
  };

  return async (req, res) => {
    // 解析不了的请求目标（例如 `//[/`：被当成主机名解析）按表外处理，与“不存在”同一个 404；原来这里在 try 之外抛出，
    // 未处理的拒绝让进程退出（内测前整改 P1，tests/malformed-request.test.ts）
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://bff.invalid');
    } catch {
      return false;
    }
    const hit = table.map((c) => ({ c, m: c.re.exec(url.pathname) })).filter((x) => x.m !== null);
    const inTable = hit.length > 0 || shapes.some((s) => s.test(url.pathname));
    if (!inTable) return false;

    const started = Date.now();
    const requestId = randomUUID();
    const record: Record<string, unknown> = { request_id: requestId, route: 'unmatched' };
    let template = 'unmatched';  // 指标的路由标签：路由表模板，不记原始路径（LT-05）
    const send = (r: Reply) => {
      record['status'] = r.status;
      if (res.headersSent || res.destroyed) return;
      res.writeHead(r.status, {
        'content-type': r.status >= 400 ? 'application/problem+json' : 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...(r.headers ?? {}),
      });
      res.end(r.body);
    };
    // 响应结果回调（Ctx.onDelivered）：恰好调用一次；回调出错不影响请求，另记一行（只记异常类名）
    const deliveredCbs: Array<(delivered: boolean) => void> = [];
    let settled = false;
    const settle = (delivered: boolean): void => {
      if (settled) return;
      settled = true;
      for (const cb of deliveredCbs) {
        try {
          cb(delivered);
        } catch (e) {
          log({ request_id: requestId, route: record['route'], event: 'on_delivered_error',
                error_class: e instanceof Error ? e.constructor.name.slice(0, 48) : 'unknown' });
        }
      }
    };
    const onDelivered = (cb: (delivered: boolean) => void): void => { deliveredCbs.push(cb); };
    // handler 的回复交给 send 之后：没写出（连接已断、响应头已发）为 false；否则等 finish，close 先到为 false。
    // 只看 finish 不够：对端重置连接（ECONNRESET）时 Node 仍会给响应发 finish，那一刻 socket 已销毁且带错误（本机复现，lessons）。
    // 所以 finish 时 socket 还在、没有出错才算写完
    const watchDelivery = (): void => {
      if (deliveredCbs.length === 0) return;
      const sock = res.socket;
      const intact = (): boolean => sock !== null && !sock.destroyed && !sock.errored;
      if (!res.writableEnded) settle(false);
      else if (res.writableFinished) settle(intact());
      else {
        res.once('finish', () => settle(intact()));
        res.once('close', () => settle(false));  // finish 没来就关了
      }
    };
    try {
      // 形状对上但参数不是 UUID：与“不存在”同一个 404
      if (hit.length === 0) throw new Stop(P.NOT_FOUND);
      const found = hit.find((x) => x.c.route.method === req.method);
      if (!found) throw new Stop(P.METHOD_NOT_ALLOWED);
      const route: Route = found.c.route;
      record['route'] = `${route.method} ${route.path}`;
      template = PREFIX + route.path;
      const params: Record<string, string> = {};
      found.c.names.forEach((n, i) => { params[n] = found.m![i + 1]!; });
      if (params['student_id']) record['student'] = logHash(deps.keys, params['student_id']);

      // 请求体
      // 家长诉求与月度计划家长端（PLT-14）：学生会话要在任何其他检查之前得到与“不存在”逐字节相同的 404，所以请求体的错误先记下，核对完会话类型再抛
      // 学生本人的导出与删除（B16 PR 2，studentOnly404）对家长会话同理
      const only404: 'guardian' | 'student' | null = route.guardianOnly404 === true ? 'guardian' : route.studentOnly404 === true ? 'student' : null;
      let body: Record<string, unknown> | null = null;
      let bodyError: unknown = null;
      if (route.body) {
        try {
          body = await readJson(req);
        } catch (e) {
          if (e instanceof Stop && e.reply.status !== 422) {
            res.setHeader('Connection', 'close');
            res.once('finish', () => req.destroy());
          }
          if (only404 === null) throw e;
          bodyError = e;
        }
      }

      // 按 IP 限流（未登录也要挡）
      const ip = (deps.trustClientIpHeader ? header(req, CLIENT_IP_HEADER) : null) ?? req.socket.remoteAddress ?? 'unknown';
      for (const r of route.rateLimits) if (r.dim === 'ip') await limit(r.bucket, 'ip', ip);

      // 解析会话：只认 x-sb-session 里格式合法的令牌
      const raw = header(req, SESSION_HEADER);
      const presented = raw !== null && SESSION_TOKEN.test(raw) ? raw : null;
      let session: Session | null = null;
      if (route.auth !== 'public' && presented) {
        const { rows } = await deps.pool.query<{ account_id: string; account_kind: 'guardian' | 'student'; origin: string }>(
          'SELECT account_id, account_kind::text AS account_kind, origin FROM platform.auth_session_resolve($1)', [presented]);
        if (rows[0]) session = { token: presented, accountId: rows[0].account_id, kind: rows[0].account_kind, origin: rows[0].origin };
      }

      // 按 auth 拦截：未登录 401；账号类型不对 403（在任何数据库查询之前，与路径里的学生是谁无关）
      if (route.auth !== 'public') {
        if (!session) throw new Stop(P.UNAUTHENTICATED);
        record['account_kind'] = session.kind;
        if ((route.auth === 'guardian' && session.kind !== 'guardian') || (route.auth === 'student' && session.kind !== 'student')) {
          throw new Stop(P.FORBIDDEN);
        }
      }
      // 家长诉求：学生会话一律 404（在请求体错误、CSRF、限流之前；与“不存在”的响应逐字节相同，学生端不知道有这个接口）；
      // 学生本人的导出与删除：家长会话同理
      if (only404 !== null && session!.kind !== only404) throw new Stop(P.NOT_FOUND);
      if (bodyError !== null) throw bodyError;

      // CSRF：改变状态的请求 Origin 必须恰好是壳的来源；有会话的还要带与会话绑定的令牌（双重提交，apps/web 从表单转交）
      if (route.csrf !== 'none') {
        const origin = header(req, 'origin');
        if (origin === null || !safeEqual(origin, deps.shellOrigin)) throw new Stop(P.CSRF);
        if (route.csrf === 'session') {
          const t = header(req, CSRF_HEADER);
          if (t === null || !safeEqual(t, csrfFor(deps.keys, session!.token))) throw new Stop(P.CSRF);
        }
      }

      // 按号码、按账号限流
      for (const r of route.rateLimits) {
        if (r.dim === 'phone') {
          const phone = body?.['phone'];
          if (typeof phone === 'string' && E164.test(phone)) await limit(r.bucket, 'phone', phone);
        } else if (r.dim === 'account') {
          await limit(r.bucket, 'account', session!.accountId);
        } else if (r.dim === 'session') {
          await limit(r.bucket, 'session', session!.token);  // 键是令牌的带密钥 HMAC（rateKey），不存令牌本身
        } else if (r.dim === 'link') {
          // （会话账号、路径里的学生）一对：在授权之前计数，按学生单独计数会让无权的家长替别人的孩子把次数用光
          await limit(r.bucket, 'link', `${session!.accountId}:${params['student_id'] ?? ''}`);
        }
      }

      // 已退出内部测试的档案（LT-06，开关 internal_test）：拒绝一切新写入与触发模型处理的请求，数据权利与退出状态除外
      if (await exitedGuard(deps, route, session, params['student_id'])) throw new Stop(P.TEST_EXITED);

      const note = (k: string, v: string) => { record[k] = v; };
      // 分学科并发闸门（PLT-16，开关打开时才有）：响应写完之前连接就关闭了 → 排队中的请求离队、入闸后计量前不再执行
      let signal: AbortSignal | undefined;
      if (deps.subjectGate) {
        const ac = new AbortController();
        res.once('close', () => { if (!res.writableEnded) ac.abort(); });
        signal = ac.signal;
      }
      let reply: Reply;
      if (session && route.ownTx) {
        // handler 自己按会话账号开事务（feature-routes.ts）；这里不给查询入口，防止在事务外查询
        const q: Query = () => Promise.reject(new Error('route manages its own transaction'));
        reply = await route.handler({ deps, params, body, session, q, presentedToken: presented, note, onDelivered, ...(signal ? { signal } : {}) });
      } else if (session) {
        const s = session;
        // 会话账号只在本事务内生效（set_config 第三个参数 true），连接池复用不串号（第二轮 N4）
        reply = await withAccount(deps.pool, s.accountId, (client) => {
          const q: Query = (sql, p) => client.query(sql, p);
          const ctx: Ctx = { deps, params, body, session: s, q, presentedToken: presented, note, onDelivered };
          return route.handler(ctx);
        });
      } else {
        const q: Query = (sql, p) => deps.pool.query(sql, p);
        reply = await route.handler({ deps, params, body, session: null, q, presentedToken: presented, note, onDelivered });
      }
      send(reply);
      watchDelivery();
    } catch (e) {
      settle(false);  // handler 的回复没送出去（事务提交失败、异常）：登记过的回调一律按未送达
      if (e instanceof Stop) {
        send(e.reply);
      } else {
        record['error_class'] = e instanceof Error ? e.constructor.name.slice(0, 48) : 'unknown';  // 不记消息，可能带出数据
        send({ status: 500, body: P.INTERNAL });
      }
    } finally {
      record['duration_ms'] = Date.now() - started;
      log(record);
      observeHttp(template, req.method, typeof record['status'] === 'number' ? record['status'] : 500, Date.now() - started);
    }
    return true;
  };
}

/** 指标端口上的唯一处理（LT-05 决定记录（续）第 5 条）：只服务 GET /metrics（路径逐字相等），别的方法 405、别的路径 404；
 *  免会话、不限流、不记访问日志、no-store。业务端口不服务 /metrics */
export function handleMetrics(req: IncomingMessage, res: ServerResponse): void {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if ((req.url ?? '') !== METRICS_PATH) {
    res.writeHead(404, { ...headers, 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'not_found' }));
    return;
  }
  if (req.method !== 'GET') {
    res.writeHead(405, { ...headers, 'content-type': 'application/json', allow: 'GET' });
    res.end(JSON.stringify({ status: 'method_not_allowed' }));
    return;
  }
  const body = render();
  res.writeHead(200, { ...headers, 'content-type': CONTENT_TYPE });
  res.end(body);
}

/** 单独的指标监听（src/main.ts 在 BFF_METRICS_PORT 上起）：只服务 GET /metrics */
export function createMetricsServer(): Server {
  const server = createServer(handleMetrics);
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  return server;
}

/** BFF 唯一的 HTTP 入口（src/main.ts）：表外路径一律 404（含 /metrics：指标只在单独的指标端口）；健康端点（LT-03，src/http/health.ts）在路由表之前应答 */
export function createShellServer(deps: ShellDeps, opts: { readyCacheMs?: number } = {}): Server {
  const handle = createShellHandler(deps);
  let lastReady: boolean | undefined;
  const ready = cachedReady(() => poolReady(deps.pool), opts.readyCacheMs, Date.now, (ok) => { lastReady = ok; });
  // 指标（LT-05）：连接池与就绪在采集时现读（就绪取最近一次 /readyz 的结果，不另查库）
  trackPool(() => deps.pool as unknown as PoolStats);
  trackReady(() => lastReady);
  const server = createServer((req, res) => {
    const started = Date.now();
    void handleHealth(req, res, ready).then((done) => (done ? true : handle(req, res))).then((handled) => {
        if (handled) return;
        res.writeHead(404, { 'content-type': 'application/problem+json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(P.NOT_FOUND);
        observeHttp('unmatched', req.method, 404, Date.now() - started);  // 表外路径：不记原始路径
    }).catch((e: unknown) => {
      // 兜底（内测前整改 P1）：处理链里任何未预期的异常都不能变成未处理的拒绝（那会让进程退出）；回统一的 500，
      // 日志只记错误类别，不记路径、请求头与请求体
      emit('error', { event: 'unhandled_request_error', exc_type: e instanceof Error ? e.name : typeof e });
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(500, { 'content-type': 'application/problem+json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(P.INTERNAL);
      } else if (!res.destroyed) {
        res.destroy();
      }
      observeHttp('unmatched', req.method, 500, Date.now() - started);
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  return server;
}
