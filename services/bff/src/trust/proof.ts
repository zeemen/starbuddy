// 信任界面的带密钥摘要与“近期登录”（SIE-03 PR③，安全审查 L1、H1；B22 PR 1 落库）。
//   - trustMac：用专用密钥 keys.trust（BFF_TRUST_SECRET）派生删除确认凭据、异议幂等键；与限流键、CSRF 令牌的密钥分开；
//   - recentLogin：删除的二次确认要求本会话在 10 分钟内经验证码登录过，否则要求重新登录。
//     近期登录就是“这个会话经验证码签发，签发时间在窗口内”，由库函数 platform.auth_session_recent_login（迁移 0079）回答：
//     会话无效、学生模式会话、超出窗口一律 false。多实例、重启后结果一致（原来记在进程内，specs/b22-in-process-state）。
//     时钟用库里的 platform.auth_now()，与会话其他函数一致。
//   - recentHandoff：学生本人删除的二次确认（B16 PR 2）要求本会话是 10 分钟内打开的学生模式（学生没有验证码登录）；
//     库函数 platform.auth_session_recent_handoff（迁移 0088）只认有效的学生模式会话。两个函数各认一类会话，不会串用
//     （学生模式会话不算家长的近期登录，家长会话也不算近期学生模式）。
import { createHmac } from 'node:crypto';
import type { Keys } from '../http/config.ts';
import type { Query } from '../http/routes.ts';

export const trustMac = (keys: Keys, label: string, value: string): string =>
  createHmac('sha256', keys.trust).update(`starbuddy-trust:${label}:${value}`).digest('hex');

/** 删除确认要求的登录新鲜度 */
export const REAUTH_WINDOW_MS = 10 * 60_000;

/** 本会话是否在 REAUTH_WINDOW_MS 内经验证码签发（库函数只回答是或否，不区分原因） */
export async function recentLogin(q: Query, sessionToken: string): Promise<boolean> {
  const { rows } = await q<{ fresh: boolean }>(
    'SELECT platform.auth_session_recent_login($1, make_interval(secs => $2)) AS fresh', [sessionToken, REAUTH_WINDOW_MS / 1000]);
  return rows[0]?.fresh === true;
}

/** 本会话是否是 REAUTH_WINDOW_MS 内打开的学生模式（学生本人删除的二次确认用；库函数只回答是或否） */
export async function recentHandoff(q: Query, sessionToken: string): Promise<boolean> {
  const { rows } = await q<{ fresh: boolean }>(
    'SELECT platform.auth_session_recent_handoff($1, make_interval(secs => $2)) AS fresh', [sessionToken, REAUTH_WINDOW_MS / 1000]);
  return rows[0]?.fresh === true;
}
