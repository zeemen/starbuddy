# T28 异议的两个尾巴：“那次只是失误”的同节点练习，“我其实会”验证结果低于判断时的结案

状态：已确认（用户，2026-12-19：第五节第 1–4 条按默认；第 5、6 条未单独问，按默认）
关联：SIE V1.1 第八章异议三路（“那次是粗心”：接受记录、不立即改判、观察后续同类作答）；`specs/sie-03-dispute-reconcile/spec.md`
范围第 1 条与待人确认 #2；`specs/sie-03-dispute-reconcile/lessons.md` PR② 偏离 1、3；w13 技术债 T28；KGE-04 第二步（`retest_task`）。

## 一、问题

w13 T28 记了两件事：

1. **“粗心”异议触发一次同节点练习没做。** SIE-03 spec 待人确认 #2 默认“只记学生自述、触发一次同节点练习”。
   实现时 0033 的动作没有“练习”编码，一次性练习也不是触发规则，所以只做了“记录 + 观察 14 天后结案”，练习没做（偏离 3）。
2. **“我其实会”在验证任务落地前停在待验证。** 这一半**已经解决**：KGE-04 第二步 PR 3 接通了真实验证任务
   （`LearningVerificationScheduler` → 学习服务 `POST /internal/v1/verification` → `platform.retest_task`，
   原因 `verify_self_report`；复测列表把它当验证题出），非 test 环境不再用接口桩。
   **剩下一个结案缺口**（偏离 1）：验证门槛**低于**判断所述时，学生的异议不成立，原判断也不成立。0032 的流转表里，
   “验证中”只能走两条路：到 `resolved_supported`（要求判断被推翻），或到 `resolved_unsupported`（要求判断回到成立），这两条都不对。
   现在的做法是异议一直停在验证中，`sweep_disputes` 只计 `i_know_stuck`，异议没有终点。

## 二、现状核对（2026-12-19，main 0478da2）

- `insight.dispute`（0032）的约束：
  - `verification_task_refs` 只允许 `i_know` 用（`dispute_refs_i_know`）；
  - `one_off_slip` 只能学生本人提出（`dispute_slip_self`）；
  - 允许 `one_off_slip` 带 `attempt_id`（`dispute_attempt_slip`），但契约请求不带这个字段，洞察服务现在也不填。
- `one_off_slip` 的提出：只写异议行，`next_step = observe_followups`。`sweep_disputes` 的处理：
  - 观察期满（配置 `one_off_slip_observe_days`，合成配置 14 天）→ `resolved_unsupported / self_statement_recorded`；
  - 判断已终结或不可见 → `rejected / claim_no_longer_visible`。
- `platform.retest_task.reason`（0037 的 CHECK）只有六个值：scheduled、early、decay、hint_followup、verify_in_platform、verify_self_report。
  每个单元、每种原因最多一条开着的任务。
- 学习服务复测模块（`learning/retest/tasks.py`）：
  - 作答用途按原因映射，只有 decay 写 retest，其余一律 practice（证据权重不变的保守口径）；
  - 对前端只分“复测”“验证”两类；
  - `verify_self_report` 在读取时判断“验证题做满没有”（配置 `verify_items_per_task`）。
- learning-internal 1.1.0 的 `/internal/v1/verification` 与 `/cancel`：`reason` 是常量 `verify_self_report`，只认洞察服务令牌；
  任务 ID 由异议 ID 与单元确定（uuid5），所以幂等。
- 前端复测列表不显示任务原因，也不出现“粗心”“薄弱”一类词（`apps/web/src/shell/copy.ts`）。

## 三、做什么（默认方案，三个 PR）

### PR 1 [NEEDS-HUMAN]：库、契约与学习服务——新增任务原因 `slip_followup`
- **迁移 0090 草稿**：`retest_task.reason` 的 CHECK 加 `slip_followup`。它不属于任何复测轮次，现有的
  `retest_task_rung_reason` 等约束自然成立。附 down 与库测试（原因枚举、每单元每原因一条开着的任务）。
- **契约 learning-internal（候选 1.2.0，签字前走候选开关）**：`/internal/v1/verification` 的 `reason` 由常量改为枚举
  `[verify_self_report, slip_followup]`；`slip_followup` 时 `item_count` 必须为 1；`/cancel` 能撤这两种原因的任务。
- **学习服务**：
  - `schedule_verification` 接受 `slip_followup`：只建任务、不改掌握；任务 ID 仍由异议 ID 与单元确定；
    同一单元已有开着的 `slip_followup` 时返回那一条；
  - 复测模块：`PURPOSE[slip_followup] = practice`（与验证题同一口径，证据权重不变）；
    `KIND[slip_followup] = retest`（前端显示成普通复测，见待人确认 3）；做满 1 道就算做完（读时判断，同 `verify_self_report`）；
  - 指标：`retest_task` 按原因计数的地方加上这一类。

### PR 2：洞察服务——“那次只是失误”建练习、跟着异议收尾
- `raise_dispute` 的 `one_off_slip` 分支：判断是节点判断（`target_type = node`、有学科与认知层次）时，在写异议的同一事务里
  调 scheduler 建 1 道 `slip_followup` 任务。不是节点判断（例如考试类判断）的，照旧只记录。
- **失败不影响异议（见待人确认 2）**：学习服务不可用、单元不在地图里，异议照常记下，只计数 `slip_practice_failed`。
  事务回滚时照 `i_know` 的做法尽力撤销已建任务。
- **不存任务引用**：0032 不许 `one_off_slip` 带 `verification_task_refs`。任务 ID 可由异议 ID 与单元复算，撤销时按复算的 ID 撤。
- **收尾**：异议撤回、被 `sweep_disputes` 拒绝（判断终结或不可见）、观察期满结案时，撤销还开着的练习任务。撤销失败只计数。
- **对外不变**：洞察服务契约、`next_step = observe_followups`、响应形状都不改，也不对学生说“给你安排了一道练习”。
  练习题出现在复测列表里。

### PR 3 [NEEDS-HUMAN]（可选，见待人确认 4）：“我其实会”冲突结案
- **迁移 0091 草稿**：0032 的流转表加一行 `i_know: verifying → resolved_unsupported`，结论码 `verification_below_claim`。
  条件：判断已按常规生命周期终结（refuted）。
- **洞察服务**：`sweep_disputes` 遇到这种情况走新流转，不再只计 `i_know_stuck`。这条终点对学生、家长不可见
  （异议列表只显示状态码，现有的占位文案键够用）。

## 四、不做
- **观察期满后看“同类错误是否重复出现”并提示“可能不只是粗心”**（SIE 第八章表格）：要判断同类错误、对学生说新的话，
  属于判断模板与对外陈述（必停，B14），另起。
- 不给“粗心”贴任何标签；练习题不带原因，不进周报，不改判断、掌握与错因。
- 契约请求不加 `attempt_id`（异议仍按判断提出）；“数据有误”的原始事实另属 T25。
- 计量：复测列表的作答本来就不扣次，这里不新增计量。

## 五、待人确认（每条都有默认；2026-12-19 用户确认第 1–4 条按默认）
1. **练习怎么建**：
   - 默认：新增任务原因 `slip_followup`（迁移 + 契约 + 学习服务，必停）；
   - 备选：复用 `verify_self_report`，不改库和契约。缺点：和“我其实会”混用；同一单元已有验证任务时会复用成一条；
     还会算进验证题的完成口径。
2. **建练习失败时**：默认异议照常记下、只计数，不重试；备选是像“我其实会”一样整笔失败（学生会看到提交出错）。
3. **前端显示成哪一类**：默认“复测”（现有两类之一，不加新文案）；备选是新增一类“练习”，要新的占位文案键与人写人审的文案。
4. **“我其实会”冲突结案（PR 3）**：默认一起做，加流转、结论码 `verification_below_claim`；备选是维持现状，只计数。
5. **练习的作答用途**：默认 practice（与验证题同一口径，证据权重不变）。改成 retest 会动证据权重，属于必停的掌握计算口径，本任务不改。
6. **几道题**：默认 1 道（SIE-03 spec 写“一次同节点练习”）。

## 验收标准（可测试）
- [ ] PR 1：
  - 迁移 up → down → up 通过；库测试覆盖新原因的建、撤与唯一约束；
  - 学习服务测试：`slip_followup` 只建任务、不改掌握；幂等；做满 1 道算做完；作答用途是 practice；
  - 契约测试与 `make contract-test` 通过；`make check-fast` 通过。
- [ ] PR 2：
  - 节点判断上的“那次只是失误”建 1 道练习；非节点判断不建；
  - 学习服务失败时异议照样记下，计数加一；
  - 撤回、拒绝、观察期满三种收尾都撤销还开着的任务；
  - 洞察服务契约测试不变；禁用推断测试（不出现“粗心”）通过；
  - 新增变异（不建、不撤、失败时整笔回滚）被发现。
- [ ] PR 3：流转表测试逐行核对迁移；冲突异议能结案；`i_know_stuck` 计数归零。
- [ ] w13 T28 行与 SIE-03 lessons 偏离 1、3 更新。

## 涉及的必停项（见 CLAUDE.md）
- PR 1：迁移（0090）、`packages/contracts`（learning-internal）——首行 `[NEEDS-HUMAN]`。
- PR 2：不碰必停项（洞察服务内部逻辑；不改判断模板、禁用词表、可见范围）。
- PR 3：迁移（0091）——首行 `[NEEDS-HUMAN]`。
