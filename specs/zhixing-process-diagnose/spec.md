# 道法过程诊断的平台入口（学习服务接受 `mode = process`）· 规格草稿

状态：**已确认（2026-11-30，用户“按建议，默认值都同意，开始实现”）**：第八节五条都按默认。实现记录见 lessons.md。
关联：Gate 0 硬条件 H1（`docs/gates/gate-0-evidence.md`）· w13 B03（`docs/gates/w13-debt-and-decisions.md` 2026-11-30 核对，剩余四项之一）·
`specs/e2e-integration-sprint5/lessons.md` 偏离第 1 条、后续第 4 条（“道法 process 诊断没有平台入口……需要评审走同步 diagnose 还是异步任务”）

## 一、目标
道法的诊断结果能经契约写进同一学生模型：学习服务的 `/internal/v1/diagnose` 接受 `mode = process`，三科联调样例里道法也有诊断观察。
B03 剩余四项（道法没有诊断入口、节点全部 `evidence_only`、真实内测只读核对角色、合成证据口径）中，这是唯一不等签字、不等人的一项。
做完只关掉这一项，H1 仍是“不满足”：节点不点亮要等掌握配置签字（B04）。

## 二、现状（2026-11-30 核对）
1. **契约已经支持**：插件 API 1.0.0、1.1.0 的 `DiagnoseRequest.mode` 枚举含 `process`，`prior_evidence` 字段已有，都已签字，本任务不改契约。
2. **知行适配器已经实现**（`adapters/zhixing/src/adapter.ts` 第 543 行起，能力声明 `diagnose: process_mode_only`，同步）：
   - 输入：已判分的作答 `attempts`，加平台给的既往证据 `prior_evidence`（同一作答的 `response_text`，以及指向它的 `scoring_point_span`）。
   - 输出：每道题的每个节点一条观察。命中采分点记 `partial`，没命中记 `inconclusive`；置信度低，一律 `human_review_required`。算法版本 `zhixing-process-diag@0.1.0`，不调模型。
   - 作答证据 ID 由作答内容派生（`responseEvidenceId`），与判分时那条相同。
3. **学习服务拒收**：`services/learning/learning/service.py` 第 87 行只放行 `intake`、`gap_test`，`process` 一律 422。
4. **既往证据现在只按 ID 核对**：学习服务核对 `prior_evidence` 的 ID 属于本学生、本学科，并按平台口径取准入状态（`store.prior_evidence_admission`）。
   证据内容（作答原文、采分点区间）仍取调用方传来的那份。过程诊断的结论完全由这些内容决定，所以不能信调用方给的内容。
5. **联调只有阿鸦、文砺做诊断**：`tools/e2e-cohort/e2e_cohort/cohort.py` 第 208–212 行，道法只有 `zhixing-grade-1`。
6. **落库时把每道作答都当新作答**：`services/learning/learning/store.py` 第 395–412 行先写证据，再查 `platform.attempt`。`attempt_id` 已存在就 409 `ATTEMPT_ID_CONFLICT`，然后写新的作答行。
   过程诊断引用的正是判分时那次作答，照现在的写法必然冲突。
7. **适配器的 4xx 怎么转发**：`adapter_client.py` 把适配器的 422 转成 422 `UPSTREAM_REJECTED`，原错误码放在 `upstream_code`（例如 `MODE_NOT_SUPPORTED`）。

## 三、默认做法（一个 PR）
1. **学习服务放行 `process`**：
   - 诊断模式改为接受 `intake`、`gap_test`、`process`。
   - 适配器不支持该模式时照现有转发：422 `UPSTREAM_REJECTED`，`upstream_code = MODE_NOT_SUPPORTED`（阿鸦、文砺遇到 `process` 时就是这样）。
   - 仍是同步调用，走现有的写入、幂等与计量核对路径，不新增路径。
2. **过程诊断的既往证据由学习服务从库里取**：
   - `mode = process` 时，调用方不得带 `prior_evidence`，带了 422。
   - 学习服务按请求里每道作答的 `attempt_id`，在 `platform.attempt` 里找本学生、本学科的那次判分，再从 `platform.evidence_event` 取它的 `response_text` 与 `scoring_point_span`，组装成 `prior_evidence` 转给适配器。
   - 作答原文必须与库里那次一致，否则 422（适配器自己也会核对，这里提前拦）。
   - 找不到那次判分，或那次判分证据是 C 级：422。C 级不进学习者模型，沿用现有规则。
   - 准入状态照现在的口径，取证据与题目当前登记中更严的那个。
3. **过程诊断引用已有作答，不新建作答**：
   - `mode = process` 时，请求里的作答是对已判分作答的引用：`attempt_id` 必须填，且在库里属于本学生、本学科（见第 2 条）。落库时不再写 `platform.attempt`，也不做 `ATTEMPT_ID_CONFLICT` 检查。
   - 适配器返回的 `response_text` 证据 ID 由内容派生，与判分时那条相同。落库时已存在且内容相同就不重复写；内容不同说明适配器或数据有问题，拒收（502 `ADAPTER_RESULT_REJECTED`）。
   - 新写入的只有观察，观察的 `evidence_ids` 指向判分时已落库的证据。所以道法的过程诊断不产生新的证据事件，只产生观察。
   - 落库路径在学习服务的代码里按 `method = diagnose`、`mode = process` 分支，不改表约束。如果必须改表约束或加列，就停下（第五节）。
4. **联调加一步**：
   - 每名合成学生在 `zhixing-grade-1` 之后加一步 `zhixing-diagnose-process`，对同一作答做过程诊断。
   - 新增断言：三科都有来自诊断请求的观察；道法诊断观察的 `evidence_ids` 都能在库里找到，且都属于本学生。
   - 在干净工作区重生 `tools/e2e-cohort/sample/`，`test_e2e_cohort.py` 照旧逐字节比对。
   - 星图截图不重截：页面没改版，沿用 2026-10-01 定的重截规则。
5. **文档**：更新 `specs/e2e-integration-sprint5/lessons.md` 后续第 4 条与 w13 B03 的状态行。Gate 0 证据包（`docs/gates/gate-0-evidence.md`）不在本 PR 改，下次刷新时一起改。

## 四、不做
- **BFF 与前端入口**：什么时候触发过程诊断（每判完几道道法题、还是学生主动点）、算不算一次消耗、页面怎么显示，都是产品与计量口径，另起规格。本任务只做平台入口与联调。
- 异步任务形态（第八节第 1 条）。
- 掌握计算、证据权重、星亮门槛：观察照现有规则进或不进学习者模型，不改规则。
- 阿鸦、文砺的过程诊断，以及道法 `intake` / `gap_test`。

## 五、输入契约与禁止修改的范围
- 依赖：插件 API 1.0.0 与 1.1.0（已签字）、learning-internal 1.1.0（已签字）、迁移 0001–0064（草稿状态照旧）、知行适配器 0.1.0、知行合成内容包。
- 不改：`packages/contracts/`、`db/migrations/`、计量函数与 `services/learning/learning/meter.py` 的放行口径、掌握计算（`services/learning/learning/mastery/`）、`evals/` 金标、人设。
- **遇到以下情况就停下问人**，不在本 PR 里改：
  - learning-internal 的诊断摘要 schema 容不下过程诊断的结果，需要改契约；
  - 重复作答证据要改表约束或迁移；
  - 过程诊断需要新的计量放行口径（例如不预留就能写）。

## 六、验收标准（可测试）
- [ ] 学习服务 `mode = process` 的库上测试：
  - 正常写入观察，算法版本落库；
  - 同一幂等键重试只写一次；
  - 带 `prior_evidence`、作答找不到、作答原文对不上、引用 C 级、跨学生或跨学科：都 422，且不落库；
  - 不新建作答行，判分时那条作答证据不重复写；
  - 对阿鸦发 `process`：422 `UPSTREAM_REJECTED`，`upstream_code = MODE_NOT_SUPPORTED`，不落库；
  - 计量预留核对与其他诊断相同，没有预留时 409。
- [ ] 学习服务组装的 `prior_evidence` 与库里逐字段一致（测试里篡改库外的输入不影响结果）。
- [ ] 联调新增断言通过；样例在干净工作区重生（`run_metadata.json` 记 `worktree_dirty: false`），道法有诊断观察。
- [ ] 不改契约、迁移、计量与掌握计算：对这几处的 diff 为空。
- [ ] `make check` 严格模式通过（本机 `glyphs.spec` DPR2 两例照实写）；`make check-fast` 通过。

## 七、涉及的必停项
- migrations / RLS / 计量 / contracts / 人设 / 第三方：**否**。
- 判分与掌握计算逻辑：**否**，规则不改。但道法过程诊断的观察会开始写进学习者模型，这是行为变化，见第八节第 3 条。

## 八、待人确认（括号里是默认）
1. **同步还是异步**（同步）：适配器声明同步，不调模型，一次只处理几道题，与 `intake` 同走 `/internal/v1/diagnose`。异步任务要另设任务表，属于迁移。
2. **既往证据谁来给**（学习服务从库里取，调用方不得带）。另一种做法是调用方带、学习服务逐字段核对，但这会让 BFF 也要能读证据原文，与 B17 收紧方向相反。
3. **观察进不进学习者模型**（照现有规则）：键盘作答是 A 级，观察写进 `skill_observation`，同时带 `human_review_required`，与阿鸦、文砺低置信诊断的处理相同。
   如果你希望未复核前不写，要改的是学习者模型写入规则，另起 `[NEEDS-HUMAN]` 规格。
4. **联调样例重生算不算 Gate 证据变动**（算，样例随本 PR 重生）：证据包正文等下次刷新时再改，本 PR 只在 lessons 与 w13 的状态行里记一笔。
5. **是否属于必停项**（不属于）：只改学习服务的放行与组装逻辑、联调工具和测试。遇到第五节列的三种情况就停下。
