// 只给不连库的 HTTP 层测试用（export-delivery.test.ts）：语义照库里的暂存函数（迁移 0081，db/tests/79zz_export_package.sql 覆盖）
// 写一个最小的进程内替身——占用 2 分钟后视为已释放、每张凭据最多占用 3 次、写完即作废、没写完解除占用。
// 生产代码只用 DbExportStore（src/trust/exports.ts）；这里不是第二份实现，只为在没有数据库时核对下载路由的结算口径。
import type { ExportClaim, ExportEntry, ExportStore, ReleaseOutcome } from '../src/trust/exports.ts';

export const CLAIM_HOLD_MS = 120_000;
const MAX_CLAIMS = 3;

interface Held extends ExportEntry { attempts: number; claimSeq: number; claimUntil: number }

export class FakeExportStore implements ExportStore {
  readonly #entries = new Map<string, Held>();
  readonly #now: () => number;
  /** 置为 true 时结算（commit / release）抛错，模拟库不可达 */
  failFinish = false;
  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  async put(downloadRef: string, entry: ExportEntry): Promise<boolean> {
    this.#entries.set(downloadRef, { ...entry, attempts: 0, claimSeq: 0, claimUntil: 0 });
    return true;
  }

  async claim(downloadRef: string, match: { jobId: string; studentId: string; accountId: string }): Promise<ExportClaim | null> {
    const e = this.#entries.get(downloadRef);
    const now = this.#now();
    if (!e || e.jobId !== match.jobId || e.studentId !== match.studentId || e.accountId !== match.accountId) return null;
    if (e.claimUntil > now) return null;
    if (e.attempts >= MAX_CLAIMS) {
      this.#entries.delete(downloadRef);
      return null;
    }
    e.attempts += 1;
    const seq = ++e.claimSeq;
    e.claimUntil = now + CLAIM_HOLD_MS;
    let done = false;
    const finish = (): void => {
      if (this.failFinish) throw new Error('synthetic finish failure');
    };
    return {
      body: e.body,
      attempt: e.attempts,
      commit: async () => {
        if (done) return;
        done = true;
        finish();
        if (this.#entries.get(downloadRef) === e) this.#entries.delete(downloadRef);
      },
      release: async (): Promise<ReleaseOutcome> => {
        if (done) return 'stale';
        done = true;
        finish();
        if (this.#entries.get(downloadRef) !== e || e.claimSeq !== seq) return 'stale';
        if (e.attempts >= MAX_CLAIMS) {
          this.#entries.delete(downloadRef);
          return 'released_final';
        }
        e.claimUntil = 0;
        return 'released';
      },
    };
  }
}
