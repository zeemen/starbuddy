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
- PR 3 · 导出包暂存：未开始。

## 经验
1. 库测试 79k 断言“BFF 能调用的 `platform.auth_*` 函数恰好 N 个”：以后再给 BFF 加 auth_ 函数要同步改这个数，并在 80 号攻击面登记豁免理由。
2. 集成测试原来靠拨 BFF 的注入时钟（`now`）模拟“登录超过 10 分钟”；改为库判断后 BFF 时钟不起作用，要直接改会话行的 `created_at`（超级用户连接），用完拨回。
3. 单独跑“删除：发起 → …”这条集成用例（`--test-name-pattern`）会在日志断言 `export` 处失败，是原有的用例顺序依赖（日志来自前面的导出用例），
   改动前后一样；全量 `make bff-test` 通过。
4. 同一个测试库里 `auth.integration.test.ts` 会把 `platform.auth_now()` 换成可推进的时钟且不恢复，之后的测试文件看到的“库里现在”不一定是真实时间。
   拨会话表上的时间戳要以 `platform.auth_now()` 为准，不能用 `now()`（PR 2 的提醒计时集成测试单独跑通过、全量跑失败，就是这个原因）。
5. 测试里 `\set x '''...'''` 定义的变量已经带引号，再写 `:'x'` 会套两层引号（令牌变成带引号的字符串、哈希为空、静默不匹配），要写 `:x`。
6. BFF 变异按名字前缀挑测试文件（`tests/mutations.sh` 的 `star_run`），新前缀要先登记，否则只跑默认的星图测试，看起来全部“漏检”。

## 待人确认
1. **0079 与 BFF 镜像的先后**（默认：随 0075–0078 一起在部署手册第 4 节第 7 步执行）。迁移按顺序执行，0079 只能排在 0078 之后；
   而带本改动的 BFF 镜像在第 4 节先部署，所以从部署到第 7 步之间，删除的二次确认一律出错（500），其余接口不受影响。
   staging 首次部署没有真实用户，第 6 节走查在第 7 步之后，默认接受这段窗口。另一种做法是让 BFF 在函数不存在时按“需要重新登录”处理，
   但那样即使重新登录也确认不了，且会掩盖漏执行迁移，没有采用。
2. **0080 与 BFF 镜像的先后**（默认同第 1 条：随 0075–0079 一起在第 4 节第 7 步执行）。从 BFF 部署到第 7 步之间提醒接口返回 500，
   前端学生壳按“取不到”处理、不显示提醒条，其余页面照常。
3. **提醒计时没有留痕之外的用途**：两个时间戳只用于提醒，不进画像、不算计量时长；随会话整行由 0063 留存清理（失效后 30 天）与删除执行清掉。
   如果以后要用它做“使用时长”统计，属于新的数据用途，需另行确认。
