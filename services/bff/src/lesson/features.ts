// 讲评课会话的功能开关（specs/stage-lesson-session ③b-4b；做法同 src/practice/features.ts）。
// 打开时注册两条学生端路由（src/http/lesson-routes.ts）；关闭时不注册，与表外路径同一个 404。
// 打开方式：STARBUDDY_LESSON=lesson，在 dev / test / staging 生效；pilot、生产设了就拒绝启动（main.ts）。
// specs/stage-lesson-staging PR 2：插件契约 1.1.0 已于 2026-11-29 签字（specs/contract-v1.1-signoff），staging 照 signed_content 的口径开着——
// 签字的讲评课到位之前，阿鸦的已发布讲评课内容包为空，目录为空、打开一律“这节课打不开”。pilot 之前文案与真实讲评课须到位（规格第二节）。
import { launchFeatureEnv, type RunEnv } from '../http/config.ts';

export const LESSON_FEATURE = 'lesson';

/** 解析开关；dev / test / staging 以外设了直接抛错（调用方拒绝启动），没设则关闭 */
export function parseLessonFeature(env: RunEnv, raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return false;
  if (!launchFeatureEnv(env)) throw new Error('STARBUDDY_LESSON 只在 dev / test / staging 可用（真实讲评课与文案落地之前 pilot 以上一律关闭）');
  if (raw.trim() !== LESSON_FEATURE) throw new Error(`STARBUDDY_LESSON 只认 ${LESSON_FEATURE}`);
  return true;
}
