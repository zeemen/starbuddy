// 考试记录删除后通知洞察服务的客户端（specs/sie-guardian-item-deletion 第九节第 1 条）：请求形状、只认 200 且形状对、失败一律 false
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { httpExamDeletedClient } from '../src/onboarding/exam-deleted.ts';

const S = '9a720000-0000-4000-8000-0000000000aa';
const G = '9a720000-0000-4000-8000-0000000000bb';

test('通知：带服务令牌与 actor，不跟随重定向；200 且条数合格才算成功', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown, headers?: Record<string, string>) => (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, ...(headers ? { headers } : {}) });
  }) as unknown as typeof fetch;
  const mk = (f: typeof fetch) => httpExamDeletedClient({ baseUrl: 'http://127.0.0.1:9/', token: 't'.repeat(40), fetchImpl: f });
  assert.equal(await mk(reply(200, { withdrawn: 2, settled: 1 })).notify(S, 'guardian', G), true);
  assert.equal(seen[0]!.url, 'http://127.0.0.1:9/internal/v1/exam-record/deleted');
  assert.equal(seen[0]!.init.method, 'POST');
  assert.equal((seen[0]!.init.headers as Record<string, string>)['authorization'], `Bearer ${'t'.repeat(40)}`);
  assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), { student_id: S, actor: { role: 'guardian', actor_ref: G } });
  assert.equal(seen[0]!.init.redirect, 'error');
  assert.ok(seen[0]!.init.signal instanceof AbortSignal, '带时限');
  assert.equal(await mk(reply(200, { withdrawn: 0, settled: 0 })).notify(S, 'student', G), true);
  assert.deepEqual(JSON.parse(String(seen[1]!.init.body)).actor, { role: 'student', actor_ref: G });
  for (const bad of [{ withdrawn: -1, settled: 0 }, { withdrawn: 1.5, settled: 0 }, { withdrawn: '1', settled: 0 }, { withdrawn: 1 }, null, [1, 2]]) {
    assert.equal(await mk(reply(200, bad)).notify(S, 'guardian', G), false, JSON.stringify(bad));
  }
  assert.equal(await mk(reply(404, { code: 'NOT_FOUND' })).notify(S, 'guardian', G), false);
  assert.equal(await mk(reply(202, { withdrawn: 0, settled: 0 })).notify(S, 'guardian', G), false, '只认 200');
  assert.equal(await mk(reply(401, { code: 'UNAUTHENTICATED' })).notify(S, 'guardian', G), false);
  assert.equal(await mk(reply(500, 'oops')).notify(S, 'guardian', G), false);
  assert.equal(await mk(reply(200, 'not json')).notify(S, 'guardian', G), false);
  assert.equal(await mk(reply(200, { withdrawn: 1, settled: 1 }, { 'content-length': '999999' })).notify(S, 'guardian', G), false, '超长回答不读');
  assert.equal(await mk((async () => { throw new Error('down'); }) as unknown as typeof fetch).notify(S, 'guardian', G), false);
  const before = seen.length;
  assert.equal(await mk(reply(200, { withdrawn: 0, settled: 0 })).notify('not-a-uuid', 'guardian', G), false);
  assert.equal(await mk(reply(200, { withdrawn: 0, settled: 0 })).notify(S, 'guardian', S.toUpperCase()), false);
  assert.equal(await mk(reply(200, { withdrawn: 0, settled: 0 })).notify(S, 'admin' as 'guardian', G), false);
  assert.equal(seen.length, before, '参数不合格时不发请求');
});

test('通知超时：按时限放弃，回 false', async () => {
  const hang = ((_u: string, init: RequestInit) => new Promise((_r, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
  })) as unknown as typeof fetch;
  const c = httpExamDeletedClient({ baseUrl: 'http://127.0.0.1:9', token: 't'.repeat(40), timeoutMs: 20, fetchImpl: hang });
  const keep = setTimeout(() => undefined, 5_000);  // AbortSignal.timeout 的计时器不挂住事件循环
  try {
    assert.equal(await c.notify(S, 'guardian', G), false);
  } finally {
    clearTimeout(keep);
  }
});
