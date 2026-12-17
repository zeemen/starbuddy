# 档案页阻断记录守卫关 JIT · 规格

- 状态：**方案由用户指定（2026-12-17，“起草 AF 的迁移改动，给守卫函数关 JIT”）**。规格与实现同一个 PR，首行 `[NEEDS-HUMAN]`；
  迁移 0084 是草稿，由人先在副本演练再执行。
- 来源：`specs/kge-04-mastery-step2/lessons.md` 待人确认 AF；zeemen/starbuddy#184（档案页库上测试不再依赖计时）排查时发现。
- 依据：迁移 0037（`platform.profile_page_check_guard` 与 `profile_page_check` 的 BEFORE INSERT 触发器）；
  `services/learning/learning/mastery/profile.py`（`ProfilePages.ensure` 的时间预算，超时退回纯模板、不写库）；
  `services/learning/config/mastery/profile-page.synthetic.json`（`budget_ms`：会话开始 800、周报 5000）。
- 必停项：改迁移（CLAUDE.md）。不改授权、RLS、函数体、判分与掌握计算、人设。

## 一、问题

学习服务编译档案页时，一致性检查不过就写一条阻断记录（`platform.profile_page_check`）。这张表的守卫触发器查询：

- 两个 `jsonb_array_elements` 函数扫描按默认行数估算（100 × 50），再乘上对 `insight.claim` 的子计划，估算成本约 33 万；
- 超过 Postgres 默认 `jit_above_cost`（10 万），所以每次执行都 JIT 编译。

实测（本机，一次性 Postgres 16，EXPLAIN ANALYZE 以 `starbuddy_learning` 身份执行）：

| 项 | 耗时 |
|---|---|
| 守卫触发器（每次，同一后端、计划已缓存） | 25–28 ms |
| 单独 EXPLAIN ANALYZE 守卫查询：JIT（81 个函数，生成 + 优化 + 发射） | 合计约 30 ms |
| 同一查询的实际执行（不计 JIT） | 不到 1 ms |
| 外键检查、`erasure_fence` 触发器 | 0.02–0.12 ms |
| 新后端第一次 JIT（加载 `llvmjit.so` 与 `libLLVM-17.so.1`，约 118 MB） | 热缓存 16 ms，清页缓存后 94 ms |

这笔开销算在 `ensure` 的时间预算里。会话开始的预算是 800 ms；冷后端、慢磁盘或高负载时，阻断编译可能超时退回纯模板
（不写库，下次会话再编），阻断记录也就记不下来。#183 CI 上的偶发超时（等满放宽后的 10 秒）是同一条路径。

## 二、范围核对：只有这一条查询用 JIT

在学习服务全部库上测试上打开 `auto_explain`（记录嵌套语句），统计计划里有 JIT 的语句：

- 改前（`origin/main`，16 个一次性 Postgres 实例）：只有守卫这一条查询，5 次（5 个阻断用例各一次）；
- 改后：见 `lessons.md` 的验证一节。

所以只给这一个函数关 JIT，不动角色或连接级设置。

## 三、做法（迁移 0084）

```sql
ALTER FUNCTION platform.profile_page_check_guard() SET jit = off;
```

- 函数级设置只在函数执行期间生效，执行完恢复调用方的值；不影响学习服务的其他查询。
- 函数体、触发器、授权、RLS 不变；0037 的 `search_path` 设置保留（`ALTER FUNCTION … SET` 只增改这一项）。
- 回滚：`ALTER FUNCTION platform.profile_page_check_guard() RESET jit;`

不选的做法：

| 做法 | 不选的原因 |
|---|---|
| 给函数扫描写行数估算（子查询或带 `ROWS` 的辅助函数） | 要改函数体；子计划成本随 `insight.claim` 增长，估算仍可能再越线 |
| 角色或连接上关 JIT（`ALTER ROLE starbuddy_learning SET jit = off`、连接参数） | 影响学习服务的全部查询，范围过大；第二节表明别的查询不需要 |
| 调高服务器的 `jit_above_cost` | 是部署配置，不在仓库迁移范围；且影响全库 |

## 四、验收

1. `db/tests/79zzb_profile_check_jit.sql`：守卫函数的函数级设置含 `jit=off`，`search_path` 设置保留，触发器仍挂在这个函数上。
2. 变异“阻断守卫：重新允许 JIT”（`RESET jit`）被 79zzb 发现（`DBMUT_FILTER=阻断守卫`）；
   0037 原有的两条改写守卫函数体的变异（`pg_get_functiondef` 改写，定义里带着新设置）仍被发现。
3. `services/learning/tests/test_mastery_profile_db.py::test_block_record_guard_never_uses_jit`：
   在强制 JIT 的会话里（`jit_above_cost = 0`）以学习服务身份写一条阻断记录，`auto_explain` 以 NOTICE 发回嵌套语句的计划：
   外层 INSERT 用了 JIT（证明本机能 JIT、探测有效），守卫查询没用。没有 0084 时这条测试失败。
   本机 Postgres 没有 JIT 时非严格跳过、严格（`LEARNING_TEST_STRICT=1`）失败。
4. `make db-test`、`make learning-test` 通过；迁移最近八个逐个 down → up 通过（run.sh 已覆盖 0084）。

## 五、待人确认

1. 方案是否就是函数级关 JIT（默认：是，用户已指定）。
2. 0084 与 0037 一起在副本演练（0037 本身仍是草稿，见 kge-04 第二步 lessons AE）。演练时可在副本上以 `starbuddy_learning`
   身份 `EXPLAIN (ANALYZE)` 一条阻断记录 INSERT，核对“Trigger profile_page_check_guard”的耗时回到 1 ms 量级。
