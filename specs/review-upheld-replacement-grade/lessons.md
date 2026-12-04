# 复核“维持原判”结案后写替代判分 · 实现记录

规格：`spec.md`（2026-12-04 用户“按默认，默认值都同意，开始实现”：第八节六条都按默认）。必停项：判分逻辑，PR 首行 `[NEEDS-HUMAN]`。

## 一、做了什么
- `services/learning/learning/review_replace.py`：
  - 查询：`review_task` 中 `source_kind = 'grade_result'`、`status = 'resolved'`、`resolution_code = 'upheld'`、有结案人，且原判分仍是当前判分（`superseded_by IS NULL`）；
    可按结案时间（`--since`）与学科（`--subject`）筛。
  - 逐条处理，一条任务一个事务（`learning_tx`，`SET LOCAL ROLE starbuddy_learning`），步骤：
    1. `SELECT … FOR UPDATE` 锁住原判分，再判跳过；
    2. `INSERT … SELECT` 照抄原判分写新行（`human_review_required = false`、`review_reasons = '{}'`、`source_request_id` = 任务 ID，不写维度行）；
    3. `UPDATE … SET superseded_by` 取代原判分。
  - 计数：`written`、`failed`、`candidates`、`skipped_superseded`、`skipped_not_pending`、`skipped_needs_review`、`skipped_verifier_boundary`、`skipped_appeal`。
- `services/learning/learning/jobs.py`：
  - 新子命令 `review-replace [--since] [--subject]`，不读掌握配置；
  - `exit_code` 另认 `failed`；
  - `main` 的错误前缀改成子命令名（原来一律写 `mastery-sweep:`，对掌握对账输出不变）。
- 测试：`services/learning/tests/test_review_replace.py`，13 条，库上，真实约束、触发器与结案函数。
  - 写出：逐列照抄、置信度不提升、无维度行、`source_request_id` = 任务 ID、原判分被取代、任务不动；
  - 重复与并发：再跑不重复写，两份并发只写一条；
  - 跳过：其他码、未结案、领取中、needs_review、验证器边界、原本不需复核、申诉（判分或任务原因）、已被取代；
  - 失败：非教研人员结案时库拒绝，整条回滚，退出码 1；
  - 筛选与命令行：`--subject`，命令行用法错误；
  - 道法端到端：经真实的再练读取层 `practice/store.load` 与 `queue.build`；
  - 掌握阈值：上下各一条。
- 变异：`services/learning/scripts/review_replace_mutations.py`，19 个，`make review-replace-mutation`，放进 `CHECK_GROUP_LEARNING_B`。
  它们覆盖规格第六节第 4 条的 8 个，另加：
  - verdict 不照抄；
  - 不跳过验证器边界；
  - 不跳过原本不需复核的；
  - 申诉只看判分原因；
  - 锁行后不判已取代；
  - 查询不排除已取代；
  - `--since` 不生效；
  - `--subject` 不生效；
  - 失败不影响退出码；
  - review-replace 也要求掌握配置；
  - `--since` 不要求时区。

## 二、与规格的出入（都不涉及迁移、契约、授权）
1. **“结案人不是教研人员”不在查询里排除**，而由库核对。
   - 原因：学习服务对 `platform.account` 没有 SELECT 授权（0002 只授给 authz、BFF），加授权属于必停的权限变更。
   - 现在的做法：查询只要求 `resolved_by_account IS NOT NULL`，结案人是不是教研人员由 0005 的 `check_supersede_target`（SECURITY DEFINER）核对。
     不是教研人员时库拒绝，这一条计 `failed`、事务回滚、退出码 1，下次跑还会再报。
   - 正常路径不会出现这种情况：结案函数只让在职教研人员结案；只有直接改库才会出现。
2. **新增跳过原因 `skipped_verifier_boundary`**（新发现，见第四节待人确认 1）。0005 的 `grade_verifier_boundary` 约束要求：
   `verifier_reason_codes` 非空的判分必须待复核，且带 `verifier_boundary_case`。所以照抄原因码、又去掉复核标记的新行写不进去。
   本任务不改判分内容，这类判分跳过并计数。
   道法判分不带验证器原因码，不受影响；受影响的是数学验证器边界、但有结论的判分（`needs_review` 的本来就跳过）。
3. **`review-replace` 没有 `--now`**：任务里没有任何按时钟判断的逻辑，`created_at` 由库写。
   给它加 `--now` 只会是摆设，所以不加；argparse 会拒绝这个参数（测试覆盖）。
4. **`skipped_superseded` 只在竞争时出现**：查询已排除已被取代的原判分。锁行后再判一次，只在两份任务并发、后一份等锁时计数。
   规格第三节第 4 条写的是“已处理过的任务自然不再命中”，两者一致。
5. **待复核、needs_review、边界、申诉这几类每次都会再计一次**：它们的原判分仍是当前判分。计数是“仍卡着的条数”，不是本次新增。
6. **改了 `Makefile`**（加变异目标、放进学习服务 B 组）：规格写“只改 `services/learning` 与本规格”，挂进 `make check` 只能改 Makefile。

## 三、核对
- **没有读者需要当前判分自带维度行**：`grade_dimension` 在产品代码里只有 `learning/store.py::_insert_grade` 写入。
  审核台详情（`review_task_detail`）按任务的 `source_id` 读原判分的维度，原判分不动。
  `tools/e2e-cohort` 只计数。BFF、洞察、知识服务、调度器都不读。
- **等价变异不列**：“去掉查询里的 `status = 'resolved'`”。0006 的 CHECK 规定结案码非空当且仅当 `resolved`，所以结案码条件已经蕴含它。
- **再练与掌握的规则、配置未改**：端到端用合成再练配置 `PC.SYNTHETIC`，掌握用合成签字配置（同 `test_mastery_db`）。
- **检查结果**：见 PR 描述（`make learning-test`、`make review-replace-mutation`、`practice-mutation`、`mastery-mutation`、`check-fast`）。

## 四、待人确认
1. **验证器边界、但有结论的判分**，以 `upheld` 结案后怎么办——**已定（2026-12-04，用户“验证器边界按默认跳过，先这样”）：跳过并计数**，即现在的实现；做法 a、b 留作以后再议。
   - 现状：原因码照抄就违反 `grade_verifier_boundary`，所以写不进去；
   - 做法 a：替代判分清空 `verifier_reason_codes`（复核人已确认结论）。这会改判分记录内容，属于判分口径，需要教研拍板；
   - 做法 b：迁移放宽约束，例如“被复核确认的替代判分”可以带原因码。属于迁移，必停。
2. 其余沿用规格第八节的默认，没有新增。
