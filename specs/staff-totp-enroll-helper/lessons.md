# 员工 TOTP 注册助手 · 经验、偏差与待人确认

2026-12-21。按 spec 方案 A（第六节全部已确认）实现 `tools/staff-enroll`。不改迁移、库函数与权限、packages/contracts、adapters、服务业务代码、evals；
不连接任何非一次性数据库；测试全部合成数据。

## 做了什么
- `tools/staff-enroll/staff_enroll.py`（标准库；qrcode 可选）：`new`、`reset`、`check`，另加 `shred`（见偏差 2）。
  TOTP 与 `platform.staff_totp` 同一公式（`struct.pack(">q", step)` 对应 `int8send`），核对前后各容 1 步、逐个常数时间比较。
- 脚本：`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`，`fchmod` 固定 0600（宽松的 umask 也一样）；`--force` 先删除再新建（不沿用旧文件权限，不跟随符号链接）。
  先写脚本再展示密钥：脚本写不了（已存在等）就不展示一个用不上的密钥。
- 脚本结构：`QUIET`、`ON_ERROR_STOP`、`ECHO none` → 核对执行者是超级用户或 BYPASSRLS → 关日志 → `\set` 账号 / 登录名 / 十六进制密钥 →
  预检（new：账号是 staff、没有凭据且登录名未占用；reset：已有凭据，给了 `--login` 时登录名对得上）→ `\prompt` 两次口令 → 服务端比较一致 →
  `staff_enroll` / `staff_reset` → `\unset password`、`\unset secret`。所有值经 psql 变量 `:'var'` 引用；账号、登录名先按 UUID 与 0020 的格式检查校验。
- 单测 55 条（`tools/staff-enroll/tests/`）；变异 18 条全部发现（`make staff-enroll-mutation`，含任务要求的改步长、改位数、去掉 0600、漏关日志、打印密钥）。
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
7. 两次口令不一致、预检不通过时脚本按 spec 用 `\quit` 结束，psql 退出码为 0（`\quit` 不带退出码）；屏幕上有“未执行”的提示。
   口令太短等库函数报错时 `ON_ERROR_STOP` 让 psql 以非零退出。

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
1. **执行者权限**：脚本里的 `SET log_statement` 等是超级用户参数。执行者只有 BYPASSRLS、不是超级用户时，需要 DBA 另授
   `GRANT SET ON PARAMETER log_statement, …`（PG15+），否则脚本在关日志那一步按 `ON_ERROR_STOP` 停下（不会带着日志继续）。staging 由谁执行、用什么角色，由人定。
2. 迁移 0020 用法注释与 `services/learning/README.md` 里的 `HISTFILE=/dev/null`（见经验第一条）是否顺手改正：README 可以在下一个文档 PR 改；
   迁移注释属于迁移文件，要改须另起 [NEEDS-HUMAN] PR。本 PR 只在 README 补了指向助手的一段，没有改原句。
3. 服务器若装了 `auto_explain`、`pgaudit` 之类会另记语句的扩展，脚本里的 `SET` 关不掉它们；staging 部署时由人核对没有装或已对执行者关闭。
4. 谁建凭据、何时发放（`specs/release-gate-sprint4/lessons.md` PR 4 待人确认 1）仍由人定；助手只是工具。
5. `docs/security/attack-surface.md` 与 `docs/security/pentest/scope.md` 没有“凭据建立路径”的列表（M3 只登记登录；scope.md 的函数表不含
   `staff_enroll` / `staff_reset`），所以没有补行。是否在 M3 或另立条目登记“凭据由人经本助手建立”，由人定（新条目编号要同步渗透测试 spec）。
6. spec 第六节 6：PR 前跑一次 security-reviewer 并把结论附在 PR 描述里——由提交 PR 的人（主会话）做，本任务没有跑。
