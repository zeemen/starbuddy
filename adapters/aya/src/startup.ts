// 启动前的安全检查（与 adapters/zhixing/src/startup.ts 同一口径，specs/t5-tutoring 第三节）：不通过就拒绝启动。纯函数，main.ts 调用；错误信息只写原因，不含地址与令牌。
//
// 1. 路由客户端不走代理：Node 的全局 fetch 在 NODE_USE_ENV_PROXY（任何非空值）或 --use-env-proxy 打开时会按
//    HTTP(S)_PROXY 转发请求，服务间令牌与学生的话会经过代理。检测到就拒绝启动（命令行参数与 NODE_OPTIONS 都查）。
//    只在配了路由（AYA_ROUTE_URL 或 AYA_ROUTE_TOKEN）时查：没配路由的阿鸦不发任何请求，启动行为与原来一样。
// 2. 两个服务间令牌必须不同：AYA_ROUTE_TOKEN（适配器 → 学习服务）与 AYA_ADAPTER_SERVICE_TOKEN（平台 → 适配器）
//    相同时，任何一方泄露都能冒充另一方向，拒绝启动。

export const USE_ENV_PROXY_FLAG = "--use-env-proxy";

const hasProxyFlag = (args: readonly string[]) => args.some((a) => a === USE_ENV_PROXY_FLAG || a.startsWith(`${USE_ENV_PROXY_FLAG}=`));

/** 本进程的 fetch 是否会按环境变量走代理 */
export function envProxyEnabled(env: Record<string, string | undefined>, execArgv: readonly string[]): boolean {
  if ((env.NODE_USE_ENV_PROXY ?? "") !== "") return true;
  if (hasProxyFlag(execArgv)) return true;
  return hasProxyFlag((env.NODE_OPTIONS ?? "").split(/\s+/).filter(Boolean));
}

/** 返回拒绝启动的原因（中文，不含任何配置值）；null 表示可以启动 */
export function startupRefusal(env: Record<string, string | undefined>, execArgv: readonly string[]): string | null {
  if ((env.AYA_ROUTE_URL || env.AYA_ROUTE_TOKEN) && envProxyEnabled(env, execArgv)) {
    return "检测到 NODE_USE_ENV_PROXY 或 --use-env-proxy：模型路由调用不得经过代理";
  }
  const credential = env.AYA_ADAPTER_SERVICE_TOKEN;
  if (!credential) return "缺少 AYA_ADAPTER_SERVICE_TOKEN";
  if (env.AYA_ROUTE_TOKEN && env.AYA_ROUTE_TOKEN === credential) {
    return "AYA_ROUTE_TOKEN 与 AYA_ADAPTER_SERVICE_TOKEN 相同：两个方向必须用不同的令牌";
  }
  return null;
}
