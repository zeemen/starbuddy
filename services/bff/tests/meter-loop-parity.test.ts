// 计量过期与续期的分批循环有两份实现（specs/meter-loop-parity）：定时任务实际跑的是洞察服务的 _meter_loop，
// 本服务的 runExpiry / runRenewal 只有集成测试在用。两边照同一份用例表跑，任何一边改了规则，那一边就失败。
// 洞察服务那一边是 services/insight/tests/test_meter_loop_parity.py。不起库。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { runExpiry, runRenewal } from '../src/metering/jobs.ts';

interface Case { name: string; batch: number | null; returns: number[]; calls: number; total: number }
interface Table { default_batch: number; functions: { expire: string; renew: string }; cases: Case[] }
const table = JSON.parse(readFileSync(new URL('./meter-loop-cases.json', import.meta.url), 'utf8')) as Table;

/** 假连接池：依次返回 returns 里的条数；用完还来取就抛错（不返回 0，免得多取一次看不出来） */
function fakePool(returns: number[]): { pool: Pool; calls: { sql: string; args: unknown[] }[] } {
  const calls: { sql: string; args: unknown[] }[] = [];
  const pool = {
    query: async (sql: string, args: unknown[]) => {
      if (calls.length >= returns.length) throw new Error('用例表里的返回值已用完，循环没有停');
      calls.push({ sql, args });
      return { rows: [{ n: returns[calls.length - 1] }] };
    },
  };
  return { pool: pool as unknown as Pool, calls };
}

test('计量循环用例表：不为空、名字不重复、含不给批量的一条', () => {
  assert.ok(table.cases.length >= 8);
  assert.equal(new Set(table.cases.map((c) => c.name)).size, table.cases.length);
  assert.ok(table.cases.some((c) => c.batch === null));
});

for (const [job, run] of [['expire', runExpiry], ['renew', runRenewal]] as const) {
  test(`计量循环 ${job}：照共用用例表跑`, async () => {
    for (const c of table.cases) {
      const { pool, calls } = fakePool(c.returns);
      const total = c.batch === null ? await run(pool) : await run(pool, c.batch);
      assert.equal(total, c.total, c.name);
      assert.equal(calls.length, c.calls, c.name);
      for (const { sql, args } of calls) {
        assert.equal(/^SELECT (platform\.\w+)\(\$1\) AS n$/.exec(sql)?.[1], table.functions[job], c.name);
        assert.deepEqual(args, [c.batch ?? table.default_batch], c.name);
      }
    }
  });
}
