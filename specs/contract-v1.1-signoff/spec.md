# 插件 API v1.1 签字 · 规格草稿

- 状态：**已确认（2026-11-29，用户“按建议，默认值都同意，从 PR 1 开始实现”）**：第五节五条都按默认。PR 1 是评审清单与表决表（`review.md`），已合并；**2026-11-29 用户确认全部按默认结论签字**，PR 2 做签字后切换。实现记录见 lessons.md。
- 来源：
  - `specs/stage-lesson-staging` 第三节第 1 条：讲评课上 staging（PR 2）的前置条件是插件契约 v1.1 签字，另起本规格，由人签；
  - 用户 2026-11-28 选定的下一步（“先起草契约 v1.1 的签字规格”），讲评课目录（`specs/lesson-catalog`）做完后执行。
- 先例：
  - 插件 API v1.0：先有评审清单（`specs/contract-conformance-sprint1/v1.0-review.md`，61 项）与表决表（`docs/reviews/contract-v1.0-ballot.md`），用户对话确认签字后，按 `specs/contract-v1.0-signoff` 关候选开关、切缺省版本；
  - `learning-internal` 1.1.0：签字写进契约文件的 `info.x-signoff`（签字人、日期、状态、版本、记录出处），说明改为“已签字，之后任何改动走契约变更”（`specs/launch-lt04-learning-internal-v1`）。

## 一、现状（2026-11-29 核对）
- `packages/contracts/openapi/plugin-api.v1.1.yaml` 是候选版，以已签字的 v1.0 为底只做增量（`check_v11_additive` 逐项断言）。增量有四块：

  | 块 | 内容 | 出处 |
  |---|---|---|
  | V1 题面 | 只读方法 `present_item`、`PresentItemContext`、受限富文本题面、`content_state` | `specs/present-item-contract`（PLT-12） |
  | V2 讲评课提问 | `TeachRequest.question`（结构化提问，不收自由文字）、`answer_submitted` | `specs/stage-point-to-ask-answer` PR ① |
  | V3 打开讲评课 | `TeachRequest.lesson_ref`、`whiteboard_dsl` 片段的 `script`（台词稿 `StageScript`） | `specs/stage-lesson-session` ③b-1 |
  | V4 讲评课目录 | 只读方法 `list_lessons`、`LessonCatalogEntry` | `specs/lesson-catalog` PR A |

- 候选版的门槛（签字前只在测试与演练里用，staging 一律不设 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT`）：

  | 位置 | 现在 |
  |---|---|
  | 共享库 `packages/contracts/python/starbuddy_contract/contract.py` | `CANDIDATE_VERSIONS = {"1.1.0"}`，缺省版本 1.0.0 |
  | 阿鸦、知行 `src/contract.ts` | `CANDIDATE_CONTRACT_VERSIONS = ["1.1.0"]`，缺省 1.0.0；文砺不认 1.1.0 |
  | 学习服务 `learning/config.py` | `LEARNING_PRESENT_ITEM_SOURCE=adapter` 与 `LEARNING_LESSON_TICKET_SECRET` 都要求同时设候选开关；staging 设候选开关就拒绝启动 |
  | `Makefile` 契约测试 | 1.1.0 的几行带 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1` |
  | 文档 | 契约 `info.description` 首段、`packages/contracts/README.md` 版本策略 |

- 留给签字时决定的问题散在四个规格的 lessons 里：present-item 待人确认 1、6、7、10、11；stage-point-to-ask-answer P1；stage-lesson-session（签字范围扩大，同 P1）；lesson-catalog C1。

## 二、默认做法：两个 PR，中间等人签字
1. **PR 1：评审材料（只写文档，不改契约）**
   - 新建 `specs/contract-v1.1-signoff/review.md`，照 v1.0 评审清单的格式，把 V1–V4 的每一项列成一行：问题、选项、默认建议、是否破坏性、影响到的适配器与服务、默认结论（待签字）。
     - 每块先列“它加了什么”，再列四个 lessons 里留给签字的问题；
     - 逐项附出处（`文件:行号`），行号以 PR 1 的提交为准。
   - 同一文件末尾附**表决表**（照 `docs/reviews/contract-v1.0-ballot.md` 的做法，篇幅按项数缩小）：
     - 一节“签字后会发生什么”：列第 2 条的改动与出处；
     - 每项一栏“同意 / 修改 / 否决”。
   - 核对候选版与 lessons 里写的已实现行为一致；发现不一致只记进 lessons，不在 PR 1 改契约。
2. **人签字**：用户在对话里逐块或整版确认（照 v1.0 的做法，签字人“用户（对话确认）”）。若有“修改”或“否决”，先按结论改契约（另开 `[NEEDS-HUMAN]` PR），再签。
3. **PR 2：签字后切换（改 `packages/contracts`，`[NEEDS-HUMAN]`）**
   - 契约文件：`info.x-signoff`（照 learning-internal 1.1.0 的写法）；`info.description` 首段改为“已签字，之后任何改动走契约变更”；保留各块的说明原文。
   - 候选门槛：
     - 共享库 `CANDIDATE_VERSIONS` 去掉 1.1.0，变成空集合；
     - 阿鸦、知行的 `CANDIDATE_CONTRACT_VERSIONS` 去掉 1.1.0；
     - 判断逻辑保留，以后的候选版仍走这套。
   - 缺省版本：共享库与三科**保持 1.0.0**（见第五节第 3 条）。1.1.0 只在显式指定时使用：学习服务调 `present_item`、`list_lessons` 与讲评课 `teach` 时本来就是显式指定的。
   - 学习服务：`LEARNING_PRESENT_ITEM_SOURCE=adapter`、`LEARNING_LESSON_TICKET_SECRET` 不再要求候选开关；staging 照旧拒收候选开关本身。
   - 阿鸦的合成内容包（`AYA_CONTENT_PACK`）与合成讲评课包（`AYA_LESSON_PACK`）**照旧只在候选开关打开时读**：它们只给测试与演练，与签字无关（第五节第 4 条）。
   - `Makefile`：1.1.0 的契约测试与一致性测试去掉候选开关；0.9.0、1.0.0 的回归不动。
   - 测试：
     - 候选开关的单测改为“1.1.0 不需开关、未知版本拒绝”；
     - 学习服务、阿鸦、知行各自的启动与配置测试同步改；
     - 各自的变异锚点同步。
   - 文档：`packages/contracts/README.md` 版本策略、`deploy/config/env-inventory.yaml` 与 `deploy/flags/staging.yaml` 里候选开关的用途说明。
   - 不重生 Gate 0 样例：缺省版本不变，Gate 0 跑的是六个学科方法，按 1.0.0（PR 2 里核对样例逐字节不变）。

## 三、不做
- 改契约内容：评审要求的修改另开 PR，不放进 PR 1 或 PR 2。
- 讲评课上 staging：`specs/stage-lesson-staging` PR 2，在本规格的 PR 2 之后做。
- 删除 0.9.0、把缺省版本切到 1.1.0（第五节第 3 条）。
- `insight-service` 等其他契约的签字。
- 知行、文砺实现 `list_lessons` 或讲评课：契约只要求能力声明如实，没实现的回 501。

## 四、验收
- **PR 1**：
  - `review.md` 覆盖 V1–V4 的全部增量与第一节列出的全部待签问题，每项有默认建议与出处；
  - 表决表的“签字后会发生什么”与第二节第 3 条逐条对应；
  - `make check-group-contracts` 通过（只改文档，契约检查不变）。
- **PR 2**：
  - 不设 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT` 时：共享库、学习服务、阿鸦、知行都能按 1.1.0 工作；`present_item`、`list_lessons`、讲评课 `teach` 照常；
  - 缺省版本仍是 1.0.0；0.9.0 显式指定时仍可用；
  - 合成内容包与合成讲评课包不设候选开关时照旧拒读；
  - staging 设候选开关照旧拒绝启动；
  - `check-group-contracts`、`check-group-aya`、`check-group-adapters`、`check-group-learning-a`、`check-group-learning-b` 严格模式通过，Gate 0 样例不变。

## 五、待人确认（括号里是默认）
1. **签字范围**（整版签 V1–V4）。另一种做法是只签 V1，把讲评课的 V2–V4 挪到 v1.2 候选版：v1.2 要另开文件、契约检查与反例都要分开，讲评课上 staging 也要再等一次签字。即 stage-point-to-ask-answer P1、lesson-catalog C1。
2. **签字人与方式**（用户在对话里确认，签字人记“用户（对话确认）”，同 v1.0）。若要另开评审会、请四科负责人与教研代表到会，PR 1 的表决表照样可用。
3. **签字后的缺省版本**（保持 1.0.0）。v1.1 只做增量，1.0.0 的请求照常有效；切到 1.1.0 会让文砺（不认 1.1.0）与三科的能力声明、Gate 0 样例都跟着变，收益只是少写一处显式版本。
4. **合成内容包的开关**（`AYA_CONTENT_PACK`、`AYA_LESSON_PACK` 照旧借用候选开关）。候选版本表空了以后，这个开关只剩“开发与演练”的意思。另一种做法是改名为专门的演练开关，但要改部署清单与三处启动代码，另起。
5. **present-item 待人确认 1**：其中“请求仍须带 `student_ref` 与 `idempotency_key`”与现在的契约不符，`PresentItemContext` 不带学生，幂等键可选。默认在 `review.md` 里按现契约写，并在 present-item 的 lessons 里注明已过时。
