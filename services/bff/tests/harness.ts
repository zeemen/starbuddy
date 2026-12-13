// 集成测试夹具：连接 db/tests/pg-ephemeral.sh 起的一次性 Postgres（PGHOST 等环境变量），全部合成数据（CLAUDE.md 规则 8）。
//   - 登录角色 bff_app（只继承 starbuddy_bff）、scheduler_app（只继承 starbuddy_scheduler）
//   - 计量时钟：把 platform.meter_now() 换成读 bfftest.clock 的版本，只在测试库里做
//   - 已发布的测试额度配置 bfftest-plan@1（照抄种子 ch8-hypothesis@1）
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { LearningCall, LearningOutcome, LearningReplay } from '../src/metering/learning-client.ts';
import type { MeteringMetric, Metrics } from '../src/metering/metrics.ts';

export const HAS_DB = Boolean(process.env['PGHOST']);
export const CONFIG = 'bfftest-plan@1';
const DAY_MS = 86_400_000;
const BJ_OFFSET_MS = 8 * 3_600_000;
// 计量时钟的起点（specs/test-time-robustness）：取北京时间“前天”那一天的 00:00Z（即北京时间 08:00）。
// 原来写死 2026-10-15：建档时库按真实 now() 推算届别，而年级按计量时钟推算（platform.current_grade），真实时间过了下一个
// 9 月 1 日，两者就落在不同学年（九年级变八年级，诊断 422 NO_TARGETS），是日期炸弹。取“前天”让计量时钟（含测试里推到
// “次日清晨”）总在真实时间之前，且与真实时间同一学年；前天若属上一学年（今天是北京时间 9 月 1 日或 2 日），改取本学年的 9 月 1 日。
// 往后推进很多天的测试在 8 月底运行时仍可能跨学年，那些测试不看年级。
export function syntheticDayStart(nowMs: number = Date.now()): number {
  const today = Math.floor((nowMs + BJ_OFFSET_MS) / DAY_MS);  // 北京时间的日序号（从 1970-01-01 起）
  const t = new Date(today * DAY_MS);
  const year = t.getUTCMonth() >= 8 ? t.getUTCFullYear() : t.getUTCFullYear() - 1;  // 学年从 9 月 1 日起
  const schoolYearStart = Date.UTC(year, 8, 1) / DAY_MS;
  return Math.max(today - 2, schoolYearStart) * DAY_MS;
}
export const T0 = syntheticDayStart();
// T0 那一天（或往后 dayOffset 天）的北京时间 hh:mm，换成毫秒时间戳；用于宵禁等只看钟点的测试
export const atBeijing = (hh: number, mm: number, dayOffset = 0): number =>
  T0 + dayOffset * DAY_MS + (hh * 60 + mm) * 60_000 - BJ_OFFSET_MS;

export interface Harness {
  su: pg.Pool;
  bff: pg.Pool;
  scheduler: pg.Pool;
  clockMs: () => number;
  setClock: (ms: number) => Promise<void>;
  advance: (ms: number) => Promise<void>;
  close: () => Promise<void>;
}

let clock = T0;

// 合成内容版本的发布（只在一次性测试库）：先登记草稿，再以合成 staff 经 4-G 发布闸门的签字函数发布（迁移 0039）。
// 发布函数 pg_temp.syn_publish_content 定义在 db/seeds/dev/syn-publish-content.sql；pg_temp 函数只在一个会话里有效，所以定义与调用在同一条连接上。
export const SYN_PUBLISH_SQL = readFileSync(new URL('../../../db/seeds/dev/syn-publish-content.sql', import.meta.url), 'utf8');

/** 在一条连接上先定义合成发布函数，再执行 fn（用完断开，会话级函数不带回连接池） */
export async function withSynPublish<T>(su: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await su.connect();
  try {
    await c.query(SYN_PUBLISH_SQL);
    return await fn(c);
  } finally {
    c.release(true);
  }
}

/** 把某学科登记脚本登记的内容版本（有能力点、仍是草稿的）发布出来：一次性测试库里 BFF 才看得到这些能力点 */
export async function publishRegisteredContent(su: pg.Pool, subject: string): Promise<void> {
  await withSynPublish(su, (c) => c.query(`SELECT pg_temp.syn_publish_content(v.id) FROM platform.curriculum_version v
                                            WHERE v.status = 'draft'
                                              AND v.id IN (SELECT n.curriculum_version_id FROM platform.skill_node n WHERE n.subject = $1::platform.subject)`,
                                          [subject]));
}

/** 给还没有已发布课程版本的学科各登记并发布一份合成内容版本（nanjing / 2027 / 9 / bubian-2024 / 0.1.0） */
export async function publishSyntheticContent(su: pg.Pool, subjects: string[]): Promise<void> {
  await su.query(`INSERT INTO platform.curriculum_version (region, exam_year, grade, textbook_version, subject, content_version)
                  SELECT 'nanjing', 2027, 9, 'bubian-2024', s::platform.subject, '0.1.0'
                    FROM unnest($1::text[]) s
                   WHERE NOT EXISTS (SELECT 1 FROM platform.curriculum_version c WHERE c.subject = s::platform.subject AND c.status = 'published')
                  ON CONFLICT (region, exam_year, grade, textbook_version, subject, content_version) DO NOTHING`, [subjects]);
  await withSynPublish(su, (c) => c.query(`SELECT pg_temp.syn_publish_content(v.id)
                                             FROM platform.curriculum_version v
                                            WHERE v.subject::text = ANY ($1::text[]) AND v.region = 'nanjing' AND v.exam_year = 2027 AND v.grade = 9
                                              AND v.textbook_version = 'bubian-2024' AND v.content_version = '0.1.0' AND v.status = 'draft'
                                            ORDER BY v.subject`, [subjects]));
}

/** 考试安排的范围节点必须在已发布数学地图里、知识点层（迁移 0077，specs/sie-exam-scope）。测试用的合成节点 MATH.TRU.T1.A / B：
 *  同一学科只能有一个已发布版本，库里已有就在它上面追加（与星图 v1 测试同一做法），没有就建一个合成已发布版本 */
export const EXAM_SCOPE_NODES = ['MATH.TRU.T1.A', 'MATH.TRU.T1.B'] as const;
export async function ensureExamScopeNodes(su: pg.Pool): Promise<() => Promise<void>> {
  // 迁移 0077：考试安排的范围节点要在已发布的数学地图里。往已发布地图补两个合成知识点；没有已发布地图时临时建一份。
  // 返回的清理函数在本文件 after 里调用：删掉补的节点和临时地图，免得后面的测试文件以为“已有已发布地图”而不建自己的
  const c = await su.connect();
  let map: string | undefined;
  let created = false;
  try {
    await c.query('SET session_replication_role = replica');
    map = (await c.query<{ id: string }>(`SELECT id FROM kge.map_version WHERE subject = 'aya' AND status = 'published'`)).rows[0]?.id;
    if (!map) {
      map = randomUUID();
      created = true;
      await c.query(`INSERT INTO kge.map_version (id, subject, standard_year, version, status, published_at) VALUES ($1, 'aya', 2022, '0.0.6', 'published', now())`, [map]);
    }
    await c.query(`INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name) VALUES
                     ($1, 'MATH.TRU', 'domain', NULL, NULL, '（合成）领域 TRU'), ($1, 'MATH.TRU.T1', 'topic', 'MATH.TRU', NULL, '（合成）主题 TRU'),
                     ($1, $2, 'node', 'MATH.TRU.T1', 'kp', '（合成）考试范围节点 A'), ($1, $3, 'node', 'MATH.TRU.T1', 'kp', '（合成）考试范围节点 B')
                   ON CONFLICT DO NOTHING`, [map, ...EXAM_SCOPE_NODES]);
  } finally {
    await c.query('SET session_replication_role = origin');
    c.release();
  }
  return async () => {
    const d = await su.connect();
    try {
      await d.query('SET session_replication_role = replica');
      await d.query(`DELETE FROM kge.knowledge_node WHERE map_version_id = $1 AND (id = 'MATH.TRU' OR id LIKE 'MATH.TRU.%')`, [map]);
      if (created) await d.query('DELETE FROM kge.map_version WHERE id = $1', [map]);
    } finally {
      await d.query('SET session_replication_role = origin');
      d.release();
    }
  };
}

export async function setupHarness(): Promise<Harness> {
  const su = new pg.Pool({ user: 'postgres', max: 5 });
  await su.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bff_app') THEN
        CREATE ROLE bff_app LOGIN IN ROLE starbuddy_bff;
        CREATE ROLE scheduler_app LOGIN IN ROLE starbuddy_scheduler;
      END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS bfftest;
    GRANT USAGE ON SCHEMA bfftest TO starbuddy_authz;
    CREATE TABLE IF NOT EXISTS bfftest.clock (now timestamptz NOT NULL);
    GRANT SELECT ON bfftest.clock TO starbuddy_authz;
    CREATE OR REPLACE FUNCTION platform.meter_now() RETURNS timestamptz
      LANGUAGE sql STABLE SET search_path = pg_catalog AS $f$ SELECT now FROM bfftest.clock $f$;
  `);
  await su.query('DELETE FROM bfftest.clock');
  await su.query('INSERT INTO bfftest.clock VALUES ($1)', [new Date(T0)]);
  clock = T0;
  const { rows } = await su.query('SELECT 1 FROM platform.plan_config WHERE version = $1', [CONFIG]);
  if (rows.length === 0) {
    await su.query(`INSERT INTO platform.plan_config (version, note_code) VALUES ($1, 'bff_integration_test')`, [CONFIG]);
    await su.query(`INSERT INTO platform.plan_allowance (config_version, tier, resource_type, quantity, fair_use)
                    SELECT $1, tier, resource_type, quantity, fair_use FROM platform.plan_allowance WHERE config_version = 'ch8-hypothesis@1'`, [CONFIG]);
    await su.query(`INSERT INTO platform.plan_feature (config_version, tier, feature_code, value_code)
                    SELECT $1, tier, feature_code, value_code FROM platform.plan_feature WHERE config_version = 'ch8-hypothesis@1'`, [CONFIG]);
    await su.query(`UPDATE platform.plan_config SET status = 'published', published_at = now() WHERE version = $1`, [CONFIG]);
  }
  // 选科只能选已上线（有已发布课程版本）的学科：阿鸦、文砺。迁移 0039 起先登记草稿，再以合成 staff 经签字函数发布
  // （同 db/seeds/dev/star-map-synthetic.sql；数学须指向已发布地图，库里没有就建空的合成占位地图，发布后即撤下）
  await publishSyntheticContent(su, ['aya', 'wenli']);
  const bff = new pg.Pool({ user: 'bff_app', max: 40 });
  const scheduler = new pg.Pool({ user: 'scheduler_app', max: 5 });
  const setClock = async (ms: number) => {
    clock = ms;
    await su.query('UPDATE bfftest.clock SET now = $1', [new Date(ms)]);
  };
  return {
    su, bff, scheduler,
    clockMs: () => clock,
    setClock,
    advance: (ms: number) => setClock(clock + ms),
    close: async () => { await Promise.all([su.end(), bff.end(), scheduler.end()]); },
  };
}

export interface Family {
  guardian: string;
  household: string;
  students: { id: string; account: string }[];
}

// 一户家庭：家长建档，n 个孩子；由家长经函数开通订阅（与生产路径相同）。
// 基础会员（trial）固定 basic；试点（pilot_virtual）固定 PRO，家庭先进试点名单（名单只能由人工写入，这里用超级用户）
export async function createFamily(h: Harness, opts: { source: 'trial' | 'pilot_virtual'; children?: number }): Promise<Family> {
  const guardian = randomUUID();
  const household = randomUUID();
  await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'guardian')`, [guardian]);
  await h.su.query(`INSERT INTO platform.household (id, created_by_account) VALUES ($1, $2)`, [household, guardian]);
  if (opts.source === 'pilot_virtual') {
    await h.su.query(`INSERT INTO platform.pilot_household (household_id, cohort_code) VALUES ($1, 'bff_integration')`, [household]);
  }
  const students: Family['students'] = [];
  for (let i = 0; i < (opts.children ?? 1); i++) {
    const account = randomUUID();
    const id = randomUUID();
    await h.su.query(`INSERT INTO platform.account (id, kind) VALUES ($1, 'student')`, [account]);
    await h.su.query(`INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES ($1, $2, $3, 9, 'nanjing')`,
                     [id, account, household]);
    await h.su.query(`INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via)
                      VALUES ($1, $2, 'household_creator')`, [guardian, id]);
    const c = await h.bff.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.account_id', $1, true)", [guardian]);
      const { rows } = await c.query('SELECT platform.meter_open_subscription($1, $2) AS r', [id, opts.source]);
      if (rows[0].r.outcome !== 'opened') throw new Error('subscription not opened: ' + JSON.stringify(rows[0].r));
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    students.push({ id, account });
  }
  return { guardian, household, students };
}

export async function counters(h: Harness, studentId: string, resource: string): Promise<{ granted: number; reserved: number; settled: number }> {
  const { rows } = await h.su.query(
    `SELECT e.granted::int, e.reserved::int, e.settled::int FROM platform.entitlement e
       JOIN platform.subscription s ON s.id = e.subscription_id
      WHERE e.student_id = $1 AND e.resource_type = $2 AND s.status IN ('active', 'grace') AND s.source <> 'addon'
        AND platform.meter_now() >= e.period_start AND platform.meter_now() < e.period_end`, [studentId, resource]);
  return rows[0];
}

// 两个对账视图都为零行（设计文档 I1、I2）
export async function ledgerConsistent(h: Harness): Promise<boolean> {
  const { rows } = await h.su.query(`SELECT (SELECT count(*) FROM platform.entitlement_reconciliation)
                                          + (SELECT count(*) FROM platform.reservation_ledger_mismatch) AS n`);
  return Number(rows[0].n) === 0;
}

export async function reservationsByStudent(h: Harness, studentId: string): Promise<{ state: string; reserved_qty: number }[]> {
  const { rows } = await h.su.query(`SELECT state::text, reserved_qty::int FROM platform.usage_reservation WHERE student_id = $1`, [studentId]);
  return rows;
}

export function key(): string {
  return randomUUID();
}

export function gradeBody(studentId: string, itemRef = 'aya:synthetic-0301-07', text = '2(x-1)'): Record<string, unknown> {
  return {
    context: { subject: 'aya', student_ref: studentId, request_id: randomUUID(), locale: 'zh-CN' },
    attempt: { item_ref: itemRef, response: { text }, time_spent_ms: 30000 },
  };
}

// 假学习服务：按 key 记住首次成功的结果（学习服务的幂等），脚本决定每次调用的结果；
// 重放接口只查不执行：没有结果时封存 key，之后同 key 的原请求 409 IDEMPOTENCY_KEY_SEALED；学生或 usage_id 对不上时 404 但不封存
export class FakeLearning {
  calls: { method: string; key: string; usageId: string }[] = [];
  replays: { method: string; key: string; studentRef: string; usageId: string }[] = [];
  sealed = new Set<string>();
  busy = false;
  private done = new Map<string, LearningOutcome>();
  private owner = new Map<string, { studentRef: string; usageId: string }>();
  private script: (attempt: number, key: string) => LearningOutcome | Promise<LearningOutcome>;
  constructor(script: (attempt: number, key: string) => LearningOutcome | Promise<LearningOutcome> =
                () => ({ kind: 'success', status: 200, body: { verdict: 'correct' }, replayed: false })) {
    this.script = script;
  }

  setScript(script: (attempt: number, key: string) => LearningOutcome | Promise<LearningOutcome>): void {
    this.script = script;
  }

  lastBody: Record<string, unknown> | undefined;

  readonly call: LearningCall = async (method, body) => {
    this.lastBody = body;
    const ctx = body['context'] as { idempotency_key: string; usage_id: string };
    this.calls.push({ method, key: ctx.idempotency_key, usageId: ctx.usage_id });
    if (this.sealed.has(ctx.idempotency_key)) {
      return { kind: 'failure', status: 409, problem: { code: 'IDEMPOTENCY_KEY_SEALED', retryable: false } };
    }
    this.owner.set(ctx.idempotency_key, { studentRef: (body['context'] as { student_ref: string }).student_ref, usageId: ctx.usage_id });
    const prior = this.done.get(ctx.idempotency_key);
    if (prior) return { ...prior, replayed: true } as LearningOutcome;
    const attempt = this.calls.filter((c) => c.key === ctx.idempotency_key).length;
    const out = await this.script(attempt, ctx.idempotency_key);
    if (out.kind === 'success') this.done.set(ctx.idempotency_key, out);
    return out;
  };

  readonly replay: LearningReplay = async (method, key, studentRef, usageId) => {
    this.replays.push({ method, key, studentRef, usageId });
    const notFound = { kind: 'not_found' as const, problem: { code: 'REPLAY_NOT_FOUND', retryable: false } };
    if (this.busy) return { kind: 'busy' };
    const o = this.owner.get(key);
    if (o && (o.studentRef !== studentRef || o.usageId !== usageId)) return notFound;
    const prior = this.done.get(key);
    if (prior?.kind === 'success') return { kind: 'found', body: prior.body };
    this.sealed.add(key);
    return notFound;
  };

  callsFor(k: string): number {
    return this.calls.filter((c) => c.key === k).length;
  }
}

export class CountingMetrics implements Metrics {
  counts = new Map<MeteringMetric, number>();
  increment(name: MeteringMetric): void {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }
  get(name: MeteringMetric): number {
    return this.counts.get(name) ?? 0;
  }
}

export const SUCCESS: LearningOutcome = { kind: 'success', status: 200, body: { verdict: 'correct' }, replayed: false };
export const REJECTED: LearningOutcome = { kind: 'failure', status: 422, problem: { code: 'INVALID_REQUEST', retryable: false } };
export const UNAVAILABLE: LearningOutcome = { kind: 'unknown', reason: 'retryable 503 UPSTREAM_UNAVAILABLE' };
