# 复核写出判分后立即重算掌握 · 实现记录

规格：`spec.md`（2026-12-05 用户经菜单选项确认，第九节四条均按默认）。一个 PR，`[NEEDS-HUMAN]`（掌握写入时机）。

## 一、实现要点

1. **触发点**（`learning/review_replace.py`）：
   - 锁原判分那一步一并读出学生、学科、作答 ID；
   - `replace_one` 返回（计数键，写出时的三元组 / 跳过时 None）；
   - `review_replace(..., engine=None)` 在每条写出（事务已提交）后，对那次作答调用 `after_ingest`。跳过与失败的不调用。
   - 入口本身抛错（读地图、证据失败等）只计一个 `failed`，不影响已写出的判分。单元重算的失败本来就由 `recompute` 吞下、返回 `failed`。
2. **命令行**（`learning/jobs.py`）：
   - 掌握配置的读取与校验（学科一致、合成配置只在 test）挪到分支之前，两个任务共用；
   - `review-replace` 一科都没配时引擎为 None，只写判分，`mastery` 为 `{}`；
   - 退出码另看 `mastery_failed_units`。
   - 命令行引擎用真实时钟、没有题型注入，与 `mastery-sweep` 相同。
3. **输出**：
   - `mastery` 是按学科的 `after_ingest` 计数（`units`、`written`、`unchanged`、`failed`、`skipped_no_config`、任务开关数等）；
   - `mastery_failed_units` 是各科 `failed` 之和。
   - 只有计数。
4. **调度器**：合成时间表与签字骨架的 `review-replace` 加 `env: [LEARNING_MASTERY_CONFIG_*]`，与 `mastery-sweep` 相同；白名单不变。

## 二、对已有测试的改动

- `test_review_replace.py`：两处“输出全是整数”的断言把 `mastery` 排除在外，并另断言没配置时 `mastery == {}`。
  - 改动原因：输出多了一个按学科的字典，口径没变。
- 调度器：
  - `test_config.py`：原断言 `review-replace` 没有附加变量，改为与 `mastery-sweep` 相同；
  - `test_runner.py`：原断言计划里 `review-replace` 不传掌握配置，改为与 `mastery-sweep` 的变量相同；
  - 原变异“review-replace 带上掌握配置”反过来，改为“不传掌握配置”。
  - 这三处是规格第九节 #3 的直接结果。

## 三、新增测试

- `services/learning/tests/test_review_replace_mastery.py`（一次性库，10 项），逐项覆盖：
  - 维持原判当轮推动 `understand` 并带注记，之后再算为 `unchanged`，第二轮不重算；
  - 当轮重算与“只写判分、之后对账”逐项一致（两个合成学生）；
  - 改判为“正确”当轮推动；
  - 不传引擎只写判分；
  - 跳过与失败不重算；
  - 没配的学科计 `skipped_no_config`；
  - 注入重算失败：判分仍写出，退出码 1，之后补上；
  - 入口抛错计失败；
  - 命令行带配置有计数、输出不含学生与作答 ID；
  - 配置学科不符与非 test 环境加载合成配置都拒绝；
  - 没配时不报错。
- 调度器 `test_db_e2e.py::test_review_replace_recomputes_mastery`：`--once review-replace` 同一轮写出判分与掌握记录，第二轮 `mastery` 为空。
  原来的“不传掌握配置也能跑”用例保留。

## 四、结果

- `make review-replace-mutation`：41 条全部被发现（新增 8 条，“也要求掌握配置”一条随代码改了匹配原文）。
- `make scheduler-test` 通过（266 项）。
- `make scheduler-mutation`：纯函数 109 条、库上 13 条全部被发现（新增库上 1 条，纯函数 1 条反转）。
- `make deploy-check` 通过。
- 学习服务全量 4398 项通过（2 项 xfail 与以前相同）；`make check-fast` 通过；`make check` 全量交给 CI 分片。

## 待人确认

（无新增。staging 里重算哪科，取决于哪科的掌握配置已经签字，与掌握对账相同。）
