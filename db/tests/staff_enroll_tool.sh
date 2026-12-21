# 员工 TOTP 注册助手的库上对拍（specs/staff-totp-enroll-helper 第四节 3）。由 run.sh 在全部 SQL 测试与其他检查之后 source，
# 用它的 psql_run、as_pg、$PGBIN、$WORK、$OUT、$ROOT、$DBTEST_PY。只在一次性库里执行（规则 9）；账号、登录名、口令都是合成的（规则 8）。
# 证明：助手写出的脚本在 psql 里能用（\prompt 两次口令、不一致不执行、执行者不够格不执行），助手算的 6 位码与 platform.staff_login 一致、
# 同一个码不能用两次，reset 脚本换掉口令与密钥；脚本关掉了本会话的语句日志（库默认 log_statement = 'all' 时，服务器日志里没有口令与密钥）。
# \prompt 跳不过去（psql 不看同名变量是否已设）：以 -f 执行脚本时 \prompt 从标准输入读一行，测试从标准输入喂两次口令，走的是真实路径；
# 脚本里不加“已设置就不提示”的测试分支（取舍见 specs/staff-totp-enroll-helper/lessons.md）。
SE_TOOL="$ROOT/tools/staff-enroll/staff_enroll.py"
SE_A=5e7e0000-0000-4000-8000-0000000000e1      # 合成 staff 账号
SE_LOGIN=tool.syn
SE_PW1=synthetic-tool-password-01
SE_PW2=synthetic-tool-password-02
se_fail() { echo "db-test: 失败（注册助手对拍：$1）"; exit 1; }
se_own() { if [ "$(id -u)" = "0" ]; then chown postgres "$1"; fi; }  # psql 以 postgres 身份读 0600 的脚本
se_run() { as_pg "$PGBIN/psql" -h "$WORK" -U "${SE_USER:-postgres}" -d starbuddy_test -X -q -f "$1" 2>&1; }  # 从标准输入读口令
se_code() {  # 助手按当前时间算的 6 位码（测试方独立于库计算；与 platform.staff_totp 对拍）
  "$DBTEST_PY" -B -c 'import sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import staff_enroll as s
print(s.totp(s.read_script_secret(Path(sys.argv[2])), s.time_step(time.time())))' "$ROOT/tools/staff-enroll" "$1"
}
se_login() {  # $1 口令 $2 码：以审核台后端的签字身份调登录，输出令牌（失败为空）。本会话不记语句（部署时签字登录角色同样关日志）
  printf '%s\n' "SET log_statement = 'none'; SET ROLE starbuddy_review; SELECT platform.staff_login('$SE_LOGIN', '$1', '$2');" | psql_run -tA
}
se_has_cred() { psql_run -tAc "SELECT count(*) FROM platform.staff_credential WHERE account_id = '$SE_A'" </dev/null; }

psql_run </dev/null -c "INSERT INTO platform.account (id, kind) VALUES ('$SE_A', 'staff')" >/dev/null || se_fail "建合成 staff 账号"
# 库默认记下所有语句：脚本必须先关掉本会话的日志，口令与密钥才不进服务器日志
psql_run </dev/null -c "ALTER DATABASE starbuddy_test SET log_statement = 'all'" >/dev/null
SE_NEW="$WORK/se_new.sql"
"$DBTEST_PY" -B "$SE_TOOL" new --login "$SE_LOGIN" --account "$SE_A" --out "$SE_NEW" >/dev/null 2>&1 || se_fail "new 失败"
se_own "$SE_NEW"
SE_HEX="$(sed -n "s/^\\\\set secret '\\([0-9a-f]*\\)'$/\\1/p" "$SE_NEW")"
[ "${#SE_HEX}" = "40" ] || se_fail "脚本里没有 20 字节的十六进制密钥"

# 执行者不够格（没有 BYPASSRLS 的普通登录角色）：在任何含密钥的语句之前停下
psql_run </dev/null -c "CREATE ROLE t_se_plain LOGIN" >/dev/null
out="$(printf '%s\n%s\n' "$SE_PW1" "$SE_PW1" | SE_USER=t_se_plain se_run "$SE_NEW")"
psql_run </dev/null -c "DROP ROLE t_se_plain" >/dev/null
case "$out" in *"执行者须是超级用户或 BYPASSRLS 角色，未执行。"*) ;; *) se_fail "普通角色执行脚本没有被拒：$out" ;; esac
[ "$(se_has_cred)" = "0" ] || se_fail "普通角色执行后建了凭据"
echo "ok - 注册助手：执行者不是超级用户或 BYPASSRLS 时脚本在含密钥的语句之前停下" >> "$OUT"

# 两次口令不一致：不执行
out="$(printf '%s\n%s\n' "$SE_PW1" "$SE_PW2" | se_run "$SE_NEW")"
case "$out" in *"两次口令不一致，未执行。"*) ;; *) se_fail "两次口令不一致没有拦下：$out" ;; esac
[ "$(se_has_cred)" = "0" ] || se_fail "两次口令不一致仍建了凭据"
echo "ok - 注册助手：两次口令不一致时脚本不执行" >> "$OUT"

# 口令太短：库函数拒绝，脚本出错退出
if printf '%s\n%s\n' "short-pw" "short-pw" | se_run "$SE_NEW" >/dev/null; then se_fail "口令太短时脚本仍成功退出"; fi
[ "$(se_has_cred)" = "0" ] || se_fail "口令太短仍建了凭据"

# 两次一致：建凭据；助手算的当前码能登录，同一个码再用得 NULL
out="$(printf '%s\n%s\n' "$SE_PW1" "$SE_PW1" | se_run "$SE_NEW")" || se_fail "执行 new 脚本失败：$out"
case "$out" in *"已建立审核台凭据。"*) ;; *) se_fail "new 脚本没有报告已建立：$out" ;; esac
[ "$(psql_run -tAc "SELECT login || ':' || encode(totp_secret, 'hex') FROM platform.staff_credential WHERE account_id = '$SE_A'" </dev/null)" = "$SE_LOGIN:$SE_HEX" ] \
  || se_fail "凭据的登录名或密钥与脚本不一致"
# 同一个码在登录前算好：两次登录用的是同一个码
code="$(se_code "$SE_NEW")"
tok="$(se_login "$SE_PW1" "$code")"
[[ "$tok" =~ ^[0-9a-f]{64}$ ]] || se_fail "用助手算的当前码登录没有得到令牌"
echo "ok - 注册助手：new 脚本建的凭据，用助手算的当前 6 位码登录得到令牌（与 platform.staff_totp 对拍）" >> "$OUT"
[ -z "$(se_login "$SE_PW1" "$code")" ] || se_fail "同一个码第二次登录也成功了"
echo "ok - 注册助手：同一个 6 位码第二次登录得 NULL" >> "$OUT"

# 已有凭据时再跑 new 脚本：不执行
out="$(printf '%s\n%s\n' "$SE_PW1" "$SE_PW1" | se_run "$SE_NEW")"
case "$out" in *"已有审核台凭据或登录名已被占用"*) ;; *) se_fail "已有凭据时 new 脚本没有拦下：$out" ;; esac

# reset：换口令与密钥；新口令 + 新密钥的码能登录，旧口令不行
SE_RESET="$WORK/se_reset.sql"
"$DBTEST_PY" -B "$SE_TOOL" reset --account "$SE_A" --login "$SE_LOGIN" --out "$SE_RESET" >/dev/null 2>&1 || se_fail "reset 失败"
se_own "$SE_RESET"
SE_HEX2="$(sed -n "s/^\\\\set secret '\\([0-9a-f]*\\)'$/\\1/p" "$SE_RESET")"
out="$(printf '%s\n%s\n' "$SE_PW2" "$SE_PW2" | se_run "$SE_RESET")" || se_fail "执行 reset 脚本失败：$out"
case "$out" in *"已重置审核台口令与密钥"*) ;; *) se_fail "reset 脚本没有报告已重置：$out" ;; esac
code="$(se_code "$SE_RESET")"
[ -z "$(se_login "$SE_PW1" "$code")" ] || se_fail "reset 后旧口令仍能登录"
[[ "$(se_login "$SE_PW2" "$code")" =~ ^[0-9a-f]{64}$ ]] || se_fail "reset 后新口令与新密钥的码不能登录"
echo "ok - 注册助手：reset 脚本换掉口令与密钥，新口令与新码可以登录、旧口令不行" >> "$OUT"

# 服务器日志：库默认记所有语句（本节开头设置），日志里确有本节的其他语句，但没有口令与密钥
psql_run </dev/null -c "SELECT 'se-log-marker'" >/dev/null
psql_run </dev/null -c "ALTER DATABASE starbuddy_test RESET log_statement" >/dev/null
grep -q "se-log-marker" "$WORK/pg.log" || se_fail "前提不成立：库默认的语句日志没有生效"
for s in "$SE_PW1" "$SE_PW2" "short-pw" "$SE_HEX" "$SE_HEX2"; do
  ! grep -qF "$s" "$WORK/pg.log" || se_fail "服务器日志里出现了口令或密钥"
done
echo "ok - 注册助手：库默认记所有语句时，执行脚本后服务器日志里没有口令与密钥" >> "$OUT"

psql_run </dev/null -c "DELETE FROM platform.staff_session WHERE account_id = '$SE_A';
  DELETE FROM platform.staff_credential WHERE account_id = '$SE_A'; DELETE FROM platform.account WHERE id = '$SE_A'" >/dev/null
rm -f "$SE_NEW" "$SE_RESET"
