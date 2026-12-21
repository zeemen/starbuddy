# 员工 TOTP 注册助手（审核台 staff 凭据）

规格：`specs/staff-totp-enroll-helper/spec.md`（方案 A，已确认）。经验与待人确认：同目录 `lessons.md`。

## 用途

审核台 staff 的凭据只能由人在库里调用 `platform.staff_enroll` / `platform.staff_reset` 建立（迁移 0020，不授任何应用角色）。
本助手替代迁移注释里的手工步骤：

- 在**执行人本机**生成 20 字节 TOTP 密钥（`secrets.token_bytes`），密钥不经过数据库会话；
- 在终端给教研的验证器 App 显示 base32 密钥（四个一组）、`otpauth://` 链接，装了 `qrcode` 时再画字符二维码；
- 写出一份**权限 0600** 的 psql 脚本：核对执行者是超级用户 → 关本会话的服务器日志 → 固定 `search_path` → 核对连接走了 TLS →
  预检账号 → 让教研本人在 `\prompt` 处输入两次口令，一致才调用库函数；任何一项不通过都以**非零退出码**中止（屏幕上有“未执行：…”）；
- `check`：执行 SQL **之前**核对 App 上的 6 位码与脚本里的密钥是否一致（只回答“一致 / 不一致”，不计登录失败次数）。

助手不连接任何数据库、不写日志、不读取任何真实凭据；口令不经过助手（不进它的输入、输出与文件）。
TOTP 参数与 `platform.staff_totp` / `staff_login` 相同：RFC 6238，HMAC-SHA1、30 秒、6 位，核对时前后各容 1 步。
发行方名称固定为 `StarBuddy-staging`（App 里能区分环境）。

## 本机运行

只用 Python 标准库即可运行；二维码要 `qrcode`（可选，锁在 `requirements.lock`，带哈希）：

```bash
python3 -m venv tools/staff-enroll/.venv
tools/staff-enroll/.venv/bin/pip install --require-hashes --only-binary=:all: -r tools/staff-enroll/requirements.lock
```

没装 `qrcode` 时 `new` 照常工作，提示“二维码不可用，请手动录入”。
在执行人自己的电脑上运行，不要在共享服务器、跳板机、录屏或屏幕共享中运行。

`new` / `reset` 要求**标准输出是终端**：重定向到文件、管道或日志时拒绝展示密钥（退出码 2），也不写脚本。
`--allow-non-tty` 显式放行，只用于自动化测试（单测与 `db/tests/staff_enroll_tool.sh`）。展示中途失败（如管道断开）时脚本随即删除。

## 流程（staging，工程负责人执行，教研当面在场）

1. **生成**（新建凭据；staff 账号须已在 `platform.account` 里，`kind = staff`）：

   ```bash
   tools/staff-enroll/.venv/bin/python tools/staff-enroll/staff_enroll.py new \
     --login <登录名> --account <staff 账号 UUID> --out ~/staff-<登录名>.sql
   ```

   重置口令与密钥用 `reset --account <UUID> [--login <登录名>] --out <路径>`（`--login` 只用于 App 里的账户名，脚本另核对它与账号对得上）。
   登录名规则与 0020 的格式检查一致：小写字母开头，3–32 位小写字母、数字或 `_ . -`。脚本已存在时拒绝覆盖（确认旧脚本作废后加 `--force`）。
   `--force` 只删除**本助手生成的旧脚本**（与 `shred` 同一口径：普通文件、属于当前用户、以标记行 `-- staff-enroll-script v1` 开头），
   其他文件、目录、符号链接一律拒绝。写脚本时处理短写；写入或 fsync 失败时删掉半截文件。

2. **当面展示**：让教研用验证器 App 扫终端上的二维码，或手动录入 base32 密钥（类型“基于时间”、SHA1、6 位、30 秒）。
   **二维码就是密钥**：不拍照、不截图、不发消息；终端用完清屏。助手只把二维码画在终端上，不写图片文件。

3. **先 check 再执行 SQL**：

   ```bash
   tools/staff-enroll/.venv/bin/python tools/staff-enroll/staff_enroll.py check --script ~/staff-<登录名>.sql
   ```

   输入 App 上当前的 6 位码。“不一致”时让教研核对录入的密钥与手机时间（自动对时），不要执行脚本。

4. **执行脚本**（psql 不写历史文件，不读 `~/.psqlrc`）：

   ```bash
   PSQL_HISTORY=/dev/null psql -X -v HISTFILE=/dev/null -f ~/staff-<登录名>.sql \
     "host=<staging 主机> dbname=<库名> user=<超级用户> sslmode=verify-full sslrootcert=<CA 证书>"
   ```

   - **连接串必须带 `sslmode=verify-full`**（并给出 staging 的 CA 证书）：校验服务器证书与主机名，防止口令与密钥经明文或中间人连接送出。
     脚本另在服务端核对本连接走了 TLS（`pg_stat_ssl.ssl`，本机 Unix socket 也算通过），不满足就中止；证书是否校验只有客户端知道，所以连接串不能省。
   - 执行者须是**超级用户**（两张凭据表强制 RLS 且没有策略；关日志的参数，含 `auto_explain`、`pgaudit` 的，是超级用户参数）。
     只有 BYPASSRLS 的角色同样被拒；不满足时脚本在任何含密钥的语句之前停下。
   - 脚本先执行迁移 0020 注释里的三条 `SET`（`log_statement`、`log_min_error_statement`、`log_min_duration_statement`），
     再关参数日志与抽样日志（`services/learning/README.md` 部署要求）、`debug_print_parse / rewritten / plan`、
     `auto_explain.log_min_duration = -1`、`pgaudit.log = 'none'`（扩展没装时是占位变量，不报错），然后固定
     `search_path = pg_catalog, pg_temp`（之后的函数与比较都用 `pg_catalog.` / `platform.` 限定名），最后才出现口令与密钥。
   - 任何核对不通过（执行者、TLS、预检、两次口令不一致）时脚本执行一条必然失败的语句，psql 以**非零退出码**结束，库里不会建凭据。
   - 口令由**教研本人**在提示处输入两次（至少 12 位、不超过 72 字节）。psql 的 `\prompt` **会回显**，执行人回避屏幕；两次不一致则不执行。
   - 迁移注释里写的 `HISTFILE=/dev/null` 是 psql 变量（`-v HISTFILE=/dev/null`），作为环境变量前缀不起作用；环境变量是 `PSQL_HISTORY`。
     以 `-f` 执行时 psql 本来就不记交互历史，这两项是兜底。不要用 `-v password=…` 之类在命令行传口令（会进 shell 历史与进程列表）。

5. **脚本用完删除**：

   ```bash
   tools/staff-enroll/.venv/bin/python tools/staff-enroll/staff_enroll.py shred --script ~/staff-<登录名>.sql
   ```

   `shred` 只删本助手生成的脚本：只打开一次（不跟随符号链接），在同一个文件描述符上核对普通文件、属主与标记行，覆写随机字节、fsync 后再删除；固态硬盘、写时复制文件系统与备份里可能仍有旧数据块，脚本不要放在会同步或备份的目录里。

谁建凭据、何时发放仍由人定（`specs/release-gate-sprint4/lessons.md` PR 4 待人确认 1）。

## 测试

全部合成数据（规则 8），不连任何非一次性数据库（规则 9）：

- `make staff-enroll-test`：单测（`tests/`）；`make staff-enroll-mutation`：变异测试（`mutations.py`）。
  依赖按 `requirements-dev.lock` 装在 `tools/staff-enroll/.venv`（`bash scripts/bootstrap-deps.sh`）；缺依赖时非严格跳过、严格失败。
- 库上对拍在 `make db-test`（`db/tests/staff_enroll_tool.sh`）：助手写出的脚本在一次性库里执行（从标准输入喂两次合成口令），
  用助手算的当前码调 `platform.staff_login` 得到令牌、同一码再登录得 NULL；reset 换口令与密钥；库默认记所有语句时服务器日志里没有口令与密钥；
  执行者不是超级用户（含只有 BYPASSRLS）、两次口令不一致、预检失败时 psql 非零退出且没有建凭据；非终端且没加 `--allow-non-tty` 时拒绝、不留脚本。
- 文件读写失败、脚本内容损坏时只打印一行提示（退出码 2），不打印 Python 回溯。

## 依赖与许可证（规则 10）

| 包 | 版本 | 许可证 | 用途 |
|---|---|---|---|
| qrcode | 8.2（2025-05-01） | BSD-3-Clause（另含 pyqrnative 来源部分的 MIT 声明） | 终端字符画二维码（可选） |
| colorama | 0.4.6 | BSD-3-Clause | 只在 Windows 上由 qrcode 引入（环境标记），一并锁哈希 |
| pytest、pluggy、iniconfig、packaging、pygments | 与 `services/insight/requirements-dev.lock` 相同 | MIT（前三个）、Apache-2.0 或 BSD-2-Clause（packaging）、BSD-2-Clause（pygments） | 只用于测试 |

不装 qrcode 的 pillow / pypng 扩展。已知漏洞核对见 `tools/dep-audit`（已纳入 `tools/*/requirements*.lock`）。
