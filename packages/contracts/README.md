# packages/contracts · 学科插件 API 契约

学科插件 API 是四科适配器（以及后续三科）与平台之间**唯一的硬接口**（CLAUDE.md 规则 1）。
本目录的任何改动都属于必停项，PR 首行写 `[NEEDS-HUMAN]`。

| 文件 | 说明 |
|---|---|
| `openapi/plugin-api.v0.9.yaml` | OpenAPI 3.1 v0.9（迁移期旧版，须显式指定） |
| `openapi/plugin-api.v1.0.yaml` | **v1.0（2026-10-09 签字，缺省版本）**，见下文“版本策略” |
| `scripts/check_contract.py` | 契约检查：OpenAPI 合法性、示例符合 schema 且证据引用闭合、反例集、验收标准的结构化检查 |
| `tests/counterexamples.py` | 反例集：每个反例都必须被 schema 拒绝。新增规则时同时新增反例 |
| `tests/test_mutations.py` | 变异测试：把契约故意改坏，断言检查能发现，证明每条规则都在起作用 |
| `openapi/plugin-api.v1.1.yaml` | **v1.1（2026-11-29 签字，`info.x-signoff`；起草时是 PLT-12 候选版）**：以 v1.0 为底只做增量，新增只读方法 `present_item`（受限富文本题面，不含答案、解析、采分点、Rubric；不产生证据、不计量）。“只做增量”由 `check_contract.py` 的 `check_v11_additive` 逐项断言；反例在 `tests/counterexamples_v11.py`，变异在 `tests/test_mutations.py` 的 `V11_MUTATIONS`；签字后不再需要候选版开关。**草稿内追加（`specs/stage-point-to-ask-answer` PR ①）**：`TeachRequest` 的可选字段 `question`（讲评课白板上的结构化提问：讲评课引用、锚点、三种意图编码，不收自由文字）与 `answer_submitted`；`check_v11_additive` 只放过这两项、一条条件规则与三个新 schema，`check_teach_question_alignment` 核对锚点、意图、id 规则、步数上限与 `packages/stage` 一致。**草稿内追加（续，`specs/stage-lesson-session` ③b-1）**：`TeachRequest.lesson_ref`（打开讲评课）与 `whiteboard_dsl` 片段的 `script`（台词稿 `StageScript`：台词与预制答疑）；同一个检查也核对台词稿的字段、角色、问法、上限与 `packages/stage/src/script.ts` 一致，台词正文用探针核对拒收 HTML 与不可见字符。**草稿内追加（再续，`specs/lesson-catalog` PR A）**：只读方法 `list_lessons`（讲评课目录：讲评课引用、节点、题、标题与步数；不含讲解 DSL、台词与答疑；`context` 用 `PresentItemContext`，不计量、不产生证据）；`check_v11_additive` 放过这一个方法的路径、schema 与示例，`check_list_lessons` 核对目录字段、不含讲解内容、标题与步数上限与 `packages/stage` 一致 |
| `python/starbuddy_contract/present.py` | 题面的平台侧白名单（逐字段重建、答案类字段名黑名单、不可见与双向控制字符、题面总字数 ≤ 8000）：学习服务、一致性测试、契约检查共用这一份 |
| `openapi/learning-internal.v0.yaml` | 学习服务内部 API v0（BFF → 学习服务）：**写入已下线**，`/internal/v0/grade`、`/internal/v0/diagnose` 一律 410（LT-04 决定记录（再续）第 1 条）；其余内容留作追溯 |
| `openapi/learning-internal.v1.yaml` | 学习服务内部 API v1（信封写入、重放接口、模型路由、冲刺 4-H 的今日计划 `POST /internal/v1/plan`），2026-10-20 签字为 1.1.0 正式版（LT-04，`info.x-signoff`）；签字前挡住写入与 plan 的开关 `LEARNING_INTERNAL_V1` 已删除，写入改由 BFF 服务身份 + 计量核对把关、证据等级与用途由学习服务推导（见 `services/learning/README.md`）。1.1.0 的内容（KGE-04 第二步 PR 3 起追加，随这次签字一并冻结）含 `POST /internal/v1/mastery/get`、`/mastery/explain`（请求与响应直接引用知识服务 v0.9 的 schema）与 `POST /internal/v1/verification`（只接受洞察服务令牌，不返回题目）等；**1.2.0 候选**（T28 PR 1，`specs/t28-dispute-followups`，签字前走候选开关）：验证任务的原因由常量改为枚举 `[verify_self_report, slip_followup]`，`slip_followup` 只能 1 道，撤销接口两种都撤；检查在 `check_contract.py` 的 `INTERNAL_V1_COUNTER` / `INTERNAL_V1_REFS`，变异在 `test_mutations.py` 的 `INTERNAL_MUTATIONS` |
| `openapi/knowledge-service.v0.9.yaml` | 知识服务 API（KGE 第八章十个工具），草稿 v0.9。公共层读知识、题目、采分点；个人层写证据、读掌握 |
| `openapi/knowledge-service.v0.10.yaml` | **知识服务 v0.10（KGE-12 B，2026-11-07 签字，`info.x-signoff`）**：以 v0.9 为底只做增量，新增 `standard.search`（标准知识检索，由知识服务转发到 WeKnora；先过滤后检索，六个教材维度必填；公共层上下文、数据级别固定 L2；命中不带答案类字段，`evidence_ids` 恒为空）。检查在 `scripts/check_knowledge_v010.py`（`check_contract.py` 默认运行时一起调用，逐项断言 v0.9 的 schema、路径、示例不变），反例在 `tests/counterexamples_v010.py`，变异在 `tests/test_mutations.py` 的 `V010_MUTATIONS`。知识服务迁移期同时接受 0.9.0 与 0.10.0（按请求的 `contract_version` 选契约校验、响应回同一版本），`standard.search` 只在 0.10.0 下有 |
| `openapi/insight-service.v0.9.yaml` | 洞察服务 API（SIE 第九章九个工具，另加 SIE-02b 第二步追加的首份报告 `insight.report`），草稿 v0.9。画像视图、判断解释、异议、预测与对账、事实记录、导出与删除 |
| `scripts/check_services.py` | 两份服务契约的检查（`check_contract.py` 默认运行时一起调用）；反例在 `tests/service_counterexamples.py`，变异在 `tests/test_mutations.py` 的 `SERVICE_MUTATIONS` |
| `python/starbuddy_contract/` | 共享库：契约加载与校验、平台侧核对规则。学习服务与一致性测试共用（冲刺 1-A） |
| `conformance/` | 与学科无关的一致性测试：对运行中的适配器跑同一套测试，输出 Gate 0 覆盖率。见 `conformance/README.md` |
| `requirements-dev.txt` | 检查脚本与一致性测试的依赖（许可证已核，见文件头注释） |

起草计划与验收标准：`specs/contracts-plugin-api-v0.9/spec.md`；两份服务契约见 `specs/service-openapi-v0.9/spec.md`。

## 运行检查

```bash
python3 -m venv .venv && .venv/bin/pip install --require-hashes -r packages/contracts/requirements-dev.lock  # 与 CI、scripts/bootstrap-deps.sh 相同；改了 requirements-dev.txt 要重新生成锁
make contract-test PYTHON=.venv/bin/python      # 约 1 秒，check-fast 也会跑
make contract-mutation PYTHON=.venv/bin/python  # 约 15 秒，make check 会跑
make conformance PYTHON=.venv/bin/python        # 一致性测试：参考假适配器与阿鸦（约 5 秒）
make conformance-mutation PYTHON=.venv/bin/python  # 一致性测试的变异测试（约 30 秒）
```

没装依赖时，两个目标都只打印“跳过”，不算失败。CI 里请设 `CONTRACT_STRICT=1`，这样缺依赖会直接失败。装了依赖后，任何一项不通过都会让 `make` 返回非零。

## 版本策略

- 语义化版本。`info.version`、`RequestContext.contract_version`、信封里的 `contract_version` 三处必须一致。
- **非破坏性变更**（升次版本号）：新增可选字段、新增枚举值（例如新学科、新错因编码）、新增方法。
- **破坏性变更**（升主版本号）：删除字段或枚举值、把可选改成必填、收紧取值范围、改变字段语义。
- v0.x 期间允许破坏性变更，但每次都要在 PR 描述里列出影响到的适配器。W4 冻结为 v1.0 之后，破坏性变更必须有迁移期。
- **v1.0**（`openapi/plugin-api.v1.0.yaml`，2026-09-28 起草；**2026-10-09 签字**，61 项按默认结论采纳，
  `docs/reviews/decisions-2026-10-09.md` 第五节）：相对 v0.9 的破坏性变更列在文件的 `info.description` 里，
  每条都有“v0.9 接受、v1.0 拒绝”的用例（`tests/counterexamples_v1.py`）。签字后（`specs/contract-v1.0-signoff`）：
  共享库缺省版本与三科适配器的 `DEFAULT_CONTRACT_VERSION` 都是 1.0.0，1.0.0 不再是候选版，不需要 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT`。
  **迁移期**：v0.9 保留为旧版（终点另定，删除前先把两份服务契约改指 v1.0），期间学习服务同时接受两个版本；适配器路径不变，
  以 `contract_version` 协商。共享库按环境变量 `STARBUDDY_CONTRACT_VERSION` 选版本（缺省 1.0.0；0.9.0 须显式指定）。
  `learning-internal.v1.yaml` 与之配套（新增重放接口），已于 2026-10-20 签字为 1.1.0（LT-04，`info.x-signoff`）；学习服务的开关
  `LEARNING_INTERNAL_V1` 随之删除，/internal/v1 写入改由 BFF 服务身份 + 计量核对把关。`insight-service` 契约仍待签字。
- **候选版开关**：共享库 `CANDIDATE_VERSIONS` 与三科 `CANDIDATE_CONTRACT_VERSIONS` 里的版本签字前只在测试与演练里用，
  需显式设 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1`（适配器另可用 `--allow-candidate-contract`）。**插件契约目前没有候选版**：
  v1.1（1.1.0）已于 2026-11-29 签字（`specs/contract-v1.1-signoff`，`info.x-signoff`），判断逻辑保留给以后的候选版。
  **learning-internal 1.2.0 是候选版**（2026-12-19，T28 PR 1，`info.x-candidate`）：内部契约不按请求选版本，学习服务签字前只在同一个开关打开时
  接受 1.2.0 新增的取值（`reason = slip_followup`），否则 400；staging 带这个开关拒绝启动。签字后把 `x-signoff` 改成 1.2.0、删掉 `x-candidate` 与学习服务的门槛。
  阿鸦的合成内容包（`AYA_CONTENT_PACK`、`AYA_STEM_OVERLAY`、`AYA_LESSON_PACK`）只给测试与演练，照旧借用这个开关（评审清单 G5）。
- **v1.1**（`openapi/plugin-api.v1.1.yaml`，**2026-11-29 签字**，评审清单 `specs/contract-v1.1-signoff/review.md` 全部按默认结论）：
  以 v1.0 为底只做增量（题面 `present_item`、讲评课提问与打开、讲评课目录 `list_lessons`）。签字后缺省版本仍是 1.0.0，
  1.1.0 在显式指定时使用（学习服务调题面、目录与讲评课时都显式指定），不再需要候选版开关。
- 契约测试**由契约生成**，不由写适配器的同一个会话手写（ClaudeCode 执行方案 第六章）。

## 设计要点（评审时请重点看）

1. **适配器不写平台表，也不读平台表**。证据以 `evidence` 草稿的形式放在响应里，带适配器生成的 UUID；学习服务按这个 ID 落库（ADR 01）。适配器需要的既有证据、错因、掌握度时间序列，都由平台放进请求（`prior_evidence`、`recent_evidence`、`ReportRequest.evidence / error_attributions / mastery_history`），适配器不自行查库，也不保存副本。
2. **判分没有自由文本**。检查脚本遍历六个响应的完整 schema 树，任何字符串字段都必须有 enum、const、pattern 或 format 约束；开放对象和 `patternProperties` 也不允许。只有两处例外：学生作答或转写原文（`EvidencePayloadText.text`），以及 teach 的讲解文本；例外字段也必须限长。所有 pattern 都必须同时锚定开头和结尾，否则也算没约束。采分点片段只引用原文偏移，不复制文本。六个响应信封之外不允许任何额外字段（`unevaluatedProperties: false`）。评语由人设层单独生成。
2a. **复核规则写进结构**。模型判分一律算主观维度；主观维度的置信度 ≤ 0.5，并且必须复核；`verdict = needs_review` 必须复核且低置信；验证器报了边界原因码必须复核；采分点无法判定必须复核；维度分为 null 时，必须列出被排除的维度并复核。验证器或规则判分的维度必须带已登记的 `rule_ref`；验证器判分还要带验证器对象和版本。grade 至少要带一条新证据。
3. **计量字段**。`diagnose`、`grade`、`teach` 用 `MeteredContext`，`usage_id` 必填；六个方法都要求 `idempotency_key` 必填。
4. **内容准入**。证据带 `admission`，结果必须带 `semantics`（`formal` / `practice`）。只要有一条证据未准入，结果就只能是 `practice`，并且必须复核。
5. **可追溯**。`model_version` 必须是 `model:供应商/模型@版本` 或 `algo:名称@版本`，不允许 `routed` 这类值。
6. **数据级别**。每个请求都带 `data_class`，插件请求都能关联到学生，所以只允许 L2 或 L3（ADR 09 §2）。适配器如果要调用模型，必须经平台模型路由（ADR 04）。
7. **异步**。`diagnose`、`grade` 可以返回 `202 + job_id`，平台轮询 `GET /jobs/{job_id}`。受理时回传 `usage_id` 和 `idempotency_key`；同一个 key 重试返回同一个 job_id。任务结果的类型与 method 绑定，只有 succeeded 状态才带结果。

## 两份服务契约的要点（v0.9）
- **统一信封**：每个 200 响应都带 `result`、`evidence_ids`、`confidence`、`source_version`、`model_version`、`human_review_required`、`contract_version`，信封外不允许额外字段（KGE 第八章）。
- **工具即接口**：路径 `POST /v0/<工具名>`，`operationId` 为工具名（点换成下划线）；清单与 KGE / SIE 文档逐一对应，多一个少一个都算失败。KGE-03 的 MCP 工具由同一份契约生成。
- **公共层不含个人数据**：知识服务的 `node.*`、`page.*`、`item.*`、`rubric.*` 请求不带学生标识，请求与响应的字段名里没有学生、作答、账号、家长等个人层字段（规则 13）。题干、答案、解析不经知识服务返回。
- **判断先于展示**：洞察服务里面向学生家长的文字只有 `RenderedStatement`，必须带 `claim_id`，状态只能是假设、成立、待验证（待验证画虚线）；除此之外没有自由文本（规则 11）。
- **不做名次与概率**：洞察服务的请求与响应里没有名次、百分位、概率类字段与取值（平台规划 v1.3 §3）。
- **证据等级**：`evidence.write` 只接受 A、B 两级，拍照只能是 B 级；C 级不进学习者模型（技术蓝图 v2.1 §2.1）。
- **幂等与计量**：写入类工具必须带 `idempotency_key`；两份契约都不带 `usage_id`，计量在插件请求与 BFF 层。
- **词表与字段字典**：两份契约的描述、枚举、示例、属性名、`const` / `default` 都过禁用推断词表（`docs/design/sie/sie_lexicon.py`，编码里的 `_ . -` 换成空格再查）；洞察服务示例里的字段必须在 SIE 字段字典里，来源与受众要符合字典登记。
- **无约束文本的判定**：字符串必须有 enum / const、允许的 format（uuid、date、date-time、uri-reference），或者不能接受任意文字的 pattern（用含空格与中文的探针验证）；没有类型的 `{}`、没有字段清单的对象、`unevaluatedProperties: true`、`prefixItems`、内联二进制一律报错。

## 结构上表达不了、由平台侧校验的规则（服务契约）
- `rubric.get` 响应的 `rubric_version` 等于请求里的 `rubric_version`。
- 预测区间 `low ≤ high ≤ 满分`。
- 对象（判断、考试记录）属于请求的 `student_ref`；不属于时与“不存在”响应相同。
- 上下文包与记录里的来源、受众，与字段字典为该字段登记的来源、可见范围一致（示例由检查脚本核对，运行时由洞察服务强制）。

## 结构上表达不了、由平台侧校验的规则
- 分数不超过满分；总分与各维之和一致。
- `result.rubric_version` 等于请求里的 `rubric_version`。
- 证据引用闭合：`evidence_ids` 只能指向本响应的草稿，或者请求里的既有证据（示例已由检查脚本验证闭合）。
- 请求 `subject` 与 `item_ref`、`skill_node` 的前缀一致。
- 申诉（`appeal = true`）的结果必须复核。
- `semantics` 按结果引用的全部证据（请求里的加本次草稿）的准入状态重新判定，适配器声明的只能更严；`forecast` 只计已准入证据。
- `rule_ref` 必须在平台 Rubric / 验证器注册表里，否则按模型判分处理。
- `EvidencePayloadText.text` 只能是学生原文，不能是评语（由人设与判分评测抽检）。

## 四科 × 六方法映射（完整方案 5.4 → 契约字段）

下表说明完整方案 5.4 映射表中的每一格，在契约里分别对应哪些请求字段。“阶段”一列取自各科适配器设计 v0.2。

| 方法 | 文砺 wenli | 阿鸦 aya | 知行 zhixing | 开口成章 echo |
|---|---|---|---|---|
| diagnose | M1 试卷 OCR：`mode=paper` + `paper_image_refs`；OCR 低置信 → `ocr_confirmation_required` | 三阶段动态诊断：`mode=intake/gap_test` + `attempts`；`self_report=guessed` 降权 | F1 + F3 反推过程四步：`mode=process` + `attempts` | 入口筛查与转写证据：`mode=intake` + `attempts[].response.transcript_ref`（阶段 0） |
| plan | M2 处方：`mastery` + `constraints`，只输出学科处方 | 规划 Agent 的优先级与复测清单：`PlanTask.kind=retest/practice` | 候选任务与前置关系：`prerequisite_task_ids`（阶段 1） | 五步单元闭环模板（阶段 1） |
| teach | M3 微课 + M6 三级提示：`mode=hint/lesson`，`persona_id=miaobi` | 教练 0–6 级提示：`allowed_hint_level`，`verified_claims`，`persona_id=aya` | 点点主持 F1/F2/F4：`persona_id=diandian`；方圆不在 teach 内 | NPC 场景 + 点点提示（阶段 1）；雅典娜不在 teach 内 |
| grade | M5 五维：`dimensions[].subjective=true` → 低置信 + 复核；quiz 规则判分：`judged_by=rubric_rule` | 验证器 v0：`judged_by=verifier`，边界情况 `verdict=needs_review` + `verifier.reason_codes`；过程题：`scoring_points` | F3 采分点：`scoring_points`；M2 定位：`judged_by=verifier`；**只接道法** | Rubric A/B/C；D 维 `score=null` + `excluded_dimensions`；异步 `202` |
| generate_variation | 同能力格、同错因，从已审题库选题 | 同节点、同陷阱码，`exclude_item_refs` 不重推原题 | 同节点、同错因；时政变式只能来自白名单素材 | 阶段 1 新建题库后接入 |
| report | 七域雷达、错因分布：`skill_summary`、`error_distribution`；位次和提分只在 `forecast` | 三视角字段；`forecast` 只基于已准入内容 | F9 学情字段 | 双语报告字段（阶段 0 作为字段提供者） |

目前找不到对应契约字段的内容，已列入 spec 的“待人确认”：
- 文砺“作文二改幅度”没有数据来源（wenli adapter-design §1）。
- 知行的 skill_node 坐标还没定：五维，还是过程四步（zhixing adapter-design §1，待教研）。
