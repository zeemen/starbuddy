// 讲评课会话的功能开关（specs/stage-lesson-session ③b-4b；做法同 src/practice/features.ts）。
// 打开时注册两条学生端路由（src/http/lesson-routes.ts）；关闭时不注册，与表外路径同一个 404。
// 打开方式：STARBUDDY_LESSON=lesson，只在 dev / test 生效；其余环境（含 staging）设了就拒绝启动（main.ts）：
// 插件契约 1.1.0 已于 2026-11-29 签字（specs/contract-v1.1-signoff）；staging 打不打开由 specs/stage-lesson-staging PR 2 另行决定。
import { isLocalEnv, type RunEnv } from '../http/config.ts';

export const LESSON_FEATURE = 'lesson';

/** 解析开关；dev / test 以外设了直接抛错（调用方拒绝启动），没设则关闭 */
export function parseLessonFeature(env: RunEnv, raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return false;
  if (!isLocalEnv(env)) throw new Error('STARBUDDY_LESSON 只在 dev / test 可用（插件契约 1.1.0 签字、讲评课内容与页面落地之前 staging 以上一律关闭）');
  if (raw.trim() !== LESSON_FEATURE) throw new Error(`STARBUDDY_LESSON 只认 ${LESSON_FEATURE}`);
  return true;
}
