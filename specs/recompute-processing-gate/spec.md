# 按题重算与地图版本重算也过处理判据

状态：2026-12-21 起草并确认——两条重算都加判据；撤销验证任务维持不拦。

## 背景
LT-06 把“能不能处理这个学生”下沉到库层判据 `platform.student_processing_allowed`（迁移 0059：档案存在、未删除、未退出内部测试、有有效同意）。学习服务的写入入口与掌握对账（`mastery/jobs.py:27-43` 的 `sweep_students`）已经按它过滤，但还有两条重算路径没过滤：
- `recompute_item`（`services/learning/learning/mastery/recompute.py:350-366`）：题目准入变化后由 `admission-recompute` 任务调用（`mastery/jobs.py:48`），按 `platform.attempt` 取做过这道题的全部学生，逐个重算掌握。
- `recompute_map`（同文件 369 起）：地图版本切换时重算涉及旧版本的学生。目前仓库里没有生产调用方，只有测试调用，但它是发布流程预留的入口。

所以已退出、已删除或没有有效同意的学生，在题目准入变化后仍会被重算掌握，写个人层（未成年人数据）。来源：`specs/launch-lt06-internal-test-ops/lessons.md` 待人确认 11；盘点清单 `specs/pending-human-inventory/inventory.md` 第三节。

同一条待人确认还提到“取消验证任务未加判据”。`mastery_routes.py:64-65` 已写明撤销验证任务按设计不拦（撤销只会减少处理，也是洞察服务事务回滚时的补偿，拦了会留下开着的任务），本任务维持这个设计，只在 lessons 里记为已定。

## 做什么
1. `recompute_item` 与 `recompute_map` 选学生时，判据函数可用就加 `platform.student_processing_allowed(...)` 过滤。写法照抄 `sweep_students`：`processing.available` 判断，`processing.FILTER_SQL` 拼条件，不改原查询的排序与去重。判据函数不在（0059 未执行）时与现在逐字节一致。
2. 被过滤掉的学生不重算、不写任何行；计数里另记 `skipped_not_allowed`（按学生计）。`admission-recompute` 与地图重算的输出因此多一个计数键，其他计数口径不变。
3. 测试（合成数据、一次性库）：
   - 准入变化后，允许的学生照常重算，已退出 / 已删除 / 没有有效同意的学生不重算、掌握行不变，计数记 `skipped_not_allowed`；
   - `recompute_map` 同上；
   - 判据函数不在时行为不变（与现有测试一致）；
   - `admission-recompute` 命令行跑一遍，输出含新计数。
4. 变异 2–3 条：去掉 `recompute_item` 的过滤、去掉 `recompute_map` 的过滤、过滤条件写反，都要被发现。
5. 文档：`launch-lt06-internal-test-ops/lessons.md` 待人确认 11 标已处理（重算两条已加判据；撤销验证任务按设计不拦）；`learning/processing.py` 文件头列出的入口补上这两条；新建本任务 lessons。

## 不做
- 不改迁移、判据函数、RLS 与权限（只用 0059 已授给学习服务角色的函数）。
- 不改掌握算法、证据权重、门槛与 BKT 参数；不改重算范围的其他口径（哪些单元、哪些题）。
- 不改撤销验证任务的行为；不改契约。
- 不把 `admission-recompute` 接进调度器（另一条，频率要人签字）。

## 必停判断
这次改的是“掌握计算对哪些学生运行”，不改计算本身。但它在掌握计算的代码路径上，按从严口径，PR 首行写 [NEEDS-HUMAN]，并在描述里说明算法与参数没有改动。

## 验收
- 上面的测试与变异全部通过、全部被发现；`make learning-test`、`make check-fast` 通过；严格模式 `CONTRACT_STRICT=1` 跑 learning-test。
- 判据函数不在时，现有的重算测试全部原样通过。
