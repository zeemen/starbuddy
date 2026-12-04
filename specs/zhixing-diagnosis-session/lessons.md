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
5. 第五节细节第 3 条：道法诊断要不要问“能做对吗”探针（PR 3 前端定，缺省与数学一样问）。

## 五、PR 2（BFF）改了什么
| 位置 | 改动 |
|---|---|
| `src/diagnosis/service.ts` | 开始请求收 `subject: 'aya' \| 'zhixing'`（其他 422）；未结束会话按（学生、学科）查；取题、探针、作答、暂停、放弃先读会话上记的学科（经 RLS，读不到或不是诊断支持的学科一律 404）；闸门名额按开始请求或会话的学科；作答文本解析时按最宽的 4000 字，核对会话归属后按学科收紧（数学 200、道法 4000）；视图对简答转出 `max_length` |
| `src/diagnosis/learning-client.ts` | 题面 `format` 多一个 `text`、可带 `max_length` |
| `openapi/diagnosis.v0.yaml` | `subject` 改为 `enum: [aya, zhixing]`；作答 `text` 上限 4000（按学科说明）；题面 `format` 加 `text`、加 `max_length`；说明两科同一计量口径、额度共用 |
| `README.md` | 诊断一节写明两科 |
| 测试 | `diagnosis.test.ts`（解析与视图）；`diagnosis.integration.test.ts` 新增两条（道法预留、结算、释放、两科并存与额度共用）；`subject-gate.integration.test.ts` 新增一条（道法按自己的学科占名额） |
| `tests/mutations.sh` | 新增 10 条（诊断 7、闸门 3）；7 条旧变异的原文随改动同步（会话归属、闸门槽位、H6 开始请求） |

计量口径没有改：道法诊断与数学一样按 `diagnosis_full` 预留一次、第一道题判分成功即结算、没答题就放弃或学习服务确定拒绝才释放、结果未知不释放。
改变的是“什么会消耗 `diagnosis_full`”：道法诊断也消耗，额度按学生计、两科共用（体验档一次：做了数学就开不了道法，反之同理，有用例）。
按仓库总则属于扣次规则，PR 首行 `[NEEDS-HUMAN]`。没有改迁移、额度表、计量函数。

### PR 2 实现时定下的细节
1. **作答文本上限按会话的学科**：BFF 在解析请求体时还不知道会话是哪一科，所以先按最宽的 4000 字收，核对会话归属后数学再收紧到 200（超了 422 `INVALID`，不调学习服务、不经宵禁与闸门）。
   与之前的差别只有一处：数学会话收到 201–4000 字的作答，而请求方又不是本人时，以前先回 422、现在先回 404（与其他不合法请求一样先核对归属）。
2. **不是诊断支持的学科的会话**（库里只可能由别处写入）：按不存在处理，回 404，不转学习服务（有用例）。
3. **探针**：BFF 对道法会话一样收“能做对吗”探针（学生自述，按步骤上的学科写入）。前端要不要对道法问，随 PR 3 定（待人确认，缺省与数学一样问）。
4. **集成测试的边界**：BFF 集成测试起的学习服务没有接知行适配器与模型路由，道法“作答判分成功”这一步用替身返回，只验 BFF 的转发与计量；
   真实判分、证据与规则 3 的五个字段见学习服务 `tests/test_diagnosis_zhixing.py`（PR 1）。

### PR 2 检查
本 PR 只改 `services/bff` 和本规格的 lessons；其余各组由 PR 上的 CI 全跑。全部严格模式（`CONTRACT_STRICT=1`）：
- `check-fast`（含 `contract-test`）：通过。
- `bff-test`（类型检查 + 全部单测与集成测试）：通过。
- `bff-mutation`：本次新增与改动所在的三组全部被发现：
  - 名字带“诊断”的 39 个，含新增的 10 个；
  - “闸门” 40 个；
  - “不是本人” 3 个。
- 其余 BFF 变异组用到的测试文件和源码都没改。全量 572 个变异要跑 90 多分钟，这次没有重跑，合并到 main 后 CI 会全量跑。

## 六、PR 3（前端）改了什么
| 位置 | 改动 |
|---|---|
| `src/diagnosis/features.ts` | 诊断学科改为数学、道法；前端学科码到 BFF 学科码的映射（`math → aya`、`politics → zhixing`）只在服务端用 |
| `src/diagnosis/DiagnosisPages.tsx`、`DiagnosisStudent.tsx` | 入口与做题页按学科参数化（同一个组件）：入口文案、页面标题、组件文案按学科取；开始诊断时把前端学科码交给 server action |
| `src/diagnosis/actions.ts`、`ops.ts` | 开始诊断收前端学科码，`ops` 核对后映射成 BFF 学科码（不在范围的不发请求）；作答文本只挡到 4000，BFF 再按会话的学科收紧 |
| `src/lib/diagnosis.ts` | 题面 `format` 多一个 `text`；白名单只给简答转 `max_length`（1–4000 的整数）；开始请求带 BFF 学科码 |
| `src/diagnosis/Diagnosis.tsx` | 文案改为可传入（缺省数学）；简答是多行输入框，`maxLength` 取题面的上限，旁边显示已写字数 / 上限（`aria-describedby`）；提交与填空一样交去掉首尾空白的文本；纯文字题面按换行分段（材料、设问） |
| `src/diagnosis/copy.ts`、`limits.ts` | 道法占位文案 `DIAGNOSIS_POLITICS_COPY`（入口、标题、说明、作答框标签与字数），并入禁语扫描；简答上限常量放在不引用服务端模块的 `limits.ts`，客户端组件可用 |
| `src/today/orch.ts` | 今日计划只有数学的诊断任务直达诊断页；道法仍去科目页（道法版今日链接不在本任务，第四节） |
| `scripts/fake-learning-practice.ts` | e2e 学习服务桩加一个道法诊断剧本（只认 P1；一道合成简答，作答一道即结束） |
| 测试 | 新增 `tests/zhixing-diagnosis-ui.test.ts`；改 `tests/diagnosis-student-entry.test.ts`；e2e `diagnosis-entry.spec.ts` 加道法两条、`diagnosis-entry-off.spec.ts` 加道法页 404 |

### PR 3 实现时定下的细节
1. **文案**：只加 `{{TODO_COPY:diagnosis.politics.*}}` 占位（入口、标题、说明、作答框标签、字数），占位后附中性提示便于走查；其余文案（计时、暂停、提交、
   结束页、宵禁、不能开始）沿用数学诊断已有的文案，不新增。定稿由人写、人设评审。
2. **探针**：道法与数学一样问“能做对吗”，可跳过（第四节待人确认 #5 按缺省）。
3. **题面**：学习服务的纯文字题面把材料、设问各段用换行连起来；有富文本时按富文本段落显示，没有时组件按换行分段。不显示题号、节点、计量 ID（e2e 核对页面不含这些）。
4. **作答上限**：前端按题面带的 `max_length` 限制输入，缺省 4000；server action 只挡到 4000；按学科收紧在 BFF（数学 200、道法 4000，PR 2）。
5. **e2e 的会话写入**：BFF 核对会话归属读 `platform.diagnosis_session`（只由学习服务写），所以 e2e 的学习服务桩开始时像学习服务一样用 psql 在一次性测试库里写这一行、
   结束时改成 finished；BFF 的预留与结算是真实的（P1 体验档有 `diagnosis_full` 额度；P3 没有权益，开始不了、不建会话、不占额度）。
6. **今日计划**：前端诊断学科加了道法以后，今日计划的诊断直达改为只认数学，免得顺带把道法版今日链接做了（单测核对道法仍去科目页）。
