// 点点课堂外入口的学生端路由（specs/diandian-entry-intent PR 3b；接口定义 openapi/entry.v0.yaml）。
// 挂在功能开关 entry_intent 上（src/entry/features.ts），默认关闭：关闭时不注册，与表外路径同一个 404。
// 只给学生本人（auth = student）：家长会话在任何查询之前 403；兄妹、另一户、不存在 404。
// 限流：每会话桶 entry.session.minute（config/auth.json）——每次请求都是一次模型调用，比讲评课的桶紧。不计量。
import { entryIntent, entryReferral, parseIntent, ENTRY_UNAVAILABLE, INVALID, type Reply } from '../entry/service.ts';
import type { Handler, Route } from './routes.ts';

const intent: Handler = async (ctx) => {
  const e = ctx.deps.entry;
  const out = (r: Reply) => ({ status: r.status, body: JSON.stringify(r.body) });
  if (!e?.learning) return out(ENTRY_UNAVAILABLE);
  ctx.note('route_group', 'entry');  // 日志只记路由模板与学生 ID 的哈希（server.ts），不记原文、意图、科目与知识点
  const input = parseIntent(ctx.body!);
  if (!input) return out(INVALID);
  return out(await entryIntent({ pool: ctx.deps.pool, learning: e.learning }, ctx.session!.accountId, ctx.params['student_id']!, input));
};

const referral: Handler = async (ctx) => {
  const e = ctx.deps.entry;
  const out = (r: Reply) => ({ status: r.status, body: JSON.stringify(r.body) });
  if (!e?.learning) return out(ENTRY_UNAVAILABLE);
  ctx.note('route_group', 'entry');
  return out(await entryReferral({ pool: ctx.deps.pool, learning: e.learning }, ctx.session!.accountId, ctx.params['student_id']!));
};

const RL = [{ bucket: 'entry.session.minute', dim: 'session' }] as const;
// “不是题目，想找人说说”单独一个桶：问题问得太快被挡住时，转介记录照样留得下
const RL_TALK = [{ bucket: 'entry_referral.session.minute', dim: 'session' }] as const;

export const ENTRY_ROUTES: readonly Route[] = [
  { method: 'POST', path: '/students/{student_id}/entry/intent', auth: 'student', csrf: 'session', body: true, ownTx: true, handler: intent,
    rateLimits: RL },
  { method: 'POST', path: '/students/{student_id}/entry/referral', auth: 'student', csrf: 'session', body: false, ownTx: true, handler: referral,
    rateLimits: RL_TALK },
];
