# 道法简答题进再练与复测 · 规格草稿

状态：**已确认（2026-12-04，用户“按默认，默认值都同意，开始实现”）**：第九节六条都按默认。实现记录见 lessons.md。
来源：
- `specs/zhixing-diagnosis-session/lessons.md` 第二节第 1、2 条：道法错题进不了再练；道法的再练与复测取不到题面，作答也不认文本；
- `specs/review-upheld-replacement-grade`（PR #91 已合并）：去掉了第一道挡板“待复核”，同时把余下的障碍记为另起；
- 用户 2026-12-04：“已合并，按建议起草下一步的规格”。

依据：
- `specs/practice-loop-stage1/spec.md` 第 89 行与待人确认 #7：首发只出客观题；主观题判分一律待复核、闭不了环，要按 AI 资源计量；
- `specs/retest-delivery-kge05`；
- `specs/metering-v2/lessons.md:29`：题库自练开始即计数、没有释放；
- 迁移 0058 `platform.learning_meter_check`；
- 插件契约 1.1.0 的 `present_item`（`short_answer` → `answer_format.kind = text`）；
- CLAUDE.md 规则 3、4、11、12。

**必停项**：
- 计量与扣次规则：是；
- 判分口径：否。不改 Rubric、置信度与复核规则，但推翻了再练“只出客观题”的决定（#7），按必停处理；
- 学生可见文案：只放 `{{TODO_COPY:…}}` 占位。

各 PR 描述首行都写 `[NEEDS-HUMAN]`。

## 一、问题
道法的题现在只有简答（合成内容包 4 道都是 `short_answer`，由模型按 Rubric 判分）。PR #91 之后，复核以 upheld 结案的道法错题已经能进再练的错题条目，
但条目仍然练不起来：
1. **选题只出客观题**：`practice/service.py::objective` 只留判分方式为验证器或确定性 Rubric 的题（审查 S7）。道法简答登记为 `model_rubric`，
   所以没有候选，条目显示 `unavailable / no_objective_candidate`。复测复用同一套选题，情况相同。
2. **题面拿不到**：`present_item.present_view` 默认只收 `single / multi / fill`（CLASSIC）。简答转成的 `text` 题型只给道法诊断，再练、复测按没有题面处理。
3. **作答不认文本**：
   - 学习服务：`practice/answer.py::validate_answer` 只认 `fill` 的文本（≤ 200 字）和选择题，复测复用它；
   - BFF：`practice/ticket.ts` 的 `ItemFormat` 只有 `single / multi / fill`；
   - 前端：`PracticeItem.tsx` 与 `RetestItem.tsx` 只有填空输入框和选项；
   - 学习服务内部 OpenAPI：`practice-internal.v0.yaml:225`、`retest-internal.v0.yaml:240` 的 `format` 枚举不含 `text`。
4. **待复核期间条目会一直出新题**：道法作答一律待复核。待复核的作答既不算错题、也不闭环（`queue.wrong_reason` → `PENDING_REVIEW`），
   所以作答后条目仍是 `due`、轮次不变，学生可以一直换题再答，每答一次都调一次模型。
5. **计量**：再练作答按题库自练计次（`METER.COUNTED`，开始即计数、没有释放），这是为“不调模型的客观题”定的口径。
   简答判分要调模型（经学习服务路由），按 #7 的原意应当按 AI 资源计量。

## 二、做什么（一句话）
在配置里按学科打开“简答进再练与复测”（只开道法）。打开后：
- 选题收 `model_rubric` 的简答题，题面带字数上限；
- 作答收文本，经现有 grade 路径判分，判分仍然待复核；
- 条目在待复核期间改为“等复核”，不出新题；复核以 upheld 结案、`review-replace` 写出替代判分后，按现有规则继续。

计量改按 AI 资源预留、结算、回滚。客观题的全部行为不变。

## 三、设计要点
1. **开关**：再练配置新增 `subjective_subjects`（学科列表）。
   - 校验：缺省空；只允许 `zhixing`；必须是 `subjects_enabled` 的子集；
   - 合成配置（测试）设 `["zhixing"]`；签字配置的值由教研签字时给，仓库里不写建议值；
   - 复测读同一个开关（复测选题复用再练的 `pick`）。
   - 开关关着的学科：选题、题面、作答、条目状态、计量都与现在逐字节相同（对拍测试）。
2. **选题**：
   - 开关打开的学科，`objective(subject)` 的判断改为 `grading ∈ {validator, deterministic_rubric, model_rubric}`；
     判分方式不知道的题仍不出（`grading` 为空 → 不出）。
   - 其余学科仍只留客观题。
   - `no_objective_candidate` 在打开的学科不再出现，没有候选时报 `no_candidate`。
3. **题面**：
   - 开关打开的学科，`present_view` 的 `formats` 加 `text`；
   - 题面视图带 `max_length`，取 present_item 给的上限与 4000 中的较小者（同道法诊断，`clean_adapter_view` 已有这条规则）；
   - 选择题与填空的题面不变。
4. **作答**（学习服务）：
   - `validate_answer` 收 `format = text`：`answer = {text}`，去掉首尾空白后非空，长度 ≤ 题面的 `max_length`；不合格就 422 `INVALID_ANSWER`，不调适配器、不落库；
   - 判分请求照旧组装 learning-internal v1 的 GradeIngest，`ingest.channel = keypad`，`purpose` 按现有口径
     （再练 practice；复测按任务原因，同 `retest/tasks.py::PURPOSE`）；
   - 返回仍只有判分结论、条目新状态，待复核时带 `pending_review: true`。不带分数明细、维度、证据与解释（规则 3、11）。
5. **待复核期间的条目状态**（再练规则的变更，见第九节 #3）：
   - 判定：本单元最近一次错题之后，如果有一次在开关打开学科里、仍待复核的作答，条目显示 `waiting`；
     `next_round_at = null`，新增可选字段 `waiting_reason`（`round_delay` / `pending_review`），不出新题，`next` 回 409 `PRACTICE_NOT_DUE`；
   - 解除：复核以 upheld 结案，`review-replace` 写出替代判分后，这次作答按替代判分的结论算——
     - incorrect / partial：算一轮做错，进入下一轮，按 `round_delay_hours` 开放；
     - correct：闭环；
   - 其他结案码：原判分一直待复核，条目一直等复核。不加超时自动放开（第九节 #4）。
   - 客观题与开关关着的学科：口径不变（待复核的作答照旧不算错、不闭环，也不让条目等复核）。
6. **计量**（必停）：
   - 开关打开的学科，简答作答不走题库自练计次，改走 AI 资源：BFF 先预留 `ai_active_time`（与现有直接判分同一个 `meter_reserve(…, method='grade')` 口径），
     判分成功后结算，失败时回滚；学习服务按 `METER.DIRECT`（预留中）核对；
   - 客观题照旧计次；
   - 预留量、单日上限沿用现有的 `ai_active_time` 规则，不新增额度项、不改额度表；
   - 幂等：同键重试不重复预留、不重复判分（沿用 ingest 的幂等与封存）。
7. **作答上限的三处一致**：前端 `maxLength`、BFF 校验、学习服务校验都以题面的 `max_length` 为准（≤ 4000）。
   BFF 不信任前端，按票据里记下的 `max_length` 再校验一次（票据新增该字段）。
8. **规则 12**：作答文本只送判分，不做任何别的推断；不进日志（沿用现有作答日志的字段白名单）。

## 四、分 PR
- **PR 1（学习服务）**：
  - 再练配置 `subjective_subjects` 与校验；
  - 选题、题面、作答校验；
  - 条目的“等复核”状态与 `waiting_reason`；
  - 计量核对按学科与题型选 `COUNTED` 或 `DIRECT`；
  - 内部 OpenAPI 两份加 `text` 与 `max_length`，`waiting_reason` 为可选字段（只增不改）；
  - 测试与变异（再练、复测两组变异各补关键检查）。
- **PR 2（BFF）**：
  - 票据 `format` 收 `text` 并带 `max_length`；作答 `{text}` 的校验；
  - 简答作答改走 AI 资源的预留、结算、回滚，客观题照旧计次；幂等测试（规则 4）；
  - 条目视图转出 `waiting_reason`。
- **PR 3（前端）**：
  - 再练、复测做题页的简答多行输入框，显示字数与上限，与道法诊断同一组件做法；
  - “等复核”状态的显示：文案 `{{TODO_COPY:practice.pending_review_wait.*}}` 占位，人写人审，并入禁语扫描；
  - e2e：道法条目 → 简答作答 → 显示等复核。

每个 PR 都跑 `make check`；PR 2 另跑计量幂等测试；PR 3 并入文案禁语扫描。

## 五、不做
- **道法知识打标的发布**：真实数据进再练还需要已发布的道法打标，这是内容侧的工作，本规格的测试用合成打标；
- **真实的判分方式与 Rubric 版本登记**：现在只有合成登记 `practice/fixtures/synthetic-items.json`，真实来源随 present_item 契约另定。
  所以 staging 打开要另起，只改部署配置；
- **`review-replace` 接入调度**：等 ADR 03 / 10。在那之前，“等复核”的条目要靠人工跑一次任务才能继续；
- **数学主观题、语文、英语**；
- **掌握**：道法没有掌握配置；替代判分的置信度照抄 0.4，低于合成阈值；
- **复核时限与超时放开**（见第九节 #4）；
- **改动**：契约 `packages/contracts`、迁移、判分 Rubric 与置信度、复核原因的生成规则、额度表、人设语料、`evals/` 金标，都不改。

## 六、影响
- **学生可见**：
  - 再练、复测的道法条目可以做简答；
  - 作答后显示“等待复核”（已有文案）；条目显示“等复核”（新文案，占位）；
  - 不新增关于学生的陈述（规则 11）。
- **成本**：每次道法简答作答调一次模型。因为等复核期间不出新题，每个条目在复核前最多调一次。
- **复核队列**：每次道法再练作答进一条复核任务。量由开关与签字配置控制。

## 七、输入契约与禁止修改的范围
- **依赖**：迁移 0001–0064（不新增）；插件契约 1.1.0 `present_item` 与 `grade`；learning-internal v1；PR #91 的 `review-replace`；
  0058 的计量核对；知行适配器的 `generate_variation`（已实现，只从已准入的题里选）。
- **不改**：`packages/contracts/`、`db/migrations/`、知行适配器、审核台、额度表、掌握规则与配置。
- **遇到以下情况就停下问人**：
  - 计量需要新的额度项、新的预留方法，或要改迁移；
  - `learning_meter_check` 不认再练用途的预留；
  - 需要改插件契约。

## 八、验收标准（可测试）
- [ ] 开关关着：再练、复测的全部现有测试不改即通过；对拍道法与阿鸦，选题、题面、状态、计量逐项不变。
- [ ] 开关打开（合成配置、合成打标、合成题面）：
  - 道法错题条目 → `next` 出简答题，题面带 `max_length`；
  - 文本作答 → 判分待复核，返回 `pending_review: true`，条目变 `waiting` / `pending_review`，`next` 409；
  - upheld 结案并跑 `review-replace` → 条目按替代判分进入下一轮或闭环。
- [ ] 作答校验：空文本、超长、带 `choice`、多余键都回 422，不调适配器、不落库。
- [ ] 计量：
  - 简答作答没有预留时 409（真实核对，`real_meter`）；
  - 成功后结算，失败后回滚，同键重试不重复（BFF 幂等测试）；
  - 客观题仍按计次。
- [ ] 复测：道法复测任务同样能出简答、收文本、等复核。
- [ ] 前端：简答多行输入、字数显示与上限；等复核状态的文案只是占位，并入禁语扫描。
- [ ] 每个 PR `make check` 通过；新增变异全部被发现。

## 九、待人确认（括号里是默认）
1. **推翻“再练只出客观题”（#7 / 审查 S7），只对道法打开**（是，经配置开关 `subjective_subjects`；签字配置缺省空）。
   另一种是道法改出客观题（选择题）。但内容包里现在没有道法客观题，需要内容侧先补。
2. **计量：道法简答作答按 AI 资源预留、结算、回滚**（是，复用直接判分的 `ai_active_time` / `grade` 预留口径，不新增额度项）。
   - 已核对：0009 的资源—方法表里 `ai_active_time` 允许 `grade`；0058 的核对对预留返回 `reserved`，学习服务用 `METER.DIRECT` 即可认。
   - 还要定：`ai_active_time` 是按时长计的资源，每次简答作答预留、结算多少。默认沿用 BFF 现有判分预留的取值；
     PR 2 若发现没有现成口径，就停下问人，不自己定数。
   - 另一种：照旧按题库自练计次，不额外计 AI 资源。最简单，但模型成本不计量，与 #7 的理由相反；
   - 再一种：两者都计。
3. **待复核期间条目“等复核”、不出新题**（是）。
   另一种是照旧可以继续出新题（现行规则）。那样每答一次调一次模型、进一条复核，成本与复核量都不受控。
4. **等复核不设超时**（是）。另一种是超过 N 天自动放开，按“未判”处理，需要定 N 与放开后怎么算。
5. **复测与再练一起打开**（是）。道法没有掌握配置，复测结果不影响掌握；道法复测任务目前也只能来自 hint_followup 与人工路径。
6. **分 3 个 PR，按学习服务 → BFF → 前端的顺序**（是）。
