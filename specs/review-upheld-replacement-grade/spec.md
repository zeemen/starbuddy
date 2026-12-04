# 复核“维持原判”结案后写替代判分 · 规格草稿

状态：**已确认（2026-12-04，用户“按默认，默认值都同意，开始实现”）**：第八节六条都按默认。实现记录见 lessons.md。
来源：`specs/zhixing-diagnosis-session/lessons.md` 第二节第 1 条与第四节；**用户 2026-12-03 决定采用做法 a**：“复核结案写替代判分，另起规格”；
用户 2026-12-04 说“已合并，开始起草 #22 的规格”。
依据：迁移 0005（判分只追加、`superseded_by` 单向取代、`check_supersede_target` 的 R6a）、0023（复核结案码）、
`specs/review-queue-sprint2`（设计要点 3：改判由判分侧另写一条 grade_result，“新判分的来源字段怎么填属于判分逻辑，另起 spec”）、
`specs/learner-schema-v0.9` 待人确认 #20、ADR 11、ADR 15、CLAUDE.md 规则 2、3、4、6、11。
**必停项：判分逻辑（是）**。PR 首行 `[NEEDS-HUMAN]`。

## 一、问题
道法判分永远要人工复核，所以道法的错题进不了再练：
- **知行判分恒为待复核**：`adapters/zhixing/src/adapter.ts:485` 无条件带 `subjective_dimension`，`human_review_required` 一律为真，置信度 0.4（决定 A2）。
- **再练与掌握只看当前判分，并跳过待复核的判分**：
  - 再练：`practice/queue.py::wrong_reason` 遇到待复核的判分返回 `PENDING_REVIEW`，这次作答既不算错题，也不能让条目闭环；
  - 掌握：`mastery/evidence.py:133` 规定待复核的判分一律不推动门槛（ADR 11）。
  - “当前判分”指每次作答里 `superseded_by IS NULL` 的最新一条（`mastery/store.py::_EVIDENCE_SQL`）。
- **复核结案只记一个结案码**：`platform.resolve_review_task` 只写状态、时间、结案人和结案码，不改分、不改掌握（0023 的注释，审核台页面也这样写）。
  审核台的库身份 `starbuddy_review` 没有写判分的权限。
- **库已经允许替代，但仓库里没有人写**：0005 的 `check_supersede_target` 规定，待复核的判分可以被一条不需复核的判分取代，前提是那条复核任务已由教研人员结案
  （`db/tests/40_constraints.sql` 有用例）。但学习服务的产品代码里从没写过 `grade_result.superseded_by`。

结果：道法的作答不论来自诊断、再练还是复测，复核结案以后仍是“待复核”，永远进不了再练。数学里需要复核的判分也是同样处境，
比如满分二次复核、低置信、验证器边界。

## 二、做什么（一句话）
学习服务新增一个一次性任务 `review-replace`。它找出“由教研人员以**维持原判**（`upheld`）结案、且原判分仍是当前判分并待复核”的复核任务，
为每条原判分写一条**内容照抄、但不需复核**的替代判分，并经 0005 的取代机制把原判分标为已被取代。之后再练、掌握按现有规则自然读到新判分。

## 三、设计要点
1. **只处理维持原判**：
   - **`upheld`**：教研人员确认 Rubric 判分成立。替代判分照抄原判分的结论与分数，这仍是那次 Rubric 的结果，没有新的判分来源（规则 3）；
   - **`regrade_required`（需改判）**：不处理，原判分保持待复核。改判需要复核人填写新的结论与分数，而审核台现在既收不了这些、复核人也看不到作答原文
     （`specs/review-queue-sprint2/lessons.md`），所以另起规格；
   - **`content_issue`、`not_actionable`、`process_noted` 等其他码**：不处理，原判分保持待复核，按现有规则不进再练、不推动掌握。
2. **替代判分的内容**（新写一行 `platform.grade_result`，原行不动）：
   - **照抄**：学生、学科、作答 ID 与时间、`verdict`、`rubric_version`、`score_total`、`max_total`、`calibrated`、`confidence`、`source_version`、
     `model_version`、验证器三列、`semantics`、`evidence_ids`；
   - **改写**：`human_review_required = false`；`review_reasons` 为空；
     `source_request_id` 填那条复核任务的 ID，作为“这条判分来自哪次结案”的依据（不加列、不加迁移；见第八节 #3）；
   - **不写维度行**：库里的延迟触发器要求带主观维度（`rubric_model`）的判分必须待复核，照抄维度就写不进去；而维度的
     `judged_by` 也没有“人工”这一类。维度明细留在被取代的原判分上，审核台详情照旧能看到。实现时要核对：没有任何读者需要当前判分自带维度行；
   - **置信度照抄，不提升**（0.4）：替代判分只去掉“待复核”这一条，不改变判分本身的可信程度。
     这一点决定了它进不进掌握（第五节），属于判分口径，见第八节 #2。
3. **跳过的情况**（都计数，不报错，下次跑还会再看，满足条件才写）：
   - 原判分已被取代（例如已写过替代判分，或学习服务另有更正）：天然幂等，取代只能一次；
   - 原判分本来就不需复核：不会有这样的复核任务，防御性跳过；
   - 原判分的 `verdict = needs_review`：没有可以维持的结论，不写；
   - 复核原因含 `student_appeal`（学生申诉）：申诉结案后的处理归 ADR 15 的“申诉与重算”。另外，替代判分会让“原判分已被取代”成立，
     而 `insight.dispute` 的 `fact_corrected` 结案正是以此判断事实已更正（迁移 0032），会被误判。所以这里不碰申诉，见第八节 #4；
   - 结案人不是教研人员，或任务不是 `resolved`：库也会拒绝，先在查询里排除。
4. **谁来写、怎么跑**：
   - 以只继承 `starbuddy_learning` 的登录角色运行，与 `mastery-sweep` 同一个入口：`python -m learning.jobs review-replace [--since …] [--subject …]`。
     只有学习服务能写个人层；先例是 `mastery/jobs.py::admission_recompute`，审核台身份不能写，所以由学习服务身份来做；
   - 学习服务对 `platform.review_task` 已有 SELECT 权限与读策略（0006），不需要新授权；
   - 一条复核任务一个事务：写新行，再更新原行的 `superseded_by`。库的 `check_supersede_target` 会再核对一遍
     （同一学生、学科与作答，新行不需复核，且任务由教研人员结案）；
   - `--since` 缺省时扫全部待处理的任务。查询条件是：原判分仍是当前判分、待复核、任务已结案且码为 `upheld`。
     已处理过的任务因为原判分已被取代，自然不再命中；
   - 输出一行 JSON 计数：写了几条，以及按原因跳过了几条。不含学生 ID 与作答内容。退出码沿用 `mastery-sweep` 的约定；
   - 接入调度器与 `mastery-sweep` 一样，等 ADR 03 / 10。顺序上先跑 `review-replace` 再跑 `mastery-sweep`：
     替代判分的 `created_at` 是新的，会被对账的回看窗口选中（`mastery/jobs.py` 注释里“含复核结论写出的更正判分”）。
5. **适用学科**：机制与学科无关，阿鸦、知行、文砺的判分复核都适用（缺省；见第八节 #1）。动机是道法，但数学里需要复核的判分同样卡在待复核。

## 四、不做
- **需改判**：审核台收新结论与分数、复核人可见作答原文、替代判分写新分数，另起规格。
- **申诉结案后的处理**：ADR 15 的“停用并重算”，另起。
- **把复核任务和替代判分在库里绑定**：给 `review_task` 加 `replacement_grade_id`，并在 `check_supersede_target` 里要求结案码是 `upheld` 或 `regrade_required`。
  这需要迁移（learner-schema #20、review-queue-sprint2 待人确认 1），见第八节 #3。
- **调度接入**（ADR 03 / 10）、staging 定时运行。
- **学生端通知**：不做“复核完成”的提示或补发结果（`specs/review-pending-metering` §4 #2 归产品）。
- **道法错题进再练的其余障碍**：已发布的道法知识打标；再练、复测对道法题面与文本作答的支持（`specs/zhixing-diagnosis-session/lessons.md` 第二节）。
  本规格只去掉第一道挡板“待复核”。
- **任何改动**：判分口径里的置信度阈值、掌握配置、复核原因的生成规则、契约、迁移、计量、额度表、`evals/` 金标、人设语料，都不改。

## 五、影响（按现有规则自然发生，不改那些规则）
- **再练**：结论为 incorrect 或 partial 的替代判分不再是“待复核”，按现有条件（A / B 级、键盘或手写、有知识打标）进入错题；
  结论为 correct 的可以让已有条目闭环。
- **掌握**：
  - 替代判分不需复核，会进入证据，但仍要过 `grade_confidence_min` 与 `semantics` 等现有门槛；
  - 道法置信度照抄是 0.4，低于合成配置的 0.6；而道法目前也没有掌握配置，所以**道法掌握在本规格下不受影响**；
  - 数学的复核判分置信度通常更高，会按现有规则计入。
- **学生可见**：
  - 再练列表里会出现原来“待复核”的错题。这是已有页面按已有规则展示，**不新增对学生的陈述**（规则 11）；
  - 作答当时返回给学生的“待复核”标记不回改。
- **计量**：替代判分不是消耗类请求，不预留、不结算、不扣次，不改计量逻辑。复核期间的扣次按 `specs/review-pending-metering` 的决定 A 照旧。
- **数据权利**：`grade_result` 已在个人层表清单与删除登记里（0035），新行随之覆盖。

## 六、交付（一个 PR，只改 `services/learning` 与本规格）
1. `learning/review_replace.py`：
   - 查询待处理任务；
   - 逐条写替代判分并取代原判分（一事务一条）；
   - 返回计数；
   - 跳过原因：`skipped_needs_review`、`skipped_appeal`、`skipped_superseded`、`skipped_not_pending`。
2. `learning/jobs.py`：加子命令 `review-replace`（`--since`、`--subject`、`--now` 只在测试环境可用），更新文件头说明。
3. 测试（库上，真实约束与触发器）：
   - upheld 后写出替代判分：内容逐列照抄、`human_review_required = false`、没有维度行、`source_request_id` 等于任务 ID、原判分被取代；
   - 再跑一次不再写（幂等），并发两份只成功一份；
   - 其他结案码、未结案、领取中、needs_review、含申诉原因、原判分已被取代，各一条用例：都不写，各自计数正确；
   - 端到端：道法作答 → 待复核 → 不在再练错题里 → 教研人员领取并以 upheld 结案 → 跑任务 → 再练错题里出现这道题（用合成打标）；
   - 掌握：替代判分按 `grade_confidence_min` 计入或排除（合成配置，阈值上下各一条）；
   - 库拒绝时（例如结案人不是教研人员）计为失败，不留半条：事务回滚，退出码 1。
4. 变异测试：加入学习服务的变异组。关键检查各一条变异，要求全部被发现：
   - 不检查结案码（`regrade_required` 也写）；
   - 照抄 `human_review_required`；
   - 不跳过申诉；
   - 不跳过 needs_review；
   - 写了维度行；
   - 不写 `source_request_id`；
   - 不更新原行的 `superseded_by`；
   - 置信度被抬高。
5. `specs/review-upheld-replacement-grade/lessons.md`：实现记录与检查结果。

完成定义：`make check` 全过；涉及判分，相关变异全部被发现；`practice-mutation`、`mastery-mutation` 不受影响。

## 七、输入契约与禁止修改的范围
- **依赖**：迁移 0001–0064（不新增）；0005 的取代规则与授权；0006、0023 的复核任务表与结案码；学习服务的 `mastery-sweep` 入口。
- **不改**：
  - `packages/contracts/`、`db/migrations/`；
  - 知行适配器（判分仍恒为待复核）；
  - 审核台（结案接口与页面）；
  - BFF、前端；
  - 再练、掌握的规则与配置；
  - 计量。
- **遇到以下情况就停下问人**：
  - 需要迁移，例如库里不让不带维度行的判分取代原判分，或需要新列；
  - 需要改契约或审核台的结案请求；
  - 掌握或再练的规则必须改才能读到替代判分；
  - 发现有读者依赖当前判分自带维度行。

## 八、待人确认（括号里是默认）
1. **适用范围：所有学科的判分复核**（是）。
   另一种是只处理道法（`subject = zhixing`），数学等以后再开；那样只在查询里多一个条件。
2. **替代判分的置信度照抄原判分**（是）。
   - 照抄时，道法 0.4 进再练，但不推动掌握（低于阈值）；
   - 另一种是“维持原判”时把置信度定为一个复核确认值（例如 1.0 或配置项），让复核确认过的道法判分也推动掌握；
   - 那等于改判分口径，也会影响星亮，需要教研给出取值。
3. **复核任务与替代判分的关联：只在替代判分的 `source_request_id` 里记任务 ID，不加迁移**（是）。
   - 另一种是迁移 0065：`review_task` 加 `replacement_grade_id`，并让 `check_supersede_target` 要求结案码是 `upheld` 或 `regrade_required`；
   - 这样能从库层面防止“任意分数的免复核判分取代原判分”（learner-schema #20），但属于迁移，必停，由人执行。
4. **含学生申诉原因的复核任务不写替代判分**（是）。
   - 申诉结案的后续归 ADR 15，而且 `insight.dispute` 的 `fact_corrected` 结案以“原判分已被取代”为依据，替代判分会造成误判；
   - 另一种是照样写，同时改 dispute 的判定（迁移，必停）。
5. **不写维度行**（是）。
   - 另一种是照抄维度，但要放宽延迟触发器，或给 `judged_by` 加一类“复核确认”。这需要迁移，契约的 `judged_by` 枚举也可能要跟着改。
6. **以一次性任务运行，不在结案时同步写**（是）。
   - 审核台的库身份不能写个人层；同步写要么给审核台加写判分的权限（权限必停，且扩大审核台的写面），要么审核台回调学习服务（新的服务间接口）；
   - 一次性任务与 `admission-recompute` 是同一个做法。

## 九、验收标准（可测试）
- [ ] 以 `upheld` 结案的待复核判分，跑一次任务后被一条不需复核的替代判分取代。替代判分逐列照抄原判分（第三节第 2 条），
      带齐规则 3 的五个字段：`evidence_ids`、`confidence`、`source_version`、`model_version`、`human_review_required`。
- [ ] 其他结案码、未结案、`needs_review`、含申诉原因、已被取代的，都不写，计数正确；再跑一次不重复写。
- [ ] 道法端到端：复核前不在再练错题里，`upheld` 结案并跑任务后出现在再练错题里。
- [ ] 掌握按现有阈值处理替代判分（阈值上下各一条用例）。
- [ ] 不改迁移、契约、审核台、BFF、前端、计量；不新增对学生或家长可见的陈述（规则 11）；不涉及规则 12。
- [ ] `make check` 通过；新增变异全部被发现。
