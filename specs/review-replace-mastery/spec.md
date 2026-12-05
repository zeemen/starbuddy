# 复核写出判分后立即重算掌握 · 规格

状态：**已确认**（2026-12-05 用户经菜单选项确认，第九节四条均按默认）。
来源：
- `specs/review-replace-schedule/spec.md` 第五节“不做”第一条：`review-replace` 写出后立即重算掌握，另起；
- `specs/review-confirmed-mastery/spec.md`：复核确认的判分按 `review_confirmed_confidence` 推动掌握（PR 107 已合并）；
- 用户 2026-12-05：“已合并，按建议起草下一个规格”。

依据：
- KGE-04 第二步写入层 `learning/mastery/recompute.py`：`after_ingest`（判分、诊断落库后同步重算这次作答涉及的单元）、
  `recompute_item`（准入变化后按题重算，`learning.jobs admission-recompute` 调用）——都是“一个单元一个事务、咨询锁串行、算法不改”的已有入口；
- `learning/review_replace.py` 与 `learning/jobs.py` 的 `review-replace` 子命令；
- 调度器 `services/scheduler`：learning 身份已允许附加变量 `LEARNING_MASTERY_CONFIG_*`（`mastery-sweep` 在用）。

**必停项**：
- 迁移、RLS、契约、计量、人设：否；
- 掌握计算口径（证据权重、门槛、复测调度规则、BKT 参数）：否——不改任何算法，只在 `review-replace` 写出一条替代判分后，
  对那次作答调用一次已有的 `after_ingest`；
- 掌握写入的**时机**：是。重算会立即写掌握记录、开关复测任务，原来这些要等次日 `mastery-sweep`。按默认，PR 描述首行写 `[NEEDS-HUMAN]`（第九节 #4）。

## 一、问题
- 复核结案后，`review-replace`（PR 108 起每 10 分钟由调度器运行）写出替代判分并取代原判分。但掌握要等次日 02:30 的 `mastery-sweep`
  在回看窗口里读到新判分才重算。期间：
  - 维持原判或改判为“正确”的作答，按 PR 107 已应推动掌握，星图与今日计划却要到第二天才变；
  - 改判为“错误”的作答，原来若被当作“待复核”排除，现在要进入掌握（可能触发复测），同样晚一天；
  - 原判分若因低置信度未计入、已开着的复测任务也要到次日才对账。
- 普通判分落库后，学习服务已经同步调用 `after_ingest` 重算；只有复核写出这条路径没有。

## 二、做什么（一句话）
`review-replace` 每写出一条替代判分（事务提交后），对那次作答调用一次已有的 `after_ingest`（只重算这次作答涉及的单元）；
掌握配置的读取与 `mastery-sweep` 相同（`LEARNING_MASTERY_CONFIG_<SUBJECT>`），没配的学科跳过；调度器给 `review-replace` 传掌握配置变量。

## 三、设计要点（默认做法）
1. **触发点**：`replace_one` 写出（`written`）且事务提交之后，另起事务调用 `after_ingest(engine, student, subject, [attempt_id])`。
   - 跳过（各 `skipped_*`）和失败（`failed`，事务已回滚）的不重算；
   - 学生 ID、作答 ID 在锁原判分那一步一并读出（同一行），不另查；
   - 先写判分、后重算，与普通判分落库后的顺序一致；重算失败不回滚已写出的判分。
2. **配置**：读取与 `mastery-sweep` 相同——每个 `LEARNING_MASTERY_CONFIG_<SUBJECT>` 用 `load_config(path, env=LEARNING_ENV)` 加载，
   学科不一致直接报错退出（退出码 2）；未签字或合成配置只在 `LEARNING_ENV=test` 可加载、staging 只收签字的，规则不变。
   **区别**：`mastery-sweep` 没配任何学科时拒绝运行；`review-replace` 没配任何学科时照旧只写判分、不重算（与 PR 108 行为完全一致），
   输出 `mastery` 计数为空。
3. **输出**：原有计数不变，另加：
   - `mastery`：按学科汇总的 `after_ingest` 计数（`units`、`written`、`unchanged`、`failed`、`skipped_no_config`、任务开关数等，与对账同口径）；
   - `mastery_failed_units`：重算失败的单元数。
   只有计数，不含学生 ID 与作答内容（规则 8）。
4. **退出码**：`failed > 0`（判分写出失败）或 `mastery_failed_units > 0` 时为 1，调度器记 `alert`；其余为 0。
   重算失败的单元由次日 `mastery-sweep` 补上，但告警让人知道“掌握没跟上”。
5. **时间与并发**：批处理任务，不设 `after_ingest` 的时间预算（接口里的预算是为了不拖住请求）；单元重算各自一个事务，
   咨询锁与接口里的同步重算、对账、按题重算串行（已有机制）。`--now` 不加（`review-replace` 本来没有注入时钟）。
6. **调度器**：
   - `config/schedule.synthetic.yaml` 的 `review-replace` 加 `env: [LEARNING_MASTERY_CONFIG_*]`（与 `mastery-sweep` 相同）；
   - `deploy/signed-config/schedule.skeleton.yaml` 同步；白名单不变；
   - staging：签字时间表里 `review-replace` 带上这一行，与 `mastery-sweep` 读同一组变量、同样的校验——`mastery-sweep` 能启动，
     `review-replace` 就能加载；签了哪科的掌握配置就重算哪科。没有任何签字掌握配置时（目前只有数学草案）调度器里不设这些变量，
     `review-replace` 只写判分，与现在一样。变量指向未签字配置时 `review-replace` 与 `mastery-sweep` 同样退出码 2、告警，判分这一轮不写
     （下一轮修好后补上，不丢任务）。
7. **只用于 dev / test / staging**：环境限制不变（规则 9）。

## 四、PR 划分
一个 PR。内容：
- `learning/review_replace.py`：锁行时多读 `student_id`、`attempt_id`；`review_replace` 收一个可选的 `MasteryEngine`，写出后调 `after_ingest`，汇总计数；
- `learning/jobs.py`：`review-replace` 可选加载掌握配置；输出与退出码；文档串更新（去掉“不需要掌握配置；应在 mastery-sweep 之前跑”）；
- 调度器合成时间表、签字骨架、README（时间表与身份表）、签字配置说明第 8 节；
- 手册、核对表、开关矩阵说明各一句；
- 测试：
  - `test_review_replace.py`（或新文件 `test_review_replace_mastery.py`，一次性库）：
    - 带合成掌握配置（0.8）跑：维持原判（0.4 低置信度）写出后当轮即有掌握记录 `understand`、带 `review_confirmed` 注记；
    - 改判为“错误”：当轮写出掌握记录（与原来次日对账的结果一致）；
    - 不带配置：只写判分、`mastery` 为空、掌握记录没有（与 PR 108 一致）；
    - 跳过、失败的任务不触发重算；第二轮不重复重算（没有新写出）；
    - 重算失败（注入）时判分仍写出、`mastery_failed_units > 0`、退出码 1；
    - 等价性：当轮重算的结果与“不重算、次日跑 `mastery-sweep`”得到的当前记录逐项一致；
  - `jobs` 用例：配置学科不一致退出码 2；输出不含学生 ID；
  - 调度器 `test_config.py` 快照：`review-replace` 带 `LEARNING_MASTERY_CONFIG_*`；`test_db_e2e.py` 不变或补一条带配置的；
- 变异：`scripts/review_replace_mutations.py`（`make review-replace-mutation`）加“写出后不重算”“跳过也重算”“重算失败不计退出码”
  “重算用错作答 ID”等；调度器变异加“`review-replace` 不传掌握配置”。

## 五、不做
- **改掌握算法或口径**（证据权重、门槛、`review_confirmed_confidence` 的取值）。
- **审核台结案后同步写出判分**（不经定时任务）：跨服务，另起。
- **申诉结案后的处理**（ADR 15）、**道法掌握配置**（教研签字）。
- `admission-recompute`、`mastery-sweep` 的行为不变。
- 迁移、契约、计量、人设、`evals/` 金标。

## 六、影响
- 运行时：配了掌握配置时，复核写出后最多一个调度周期（合成 10 分钟）内掌握跟上；没配时行为与现在完全一样。
- 次日 `mastery-sweep` 对这些单元通常是 `unchanged`。
- 学习服务接口、审核台、BFF、前端代码都不动。

## 七、输入契约与禁止修改的范围
- 不改 `packages/contracts`、`db/migrations`、evals 金标数据。
- 不改 `learning/mastery/` 下的算法与写入层（只调用 `after_ingest`）。

## 八、验收标准
- [ ] 带合成掌握配置时，`review-replace` 写出替代判分后当轮重算掌握，结果与次日对账逐项一致；没配时与 PR 108 行为一致。
- [ ] 跳过、失败不重算；重算失败计入 `mastery_failed_units` 并退出码 1，判分仍写出。
- [ ] 调度器合成时间表与签字骨架的 `review-replace` 带 `LEARNING_MASTERY_CONFIG_*`，快照与 `check.py` 通过。
- [ ] 新增变异全部被发现；`make review-replace-mutation`、`make scheduler-test`、`make scheduler-mutation`、`make check-fast`、
      `make deploy-check` 与学习服务全量测试通过。
- [ ] 手册、核对表、开关矩阵、调度器 README 与签字配置说明同步。

## 九、确认记录（括号里是默认；2026-12-05 四条均按默认确认）
1. **触发方式：`review-replace` 写出后直接调 `after_ingest`**（是）。另一种是不动 `review-replace`，把 `mastery-sweep` 频率调高（全量对账，开销大，
   且对账频率属必停的签字项）。
2. **重算失败时退出码 1、调度器告警**（是）。另一种是只计数、退出码 0（次日对账会补）。
3. **调度器给 `review-replace` 传掌握配置变量**（是）。另一种是只在命令行手动带配置时重算，调度器不传（定时运行时仍要等次日）。
4. **PR 首行写 `[NEEDS-HUMAN]`**（是）：掌握写入时机变了（记录与复测任务提前写出），保守标注。另一种是不写（算法未改）。
