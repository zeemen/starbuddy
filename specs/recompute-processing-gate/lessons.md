# 按题重算与地图版本重算也过处理判据 · lessons

规格：`specs/recompute-processing-gate/spec.md`（2026-12-21 确认：两条重算都加判据；撤销验证任务维持不拦）。

## 做了什么
- `services/learning/learning/mastery/recompute.py`
  - `recompute_item`：选人前 `processing.available(engine.pool)`（同 `mastery/jobs.py` 的 `sweep_students`，每次调用查一次）。
    判据可用时，原查询的 SELECT 列表多取一列 `platform.student_processing_allowed(student_id)`（`processing.FILTER_SQL`），
    FROM / WHERE / GROUP BY / ORDER BY 不变；循环里判据为假的学生跳过（不读证据、不重算、不写），记 `skipped_not_allowed`。
  - `recompute_map`：判据可用时把原 UNION 查询包成子查询 `SELECT u.s, platform.student_processing_allowed(u.s::uuid) FROM (…) u(s) ORDER BY 1`
    （写法同 `sweep_students`，外层按同一列 `ORDER BY 1`，排序与去重不变），判据为假的学生跳过并计数。
  - 判据不可用（迁移 0059 未执行）时两条查询与改动前逐字节一致：测试 `test_recompute_select_sql_unchanged_without_gate`
    用不连库的替身记录查询原文，与改动前的原文逐字比对。
- 文档：`learning/processing.py` 文件头入口列表、`learning/jobs.py` 文件头 admission-recompute 段、`services/learning/README.md`
  审核台准入段各补一句；`specs/launch-lt06-internal-test-ops/lessons.md` 待人确认 11 后补记已处理。
- 测试（`services/learning/tests/test_mastery_db.py` 末尾一节，一次性库、合成数据）：
  - `test_recompute_item_skips_students_not_allowed`：四名学生做同一道题（另各做一道自己的题），三名分别已退出、已执行删除、
    没有有效同意；撤销这道题的准入后按题重算：允许的学生写一条新记录，`students == 1`、`skipped_not_allowed == 3`，
    被跳过的三名学生掌握记录与复测任务的全部行（含历史）不变；`admission-recompute` 命令行（`learning/jobs.py`，合成执行记录）
    输出 `skipped_not_allowed == 3`；判据不可用（monkeypatch `processing.available`，同 `test_today_snapshot.py` 的模拟法）时
    四名学生都进重算、没有这个键。
  - `test_recompute_map_skips_students_not_allowed`：道法 Z1 → Z2 改名节点（N3 → N3R）上同样的四类学生；切换后地图重算：
    允许的学生得到 Z2 的记录，三名被跳过、行不变、`skipped_not_allowed == 3`；判据不可用时照旧进重算。
  - `test_recompute_select_sql_unchanged_without_gate`：见上。
- 变异（`services/learning/scripts/mastery_mutations.py` 库上组，`make mastery-mutation`）加 3 条：
  按题重算选人不过滤（去掉判据列）、地图重算选人不过滤、按题重算判据写反；都被发现。

## 计数口径
- `skipped_not_allowed` 按学生计（一名学生一次重算只计 1），**只在确实有学生被跳过时出现**：沿用 Counter 的现有风格
  （`students`、`written`、`failed` 等都是有才出现；调用方一律 `.get(key, 0)`）。admission-recompute 按学科把各题的计数相加，
  所以同一学生做过两道变化的题会在该学科计 2（与 `students` 现有口径一致：按题累加）。
- `students` 仍只计真正重算的学生，不含被跳过的；其他计数口径不变。

## 经验
- 已执行删除的学生，在判据不可用时也写不进去：迁移 0067 的删除封口在库里拒绝个人层插入（42501），重算记 `failed`。
  所以“判据不可用时行为不变”的测试里，已删除的学生断言的是“记录没变、`failed` 计数”，退出与无同意的学生才断言写出了新记录。
  判据可用后，已删除学生连这次失败的重算尝试也不再发生（不再读证据，也不再产生 failed 计数与失败日志）。
- 题目撤销准入后，只有两条作答的学生状态不一定退级（未准入证据只是封顶“稳定”），但掌握概率会变、会写新记录；
  测试按“写了一条新记录（当前记录 ID 变了）”断言，不按状态。
- 测试用例的合成准入执行记录（`release_record`）只追加；用例结束时在一次性库里以复制模式删掉，免得与同文件
  `test_admission_recompute_twice_same_since_writes_once` 的 since 窗口互相影响（顺序无关）。

## 偏差
- 判据可用性每次调用查一次（`processing.available`），与 `sweep_students` 相同，不是 HTTP 入口那样启动时查一次；
  两条重算都是批量任务，多一次轻量查询可以接受。
- 变异放在 `mastery-mutation`（库上组），没有放 `internal-v1-mutation`：新测试依赖 `test_mastery_db.py` 的合成地图与配置，
  而 `internal-v1-mutation` 不跑这个文件。
- 规格写“变异 2–3 条”，加了 3 条；地图重算的“判据写反”没有单独加（与按题重算同一写法，去掉过滤那条已覆盖地图路径）。

## 待人确认
- 本任务在掌握计算的代码路径上（改的是“对哪些学生运行”，不改证据权重、门槛、BKT 与复测调度），PR 首行按从严口径写 [NEEDS-HUMAN]。
- `admission-recompute` 仍未接进调度器（频率要人签字，规格“不做”）。
  （2026-12-22 经用户确认：不接，每日掌握对账已覆盖；见 `specs/admission-recompute-covered-by-sweep/lessons.md`。）
- `recompute_map` 仍没有生产调用方，接入发布流程时沿用本口径。
