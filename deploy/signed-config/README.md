# 签字配置骨架（staging）

staging 上学习服务、洞察服务、调度器只认**签字**配置：合成配置一律拒绝，未签字的配置有的拒绝启动、有的让对应模块不可用。
这个目录给每份签字配置一个**骨架**：只有结构和键，取值全部留空，由教研、产品、SIE 负责人填写并签字。填完即可放进 k8s Secret
`starbuddy-signed-config`（挂载在 `/run/config`，见 `deploy/k8s/staging.yaml` 与首次部署手册 4.1）。

**默认版已经填好（v3.0 计划 T3）**：`defaults/` 里是十份配置与判断模板的默认取值，签字栏留空，依据见
[`specs/t3-default-configs/spec.md`](../../specs/t3-default-configs/spec.md)。没有不同意见时不必从骨架填起，批准人运行：

```bash
python3 deploy/signed-config/prepare.py --by "<签字人姓名或角色>" --at 2026-12-25T10:00:00+08:00 --out <仓库外的新目录>
```

它写上签字、逐份核对、列出 SHA-256，并生成模板登记用的 `claim-templates.sql`。签字必须由批准人给出，没有缺省值。
要改取值，先改 `defaults/` 并升版本号（经 PR），再重新生成。

- **空值不是建议值。** 各服务仓库里的合成配置（`*.synthetic.json`、代码里的 `SYNTHETIC`）只是测试占位，里面的数字也不是建议值，填写时不要照抄。
- 骨架文件名是 `*.skeleton.*`，没有任何服务会读它们。填好后**另存**为右列的文件名（`*.signed.*`），不要改骨架本身。
- **签字版只存在 OOS 加密参数里，仓库不留**（2026-12-04 决定，核对表 D5）。`.gitignore` 忽略 `*.signed.json`、`*.signed.yaml`，
  部署测试另核对仓库里没有这类文件。
  - 填写与核对：在有仓库和各服务 `.venv` 的机器上做（`check.py` 要用），文件放在仓库目录之外；放进 OOS 后删除本地文件。
  - 以后改：从 OOS 取出当前内容，改数值、改版本号（有 `config_version` 等版本字段的一并改）、重新签字并核对，再放回 OOS。
    掌握配置草案说的“改数值只能新增版本文件”，在 staging 就是这一步：出一份新签字的版本，不在原签字上改数值。
  - 变更记录（仓库之外）写文件名、版本号、签字人、签字时间与文件的 SHA-256（`sha256sum <文件>`），只记摘要、不记内容。
- 签字：`signed_by` 写签字人（姓名或角色，≤ 200 字），`signed_at` 写带时区的时间，例如 `2026-12-08T15:00:00+08:00`；
  `synthetic` 保持 `false`。签字记录另写进对应 spec 的 lessons（与 `signed_by` 对应）。
- 改动这些取值属于 CLAUDE.md 的必停项（掌握与判分参数、判断模板与可见范围、计量、人设与话术），由人决定。
- 部署前的整体核对见 [`deploy/runbooks/staging-first-deploy-checklist.md`](../runbooks/staging-first-deploy-checklist.md) 第七节。

## 核对

填好后先在本机用各服务自己的加载器核对（只读文件，不连库、不读密钥）：

```bash
python3 deploy/signed-config/check.py <填好的文件> [<文件> ...]
```

每份应输出“通过（已签字）”。“拒绝”后面是加载器的原话，照着改；“能加载但未签字”表示文件合法但没签字，staging 下按未签字处理。
需要各服务的 `.venv`（仓库的初始化脚本会装好）。文件按名字前缀认类型，名字要和下表“签字版文件名”一致。

## 文件一览

| 签字版文件名（`/run/config/`） | 骨架 | 加载它的服务与变量 | 未签字时 |
|---|---|---|---|
| `mastery-aya.signed.json` | `services/learning/config/mastery/aya.draft.json`（已有草案，不另建骨架） | 学习服务、调度器 `LEARNING_MASTERY_CONFIG_AYA` | 拒绝启动 |
| `practice.signed.json` | `practice.skeleton.json` | 学习服务 `LEARNING_PRACTICE_CONFIG` | 再练模块 501 |
| `retest.signed.json` | `retest.skeleton.json` | 学习服务 `LEARNING_RETEST_CONFIG` | 复测模块 501 |
| `today.signed.json` | `today.skeleton.json` | 学习服务 `LEARNING_TODAY_CONFIG` | 今日编排 501 |
| `claims.signed.json` | `claims.skeleton.json` | 洞察服务、调度器 `INSIGHT_POLICY` | 能启动；判断最高到“假设”，异议核实挂起为“待签字” |
| `report-check.signed.json` | `report-check.skeleton.json` | 洞察服务 `INSIGHT_REPORT_CHECK` | 拒绝启动 |
| `sie03.signed.json` | `sie03.skeleton.json` | 洞察服务 `INSIGHT_SIE03` | 能启动；干预建议不下发 |
| `schedule.signed.yaml` | `schedule.skeleton.yaml` | 调度器 `--schedule` | 拒绝启动 |
| `weekly.signed.json` | `weekly.skeleton.json` | 调度器的周报任务 `INSIGHT_WEEKLY_POLICY` | 周报不生成 |
| `weekly-check.signed.json` | `weekly-check.skeleton.json` | 调度器的周报任务 `INSIGHT_WEEKLY_CHECK` | 周报任务失败 |

月度计划（`INSIGHT_MONTHLY_PLAN`）在 staging 关着（开关矩阵 `monthly_plan`），不设即关，不需要骨架。

## 逐份说明

下面的“范围”是加载器的硬校验（越界即拒绝），不是建议值。

### 1. 掌握配置 `mastery-aya.signed.json`（数学教研）

骨架就是 `services/learning/config/mastery/aya.draft.json`：证据权重、门槛、复测间隔、BKT、置信度与衰减、写入阈值等全部留空。
字段含义与方向约束见 `services/learning/learning/mastery/config.py` 文件头与 `specs/mastery-estimate-sprint4/spec.md` 第 12 节；
`config_version` 改成正式版本号（小写字母、数字、`.`、`-`，≤ 16 字）。加载器只校验方向（例如独立 > 低级提示 > 高级提示 = 0、门槛逐级不降、
复测间隔递增），不规定幅度。签字后另存为新版本文件，用过的版本不再改。

`review_confirmed_confidence`（可选，草案里留空 `null`）：复核人确认过的判分（维持原判、改判写出的判分）在掌握里的置信度下限，
掌握按 max(原置信度, 此值) 过判分门槛、算置信度质量；判分记录本身不改。取值 (0, 1]；留空或删掉这一位就与以前完全一样；
值低于 `grade_confidence_min` 等于不生效（加载时打一条警告，不拒绝）。见 `specs/review-confirmed-mastery/spec.md`。

### 2. 再练 `practice.signed.json`（数学、道法教研）

加载器要求键恰好是下面这些（`subjective_subjects` 可以不写），**不能加 `$comment`**。

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `subjects_enabled` | 列表，取自 `aya`、`zhixing`、`wenli`，不重复 | 开再练的科目 |
| `lookback_days` | 整数 1–365 | 回看多少天的错题 |
| `max_rounds` | 整数 1–10 | 最多几轮 |
| `round_delay_hours` | 整数列表，长度等于 `max_rounds`，第一个必须是 0，不递减，每项 ≤ 1440 | 第 k+1 轮在最近一次错题后多少小时开放 |
| `variants_per_round` | 整数 1–20 | 每轮几道变式 |
| `exclude_window_days` | 整数 0–365 | 多少天内做过的题不再出 |
| `queue_cap` | 整数 1–100 | 队列上限 |
| `ticket_ttl_minutes` | 整数 1–1440 | 作答票据有效期 |
| `prefer_new_family` | 布尔 | 是否优先换题目族 |
| `include_diagnosis_attempts` | 布尔 | 诊断里的错题是否进再练 |
| `subjective_subjects` | **可选**；列表，只能取 `zhixing`，必须在 `subjects_enabled` 里；不写或 `[]` 为关（骨架里是 `[]`） | 简答（模型按 Rubric 判分）进再练与复测的科目：打开后作答一律待复核、条目等复核、按 AI 资源计量（specs/zhixing-practice-subjective）。staging 打开时由道法教研在签字时填 `["zhixing"]`，对应开关矩阵 `practice_subjective`（specs/zhixing-practice-subjective-staging） |
| `signed_by` / `signed_at` | 字符串（骨架里为 `null`，签字时填） | |

### 3. 复测 `retest.signed.json`（数学、道法教研）

同样不能加 `$comment`。

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `subjects_enabled` | 列表，取自 `aya`、`zhixing`、`wenli` | 开复测的科目 |
| `ticket_ttl_minutes` | 整数 1–1440 | 作答票据有效期 |
| `queue_cap` | 整数 1–100 | 队列上限 |
| `verify_items_per_task` | 整数 1–5 | 每个验证任务几道题 |
| `followup_enabled` | 布尔 | 是否开 Gate 1 的延迟复测点 |
| `followup_after_days` | 整数 1–365，或 `null`；`followup_enabled` 为 `true` 时必填 | 延迟复测在多少天后 |

### 4. 今日编排 `today.signed.json`（产品 + 教研）

同样不能加 `$comment`。

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `default_budget_minutes` | 整数 20–40 | 没给时间预算时的默认分钟数 |
| `source_priority` | `retest`、`practice`、`plan` 三者的一个排列 | 来源优先级 |
| `entry_minutes.retest` / `.verify` / `.practice` | 整数 1–60 | 复测、验证题、再练条目各按几分钟算 |

### 5. 判断策略 `claims.signed.json`（SIE 负责人 + 教研定阈值；产品定文案）

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `config_version` | 字母或数字开头，≤ 32 字（字母、数字、`.`、`_`、`-`） | 配置版本 |
| `visible_subjects` | 列表，取自 `aya`、`zhixing`、`wenli`、`echo`，不重复 | 判断对家长学生可见的科目（画像可见范围，必停） |
| `templates.node_mastery` / `node_transfer` / `metric` | `key`：小写点分键（如 `math.node_mastery`），三类不能相同；`version`：整数 | 三类判断用的模板。**模板必须已在 `insight.claim_template` 登记为 approved**（首次部署手册 3.3 第 4 步、核对表 3-14） |
| `mastery_gates` | 非空列表，取自 `understand`、`execute`、`stable`、`transfer`、`retain` | 哪些掌握门槛生成判断 |
| `establish.min_gate` | 上面门槛之一 | 判断“成立”至少要到的门槛 |
| `establish.confidence_min` | 0–1 | “成立”的最低置信度 |
| `establish.evidence_min` | 整数 1–10000 | “成立”的最少证据数 |
| `ttl_days.node_mastery` / `node_transfer` / `metric` | 整数 1–365 | 判断有效期（天） |
| `confidence_bands.moderate_min` / `strong_min` | 0 < moderate < strong ≤ 1 | 置信度分档 |
| `metrics.window_days` | 整数 1–365 | 中圈指标窗口 |
| `metrics.min_samples.*`（9 项） | 整数 1–10000 | 各指标最少样本 |
| `metrics.hint_ladder_length.aya` / `wenli` / `zhixing` / `echo` | 整数 1–6 | 各科提示阶梯长度 |
| `metrics.probe_probability.yes` / `no` / `unsure` | 0–1，且 no ≤ unsure ≤ yes | 自评探针的概率映射 |
| `metrics.calibration_bias_epsilon` | 0–0.5 | 自评校准偏差容差 |
| `metrics.persistence.break_days` / `recover_days` | 整数 1–60，break ≤ recover | 持续性的中断与恢复判定 |
| `report.notice` | 1–120 字 | 首份报告顶部提示语 |
| `report.title.student` / `guardian` | 1–120 字 | 首份报告标题 |
| `report.connectives.node_mastery` / `node_transfer` | 1–120 字 | 首份报告的固定衔接短语；**必须同时写进 `report-check` 的 `connective_phrases`** |

staging 不启用中圈指标静默重算（`metrics` 任务，2026-12-04 决定），`metrics.*` 与 `templates.metric` 暂不生效；但加载器仍把它们当必填项，照样要填写并签字。

文案会过禁用推断词表，命中即拒绝。

### 6. 首份报告一致性词表 `report-check.signed.json`（SIE 负责人 + 数学教研起草，产品审核）

| 键 | 类型 | 含义 |
|---|---|---|
| `degree_words` | 对象：程度词 → 正整数（越大越重） | 程度词表 |
| `template_degrees` | 对象：模板键 → 非负整数 | 每个模板允许的最高程度 |
| `conclusion_words` | 非空字符串列表 | 结论词表 |
| `template_conclusions` | 对象：模板键 → 列表（只能引用 `conclusion_words` 里的词） | 每个模板允许的结论词 |
| `connective_phrases` | 非空字符串列表 | 固定衔接短语：不能含程度词、结论词、人设词、数字与引号 |
| `persona_terms` | 非空字符串列表 | 人设名（报告里不能出现） |

模板键要与 `claims` 的 `templates.*.key` 对上。这份词表没签字时洞察服务拒绝启动。

### 7. SIE-03 `sie03.signed.json`（SIE 负责人 + 产品 + 教研）

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `dispute.verification_items` | 整数 1–5 | “我其实会”验证任务几道题 |
| `dispute.verify_within_hours` | 整数 1–24 | 多少小时内推送验证 |
| `dispute.one_off_slip_observe_days` | 整数 1–60 | “偶然失误”观察多少天 |
| `exam.templates.prediction` / `reconcile` | 同 claims 的模板引用，两者不能相同 | 预测与对账判断的模板 |
| `exam.prediction_visibility` / `reconcile_visibility` | 列表，取自 `agent`、`student`、`guardian` | 可见范围（必停） |
| `exam.card_audience` | 列表，取自 `student`、`guardian`，必须在 `reconcile_visibility` 里 | 对账卡读者 |
| `exam.ttl_days_after_exam` | 整数 1–365 | 考后判断有效期 |
| `exam.response_max_score` | 整数 1–300 | 可录入的最高分 |
| `exam.scales` | 非空对象：满分（字符串 "1"–"300"）→ 编码（小写字母开头） | 支持的卷面满分 |
| `exam.interval.level` | **固定 0.8**（骨架已填，不能改） | 区间水平 |
| `exam.interval.z` | 0.5–3.0 | 区间系数 |
| `exam.interval.prior_p` | 0–1 | 先验 |
| `exam.interval.prior_strength` | 0.5–100 | 先验强度 |
| `exam.interval.base_sd` | 0–0.5 | 基础标准差 |
| `exam.interval.gate_p.*`（6 个门槛） | 0–1，随门槛单调不减 | 各门槛对应的得分概率 |
| `triggers.params_version` | `名字@x.y.z`（名字小写） | 触发规则参数版本 |
| `triggers.dedup_days`、`review_due_within_days` | 整数 1–30 | |
| `triggers.encourage_lookback_days`、`break_days`、`exit_after_errors_window_days` | 整数 1–60 | |
| `triggers.exit_after_errors_min` | 整数 1–100 | |
| `triggers.reduce_load_metric_keys` | 非空列表，取自中圈指标键 | 哪些指标触发减负 |
| `copy.next_step.*`（3 条）、`copy.direction.*`（4 条）、`copy.adjustment.*`（5 条）、`copy.action.*`（6 条） | 每条 1–60 字 | 异议回应、偏差方向、调整与动作说明的文案（过禁用推断词表） |
| `erase_scopes` | 非空列表，取自 `claim_ledger`、`facts`、`evidence`、`inference`、`reports`、`uploads` | 删除时覆盖的范围 |

### 8. 时间表 `schedule.signed.yaml`（用户 + 各任务负责人）

任务名、身份、子命令、附加变量已按合成时间表填好（由代码白名单限定）；要填的是每个任务的 `schedule` 与参数里的数字。写法：
`every <N>m`（N 整除 1440）、`hourly :MM`、`daily HH:MM`、`weekly <mon…sun> HH:MM`，时区固定 `Asia/Shanghai`。
`partition-ensure`（每日 03:10）与 `retention-purge`（每日 03:40、`--batch 1000`）照 PLT-23 的签字预填。
`review-replace`（复核结案后写出判分，specs/review-replace-schedule）：参数固定为 `[review-replace]`（全量扫、三科都跑），只填 `schedule`；
不填就不跑，教研结案后的替代判分要运维手动 `--once review-replace`。它与 `mastery-sweep` 读同一组 `LEARNING_MASTERY_CONFIG_*`
（附加变量已填好）：签了哪科的掌握配置，写出后就立即重算哪科那次作答的掌握（specs/review-replace-mastery，掌握写入时机属必停，
由掌握对账的负责人一并签）；一科都没签时只写判分。
`predict`（考试预测，specs/sie-exam-predict-trigger）：参数固定为 `[predict, --all]`，只填 `schedule`，要排在考试当天零点（上海）
之前（零点以后由 `freeze` 冻结、本任务不再取）；它读 `sie03.signed.json`，其中 `exam.prediction_visibility` 至少要含 `agent`，
与已审核预测模板的上限没有交集时任务退出码 2、不写。不填就不跑，不会生成预测，对账卡也就无从生成。
`reconcile`（考后对账，specs/sie-exam-reconcile-trigger）：参数固定为 `[reconcile, --all]`，只填 `schedule`（合成默认每小时 :31；
成绩随时会录，对账只能在冻结之后）。它读 `sie03.signed.json`：生成的对账判断按 `exam.reconcile_visibility` 与模板上限的交集对学生、
家长可见（画像可见范围，必停项，由 SIE 负责人签），`exam.card_audience` 与这个可见范围没有交集、或对账模板未审核时任务退出码 2、不写。
一份考试安排有多条当前成绩且分数不同时不对账（任务输出的 `scores_disagree`），录错的一方删掉后下一轮自动对账；高于区间仍阻断不出卡
（输出的 `blocked`）。不填就不跑，不会生成对账卡。学生、家长要等 BFF 的对账读取通道接上才看得到（第⑤环，另立任务包）。
`triggers`（触发规则评估，specs/sie-triggers-evaluate-job）：参数固定为 `[triggers, --all]`，只填 `schedule`（合成默认每日 04:50，
排在 `sweep` 与 `metrics` 之后）。它读 `sie03.signed.json` 的 `triggers` 段，逐个学生写建议（`insight.intervention_log`，只对 Agent 可见），
不下发：下发要等规则签字登记（`insight.intervention_rule_signoff`，由人执行 SQL）与编排层读取，另立任务包。有学生被核对拒收时任务退出码 1。
建议目前没有保留期（只随整档删除），每天每个学生可能新增几条。
`disputes`（异议定时清理，specs/sie-dispute-sweep-job）：参数固定为 `[disputes]`，只填 `schedule`（合成默认每日 02:40，排在 `sweep` 之后）。
它读 `sie03.signed.json` 的 `dispute` 段（观察天数），把观察期满或判断已终结的“那次只是失误”、判断已终结且事实没有更正的“数据有误”、
判断已推翻而仍在验证中的“我其实会”（要迁移 0091，没执行时只计数）按已有规则结案；学生在异议列表里看到的状态随之从“处理中”变为结案。
调度器拿不到学习服务的令牌，所以这一轮不撤“那次只是失误”的练习（输出 `practice_cancel = off`），练习留在复测列表里直到做完。
不填就不跑，异议一直停在“处理中”，学生也不能对同一判断再提异议。
`metrics`（中圈指标静默重算）staging 不启用（2026-12-04 决定），`model-call-purge` 在 0060 执行并决定启用后才加——两者在骨架里都是注释。

### 9. 周报 `weekly.signed.json` 与 `weekly-check.signed.json`（SIE 负责人 + 产品；词表另需数学教研）

| 键 | 类型与范围 | 含义 |
|---|---|---|
| `titles.student` / `guardian` | 1–120 字 | 成长手记、周报标题 |
| `connectives.lit` / `working_on` / `next`（学生版）、`progress` / `stuck` / `suggestion` / `prediction`（家长版） | 每条 1–60 字 | 各段衔接短语；**必须同时写进 `weekly-check` 的 `connective_phrases`** |
| `max_per_section` | 整数 1–10 | 每段最多几句 |
| `sample.ratio` | (0, 0.5] | 每周抽检比例 |
| `sample.min` | 整数 0–100 | 每周最少抽检份数 |
| `excluded_terms.student` / `guardian` | 短词列表（每个 1–20 字）；家长版至少 1 个 | 排除词表（家长版：同伴比较、排名、层级标签） |

`weekly-check` 的格式与 `report-check` 相同（第 6 条）。
