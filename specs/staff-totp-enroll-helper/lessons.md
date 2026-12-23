# 员工 TOTP 注册助手 · 经验、偏差与待人确认

2026-12-21。按 spec 方案 A（第六节全部已确认）实现 `tools/staff-enroll`。不改迁移、库函数与权限、packages/contracts、adapters、服务业务代码、evals；
不连接任何非一次性数据库；测试全部合成数据。

## 做了什么
- `tools/staff-enroll/staff_enroll.py`（标准库；qrcode 可选）：`new`、`reset`、`check`，另加 `shred`（见偏差 2）。
  TOTP 与 `platform.staff_totp` 同一公式（`struct.pack(">q", step)` 对应 `int8send`），核对前后各容 1 步、逐个常数时间比较。
- 脚本：`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`，`fchmod` 固定 0600（宽松的 umask 也一样）；`--force` 先删除再新建（不沿用旧文件权限，不跟随符号链接）。
  先写脚本再展示密钥：脚本写不了（已存在等）就不展示一个用不上的密钥。
- 脚本结构（安全审查后，见文末一节）：`QUIET`、`ON_ERROR_STOP`、`ECHO none` → 核对执行者是超级用户 → 关日志 → 固定 `search_path` → 核对 TLS →
  `\set` 账号 / 登录名 / 十六进制密钥 →
  预检（new：账号是 staff、没有凭据且登录名未占用；reset：已有凭据，给了 `--login` 时登录名对得上）→ `\prompt` 两次口令 → 服务端比较一致 →
  `staff_enroll` / `staff_reset` → `\unset password`、`\unset secret`。所有值经 psql 变量 `:'var'` 引用；账号、登录名先按 UUID 与 0020 的格式检查校验。
- 单测 83 条（`tools/staff-enroll/tests/`；初版 55 条，安全审查后补到 83）；变异 39 条全部发现（初版 18 条 + 安全审查 21 条；`make staff-enroll-mutation`，含任务要求的改步长、改位数、去掉 0600、漏关日志、打印密钥）。
- 库上对拍 `db/tests/staff_enroll_tool.sh`（run.sh 末尾 source，与 race_sie.sh 同一做法），6 项断言：普通角色执行被拒、两次口令不一致不执行、
  口令太短库函数拒绝、new 后用助手算的码登录得令牌、同一码再登录得 NULL、reset 后新口令新码可登录旧口令不行；
  以及“库默认 `log_statement = 'all'` 时服务器日志里没有口令与密钥”（先核对日志里确有同节的其他语句）。手工验证过：去掉脚本里的
  `SET log_statement` 时这一条失败。
- 依赖：`requirements.lock`（qrcode 8.2，wheel 与 sdist 两个哈希；colorama 0.4.6 带 `sys_platform == "win32"` 标记、两个哈希）；
  `requirements-dev.lock` 引用它并加 pytest（哈希与 services/insight 的锁逐字相同）。`scripts/bootstrap-deps.sh` 加 `py_locked tools/staff-enroll`，
  CI 各组共用这个脚本装依赖，所以 `.github/workflows/check.yml` 不用改。`tools/dep-audit` 的锁文件清单加 `tools/*/requirements*.lock`；
  `tools/make-skip-check` 的目标清单加两个新目标。2026-12-21 查 PyPI 漏洞字段：qrcode 8.2、colorama 0.4.6 均无通告。
- Makefile：`staff-enroll-test`、`staff-enroll-mutation` 放进 learning-b 组（与 release-walkthrough、deploy-check、staging-mutation 这类部署 / staging 工具同组），
  缺依赖时非严格跳过、严格失败（口径同 kge-calibrate-test）。

## 偏差（相对 spec 与任务说明）
1. **库上对拍不用 `-v` 预置口令，改为从标准输入喂**：psql 的 `\prompt` 不看同名变量是否已设置，总会读输入；以 `-f` 执行脚本时它从标准输入读一行。
   测试从标准输入喂两次合成口令，走的就是真实的 `\prompt` 与“两次一致”路径。没有在脚本里加“`password` 已设置就不提示”的分支：
   那是只为测试存在的旁路，还会鼓励在命令行传口令（进 shell 历史与进程列表）。
2. **多一个子命令 `shred`**（任务说明的“可选 `--shred`：覆写后删除”）：脚本要在 `check` 之后、psql 执行时还在，删除只能在执行完之后单独做，
   所以做成子命令；只删以本助手标记行开头的文件。固态硬盘与写时复制文件系统上覆写不保证抹掉旧数据块，README 与输出都写明。
3. **`reset` 多一个可选 `--login`**：App 里的账户名需要一个标签；不给时用账号 UUID。给了时脚本另核对凭据的登录名与它一致（防止重置错人）。
4. **脚本多关两项抽样日志**（`log_min_duration_sample = -1`、`log_transaction_sample_rate = 0`，PG13+ 核心参数）：服务器若开了抽样，
   被抽中的语句会连同口令一起记下。迁移注释只列了三条，部署要求列了两条参数日志，这两项是补的。
5. **两次口令的比较在服务端做**（`SELECT :'password' = :'password_again' \gset`）：psql 没有客户端字符串比较。这条语句在关日志之后执行，
   与随后的 `staff_enroll` 一样只在本会话里出现口令；`pg_stat_activity` 在语句执行期间对超级用户可见，与调用库函数本身相同。
6. 测试目录用任务说明的 `tools/staff-enroll/tests/`（spec 第四节 2 写的是 `tools/staff-enroll/test_staff_enroll.py`）。
7. ~~两次口令不一致、预检不通过时脚本按 spec 用 `\quit` 结束，psql 退出码为 0~~ **已改（安全审查 9）**：每个中止分支改为一条必然失败、
   不含任何变量的语句 `DO $$BEGIN RAISE EXCEPTION '未执行：<固定原因>'; END$$;`，`ON_ERROR_STOP` 让 psql 以非零退出（PG16 实测退出码 3）；
   屏幕上是 `ERROR:  未执行：…`。口令太短等库函数报错时同样非零退出。相对 spec 的“`\quit` 结束”是有意偏离。

## 经验
- 迁移注释与部署要求里的 `HISTFILE=/dev/null` 写成了环境变量前缀，但 `HISTFILE` 是 **psql 变量**（`-v HISTFILE=/dev/null` 或 psqlrc 里 `\set`），
  环境变量是 `PSQL_HISTORY`。以 `-f` 执行脚本时 psql 本来不记交互历史，所以实际影响小；助手输出与 README 用
  `PSQL_HISTORY=/dev/null psql -X -v HISTFILE=/dev/null -f …`。迁移注释不改（不碰迁移），见待人确认 2。
- `\prompt` 以 `-f` 执行时读标准输入，在终端上就是键盘输入，会回显（spec 第六节 5 已知）。
- 以 root 跑 db-test 时 psql 以 postgres 身份运行，读不了 root 的 0600 脚本：测试里把脚本 chown 给 postgres（只在测试里）。
- qrcode 8.2 的 `print_ascii(tty=True)` 要求输出是终端，否则抛 `OSError`；助手在终端上用 ANSI 黑白底色（深浅主题都能扫），不是终端时用字符块。
  终端编码画不了块字符时降级为“二维码不可用，请手动录入”。
- qrcode 8.2 的 PyPI 元数据同时带 “BSD License” 与 “Other/Proprietary License” 两个分类器；发行包里的 LICENSE 是 BSD 三条款
  （另附从 pyqrnative 继承部分的 MIT 声明）。按 LICENSE 文本登记为 BSD-3-Clause，分类器的出入记在这里。
- 库上对拍每次 db-test 多约 1–2 秒（5 次 bcrypt cost 12）；db-mutation 每个变异都重跑 run.sh，全量多出的时间按变异数线性增加（分 12 片，每片约 +2 分钟量级）。

## 待人确认
1. **执行者权限**（安全审查 8 后）：脚本只认超级用户（`rolsuper`），只有 BYPASSRLS 的角色在任何含密钥的语句之前即被拒（不再靠
   `GRANT SET ON PARAMETER` 补权限：`auto_explain`、`pgaudit` 的参数装了扩展后也是超级用户参数，逐项授权容易漏）。staging 由谁执行、
   用哪个超级用户角色、该角色的连接是否只经 `sslmode=verify-full`，由人定。
2. 迁移 0020 用法注释与 `services/learning/README.md` 里的 `HISTFILE=/dev/null`（见经验第一条）是否顺手改正：README 可以在下一个文档 PR 改；
   迁移注释属于迁移文件，要改须另起 [NEEDS-HUMAN] PR。本 PR 只在 README 补了指向助手的一段，没有改原句。
   （2026-12-23：README 已改正。一次性库里用伪终端实测（psql 16）：环境变量 `HISTFILE=/dev/null` 不起作用，语句写进 `~/.psql_history`；
   `PSQL_HISTORY=/dev/null` 与 `-v HISTFILE=/dev/null` 单用或同用都不写。迁移 0020 的注释没有改，仍待人确认。）
3. 审计类扩展（安全审查 4 后）：脚本已在本会话 `SET auto_explain.log_min_duration = -1`、`SET pgaudit.log = 'none'`（超级用户可设；
   扩展没装时是占位变量，PG16 一次性库实测不报错），另关 `debug_print_parse / rewritten / plan`。仍关不掉的：pgaudit 的对象审计
   （`pgaudit.role` 配了审计角色时按对象授权记录，`pgaudit.log` 不管它）、`pg_stat_statements` 的语句文本（常量会归一成 `$n`，但仍建议核对）、
   其他第三方日志 / 审计扩展、操作系统层的抓包或会话录屏。staging 部署时由人核对这些没有装或已对执行者关闭；是否另加 `SET pgaudit.role = ''`
   由人定（本次只按审查意见加了五条）。
4. 谁建凭据、何时发放（`specs/release-gate-sprint4/lessons.md` PR 4 待人确认 1）仍由人定；助手只是工具。
5. `docs/security/attack-surface.md` 与 `docs/security/pentest/scope.md` 没有“凭据建立路径”的列表（M3 只登记登录；scope.md 的函数表不含
   `staff_enroll` / `staff_reset`），所以没有补行。是否在 M3 或另立条目登记“凭据由人经本助手建立”，由人定（新条目编号要同步渗透测试 spec）。
6. ~~spec 第六节 6：PR 前跑一次 security-reviewer 并把结论附在 PR 描述里。~~ **已处理（2026-12-21）**：安全审查无阻断、固定清单 6 项全部通过，9 条建议按用户决定全部改（见下节），结论附在 PR 描述里。

## 安全审查意见处理（2026-12-21，9 条全改）
安全审查：没有阻断项，固定清单 6 项全通过；9 条加固建议由人决定全部改。逐条如下（行号为改后的 `tools/staff-enroll/staff_enroll.py`）。
每条都有单测，并在 `mutations.py` 里加了对应变异（名字以条目号开头，21 个，全部被发现）；库上对拍 `db/tests/staff_enroll_tool.sh` 同步补断言。

1. **标准输出不是终端时拒绝展示密钥**：`cmd_new` 在生成密钥、写脚本**之前**判断 tty，不是终端且没加 `--allow-non-tty` 时退出码 2、
   什么都不展示、不写脚本（`--force` 时也不删旧脚本）。新参数 `--allow-non-tty` 显式放行（仍在标准错误提醒）。另加：展示中途失败
   （管道断开等）时删掉刚写的脚本再报错。单测与 db 对拍的调用都带 `--allow-non-tty`；db 对拍另验证不带时退出码 2、没有脚本。
   变异：“非终端照常展示密钥”“展示失败不删脚本”。
2. **连接要求 TLS**：README、脚本头注释与输出的第 2 步都写明连接串用 `sslmode=verify-full`（并给 `sslrootcert`）。脚本在关日志与固定
   `search_path` 之后、`\set secret` 与预检之前执行 `SELECT ssl OR pg_catalog.inet_server_addr() IS NULL AS sb_secure FROM pg_catalog.pg_stat_ssl
   WHERE pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid() \gset`（审查给的语句，名字按第 3 条加了限定），不满足按第 9 条中止。
   一次性库走 Unix socket，`inet_server_addr()` 为 NULL，实测通过。服务端只能核对“加密了”，证书校验只在客户端（`verify-full`），所以连接串不能省。
   单测核对语句原文、位置（关日志之后、任何含口令 / 密钥的语句与预检之前）与紧随的中止分支。变异：“去掉 TLS 核对”“TLS 不满足仍继续”。
3. **固定 search_path**：关日志的 SET 之后紧跟 `SET search_path = pg_catalog, pg_temp;`；`decode` 写成 `pg_catalog.decode`；口令比较与预检里的
   比较都写成 `OPERATOR(pg_catalog.=)`（类型为 text / uuid / 枚举，结果与裸 `=` 相同，db 对拍实测）；`search_path` 之前只有执行者核对
   （`pg_catalog.pg_roles`，同样用限定名）。函数调用原本就是 `platform.` 限定。单测：之后的 SQL 没有裸 `=`、没有未限定的 `decode(`。
   变异：“不固定 search_path”“decode 不限定”“口令比较用裸 =”。
4. **多关几项日志**：`LOG_OFF` 加 `debug_print_parse / rewritten / plan = off`、`auto_explain.log_min_duration = -1`、`pgaudit.log = 'none'`。
   在 PG16 一次性库（没装 auto_explain、pgaudit）上实测：五条都按占位变量接受、不报错；db 对拍整段脚本照常执行。待人确认 3 已更新。
   变异：“漏关 pgaudit”“漏关 auto_explain”“漏关调试打印”。
5. **写脚本处理短写与半截文件**：新函数 `write_all` 循环写到全部写完（写入 0 字节当错误）；`write_private` 里写入、fsync 任何异常
   （含中断）都先 `os.unlink(path)` 再抛。单测：`os.write` 每次只写 1 字节时脚本完整；写到一半出错、写入 0 字节、fsync 失败时没有残留文件、
   一行提示、退出码 2。变异：“短写不重试”“写失败不删半截文件”。
6. **`--force` 只覆盖本工具生成的脚本**：`--force` 时先用 `open_own_script`（与 shred 同一函数、同一口径）核对旧文件是普通文件、属于当前用户、
   以 `SCRIPT_MAGIC` 行开头，否则拒绝（退出码 2，文件原样）。单测：六种非本助手内容、别人的文件、目录、指向本助手脚本的符号链接都拒绝；
   文件不存在时照常新建。变异：“--force 覆盖任意普通文件”“不核对标记行”。
7. **shred 单次打开、报错不打回溯**：`cmd_shred` 只 `os.open(path, O_RDWR | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)` 一次，在同一个 fd 上
   `fstat` 核对 `S_ISREG` 与 `st_uid == os.getuid()`、读出并核对标记行，`lseek` 回开头覆写（`write_all`）、fsync、关闭后再 unlink。
   `O_NONBLOCK` 是补的：FIFO 不会让打开阻塞（随后被 `S_ISREG` 拒绝）。`main` 另捕获 `OSError`、`ValueError`（含 `UnicodeDecodeError`），
   打印一行“staff_enroll: 失败（类型：原因），未完成”、退出码 2，不打印回溯。单测：硬链接证明覆写的是同一个 inode、符号链接与别人的文件拒绝、
   只打开一次且不按路径另读、损坏的脚本（奇数位十六进制、非 UTF-8）与 fsync 失败只给一行提示。
   变异：“跟随符号链接”“不核对属主”“shred 按路径另读一次”“shred 不覆写”“出错打印回溯”。
8. **执行者只认超级用户**：执行者核对改为 `SELECT rolsuper AS sb_can_run FROM pg_catalog.pg_roles WHERE rolname OPERATOR(pg_catalog.=) current_user`；
   脚本注释、输出提示、README 都只写“超级用户”，不再说“或 BYPASSRLS”。db 对拍另建一个 `LOGIN BYPASSRLS` 的非超级用户角色，验证同样被拒、
   psql 非零退出、没有凭据。待人确认 1 已更新。变异：“执行者认 BYPASSRLS”。
9. **中止分支非零退出**：新函数 `abort_unless(var, reason, *before)` 生成 `\if :var` / `\else` / [`\unset …`] /
   `DO $$BEGIN RAISE EXCEPTION '未执行：<reason>'; END$$;` / `\endif`，原因是固定文字（函数拒绝含引号、ASCII 冒号、`$`、反斜杠、换行的原因），
   五处中止（执行者、TLS、两处 new 预检或一处 reset 预检、两次口令）都用它，脚本里不再有 `\quit`。偏差 7 已改为“已改”。
   db 对拍：非超级用户、BYPASSRLS、两次口令不一致、账号不是 staff、reset 时没有凭据、已有凭据再跑 new，psql 退出码都非零且没有建（或改动）凭据。
   变异：“中止用 \quit（退出码 0）”。

没能完全按建议做的地方：无。两处比建议多做的：第 1 条展示中途失败时删脚本；第 7 条打开时加 `O_NONBLOCK`，并把 `--force` 的核对与 shred 合成一个函数。
TLS 核对的语句在审查原文基础上给 `pg_stat_ssl`、`inet_server_addr`、`pg_backend_pid` 与 `=` 加了 `pg_catalog` 限定（它在固定 search_path 之后，语义不变）。
