// 点点课堂外入口意图判断的功能开关（specs/diandian-entry-intent PR 3b；做法同 src/lesson/features.ts）。
// 打开时注册一条学生端路由（src/http/entry-routes.ts）；关闭时不注册，与表外路径同一个 404。
// 打开方式：STARBUDDY_ENTRY_INTENT=entry_intent，只在 dev / test 生效；其余环境（含 staging）设了就拒绝启动（main.ts）。
// staging 开不开由人决定：前提是点点话术人写人审（规格书 4.15 现在全是占位）与意图评测在 staging 真实供应商上跑过（规格第五节）。
import { isLocalEnv, type RunEnv } from '../http/config.ts';

export const ENTRY_INTENT_FEATURE = 'entry_intent';

/** 解析开关；dev / test 以外设了直接抛错（调用方拒绝启动），没设则关闭 */
export function parseEntryIntentFeature(env: RunEnv, raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return false;
  if (!isLocalEnv(env)) throw new Error('STARBUDDY_ENTRY_INTENT 只在 dev / test 可用（点点话术人写人审、意图评测在 staging 跑过之前一律关闭）');
  if (raw.trim() !== ENTRY_INTENT_FEATURE) throw new Error(`STARBUDDY_ENTRY_INTENT 只认 ${ENTRY_INTENT_FEATURE}`);
  return true;
}
