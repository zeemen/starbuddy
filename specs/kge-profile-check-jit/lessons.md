# 档案页阻断记录守卫关 JIT · 实现记录

## 实现（迁移 0084 草稿）
- 只有一句 `ALTER FUNCTION platform.profile_page_check_guard() SET jit = off;`，回滚 `RESET jit`。
- 0037 原有两条改写守卫函数体的变异（`afr`，用 `pg_get_functiondef` 取定义再替换）不受影响：取出的定义带着 `SET jit TO 'off'`，
  `CREATE OR REPLACE` 后设置仍在。
- 行为测试放在学习服务的库上测试里，不放 `db/tests`：要看嵌套语句的计划，得靠 `auto_explain` 以 NOTICE 发回客户端，
  psql 脚本里的断言函数拿不到 NOTICE；`db/tests/79zzb` 只核对函数级设置（库变异测试只跑 `db/tests`，靠它发现“重新允许 JIT”）。

## 验证
- **JIT 统计**（`auto_explain`，记录嵌套语句，统计计划里有 JIT 的语句；脚本在会话临时目录，不入仓）：
  - 改前，`origin/main` 的学习服务全部库上测试（16 个一次性 Postgres 实例；工作树里没装适配器依赖，76 个端到端用例跳过）：
    只有守卫查询一条，5 次；
  - 改后，本分支学习服务全部用例（4483 passed、2 xfailed，含端到端）：0 次。
- **守卫耗时**（EXPLAIN ANALYZE，以 `starbuddy_learning` 身份，同一后端连写 4 条）：改前每次 25–28 ms；
  改后 0.13–0.5 ms（整条 INSERT 0.6–1.2 ms）。
- **红绿**：去掉 0084 时 `test_block_record_guard_never_uses_jit` 失败在“守卫查询用了 JIT”（外层 INSERT 用 JIT 的断言照常通过，
  说明探测有效）；加回后本文件 19 例全过。
- `make db-test`（`CONTRACT_STRICT=1`）：4007 项断言通过，最近八个迁移（0077–0084）逐个 down → up 通过。
- `make db-mutation DBMUT_FILTER=阻断守卫`：1 个变异被发现；`DBMUT_FILTER=掌握第二步：阻断记录`：4 个变异全部被发现。
- 其余见 PR 描述。

## 待人确认
- 见 spec 第五节：方案（用户已指定函数级关 JIT）；0084 与 0037 一起在副本演练。
