# 准入变化重算不接调度器：每日掌握对账已覆盖

2026-12-22。来源：`specs/pending-human-inventory/inventory.md` 第三节“把 admission-recompute 接入调度器”
（`specs/release-gate-sprint4/lessons.md` 待人确认 3）。没有单独的 spec：核实后不做原任务，只补测试、订正文档。

## 核实结果
- 原来的说法是“`admission-recompute` 接调度之前，准入降级不会立即反映到掌握与星图”。只有“立即”两个字成立：
  - 每日掌握对账 `mastery-sweep` 选人时包括全部有当前节点键掌握记录的学生（`learning/mastery/jobs.py` 的 `sweep_students`），
    不限于有新作答的；
  - 逐个学生重算全部单元，准入取“证据自身与题目当前登记里更严的那个”（`learning/mastery/store.py` 的 `stricter`）。
- 一次性库实测（`test_daily_sweep_covers_admission_change`，下架与退回待审各一例）：学生最近没有作答、也没有开着的复测任务，一道题被撤销准入，
  不跑 `admission-recompute`，只跑一轮对账，掌握就从“迁移”退回“稳定”；之后再按题重算没有新写入。
- 处理判据两边口径一致：退出、删除、没有有效同意的学生都不重算。

## 决定（用户经菜单确认）
- 不接调度器，时间表、白名单、签字骨架都不改，也就不多一个要签字的频率。
- `admission-recompute` 保留，用于要立即生效的时候手动跑（审核台执行准入后返回现成的命令）。

## 做了什么
- 上面那条测试，以及一条变异“对账不选有当前掌握记录的学生”（`make mastery-mutation` 库上组）。
  第一版测试没拦下这条变异：学生还有开着的复测任务，对账从“有开着的任务”那一路也会选到人；测试先删掉任务后才拦下。
- 订正 `specs/release-gate-sprint4/lessons.md` 两处、`specs/recompute-processing-gate/lessons.md` 一处，
  `services/learning/README.md` 与 `learning/jobs.py` 文件头各补一句。只改注释与文档，运行代码不变。
- 盘点清单是当日快照，不改。

## 适用条件
- 前提是对账真的每天在跑：staging 的 `mastery-sweep` 频率仍待人签字，没签之前对账不跑，这时要靠手动命令。
- 对账将来若改成只算有新作答的学生，准入变化就不再被覆盖；上面的测试会失败，届时要重新考虑接调度。
