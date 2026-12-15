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
- PR 2 · 连续使用提醒计时：未开始。
- PR 3 · 导出包暂存：未开始。

## 经验
1. 库测试 79k 断言“BFF 能调用的 `platform.auth_*` 函数恰好 N 个”：以后再给 BFF 加 auth_ 函数要同步改这个数，并在 80 号攻击面登记豁免理由。
2. 集成测试原来靠拨 BFF 的注入时钟（`now`）模拟“登录超过 10 分钟”；改为库判断后 BFF 时钟不起作用，要直接改会话行的 `created_at`（超级用户连接），用完拨回。
3. 单独跑“删除：发起 → …”这条集成用例（`--test-name-pattern`）会在日志断言 `export` 处失败，是原有的用例顺序依赖（日志来自前面的导出用例），
   改动前后一样；全量 `make bff-test` 通过。

## 待人确认
1. **0079 与 BFF 镜像的先后**（默认：随 0075–0078 一起在部署手册第 4 节第 7 步执行）。迁移按顺序执行，0079 只能排在 0078 之后；
   而带本改动的 BFF 镜像在第 4 节先部署，所以从部署到第 7 步之间，删除的二次确认一律出错（500），其余接口不受影响。
   staging 首次部署没有真实用户，第 6 节走查在第 7 步之后，默认接受这段窗口。另一种做法是让 BFF 在函数不存在时按“需要重新登录”处理，
   但那样即使重新登录也确认不了，且会掩盖漏执行迁移，没有采用。
