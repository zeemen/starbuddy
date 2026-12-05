# 复核结案后自动写出判分：`review-replace` 接入调度器 · 规格

状态：**已确认**（2026-12-05 用户经菜单选项确认，第九节五条均按默认）。
来源：
- `specs/review-upheld-replacement-grade/spec.md` 第三节第 4 条与第四节“不做”：调度接入等 ADR 03 / 10；
- `specs/review-regrade/spec.md` 第五节“不做”：`review-replace` 仍是一次性任务；
- 用户 2026-12-05：“按建议起草下一个规格”。

依据：
- ADR 03、ADR 10（阶段 0–1 用“表队列 + 定时任务”）；`specs/scheduler-plt13/spec.md`（调度器只按时间表调用已有入口，身份与子命令白名单）；
- 调度器：`services/scheduler/scheduler/config.py` 的 `IDENTITIES`（learning 身份目前只收 `mastery-sweep`）、
  `config/schedule.synthetic.yaml`、`deploy/signed-config/schedule.skeleton.yaml`；
- 学习服务 `learning/jobs.py` 的 `review-replace` 子命令、`learning/review_replace.py`；
- staging 手册 `deploy/runbooks/staging-first-deploy.md` 与核对表 `migration_0066` 一行（现写“学习服务跑一次 `review-replace`”）。

**必停项**：
- 迁移、RLS、契约、计量、人设：否；
- 判分与掌握计算逻辑：否（`review-replace` 写什么、怎么核对都不变，只是从人工运行改成定时运行）；
- 调度频率：时间表里的数值由人签字（staging 只收签字时间表），与现有各任务一样。

按默认，PR 描述首行不写 `[NEEDS-HUMAN]`（第九节 #4 可改）。

## 一、问题
- 教研在审核台以“维持原结果”或改判结案后，替代判分要等学习服务跑一次 `review-replace` 才写出。在此之前：
  - 审核台改判记录一直显示“待学习服务写出”；
  - 道法简答的作答在再练里一直“等复核”，改判为错误的也进不了错题；
  - 掌握读不到复核后的结论（含刚合并的“复核确认的判分推动掌握”）。
- 现在只能由运维手工运行。staging 首次部署手册里也写的是“跑一次 `review-replace`”，没有常驻运行的办法。
- 调度器已经按时间表跑 `mastery-sweep` 等任务，接入只需在白名单与时间表里加一项。

## 二、做什么（一句话）
调度器 learning 身份的子命令白名单加 `review-replace`；合成时间表与签字时间表骨架各加一项（缺省 `every 10m`、不带 `--since`，全量扫待处理任务）；
staging 手册与核对表改为“由调度器定时写出，急用时 `--once review-replace`”。

## 三、设计要点（默认做法）
1. **白名单**：`IDENTITIES["learning"].commands` 加 `review-replace`。
   - 身份、模块（`learning.jobs`）、运行环境变量（`LEARNING_ENV`）、连接串变量（`LEARNING_DATABASE_URL`）都沿用 learning 身份；
   - 不声明附加变量：`review-replace` 不读掌握配置，也不需要别的配置文件；
   - 拒绝退出码沿用 2（`learning.jobs` 对参数与环境错误返回 2）。
2. **参数**：`args: [review-replace]`，**不带 `--since`**。
   - 不带 `--since` 即全量扫“原判分仍是当前判分、任务已以 `upheld` / `regrade_required` 结案”的任务；已写出的因原判分被取代自然不再命中，
     调度器停机或漏跑几轮也不会漏掉任务；
   - 长期跳过的任务（维持原判的 `needs_review`、验证器边界，申诉，0066 之前没有改判记录的）每轮都会再计一次 `skipped_*`。
     这是计数，不写库、不告警；试点规模下全量扫的查询量可以忽略。
   - 不加 `--subject`：三科（阿鸦、知行、文砺）的判分复核都适用（PR 91 默认）。
3. **频率**：合成时间表缺省 `every 10m`。
   - 理由：教研结案后等十分钟内看到“已写出”、道法错题进再练，人可以接受；任务本身是幂等的，频繁跑没有副作用。
   - 与 `mastery-sweep` 不需要排先后：替代判分的 `created_at` 是写出时刻，会落在下一次对账的回看窗口里
     （合成配置 `sweep.lookback` 一天）。掌握最晚在次日对账时读到复核后的结论；本规格不让 `review-replace` 顺手触发掌握重算（第五节）。
   - 签字时间表骨架加这一项，`schedule` 留空，由人填。
4. **重叠与互斥**：沿用调度器已有机制——同一任务上一轮没结束不重叠（`skipped_running`）、跨实例由运行器的咨询锁挡住；
   `review-replace` 自身每条任务一个事务、锁原判分行再判，并发安全不依赖调度器（PR 91 第三节）。
5. **告警**：沿用退出码约定。有失败（`failed > 0`，例如库按 0066 的绑定拒绝取代）时退出码 1，调度器记 `alert`；全部写出或跳过为 0。
6. **staging**：
   - `deploy/signed-config/schedule.skeleton.yaml` 加 `review-replace` 一项（`identity: learning`，`args: [review-replace]`，`schedule: ""`）；
   - 签字配置说明第 8 节的任务表加一行；
   - 首次部署手册与核对表 `migration_0066` 一行改为：改判结案后等调度器下一轮（签字频率内）或运维手动 `--once review-replace`，
     改判记录显示“改判后的判分已写出”；
   - 开关矩阵 `review_console` 的说明同步一句。不加新开关：没有签字时间表就不跑，与其他任务一样。
7. **只用于 dev / test / staging**：调度器既有的环境限制不变（规则 9）。

## 四、PR 划分
一个 PR。内容：
- `services/scheduler/scheduler/config.py`：白名单加一项；
- `services/scheduler/config/schedule.synthetic.yaml`：加 `review-replace`；
- `deploy/signed-config/schedule.skeleton.yaml` 与 README 第 8 节；
- 调度器 README 时间表与身份表各改一处；
- 测试：
  - `test_config.py`：白名单快照、合成时间表的任务清单（`review-replace` 的时间表、身份、模块、参数、无附加变量）；
    `review-replace` 声明 `LEARNING_MASTERY_CONFIG_*` 之外的附加变量、或参数改成 `admission-recompute` 时拒绝启动（白名单只认这一个子命令名）；
  - `test_db_e2e.py`（一次性库）：造一条已以 `upheld` 结案的合成判分复核任务，`--once review-replace` 后原判分被取代、计数 `written = 1`、
    退出码 0；再跑一轮 `written = 0`（幂等）；
  - 签字骨架核对（`deploy/signed-config/check.py` 与 `deploy/tests`）随骨架加一项通过；
- 变异：`services/scheduler/scripts/mutations.py`加“白名单漏掉 `review-replace`”“`review-replace` 带上 `--since`”等若干条；
- 手册、核对表、开关矩阵说明同步。

## 五、不做
- **`review-replace` 写出后立即重算掌握**：要让学习服务的一次性任务调用掌握重算，改动掌握写入路径（必停），另起；现在由次日对账读到。
- **改 `review-replace` 本身**（加 `--lookback`、批量上限、只扫某科）：现状够用。
- **审核台结案后同步写出**（不经定时任务）：要让审核台直接写判分表或调学习服务，跨服务改动，另起。
- **道法掌握配置**、**申诉结案后的处理**（ADR 15）。
- 迁移、契约、计量、人设、`evals/` 金标。

## 六、影响
- 运行时：dev / test 的合成时间表里 `review-replace` 每 10 分钟跑一次；staging 只有人在签字时间表里填了频率才跑。
- 教研结案后不再需要运维手动运行；审核台改判记录在下一轮内显示“已写出”。
- 学习服务、审核台、BFF、前端代码都不动。

## 七、输入契约与禁止修改的范围
- 不改 `packages/contracts`、`db/migrations`、evals 金标数据。
- 不改 `learning/review_replace.py` 与 `learning/jobs.py` 的行为。

## 八、验收标准
- [ ] 调度器白名单与合成时间表含 `review-replace`（learning 身份、无附加变量、不带 `--since`），快照测试通过；改坏白名单或参数时拒绝启动。
- [ ] 一次性库上 `--once review-replace` 写出替代判分、退出码 0；第二轮不重复写。
- [ ] 签字时间表骨架含这一项、频率留空，`check.py` 与 `make deploy-check` 通过。
- [ ] 手册、核对表、开关矩阵与调度器 README 同步。
- [ ] 新增变异全部被发现；`make scheduler-test`、`make scheduler-mutation`、`make check-fast` 通过。

## 九、确认记录（括号里是默认；2026-12-05 五条均按默认确认）
1. **缺省频率 `every 10m`**（是）。另一种是每小时（`hourly :37`），或每天在 `mastery-sweep` 之前一次（审核台“已写出”要等到第二天）。
2. **不带 `--since`，每轮全量扫待处理任务**（是）：漏跑不丢任务；代价是长期跳过的任务每轮都计一次 `skipped_*`。
   另一种是带回看窗口（`--since` 取“当前时间减若干小时”），需要给 `review-replace` 加 `--lookback`。
3. **三科都跑，不加 `--subject`**（是）。
4. **PR 首行不写 `[NEEDS-HUMAN]`**（是）：判分与掌握逻辑不变，频率在签字时间表里由人定。另一种是按“判分流程变更”保守标注。
5. **不做“写出后立即重算掌握”**（是）：掌握在次日对账时读到；要更快另起规格（掌握写入路径，必停）。
