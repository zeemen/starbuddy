# 由需要 bash 4.3 以上的脚本在开头 source（关联数组 declare -A、wait -n 等）。
# macOS 自带的 /bin/bash 是 3.2：有 Homebrew 装的新版 bash 就用它重新执行调用方脚本（参数原样传递）；
# 没有就打印“跳过”并以 3 退出，与“本机没有 Postgres”同一口径（Makefile 非严格模式算跳过，CONTRACT_STRICT=1 算失败）。
# 用法：. "$ROOT/scripts/require-bash43.sh"   （放在 cd 之前，保证 "$0" 仍是可用的相对或绝对路径）
# 新版 bash 不在下面两个位置时，可用 STARBUDDY_BASH=/路径/bash 指定。

if [ "${BASH_VERSINFO[0]}" -lt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -lt 3 ]; }; then
  if [ -z "${STARBUDDY_BASH_REEXEC:-}" ]; then  # 只换一次，候选 bash 版本也不够时不会来回重启
    for _b in ${STARBUDDY_BASH:-} /opt/homebrew/bin/bash /usr/local/bin/bash; do
      if [ -x "$_b" ]; then STARBUDDY_BASH_REEXEC=1 exec "$_b" "$0" "$@"; fi
    done
  fi
  echo "$0: 跳过（需要 bash 4.3 以上，当前是 ${BASH_VERSION}；macOS 可 brew install bash）"
  exit 3
fi
