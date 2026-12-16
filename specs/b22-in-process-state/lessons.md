# B22 · BFF 进程内状态落库 · lessons

## 进度
- 规格：zeemen/starbuddy#172（2026-12-15 合并）。
- **PR 1 · 近期登录查会话签发时间**（本 PR，`[NEEDS-HUMAN]`）：
  - 迁移 0079 草稿 `platform.auth_session_recent_login(text, interval)`：SECURITY DEFINER、STABLE，属主 `starbuddy_authz`，只授 BFF；
    会话有效口径同 `auth_session_resolve`，只认 `origin = 'otp'` 且账号是家长，签发时间在 `(auth_now() - 窗口, auth_now()]` 内才 true；
    不刷新 `last_seen_at`；窗口卡在 1 分钟到 1 小时，越界 22023。
  - BFF：`trust/proof.ts` 的 `RecentLogins` 与登录处的记录删除，删除确认改调 `recentLogin(ctx.q, token)`（窗口 `REAUTH_WINDOW_MS` = 10 分钟）。
  - 测试：库测试 `db/tests/79zx_auth_recent_login.sql`；79k 的“BFF 只能调用的 auth_ 函数个数”7 → 8；80 号攻击面登记；授权快照 +4 行；
    库变异 13 条（`DBMUT_FILTER=近期登录`）；BFF 单测改测调库的 SQL 与参数、只认明确的 true；
    集成测试把会话签发时间往前拨 11 分钟得 `REAUTH_REQUIRED`，再用共用库与密钥的第二个 BFF 实例确认成功（多实例一致）；BFF 变异 3 条。
  - 部署手册与核对清单（3.2、3.3、4.4 第 7 步，D2、3-7、4-12a）同步到 0079；`deploy/tests/test_runbooks.py` 同步。
- PR 1 已合并（zeemen/starbuddy#173）。
- **PR 2 · 连续使用提醒计时落库**（本 PR，`[NEEDS-HUMAN]`）：
  - 迁移 0080 草稿：`platform.auth_session` 加 `rest_since`、`rest_last`（同空同非空、后者不早于前者）；
    `auth_session_rest_touch(text, interval) RETURNS TABLE (since, now)` 与 `auth_session_rest_ack(text) RETURNS timestamptz`，
    SECURITY DEFINER、属主 authz、只授 BFF；只认有效的学生模式会话；规则照搬原 `restState`（停够建议休息时长或时钟倒退从头计，否则累计）；
    建议休息时长卡在 1–240 分钟；时钟用 `auth_now()`；不刷新 `last_seen_at`。
  - BFF：`MemoryRestStore`、`restState`、`restEnabled`、`ShellDeps.shell.rest` 注入点删除；路由改调 `restTouch` / `restAck`，按库返回的开始时间与现在算整分钟；
    `rest_reminder.single_instance` 从配置删除（再出现就拒绝加载），`main.ts` 的 `rest_reminder_disabled` 告警删除；所有环境都启用提醒。
  - 测试：库测试 `79zy_auth_rest.sql`；79k 的 auth_ 函数个数 8 → 10；80 号登记两个函数；授权快照 +8 行；库变异 22 条（`DBMUT_FILTER=提醒计时`）；
    BFF 单测（整分钟、阈值、调库 SQL 与参数、没有行返回 null）；集成测试直接拨会话表上的两个时间戳，并用第二个实例接着计；BFF 变异 4 条（新登记“提醒计时：”组）。
  - 部署手册与核对清单同步到 0080；渗透范围 3.2 节 158 → 160 个函数。
- PR 2 已合并（zeemen/starbuddy#174）。
- **PR 3 · 导出包暂存落库**（本 PR，`[NEEDS-HUMAN]`）：
  - 迁移 0081 草稿：表 `platform.export_package`（键是凭据的 sha256 摘要，不存明文凭据；`export_job_id` 唯一；包体 bytea 1 字节–8 MB；`attempts` 0–3、`claim_seq`、`claim_until`；最长暂存 1 小时且不超过导出任务自身的有效期），RLS 开启并强制、无策略，只经函数访问；
    进删除清单（delete，`student_id = $1`）、挂 `erasure_fence`；函数 `export_package_put / claim / finish`（SECURITY DEFINER、属主 authz、只授 BFF），`retention_purge_export_package`（只授调度器，洞察服务 `RETENTION_FUNCS` 加一项）；
    `put` 要求任务是本账号发起、已就绪、未过期且摘要对上；200 包、合计 64 MB 用咨询锁串行核对；`claim` 再核家长绑定、学生未删除、无已确认的删除申请；
    删除申请确认、家长解除关联时由触发器清除（解除关联只清这位家长的包）。
  - BFF：`ExportStore` 改为异步，缺省 `DbExportStore`；`MemoryExportStore` 与常量删除；下载路由的结算失败记 `outcome = 'error'`（不兜住）；删除确认处的清暂存改由库触发器负责。测试替身移到 `tests/fake-export-store.ts`，只供不连库的投递测试用。
  - 测试：库测试 `79zz_export_package.sql`；79q 种一包并核对冷静期内外；70、79p、80 号登记；授权快照 +34 行；库变异 35 条（`DBMUT_FILTER=导出暂存`）；
    BFF 集成测试新增第二个实例兑换第一个实例暂存的包（多实例一致）；BFF 变异“信任：导出”组 10 条全部被发现。
  - 部署手册与核对清单同步到 0081；渗透范围 3.2 节 160 → 168 个函数；攻击面 N5 改引库变异。

## 经验
1. 库测试 79k 断言“BFF 能调用的 `platform.auth_*` 函数恰好 N 个”：以后再给 BFF 加 auth_ 函数要同步改这个数，并在 80 号攻击面登记豁免理由。
2. 集成测试原来靠拨 BFF 的注入时钟（`now`）模拟“登录超过 10 分钟”；改为库判断后 BFF 时钟不起作用，要直接改会话行的 `created_at`（超级用户连接），用完拨回。
3. 单独跑“删除：发起 → …”这条集成用例（`--test-name-pattern`）会在日志断言 `export` 处失败，是原有的用例顺序依赖（日志来自前面的导出用例），
   改动前后一样；全量 `make bff-test` 通过。
4. 同一个测试库里 `auth.integration.test.ts` 会把 `platform.auth_now()` 换成可推进的时钟且不恢复，之后的测试文件看到的“库里现在”不一定是真实时间。
   拨会话表上的时间戳要以 `platform.auth_now()` 为准，不能用 `now()`（PR 2 的提醒计时集成测试单独跑通过、全量跑失败，就是这个原因）。
5. 测试里 `\set x '''...'''` 定义的变量已经带引号，再写 `:'x'` 会套两层引号（令牌变成带引号的字符串、哈希为空、静默不匹配），要写 `:x`。
6. BFF 变异按名字前缀挑测试文件（`tests/mutations.sh` 的 `star_run`），新前缀要先登记，否则只跑默认的星图测试，看起来全部“漏检”。
7. 同一条语句里先调 SECURITY DEFINER 函数再用子查询读表，子查询看到的是调用前的快照（库测试 79zz 的留存断言因此失败两次）；要先 `\gset` 取函数结果，再另起语句断言。
8. 表上的 8 MB CHECK 让集成测试造不出“合计超 64 MB”的大包；集成测试在 `before` 里临时删掉这条约束、`after` 删掉超限行再加回，库测试则用 7 个 8 MB 的包凑合计上限。
9. 只有一个兄妹关联时，“占用不核对学生”的库变异被账号核对挡住而漏检；补一条 gA→S2 的关联，让学生核对成为唯一拦截后能被发现。
10. 原来 BFF 内存存储上的 11 条变异（账号、绑定、删除、清除、1 小时、合计、排他、上限、接手、H6 学生）随实现移到库里，由库变异组覆盖；BFF 只留接线相关的 5 条新变异。
11. 渗透测试夹具 `db/pentest/fixtures.sql` 自检要求每张带 `student_id` 的个人层表覆盖每个学生；首次推送漏了新表，CI 的 `pentest-env-test` 失败。已给每个导出任务补一份合成暂存包。新增个人层表时要同步这个夹具，并本地跑 `make pentest-env-test`（`check-fast` 不含它）。

## 待人确认
1. **0079 与 BFF 镜像的先后**（默认：随 0075–0078 一起在部署手册第 4 节第 7 步执行）。迁移按顺序执行，0079 只能排在 0078 之后；
   而带本改动的 BFF 镜像在第 4 节先部署，所以从部署到第 7 步之间，删除的二次确认一律出错（500），其余接口不受影响。
   staging 首次部署没有真实用户，第 6 节走查在第 7 步之后，默认接受这段窗口。另一种做法是让 BFF 在函数不存在时按“需要重新登录”处理，
   但那样即使重新登录也确认不了，且会掩盖漏执行迁移，没有采用。
2. **0080 与 BFF 镜像的先后**（默认同第 1 条：随 0075–0079 一起在第 4 节第 7 步执行）。从 BFF 部署到第 7 步之间提醒接口返回 500，
   前端学生壳按“取不到”处理、不显示提醒条，其余页面照常。
3. **提醒计时没有留痕之外的用途**：两个时间戳只用于提醒，不进画像、不算计量时长；随会话整行由 0063 留存清理（失效后 30 天）与删除执行清掉。
   如果以后要用它做“使用时长”统计，属于新的数据用途，需另行确认。
4. **0081 与 BFF 镜像的先后**（默认同第 1 条：随 0075–0080 一起在第 4 节第 7 步执行）。从 BFF 部署到第 7 步之间创建导出一律出错（500）：导出任务在库里已提交、留作审计并计入每学生 24 小时 10 次，但包没有暂存、拿不到；其余接口不受影响。
5. **导出包进库**：包体是完整的个人数据，以 bytea 存在 `platform.export_package`，最长 1 小时，过期由留存清理删掉，送达即删；会进入数据库备份。备份的保留期与加密由数据库侧负责（B16“库外存储、备份”），本 PR 不改。是否接受导出包在 1 小时内出现在备份里，请定（默认接受）。
