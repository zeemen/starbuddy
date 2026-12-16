// 导出包的暂存（SIE-03 PR③，0035 platform.export_student_data）：库函数一次返回整包与一次性下载凭据（库里只存凭据的 sha256），
// 没有别的地方可以再取这份内容，所以 BFF 在下载前暂存它。
//
// 记在哪里：库表 platform.export_package（迁移 0081，specs/b22-in-process-state PR 3），BFF 只能经三个库函数访问，
// 每次调用一个以当前家长账号身份执行的短事务（withAccount）：
//   - platform.export_package_put(凭据, 任务, 学生, 包)：只收当前账号刚建、仍有效的导出任务的包；暂存最长 1 小时；
//     单包 8 MB、200 条、总量 64 MB 的上限在库里核对，超了返回 false（调用方回 503，不静默截断）；
//   - platform.export_package_claim(凭据, 任务, 学生)：兑换分两步（specs/export-download-voucher，PR 28 增量审查 N8），这一步只“占用”
//     （同一凭据同时只放行一个；占用 2 分钟后视为已释放；每张凭据最多占用 3 次）；凭据、任务、学生、当前账号都对上，
//     仍是有效绑定家长、学生未删除且没有已确认的删除请求才返回；
//   - platform.export_package_finish(凭据, 占用序号, 是否写完)：响应写完（commit）才作废；写出失败或连接中途断开（release）解除占用，
//     凭据在原有效期内可再用；次数用完即作废。
// 删除请求二次确认、家长解除绑定时，库里的触发器清掉对应的暂存；过期的由定时任务的保留期清理删除。
// 原来记在进程内（多实例时只有发起导出的实例能兑换、重启后凭据作废）；现在多实例、重启后都能兑换。
import type { Pool } from 'pg';
import { withAccount } from '../metering/db.ts';

export interface ExportEntry { jobId: string; studentId: string; accountId: string; body: string }

/** 释放的结果：released 可再兑换；released_final 次数用完、已作废；stale 这次占用已不是当前占用（超时被接手、条目已过期或被清掉），什么也没改 */
export type ReleaseOutcome = 'released' | 'released_final' | 'stale';

/** 一次占用：commit / release 只有第一次调用生效 */
export interface ExportClaim {
  body: string;
  /** 这是这张凭据的第几次占用（1 起） */
  attempt: number;
  /** 响应已写完：作废凭据（即使这次占用已超时被接手，包已送达过一次） */
  commit(): Promise<void>;
  /** 没写完：解除占用；次数用完时等于作废 */
  release(): Promise<ReleaseOutcome>;
}

export interface ExportStore {
  /** 暂存；超过上限返回 false */
  put(downloadRef: string, entry: ExportEntry): Promise<boolean>;
  /** 占用：都对上、未过期、当前没有有效占用、次数未用完才返回；否则 null（调用方一律同一个 404） */
  claim(downloadRef: string, match: { jobId: string; studentId: string; accountId: string }): Promise<ExportClaim | null>;
}

const OUTCOMES: ReadonlySet<string> = new Set(['released', 'released_final', 'stale']);

/** 库里的暂存（0081）：每次调用以发起家长的账号身份开一个短事务 */
export class DbExportStore implements ExportStore {
  readonly #pool: Pool;
  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async put(downloadRef: string, entry: ExportEntry): Promise<boolean> {
    return withAccount(this.#pool, entry.accountId, async (c) => {
      const { rows } = await c.query<{ ok: boolean }>('SELECT platform.export_package_put($1, $2, $3, $4) AS ok',
                                                      [downloadRef, entry.jobId, entry.studentId, Buffer.from(entry.body, 'utf8')]);
      return rows[0]?.ok === true;
    });
  }

  async claim(downloadRef: string, match: { jobId: string; studentId: string; accountId: string }): Promise<ExportClaim | null> {
    const row = await withAccount(this.#pool, match.accountId, async (c) => {
      const { rows } = await c.query<{ body: Buffer; attempt: number; claim_seq: number }>(
        'SELECT body, attempt, claim_seq FROM platform.export_package_claim($1, $2, $3)', [downloadRef, match.jobId, match.studentId]);
      return rows[0];
    });
    if (!row) return null;
    const finish = (delivered: boolean): Promise<string> => withAccount(this.#pool, match.accountId, async (c) => {
      const { rows } = await c.query<{ outcome: string }>('SELECT platform.export_package_finish($1, $2, $3) AS outcome',
                                                          [downloadRef, row.claim_seq, delivered]);
      return rows[0]!.outcome;
    });
    let done = false;
    return {
      body: row.body.toString('utf8'),
      attempt: row.attempt,
      commit: async () => {
        if (done) return;
        done = true;
        await finish(true);
      },
      release: async () => {
        if (done) return 'stale';
        done = true;
        const outcome = await finish(false);
        return OUTCOMES.has(outcome) ? (outcome as ReleaseOutcome) : 'stale';
      },
    };
  }
}
