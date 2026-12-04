# 道法简答进再练在 staging 打开 · 规格草稿

状态：**已确认（2026-12-04，用户“按默认”）**：第八节四条都按默认。实现记录见 lessons.md。
来源：
- `specs/zhixing-practice-subjective/spec.md` 第五节：staging 打开另起；
- `specs/zhixing-process-diagnose-subjective-meter`（zeemen/starbuddy PR 98，已合并）：过程诊断已能认简答作答的 AI 预留；
- 用户 2026-12-04：“按建议起草下一步的规格”（PR 98 合并之后）。

依据：
- `specs/zhixing-process-diagnose-staging/spec.md`：上一次把学习服务开关放到 staging 的写法（矩阵、编排、运行手册、测试）；
- `deploy/signed-config/README.md` 第 2 节：`subjective_subjects` 在签字的再练配置里，取值由教研填写并签字，签字版只存在 OOS，仓库不留；
- `deploy/flags/staging.yaml` 与 `deploy/runbooks/staging-first-deploy.md` 第 5–7 节；
- CLAUDE.md 规则 3（判分只来自 Rubric）、4（计量）、7（人设与文案）、11（判断先于展示）。

**必停项**：
- 本规格的 PR 只改仓库里的矩阵、手册、核对表与测试，不改代码、计量、判分、契约、迁移、文案：**否**；
- 真正打开它的那一步（在签字配置里填 `subjective_subjects`）是教研的签字动作，**由人做**，不在本 PR 里；
- 学生可见文案仍是 `{{TODO_COPY:…}}` 占位，pilot 之前必须由人写人审（pending `human`）。

## 一、目标
让 staging 里的内部成员能完整走一遍道法简答的再练与复测：
- 出简答题，写文本作答；
- 模型按 Rubric 判分，结果待复核，条目进入“等复核”；
- 计量走 AI 资源（`ai_active_time`，每次 1 分钟）；
- 判分后接着跑过程诊断（staging 已打开，PR 98 之后认简答的预留）；
- 教研在审核台复核结案（upheld 写替代判分），条目进入下一轮或闭环。

这样能在真实部署形态下看到：
- 复核队列的压力；
- AI 时长的消耗；
- 过程诊断的计数；
- 占位文案在页面上的样子。

只动 staging 的矩阵、手册与核对表。**不改代码逻辑**，也不改 pilot、生产。

## 二、现状（2026-12-04 核对）
1. **开关在签字配置里，不在环境变量里**。
   - 学习服务读 `practice.signed.json` 的 `subjective_subjects`（只能取 `zhixing`，必须在 `subjects_enabled` 里）；不写或 `[]` 为关；
   - 复测跟随再练的这个键（复测配置没有单独的键）；
   - BFF 与前端没有单独的开关：只要学习服务给出 `format = text` 的题面，BFF 就按 AI 资源计量，前端就显示简答输入框。
   - 骨架 `deploy/signed-config/practice.skeleton.json` 里是 `[]`。
2. **矩阵里没有这一项**。
   - `deploy/flags/staging.yaml` 的 `practice`、`retest` 两项 notes 仍写“按题库自练计次核对计量”，没提简答走 AI 资源；
   - `process_diagnose_after_grade` 的 notes 仍写 `meter.follows_counted_grade`，PR 98 之后已改名为 `follows_grade`，并认简答的预留。
3. **它依附的项都还没生效**：
   - `practice`、`retest` 挂着 `migration_0058`、`signed_content`；
   - 道法判分挂着 `model_provider`（模型供应商未开通时道法判分 503，简答作答预留回滚、不扣次）；
   - staging 集群仍暂停，没有建（LT-03）。本规格的 PR 不 apply、不部署。
4. **复核**：每道道法简答作答都会进统一复核队列（判分一律待复核）。已有告警 `StarbuddyReviewQueueBacklog` 覆盖队列积压。
5. **计量**：
   - AI 资源在套餐里有额度（迁移 0015：basic 600、plus 1200、pro 2400、max 3960 分钟）；
   - 单日上限 180 分钟；留存态（`retained_no_ai`）不能用；
   - 已有告警 `StarbuddyMeterRollbackSpike`、`StarbuddyMeterResultUnknown` 覆盖预留回滚与结果未知。
6. **文案**：
   - 简答输入框标签、字数标签、等复核状态都是 `{{TODO_COPY:practice.*}}`、`{{TODO_COPY:retest.*}}` 占位；
   - AI 资源的几种 402 原因（`insufficient`、`daily_cap_reached`、`retained_no_ai` 等）前端统一显示“暂时无法完成，请稍后再试”
     （`specs/zhixing-practice-subjective/lessons.md` 第九节第 1 条）。

## 三、默认做法（一个 PR；不涉及必停项）
1. **开关矩阵** `deploy/flags/staging.yaml`：
   - 新增一项 `practice_subjective`（标题“道法简答进再练与复测”）：
     - `state: "on"`；
     - `pending: [migration_0058, signed_content, model_provider, human]`；
     - `switches: []`（开关是签字配置里的键，不是环境变量；notes 写明键名、取值与由谁签字）；
     - notes 写明：依附 `practice`、`retest` 与 `daofa`；计量走 AI 资源（PR 95、96）；过程诊断认简答的预留（PR 98）；
       `human` 指占位文案与 402 原因文案，staging 可带占位，pilot 之前须人写人审；回滚方法。
   - 改写 `practice`、`retest` 的 notes：客观题按题库自练计次，道法简答（`practice_subjective` 打开时）按 AI 资源。
   - 改写 `process_diagnose_after_grade` 的 notes：放行口径跟着判分口径走（`meter.follows_grade`，PR 98）。
2. **签字配置说明**：
   - `deploy/signed-config/README.md` 第 2 节 `subjective_subjects` 一行，补一句：staging 打开时由道法教研在签字时填 `["zhixing"]`，对应矩阵 `practice_subjective`；
   - 核对表 `staging-first-deploy-checklist.md` 第七节 `practice.signed.json` 一行补同样的说明；
   - 骨架不改（骨架里只有结构，取值由人填）。
3. **运行手册** `staging-first-deploy.md`：
   - 第 5 节 pending 表：`migration_0058`、`signed_content`、`model_provider`、`human` 四行的“涉及”加上 `practice_subjective`；
     `human` 一行的“解除前提”写明占位文案与 402 原因文案由人写人审。
   - 第 6 节走查第 4 条加一段“道法简答（`practice_subjective`）”，分前后两步：
     - 作答：再练里做一道道法简答 → 作答返回“待复核”、条目显示等复核；BFF 的 AI 预留与结算各加一，学习服务计量核对放行；
       过程诊断 `outcome="ok"` 加一；
     - 复核：审核台能看到这条复核任务，以 upheld 结案后条目进入下一轮。
     - 复测同样走一遍；四个 pending 未解除时记为预期不可用。
   - 第 7 节回滚加一行：从签字配置的 `subjective_subjects` 里去掉 `zhixing`（重新签字、放回 OOS），然后 `rollout restart deployment/learning`。
     回滚后：
     - 道法条目回到“没有客观题可出”；
     - 已写入的判分、复核任务与观察保留；
     - 已发出的简答票据作答回 501，不扣次；
     - 矩阵同步改回关。
4. **测试** `deploy/tests/test_flags_matrix.py`：
   - 核对 `practice_subjective` 的 pending 是上面四项、`switches` 为空；
   - 核对 notes 里写了签字配置的键名 `subjective_subjects`，免得以后误加一个并不存在的环境变量；
   - 运行手册测试会自动核对第 5 节表里列出了新的 id。

## 四、不做
- 填写签字配置、签字、放进 OOS（教研的动作，签字版仓库不留）。
- 写学生文案与 402 原因的专门文案（人写人审；另起时只放占位）。
- pilot、生产打开。
- 新增告警或仪表盘：复核积压、计量回滚、过程诊断失败已有告警，先看；需要时另起。
- 改代码、计量、判分、复核规则；apply、部署、建集群（集群创建仍暂停；任何 apply 前按约定先给 plan 摘要、等确认）。

## 五、影响
- 计量、判分、迁移、契约、人设：否（只改说明与矩阵）。
- 学生可见：本 PR 本身不改任何页面。教研签字打开之后，staging 的内部成员会看到占位文案（与讲评课在 staging 的做法一致）。
- 教研工作量：打开后每道道法简答作答都要人复核，staging 内测期间复核量随作答量增加。

## 六、验收
- [ ] `make deploy-check` 通过，其中：
  - 矩阵结构测试：`practice_subjective` 为 on，pending 四项，`switches` 为空，notes 写了 `subjective_subjects`；
  - 运行手册测试：第 5 节 pending 表列出新的 id；
  - 反向验证：从手册表里删掉 `practice_subjective`，测试失败。
- [ ] `make check-fast` 通过。
- [ ] 不改 `services/`、`apps/`、`adapters/`、`packages/contracts/`、`db/migrations/`、`evals/`：对这几处的 diff 为空。

## 七、输入契约与禁止修改的范围
- 只改 `deploy/flags/staging.yaml`、`deploy/signed-config/README.md`、`deploy/runbooks/staging-first-deploy.md`、
  `deploy/runbooks/staging-first-deploy-checklist.md`、`deploy/tests/test_flags_matrix.py` 与本规格目录；
- 不提交任何 `*.signed.*` 文件，不改骨架的取值。

## 八、待人确认（括号里是默认）
1. **在 staging 标为打开，随依附项一起生效**（是）。真正打开要等道法教研在签字配置里填 `["zhixing"]` 并签字。
   另一种做法是先只开客观题，等文案写好再开简答；但道法现在只有简答题，不开等于 staging 里没有道法再练可做。
2. **staging 可带占位文案，pilot 之前必须换掉**（是，与讲评课同一口径；记为 pending `human`）。
3. **复核量**：staging 内测期间每道道法简答作答都进复核队列，由道法教研处理（是）。
   沿用现有积压告警 `StarbuddyReviewQueueBacklog` 的阈值（占位，待人签字），不另加。
4. **不另加告警**（是）：AI 时长消耗、预留回滚、过程诊断失败都有现成指标与告警。
