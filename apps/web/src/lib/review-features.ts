// 审核台 KGE-06 封测周修订支持的前端开关（specs/kge06-weekly-revision；做法同 src/monthly-plan/features.ts）。
// 默认关闭：关闭时导航不出现入口、两个页面一律 404（页面在读会话之前判断），不发任何请求——与开关打开前零差异。
// 后端是同名功能（services/learning/review_console/config.py 的 REVIEW_CONSOLE_FEATURES）：关着时接口不注册。前后端的开关由部署环境各自设置。
// 打开方式：STARBUDDY_REVIEW_FEATURES=tag_worklist,revision_preflight；只在 dev / test 生效；别的环境设了按关处理并记一条告警
// （specs/web-flag-misset-log：审核台的公共布局每次都读它，抛错会让整个审核台连登录页都打不开；后端同名开关仍拒绝启动）。只在服务端读。
type Env = Record<string, string | undefined>;

export const REVIEW_FEATURES = ['tag_worklist', 'revision_preflight'] as const;
export type ReviewFeature = (typeof REVIEW_FEATURES)[number];

// 每个进程只记一次。标记放 globalThis：Next 会把这个模块打进多个包（页面、server action），模块级变量各有一份
const NOTED = Symbol.for('starbuddy.review-features.ignored-noted');

/** 误设告警：标准错误一行 JSON，字段名用 BFF 与 Python 服务共用的 LOG_FIELDS；只写变量名，不写取值 */
function noteIgnored(): void {
  const g = globalThis as { [NOTED]?: boolean };
  if (g[NOTED]) return;
  g[NOTED] = true;
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'warning', service: 'web', event: 'flag_ignored',
                                 reason: 'env_not_allowed', detail: 'STARBUDDY_REVIEW_FEATURES' }));
}

/**
 * 没设（或为空）= 全关。环境不是 dev / test 而设了 → 按关并记一条告警，不抛错。
 * dev / test 里有不认识的名字 → 抛错（开发期显式报错，不静默忽略拼错的开关；与后端 parse_features 一致）。
 */
export function reviewFeatures(env: Env = process.env): ReadonlySet<ReviewFeature> {
  const asked = (env['STARBUDDY_REVIEW_FEATURES'] ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  if (asked.length === 0) return new Set();
  const run = env['STARBUDDY_ENV'] ?? '';
  if (run !== 'dev' && run !== 'test') { noteIgnored(); return new Set(); }
  const unknown = asked.filter((s) => !(REVIEW_FEATURES as readonly string[]).includes(s));
  if (unknown.length > 0) throw new Error(`STARBUDDY_REVIEW_FEATURES 有不认识的功能（只认 ${REVIEW_FEATURES.join(', ')}）`);
  return new Set(asked as ReviewFeature[]);
}

export const reviewFeatureEnabled = (f: ReviewFeature, env: Env = process.env): boolean => reviewFeatures(env).has(f);
