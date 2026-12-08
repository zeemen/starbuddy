// 点点课堂外入口的前端开关（specs/diandian-entry-intent PR 4；做法同 src/lesson/features.ts）。
// 默认关闭：关闭时点点面板仍是原来的占位（“点点正在准备中”），不渲染输入框、不发任何请求——与开关打开前零差异。
// BFF 侧是另一个同名开关（services/bff/src/entry/features.ts，STARBUDDY_ENTRY_INTENT=entry_intent）：关时 BFF 不注册路由。
// 打开方式：STARBUDDY_ENTRY_INTENT=entry_intent；只在 dev / test 生效，staging、pilot、生产一律关闭（话术人写人审、意图评测在 staging 跑过之前）。
// 只在服务端读，不进浏览器。
import { launchTier } from '../lib/launch-env.ts';

type Env = Record<string, string | undefined>;

export const ENTRY_INTENT_FEATURE = 'entry_intent';

export function entryIntentEnabled(env: Env = process.env): boolean {
  if (launchTier(env) !== 'local') return false;
  return (env['STARBUDDY_ENTRY_INTENT'] ?? '').split(',').map((s) => s.trim()).includes(ENTRY_INTENT_FEATURE);
}
