-- 0084：档案页阻断记录守卫关 JIT（specs/kge-profile-check-jit；specs/kge-04-mastery-step2/lessons.md 待人确认 AF；方案由用户 2026-12-17 指定）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。
-- 依赖 0037（platform.profile_page_check_guard 与它的 BEFORE INSERT 触发器）。
--
-- 问题：守卫查询里两个 jsonb_array_elements 函数扫描按默认行数估算（100 × 50），再乘上对 insight.claim 的子计划，
--   估算成本约 33 万，超过 Postgres 默认 jit_above_cost（10 万）。于是学习服务每写一条阻断记录都要 JIT 编译约 80 个函数
--   （实测约 25–30 ms，查询本身不到 1 ms）；每个新后端第一次 JIT 还要加载 libLLVM（约 118 MB，冷缓存时更慢）。
--   这笔开销算在档案页编译的时间预算里（会话开始 800 ms，合成配置），冷后端上的阻断编译可能因此超时退回纯模板。
-- 做法：只给这个触发器函数加函数级设置 jit = off。函数级设置只在函数执行期间生效，执行完恢复调用方的值；
--   函数体、触发器、授权与 RLS 都不变；已有的 search_path 设置保留（ALTER FUNCTION … SET 只增改这一项）。
-- 不选的做法：
--   - 给函数扫描写行数估算：要改函数体；子计划成本随 insight.claim 增长，估算仍可能再越线；
--   - 在角色或连接上关 JIT（ALTER ROLE starbuddy_learning SET jit = off 或连接参数）：影响学习服务的全部查询，范围过大；
--     本仓库库上测试实测，学习服务全部用例里只有这一条查询用到 JIT（specs/kge-profile-check-jit 第二节）。
-- 回滚见 0084 down（RESET jit）。

ALTER FUNCTION platform.profile_page_check_guard() SET jit = off;
