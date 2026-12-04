# 判断陈述显示节点名（不显示节点编码）· 规格草稿

- 状态：**已确认（2026-12-04，用户“按方案 A，第八节默认值都同意，开始实现”）**：方案 A；第八节各条按默认。实现记录见 lessons.md。
- 来源：
  - 用户 2026-12-04 的任务说明：staging 首次部署时，两个节点判断模板（`*.node_mastery` / `*.node_transfer`）的可见范围上限只写 `{agent}`，
    原因是渲染结果里节点显示为编码（`「syn.math.node_a」：…`）。后果是首份报告整份 `no_visible_claims`、周报没有节点句。
  - `specs/staging-first-deploy-checklist/lessons.md`“3-14 判断模板文案草稿”一节（起草本稿时还在未合并的分支上，随 main 40f8a20 合入）：
    第 1 条即本任务；第 2 条（`{gate}` 编码换成文字）不在本任务内。
- 依据：
  - `specs/mastery-estimate-sprint4/spec.md` 第 14 节（KGE-04 第一步：档案页与洞察服务 RenderedStatement 用同一套渲染规则，不另写一套）；
  - `specs/kge-04-mastery-step2/spec.md` 第 5 节（档案页只存引用，读取时按判断现状渲染）；
  - CLAUDE.md 规则 11（判断先于展示）、12（禁用推断）、13（公共层与个人层分离）。
- 任务编号：沿用 SIE（呈现）。建议目录名即本目录 `specs/statement-node-names/`。

## 一、目标

对学生、家长可见的判断陈述里，节点显示为节点名（来自公共知识层已发布地图），不显示节点编码；查不到可显示的节点名时，**这一句不显示**，不退回编码。
本任务只做渲染能力，不改现有模板、不放开可见范围——那是之后由人新增节点模板版本时另行批准的事（必停）。

## 二、现状（按代码核对，2026-12-04）

1. **渲染规则只有一份**：`services/learning/learning/mastery/render.py` 的 `render_text(text_template, target_id, value, forbidden)`。
   变量 `{node_id}` / `{target_id}` 取判断的 `target_id`，其他变量取 `value` 里的编码；值只收编码（`[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}`、整数、
   两位小数浮点）。缺变量、值不是编码、渲染后仍有花括号、为空或超 300 字、命中禁用推断词表，都返回 `None`。
2. **调用点**（全部经同一个函数）：

   | 调用点 | 受众 | 渲染失败时 |
   |---|---|---|
   | 洞察 `render.render_statement` ← `service/tools.py`（`insight.explain` 等；BFF 的今日计划、档案页、why 页都从这里取文字） | 学生、家长 | 这条不出（BFF 丢弃该句） |
   | 洞察 `report.build_first_report`（`jobs.first_report`） | 学生、家长 | **整份报告阻断** `render_failed` |
   | 洞察 `weekly.build_weekly`（`store_weekly` 落 `insight.weekly_report.sentences` 快照） | 学生、家长 | **整份周报阻断** `render_failed` |
   | 洞察 `monthly._renders`（月度计划挑“待点亮”判断的资格条件） | 不直接出文字 | 该判断不入选 |
   | 洞察 `store_sie03`（考后对账卡，`target_id` 是考试 ID） | 学生、家长 | 不出卡 |
   | 学习 `mastery/profile.py` 编译与读取（Agent 完整版；学生、家长档案页**只取这里编译出的引用**，文字仍由 BFF 经 `insight.explain` 取） | Agent | 该句不进页 |

3. **节点名从哪来**：`kge.knowledge_node.name`（1–128 字），每科至多一个 `published` 地图版本（`map_version_one_published`）。
   洞察服务已有 `kge.map_version`、`kge.knowledge_node` 的 SELECT（0011 第 668 行；`predict.py` 已在读）；学习服务也有（0011 第 658 行）。
   **不需要新迁移、不需要新授权。**
4. BFF 已有同口径的取名函数 `services/bff/src/node-names.ts`（`PUBLISHED_NODE_NAMES_SQL`：已发布版本、`status = 'active'`），用于今日计划、错题再练、复测
   三处列表的标题，查不到时界面显示编号或中性标题。它服务的是列表标题，不是判断陈述。
5. 一致性检查 `consistency.check_page` 对**陈述文字**只查禁用推断（全文），程度词、结论词、数字、人设、引语各条只查衔接语；
   周报另查 `excluded_terms`（全文）。库里 `insight.valid_weekly_sentences` 要求句子 1–300 字、不含花括号。
6. 前端 `apps/web/src/trust/view.ts` 原样显示句子，不解析其中的编码；本任务不需要改前端。

## 三、范围

- 做：
  1. 渲染规则加一个变量 `{node_name}`：值 = 判断对象节点的显示名；没有可显示的名称即“缺变量”。
  2. 一个共用的取名模块（SQL 与校验只写一份），学习服务与洞察服务都用它。
  3. 所有渲染调用点把节点名传进去；首份报告与周报里“缺节点名”的句子**跳过**，不再让整份阻断（见第五节 4）。
  4. 测试：合成节点渲染出名称、查不到时不出该句、一致性检查与禁用推断检查在带名称的文字上通过或按预期阻断。
- 不做：
  - 不改任何已登记的判断模板，不新增模板版本，不改可见范围上限，不改 BFF `config/shell.json` 对外模板白名单（核对表 3-15）——都是之后由人另行批准的必停项；
  - 不改 `{node_id}` / `{target_id}` 的含义：它们仍渲染编码，现有模板（含 Agent 版）行为逐字节不变；
  - 不改 `packages/contracts`（`RenderedStatement.text` 仍是 1–300 字的字符串，契约没有约束其中是编码还是名称）；
  - 不改迁移、RLS、计量；不改 BFF 与前端（BFF 方案未被采纳时）；
  - `value` 里出现的其他节点编码（如对账卡的 `deviation_nodes`，本就是数组、渲染不进文字）不换名；
  - 不改月度计划对外显示的内容（它只把渲染结果当资格条件）。

## 四、输入契约

- 迁移 0010（判断账本）、0011（`kge.knowledge_node` / `kge.map_version` 及授权）、0036（周报句子守卫）、0037（档案页视图）——只读，不改；
- 契约 `insight-service.v0.9.yaml` 的 `RenderedStatement`、`InsightReportResponse`——只读，不改；
- 禁用推断词表 `docs/design/sie/forbidden-inference.v0.yaml`（经 `sie_lexicon.py`）——只读，不改；
- 档案页检查配置、洞察策略配置（测试用合成版）——不改。

## 五、方案比较（请人选择；推荐 A）

### 方案 A：洞察服务（及学习服务）渲染时查节点名 —— 推荐

- `render_text` 增加可选参数 `names: Mapping[str, str] | None = None` 与变量 `{node_name}`：
  `{node_name}` 的值 = `names.get(target_id)`，且名称必须通过名称校验（见下）；`names` 为 `None`、查不到、校验不过，一律按“缺变量”返回 `None`。
  名称是唯一不要求是编码的变量，只在单次替换里代入，不会被再次当作模板扫描。
- 新增 `services/learning/learning/mastery/node_names.py`（纯 SQL 常量 + 一个接 asyncpg 连接的批量取名函数 + 名称校验），洞察服务经 `shared.py`
  只读引用（与 `render.py`、`consistency.py` 的接入方式相同），学习服务档案页直接用。
- 各调用点在渲染前按本批判断的 `target_id`（仅 `target_type = node`）一次批量取名，再传给 `render_text`。
- 优点：
  - **检查的就是展示的**：禁用推断、一致性检查、周报 `excluded_terms`、库里周报句子守卫，查的都是带名称的最终文字；
  - 规则只有一份（`render.py`），没有第二个实现去“认出”文字里的编码；
  - “查不到就不显示这一句”自然落在现有“缺变量 → None”的语义上；
  - 周报快照落库的就是带名称的文字，回看与抽检一致；
  - 不改契约、不改 BFF、不改前端、不改迁移。
- 代价：洞察服务每次渲染多一次只读查询（每批一次，按 ID 批量）；名称随地图发布变化后，同一判断的文字会跟着变（周报快照除外）。

### 方案 B：BFF 在返回前把文字里的编码替换成名称 —— 不推荐

- BFF 收到洞察服务渲染好的文字（含编码），用 `nodeNamesOrEmpty` 取名后做字符串替换；查不到名称时丢掉这一句。
- 问题：
  1. **展示的文字没被检查过**：禁用推断与一致性检查在洞察服务里跑在“编码版”上，BFF 替换后的文字要么不查、要么在 BFF 再接一份词表（规则又多一份）；
     周报快照落库的是编码版，与学生、家长看到的不一致，抽检复核看的也不是同一份文字。
  2. **规则写两份**：BFF 要从自由文字里认出“哪段是节点编码”。编码正则也会匹配 `stable` 这类值编码，只能靠“文字里是否出现该判断的 `target_id`”猜，
     模板里编码出现两次、或名称里含另一个编码时都会出错——这正是 KGE-04 第 14 节要避免的第二套实现。
  3. 档案页的 BFF 调用目前传 `target_id: ''`，报告与周报的句子里也不带 `target_id`，BFF 要另外按 `claim_id` 回查才知道该换哪个编码。
  4. 首份报告、周报在洞察服务里若因别的原因已整份阻断，BFF 无从补救；反之 BFF 丢句后，洞察服务的“整份通过检查”结论对展示出来的那份不再成立。
- 唯一优点：不碰洞察服务与学习服务的代码。

### A 方案的设计要点

1. **名称校验**（写在 `node_names.py`，一份）：去首尾空白后 1–128 字；不含 `{` `}`（周报守卫与渲染规则都拒花括号）；不含控制字符与零宽字符；
   **单独过一次禁用推断词表**，命中就当“没有可显示的名称”（见第八节 #3）。
2. **取名口径**：与 BFF `PUBLISHED_NODE_NAMES_SQL` 同口径——该科已发布地图版本、`status = 'active'`；另加 `v.subject = 判断的 subject`
   以防跨学科同 ID。同一 ID 取到不止一个名称时视为查不到。加一条跨语言测试：Python 常量与 BFF 常量的查询条件一致（规范化空白后比对除学科条件外的部分），
   防止两边口径漂移（第八节 #4）。
3. **`{node_name}` 只对 `target_type = node` 的判断有值**：对账卡（`exam`）、指标（`metric`）的判断不取名，模板里写了 `{node_name}` 就渲染不出。
4. **首份报告与周报：缺名跳过，不阻断整份**。`render.py` 再提供一个小函数 `node_name_missing(text_template, target_id, names) -> bool`
   （模板用了 `{node_name}` 且没有可显示的名称）。`build_first_report` / `build_weekly` 在渲染前先问它：缺名的判断**不进本节、不记 `render_failed`**，
   计数进阻断记录以外的日志字段 `node_name_missing`（不带节点 ID、学生 ID）；其余渲染失败仍按现有规则整份阻断。
   所有句子都因缺名被跳过时，结果是现有的 `no_visible_claims`。一节的句子全被跳过时，这一节连同衔接语一起不出现（与现有“空节不出”一致）。
5. **explain、档案页、月度计划**：沿用“渲染不出 = 不出这一句 / 不入选”，只需把名称传进去。
   - 学习服务档案页的编译与读取都传名称，否则日后新模板版本用了 `{node_name}`，学生、家长档案页会因编译时“渲染不出”而一句都不剩。
   - 月度计划：~~`inputs_document` 加入名称、`input_refs` 记录 `map_version_id`~~——实现时发现 `input_refs` 的键由 0054 的
     `insight.valid_monthly_refs` 固定，加键要改迁移（必停、超出本任务），所以改用第八节 #5 写明的备选：**资格判断不看名称**
     （节点判断用中性占位名代入 `{node_name}`，其余规则照常），名称由展示处另查（第八节 #5，lessons“偏离默认”）。
6. **确定性**：首份报告“同样输入逐字节相同”的性质改为“同样的判断、配置**与名称表**逐字节相同”；`build_first_report` / `build_weekly` 保持纯函数，
   名称表作为参数传入，由 store / jobs 层查库。
7. **日志**：只记事件名与计数（`node_names_unavailable`、`node_name_missing`），不记节点 ID、名称与学生 ID；新键加进 `LOG_FIELDS`（`make check` 有审计）。
8. **取名失败**（库错误、超时）：当作“全部查不到”——相关句子不显示，不退回编码；explain 不因取名失败报 5xx。

## 六、禁止修改的范围

`packages/contracts/`、`db/migrations/`、`evals/` 下教研标注的金标数据、`docs/design/sie/forbidden-inference.v0.yaml`、人设 Prompt 与语料、
已登记与合成的判断模板文本、洞察策略配置与档案页检查配置里的签字字段、BFF `config/shell.json`、`apps/web/`。

## 七、验收标准（可测试）

- [ ] `render_text` 单测（学习服务）：合成节点 `syn.math.node_a` 名为“合成节点甲”，模板 `「{node_name}」：…` 渲染为 `「合成节点甲」：…`，结果里不含 `syn.math.node_a`；
      `names` 为 `None`、缺该 ID、名称为空白、名称含花括号、名称含零宽字符、名称命中禁用推断词表、代入后超 300 字，都返回 `None`；
      现有 `test_mastery_profile.py` / `test_report.py` 里 `{node_id}` 的断言**逐字不变**（`{node_id}` 仍是编码）。
- [ ] 取名模块集成测试（一次性 Postgres，合成地图）：只取已发布版本里 `active` 的节点；草稿版本、`deprecated` 节点、别科同 ID 都取不到；以 `starbuddy_insight` 与
      `starbuddy_learning` 身份都能读。
- [ ] 洞察服务：explain、首份报告、周报、月度计划各一条“带名称”与“缺名称”的合成用例：带名称时文字是名称；缺名称时该句不出现、首份报告与周报**不因此整份阻断**、
      阻断编码里没有 `render_failed`；其他原因的渲染失败仍整份阻断（回归）。
- [ ] 一致性与禁用推断：带名称的首份报告与周报跑 `consistency.check_page` 通过；名称取自 `forbidden-inference.v0.yaml` 的反例词（合成节点名）时，该句不出现，
      整页无禁用推断命中；周报落库通过 `insight.valid_weekly_sentences`。
- [ ] 学习服务档案页：编译与读取都用名称渲染；缺名称的判断不进陈述（待办不受影响）。
- [ ] 跨语言口径测试：Python 取名 SQL 与 `services/bff/src/node-names.ts` 的 `PUBLISHED_NODE_NAMES_SQL` 条件一致。
- [ ] 测试只用合成数据（`syn.*` 节点、合成学生）。
- [ ] `make check` 通过（`CONTRACT_STRICT=1`）；`make eval-persona` 不涉及（不改人设文本）。

## 八、待人确认（括号内为默认）

1. **方案选择**（A：洞察服务与学习服务渲染时查名；理由见第五节）。
2. **变量名**（新增 `{node_name}`，`{node_id}` / `{target_id}` 保持编码）。备选是让 `{node_id}` 在学生、家长受众下改为名称——会让同一模板按受众渲染出不同文字、
   并改变现有已登记模板的输出，不建议。
3. **名称本身命中禁用推断词表时**（当作没有可显示的名称，跳过这一句；另在 KGE 体检里加一项“已发布节点名命中禁用推断词表”的提示，随本任务或另起任务包——默认另起）。
   例：道法地图里若有含“焦虑”的节点名，会命中“持续的情绪状态推断”类正则；按默认，这类节点的判断不会对学生、家长显示，而不是整份报告被阻断。
4. **取名口径与 BFF 一致**（已发布 + active，另加学科条件；节点在新地图版本里停用后，旧判断的这句就不显示，不回查 `kge.id_migration`）。
5. **月度计划重放按 `map_version_id` 取名**（是；`input_refs` 增一项。若认为月度计划不必覆盖名称，可改为“月度计划资格判断不看名称”，但那样与展示口径不一致）。
   **实现时偏离默认（2026-12-04 已确认按备选）**：`input_refs` 的键由迁移 0054 固定，默认做法要改迁移，所以按备选“资格判断不看名称”实现，见 lessons。
6. **首份报告、周报“缺名跳过而不整份阻断”**（是）。这改变了 SIE-02b 首份报告“不降级为半份报告”的边界：缺名属“这一句不可显示”，与“检查不过”区别对待。
7. **必停标注**：`render.py` 文件头写明“改规则即同时改两边的对外文字，属模板与禁用推断相关的必停项”。本任务虽不改模板文本、不改可见范围、不改契约，
   仍按必停处理，各 PR 描述首行写 `[NEEDS-HUMAN]`（是）。
8. ~~“3-14 判断模板文案草稿”一节在仓库里没找到~~：已随 main 40f8a20 合入，内容与本稿描述一致，无另外约定。
9. **之后放开可见范围**：不在本任务内。届时由人新增 `*.node_mastery` / `*.node_transfer` 的新版本（文案改用 `{node_name}`、可见范围上限加 `student`、`guardian`），
   同步洞察策略配置引用的模板版本与 BFF 对外模板白名单（3-15），各自走必停审批。

## 九、分 PR（确认后再写 plan.md / tasks.md）

1. **PR 1 学习服务**：`render.py` 加 `{node_name}` 与 `node_name_missing`；新增 `node_names.py`（SQL、批量取名、名称校验）；档案页编译与读取传名称；单测与集成测试；
   跨语言口径测试。`[NEEDS-HUMAN]`。
2. **PR 2 洞察服务**：`shared.py` 导出取名；explain、首份报告、周报、月度计划传名称；首份报告与周报缺名跳过；日志键；测试（含一致性与禁用推断）。`[NEEDS-HUMAN]`。
3. （不在本任务）由人新增节点模板版本并放开可见范围、更新白名单。

## 涉及的必停项（见 CLAUDE.md）

- migrations / RLS / 计量 / contracts / 人设 / 第三方：**否**。
- 判断模板、画像可见范围：**本任务不改**；但渲染规则属模板与禁用推断相关（`render.py` 文件头），按必停处理（第八节 #7）。
- 对学生、家长可见陈述的渲染：要跑陈述—判断一致性测试与禁用推断检查（第七节）。
