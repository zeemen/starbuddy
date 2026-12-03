# 道法诊断会话 · 实现记录

- 规格：`spec.md`（2026-12-03 用户确认，第八节七条都按默认）。三个 PR 依次提，每个合并后再开下一个。
- 本文件先记 PR 1（学习服务）；PR 2（BFF，`[NEEDS-HUMAN]` 计量）、PR 3（前端，文案占位）随各自的 PR 补。

## 一、PR 1 改了什么
| 位置 | 改动 |
|---|---|
| `learning/diagnosis/profiles.py`（新） | 每个学科一份会话配置：选题算法与参数、判分信封的 Rubric 版本与内容版本、题型。阿鸦取值与原模块常量逐字节相同 |
| `learning/diagnosis/engine.py` | 新增 `trace_cover`（`zhixing-diag-cover@0.1.0`）与 `TRACES`（算法版本 → 复算函数）；阿鸦的 `trace` 不动 |
| `learning/diagnosis/service.py` | `start` 按“配置里有、且构造时给了选题来源”的学科放行；选题、参数、判分信封、题型与作答校验按会话学科取 profile；新增 text 作答校验 |
| `learning/diagnosis/presenter.py`、`learning/present_item.py` | 题型多一个 `text`（简答，带 `max_length`）；`present_view` / `present_cached` 多一个 `formats` 参数，缺省只收单选、多选、填空 |
| `learning/diagnosis/source.py`、`fixtures/daofa-synthetic.json`（新） | 道法合成夹具（`MORAL.SYN.*`，只有关联边，题号借用知行合成内容包四道题，不含答案）；夹具题目允许 `max_length` 键 |
| `learning/app.py`、`learning/config.py` | 道法选题来源：fixture 模式用道法夹具；knowledge 模式要 `LEARNING_DIAGNOSIS_TARGETS_ZHIXING` 与 `LEARNING_DIAGNOSIS_MAP_VERSION_ZHIXING` 同设（只设一个拒绝启动，都不设道法回 400）。适配器题面的内容版本按学科取 profile |
| `openapi/diagnosis-internal.v0.yaml` | `subject` 两处改为 `enum: [aya, zhixing]`；题面 `format` 加 `text`、加 `max_length`；说明道法选题 |
| `deploy/config/env-inventory.yaml` | 登记两个新变量 |
| 测试 | `tests/test_diagnosis_cover.py`（新，选题各分支、配置、夹具、放行）；`tests/test_diagnosis_zhixing.py`（新，库上端到端：真实知行适配器 + 假模型供应商）；`tests/test_present_item.py` 简答用例改写 |
| `scripts/diagnosis_mutations.py` | 测试集加上上面三个文件；新增 21 个变异（共 73 个）；6 个旧变异的原文随接线改动同步 |

阿鸦诊断的现有测试（`test_diagnosis_engine.py`、`test_diagnosis_session.py`）一行未改，全部通过。

## 二、实现时发现的问题与定下的细节
1. **道法诊断的错题现在进不了再练（待人确认，影响本规格的目标）**。
   - 再练取错题时（`practice/queue.py::wrong_reason`）先排除 `human_review_required` 为真的判分（`pending_review`）；
   - 知行判分的维度都是主观维，`human_review_required` 一律为真（`tests/test_e2e_zhixing.py` 也这样断言），进统一复核队列；
   - 仓库里没有“复核结案后清掉这个标记或写一条替代判分”的路径（`superseded_by` 只在测试里写）。审核台结案只关任务，不改判分。
   - 所以道法的作答（无论来自诊断、再练还是复测）都不会成为再练的错题。端到端用例按再练的真实取数把这一点钉住：
     诊断里的错题满足通道、证据等级、诊断开关，挡住它们的第一条是 `pending_review`；假设复核放行，剩下的只差知识打标（测试库没有道法的已发布打标）。
   - 规格第六节“之后再练队列里出现这次诊断的错题”这一条在 PR 1 做不到，改为上面的断言。要真正打通，需要人决定其一（都涉及判分口径，必停）：
     a. 复核结案（例如“维持原判”）写一条不需复核的替代判分；
     b. 再练对道法放宽“待复核”这一条（例如只看客观维或置信度）；
     c. 道法再练的入队另定规则。
   - PR 2、PR 3 不受影响（会话本身能开始、作答、结束），但学生做完道法诊断后，再练里暂时不会出现道法错题。
   - **已决定（用户 2026-12-03）：采用 a——复核结案时写一条不需复核的替代判分，另起规格**（涉及判分口径，按必停项提 `[NEEDS-HUMAN]`）。
     本任务三个 PR 不做这件事。
2. **简答题面以前根本出不来**。`present_item` 原来把 `short_answer` 当作“诊断与再练不出的题型”返回 None，道法的题在任何地方都取不到题面。
   PR 1 加了 `text` 题型，但按调用方过滤：只有道法诊断显式要 `text`；再练、复测、阿鸦诊断仍按没有题面处理，行为不变。
   这意味着**道法的再练与复测现在也取不到题面**（以前就是这样，不是本 PR 引入的）；它们的作答校验也还不认文本作答。要接，需要另起。
3. **`max_length` 封顶 4000**：契约允许简答 `max_length` 到 20000，平台作答上限与知行适配器（`MAX_ANSWER_CHARS`）都是 4000，题面给的上限取两者较小者。
4. **无效作答回 422，不是规格写的 400**：沿用诊断作答现有的 `422 INVALID_ANSWER`（阿鸦同一口径，BFF 已按它处理）。拒收时不调适配器、不落库（有用例）。
   另外道法步骤一律是自适应题，带 `work` 也按无效作答拒收。
5. **断点**：覆盖式选题不追溯，`break_points` 恒为空；内部断点接口（给 KGE-04 / SIE-02b）照样返回逐节点的 `status`（pass / fail / unclear / no_item）。
6. **Rubric 版本是按学科的常量**：与阿鸦的做法一样，取合成内容包的 `zhixing-synthetic@0.1.0`（知行适配器判分时核对它与内容包一致）。
   真实题库接入后每道题的 Rubric 版本可能不同，到时随内容包另定（待人确认）。
7. **选题顺序**：按配置给出的目标节点顺序，重复的只算一次；配置是列表，没有“同序”的情况，规格里“同序按节点 ID 升序”用不上。
8. **knowledge 模式的道法放行**：两个变量都不设时道法 400（不是启动失败），方便先只开阿鸦。staging 目前没有设，道法诊断在 staging 不可用，
   等道法目标节点签字后另起只改部署配置的 PR。
9. **process_tasks**：道法会话视图里恒为 false（不出过程题与讲解题），前端据此不说“老师会看你的过程”。

## 三、检查
`make check` 按分组全量跑完，严格模式（`CONTRACT_STRICT=1`），全部通过。因为单个后台任务有 2 小时上限，所以拆成几段分别跑：
- `check-fast`：通过；`contract-test` 也通过。
- 人设、契约、阿鸦、适配器组：通过。
- 学习服务两组：
  - `learning-test`：4237 个通过，2 个预期失败（xfail）；
  - 诊断变异：73 个，全部被发现；
  - 再练变异：纯函数 35 个、题面来源 24 个、库上 39 个，全部被发现。
- BFF 与 web 组：
  - `bff-test`：通过；
  - `bff-mutation`：572 个变异，全部被发现；
  - `web-test`：端到端 198 个通过、1 个跳过；
  - `web-claims-mutation`：10 个变异，全部被发现；
  - `stage-test`：通过；`stage-mutation`：115 个变异，全部被发现。
  - 本机预装的 Chromium 与锁定的 Playwright 版本不配套，按 `playwright.config.ts` 的约定用 `PW_CHROMIUM_EXECUTABLE` 指向预装浏览器后跑的。
- KGE 工具组、KGE 模型组、knowledge 组、insight 组：通过，其中的变异测试全部被发现。
- `db-mutation`：分两片，每片 653 个变异，全部被发现。

## 四、待人确认
1. ~~第二节第 1 条：道法错题如何进再练~~ 已决定采用 a（复核结案写替代判分），另起规格。
2. 第二节第 2 条：道法再练、复测的题面与文本作答（另起）。
3. 第二节第 6 条：真实题库接入后道法的 Rubric 版本来源。
4. 第二节第 8 条：staging 的道法目标节点与地图版本（签字后另起部署 PR）。
