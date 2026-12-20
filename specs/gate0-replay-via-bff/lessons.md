# Gate 0 回放的计量经 BFF（w13 B06 ④）· 经验与待人确认

规格：`specs/gate0-replay-via-bff/spec.md`（方案 B，第六节其余五条按推荐默认，2026-12-20 确认）。
实现：`tools/e2e-cohort/e2e_cohort/bff_slice.py`、`checks.py` 的 `metering_via_bff`、`runner.py`、`evidence.py`（`bff_slice.csv`）。

## 经验

1. **切片放在基线全部断言之后**：BFF 以 `bff_app` 连库，而基线断言 `db_clients_only_learning_and_admin` 只允许学习服务登录角色与管理员
   （`test_e2e_cohort.py` 也逐字核对 `logged_users`）。切片在这条断言算完之后才起 BFF，自己另开一段连接日志，核对切片期间只有
   `bff_app`、学习服务登录角色与管理员，且 `bff_app` 确实连过。
2. **学习服务另起一个实例**：联调栈的学习服务是进程内 ASGI，连接池属于主事件循环，不能交给 uvicorn 线程里的另一个循环用；
   切片的学习服务按 `test_degradation.py` 的做法在线程里起（`lifespan = on`，自己建连接池，会话令牌 + 合成题面），适配器沿用联调栈的阿鸦进程。
3. **宵禁与计量时钟**：BFF 的开始诊断按 `platform.meter_guard_status` 的 `in_curfew` 判断（缺省 22:00–06:00 北京时间），联调在一天中任何
   时刻都可能跑（CI 在 UTC 14:00–22:00 正好落在宵禁里）。切片期间把一次性库的 `platform.meter_now()` 换成“北京时间当天 12:00”
   （同 `services/bff/tests/harness.ts` 的可推进时钟），结束时按 `pg_get_functiondef` 取出的原定义恢复；只在 `EphemeralPG` 的
   `starbuddy_test` 上做，函数已被别处替换过（不是 `now()`）就拒绝再改。
4. **放弃后同键重发开始是 409，不是重放**：预留已释放的幂等键，BFF 回 `409 KEY_FAILED_PREVIOUSLY`（“换新键重新开始”），这是设计口径；
   切片把它单列为 `start_key_refused`，并核对那一轮零新增。完成的会话同键重发开始才是重放（`idempotent-replayed: true`）。
5. **确定性**：自适应诊断在合成题面与固定答案下选题确定（每次运行 7 / 19 / 7 / 7 题），幂等键由固定标签派生，证据包只写计数与固定 ID；
   会话 ID、验证码、令牌不进结果。连跑 `make gate0-evidence` 与 `make e2e-cohort` 与样例逐字节一致。
6. **截图那一步的 `bff_app` 角色改成“已存在就沿用”**：切片先在同一一次性库上建了它，`starmap.seed_logins` 原来的 `CREATE ROLE` 会报重复；
   截图行为不变。
7. **从 `tools/e2e-cohort` 目录直接跑 `tests/`**：`test_selection_is_fixed_and_cross_target_is_unbound` 因导入不到 `learning` 包失败，
   改动前就如此（`make e2e-cohort` 从 `services/learning` 目录跑，26 条全过）；不是本任务引入的，未改。

## 待人确认

**已确认（2026-12-20）**：以下五条中的前四处偏差（1–4）全部接受，按现状实现，不改代码；第 5 条是 spec 第六节 4 的推荐默认，2026-12-20 已随 spec 确认。

1. **一次性库上临时替换 `platform.meter_now()`**：只在切片期间、只在测试库，结束即恢复（与 BFF 集成测试同一做法）。若希望不碰计量函数，
   替代办法是按当前时刻判断是否在宵禁、在宵禁里就跳过切片——但那样证据包随运行时刻变化，不再逐字节确定。目前按前者实现。
2. **作答模式在 BFF 诊断会话里的对应**（BFF 只能“对这道题答对 / 答错”，见 spec 第二节 1）：全对 = 每题答对；系统性缺口 = 会到“图象”为止、
   顶点式及以后答错（同 BFF 集成测试的合成学生）；刷同题 = 每题答对、同一步换新幂等键再交一次（BFF 认作重放）；提示依赖 = 每题答对
   （诊断会话没有提示等级字段，无从体现）；中断 = 开始后不答题即放弃。与基线回放里同名模式的含义不完全相同。
3. **订阅不经 BFF 路由开通**：切片学生的试点订阅由超级用户以 `starbuddy_bff` 角色、合成家长身份调 `meter_open_subscription` 开通
   （同 BFF 集成测试 `createFamily`）；预留、结算、释放才是经 BFF 的部分。
4. **缺 BFF 依赖时的口径**：`metering_via_bff` 标 skipped 并算通过、`bff_slice.csv` 只有表头、样例比对跳过；
   `LEARNING_TEST_STRICT=1`（`make … CONTRACT_STRICT=1`）时判失败。CI 各组按锁文件装全部依赖，切片在 CI 上会跑（`e2e-cohort` 多约 5 秒）。
5. **再练与复测不在切片里**（第六节 4 的推荐默认）：`meter_practice` 计次与复测票据的计量仍只由 `bff-test` 与 `db-test` 证明。
