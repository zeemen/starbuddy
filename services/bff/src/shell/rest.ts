// 连续使用提醒（spec 第 10 节）：学生会话连续使用 N 分钟（配置，默认 40）后，壳顶部出现提醒条，建议休息 M 分钟；只提醒不锁定。
// 计时以服务端为准，前端只负责显示，不写 localStorage。连续使用计时只用于提醒，不是计量的“有效时长”。
//
// 记在哪里：会话表上的两个时间戳（迁移 0080，specs/b22-in-process-state PR 2），由库函数维护：
//   - platform.auth_session_rest_touch(令牌, 建议休息时长)：停够建议休息时长或时钟倒退从头计，否则累计；返回开始时间与现在；
//   - platform.auth_session_rest_ack(令牌)：学生点“知道了”，从现在起重新计。
// 两个函数只认有效的学生会话，时钟用库里的 platform.auth_now()；多实例、重启后计时连续（原来记在进程内，只能单实例）。
// 阈值（连续分钟数）不进库：由 BFF 按配置把“开始时间到现在”的整分钟数与阈值比较。
import type { Query } from '../http/routes.ts';

export interface RestRule { continuousMinutes: number; breakMinutes: number }
export interface RestView { show: boolean; continuous_minutes: number; threshold_minutes: number; suggest_break_minutes: number }

const MIN = 60_000;

/** 开始时间到现在的整分钟数（不足 1 分钟舍去；时钟异常时按 0） */
export function restView(sinceMs: number, nowMs: number, rule: RestRule): RestView {
  const minutes = Math.max(0, Math.floor((nowMs - sinceMs) / MIN));
  return { show: minutes >= rule.continuousMinutes, continuous_minutes: minutes,
           threshold_minutes: rule.continuousMinutes, suggest_break_minutes: rule.breakMinutes };
}

/** 一次壳内请求：累计或从头计。不是有效的学生会话时返回 null */
export async function restTouch(q: Query, sessionToken: string, rule: RestRule): Promise<RestView | null> {
  const { rows } = await q<{ since: Date; now: Date }>(
    'SELECT since, now FROM platform.auth_session_rest_touch($1, make_interval(mins => $2))', [sessionToken, rule.breakMinutes]);
  const r = rows[0];
  return r ? restView(r.since.getTime(), r.now.getTime(), rule) : null;
}

/** 确认休息：从现在起重新计。不是有效的学生会话时返回 null */
export async function restAck(q: Query, sessionToken: string, rule: RestRule): Promise<RestView | null> {
  const { rows } = await q<{ since: Date | null }>('SELECT platform.auth_session_rest_ack($1) AS since', [sessionToken]);
  const since = rows[0]?.since;
  return since ? restView(since.getTime(), since.getTime(), rule) : null;
}
