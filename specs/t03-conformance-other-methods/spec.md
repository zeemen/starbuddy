# T03 平台侧核对扩到 plan / teach / report / generate_variation · spec

- 状态：**已确认（2026-12-19，用户经菜单：第 1 条选“允许，但只进复核”，第 2 条选“接入，plan 仍静默丢弃”，第 3、4 条按默认）**。共享核对库在 `packages/contracts/`，改它是必停项（CLAUDE.md“packages/contracts 的任何变更”），实现 PR 首行写 `[NEEDS-HUMAN]`。本任务不改 OpenAPI 契约文本。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` T03“平台侧核对与泄露检查只覆盖 grade、diagnose”；
  - `specs/contract-conformance-sprint1/lessons.md` 第 12 条；
  - `specs/adapter-aya-methods-sprint4/lessons.md` 第 4 条；
  - 用户 2026-12-19 经菜单选“T03 契约核对扩到其余方法”。
- 依据：
  - 插件 API v1.1（已签字）：`PluginResultBase` 的平台侧规则（semantics 由平台按引用证据的准入重判，适配器只能更严）；
  - 各方法路径描述：teach 的 `hint_level` 不超过 `allowed_hint_level`；generate_variation 只能选题、候选必须已准入；report 的预测类字段只基于已准入内容；
  - CLAUDE.md 规则 1（以契约为准）、规则 3（判分溯源）。

## 目标
六个学科方法在消费方（学习服务）与一致性测试里，都有同一份平台侧核对和泄露检查。现在有四个方法只校验 schema，以后不能靠适配器自觉。

## 现状（2026-12-19 在 origin/main 1216fe6 上核对）

| 方法 | 谁实现 | 夹具用例 | 学习服务在 schema 之外的核对 | 一致性测试 |
|---|---|---|---|---|
| plan | 阿鸦、知行、文砺 | 各 2 | 预计分钟 > 600 整科不可用；别科前缀与未登记节点**静默丢弃**；item_refs、evidence、semantics 不看（`services/learning/learning/plan.py:136-148`） | 只校验 schema |
| teach | 阿鸦 | 3 | 讲评课：恰好 1 段白板 DSL、stage 配对、不带答案；答案文本：恰好 1 段非空 text（`lesson/service.py:251-264,320-327`）。不看 hint 等级、evidence、学科与登记 | 只校验 schema |
| generate_variation | 阿鸦、知行、文砺 | 3 / 2 / 2 | `select.check_picks`：在给定档内、自报与平台都是 admitted、不重复（`practice/select.py:167-179`）；不看 evidence、semantics | 只校验 schema |
| report | 阿鸦、知行、文砺 | 各 2 | **没有调用方**（洞察服务的报告是另一套） | 只校验 schema |

其他现状：
- 共享库 `starbuddy_contract.checks.verify` 对这四个方法直接报“未实现”（`checks.py:29,118`）；
- 一致性测试对它们只校验 schema 就返回（`test_conformance.py:182-183`）；
- 参考适配器没有实现这四个方法，所以 `mutation.py` 的故障注入测不到它们。
- 各适配器自己的测试零散覆盖了一部分：
  - 阿鸦 teach 的答案不外泄、提交前封顶 3 级；
  - 知行、文砺 report 只有编码；
  - 知行 generate_variation、文砺 plan 只有受控值。

## 范围
- 做：
  1. **共享库**（`packages/contracts/python/starbuddy_contract/checks.py`）：
     - 新增 `verify_output(method, request, response, *, registered_items, registered_nodes, prior_admission)`，覆盖这四个方法；
     - 规则见第一、二节；不通过抛 `ContractViolation`，通过返回平台判定的 semantics、复核标记与原因；
     - `verify` 维持现状，只服务有作答的两个方法。
  2. **泄露检查**（`packages/contracts/conformance/support.py`）：
     - plan、generate_variation、report 用现有结构白名单 `leak_problems`；
     - teach 新增 `teach_problems`（第三节）。
  3. **一致性测试**：
     - `test_case` 对这四个方法跑 `verify_output` 与泄露检查；
     - 适配器的 semantics、复核原因不能比平台判定更松（与 grade、diagnose 同口径）；
     - README“检查边界”同步改写。
  4. **参考适配器**：
     - 补这四个方法的最小实现与夹具；
     - `mutation.py` 加对应故障注入（每条新规则至少一个），证明检查在工作。
  5. **学习服务接入**（第四节）：
     - plan、generate_variation、讲评课与答案文本两处 teach 调用，在现有核对之前先过 `verify_output`；不过就按现有的“不可用”路径处理；
     - plan 的别科前缀与未登记节点仍静默丢弃，只计数并记日志，不拒绝。
  6. **三科适配器**：新核对若暴露真实不符，在本任务里改适配器（适配器不是必停项），逐条记进 lessons。
- 不做：
  - 不改 OpenAPI 契约文本与版本。新规则都在“平台侧校验”的范围内，不新增字段。
  - 不把 `check_lesson`（stage schema 与配对）下沉到共享库：它依赖 `packages/stage` 的冻结 schema，留在学习服务。
  - 不给 report 新增调用方。
  - 不改判分、掌握计算。

## 输入契约
- 插件 API v1.0、v1.1（已签字；`PluginResultBase` 792-858，plan 1106-1139，teach 1353-1382，generate_variation 1678-1719，report 1771-1806）；
- learning-internal v1（不变）；
- `starbuddy_contract.present.answer_field_paths`、`checks.collect_refs`（复用）。

## 禁止修改的范围
- `packages/contracts/openapi/` 下的契约文本；
- `db/migrations/`；
- 人设 Prompt 与语料；
- 教研标注的金标数据。

## 一、四个方法共同的平台侧规则（`verify_output`）
1. **契约**：
   - 按请求的 contract_version 校验响应 schema；
   - 响应的 contract_version 必须回显请求的；
   - 数值必须有限。
2. **证据草稿只进复核**（待人确认 1 已定）：
   - 响应带 `evidence` 草稿时不拒绝，但平台一律判 `semantics = practice`、`human_review_required = true`；
   - 共享库返回平台内部标记 `evidence_drafts_present`。契约的复核原因枚举里没有这一类，新增要改契约文本，所以只作平台内部标记，不写进 `review_reasons`；
   - 这些证据草稿不落库：学习服务现在本来就不落这四个方法的证据，本任务不新增落库路径；
   - 证据草稿本身仍要过第 1、4、5 条（数值、学科、登记），`evidence_id` 不能重复，`occurred_at` 必须可解析。
3. **证据引用闭合**：`evidence_ids` 及 result 里任何 `evidence_ids` 只能指向请求带来、且平台库里查得到的证据：
   - report 是 `request.evidence`；
   - teach 是 `recent_evidence`；
   - plan、generate_variation 的请求不带证据，引用必须为空。
   - 平台查到的准入状态由调用方以 `prior_admission` 传入，请求里自带的不作数（与 `verify` 第 2 条同口径）。
4. **学科一致**：响应里所有 `item_ref`、`skill_node` 的学科前缀必须是请求学科。
5. **已登记**：响应里所有题目与能力点都已在平台登记。
6. **效力以平台为准**（与第 2 条叠加）：
   - `semantics = formal` 只在两个条件都满足时成立：所引题目的平台准入全部 admitted，所引证据的平台准入也全部 admitted；
   - 否则平台判为 practice；
   - 只有平台把适配器声明的 formal 降为 practice 时，才补复核原因 `content_not_admitted` 并置 `human_review_required`。适配器已自标 practice 时不再补：这四个方法不判分，三科都按“未准入只作练习、不进复核”实现（2026-12-19 实现时用户经菜单定“只在降级时补”，见 lessons 第 1 条）；
   - 适配器只能更严。

## 二、按方法的规则
- **plan**：
  - 每个任务的 `estimated_minutes` 不超过 600（把学习服务现有规则上移到共享库）；
  - `skill_nodes`、`item_refs` 走第一节第 4、5 条；
  - 共享库提供宽松模式（`lenient_refs=True`）：别科前缀与未登记的引用不抛错，放进返回值的 `dropped_refs`。只给学习服务的 plan 用（待人确认 2 已定）；一致性测试一律严格。
- **generate_variation**：
  - 每个候选的自报 admission 是 admitted，平台登记也是 admitted；
  - 候选不重复；
  - 不得出现请求的 `source_item_ref` 与 `exclude_item_refs`；
  - 候选条数不超过请求的 `count`；
  - 为空时 `empty_reason` 必填（schema 已管）。
- **teach**：
  - `hint_level_used ≤ allowed_hint_level`；
  - 段落里的 `item_ref` 只能是请求的 `item_ref`（请求没给就不能出现）。
- **report**：
  - `skill_summary[].skill_node` 走第一节第 4、5 条；
  - 证据草稿按第一节第 2 条只进复核。

## 三、泄露检查
- **plan、generate_variation、report**：
  - 用现有结构白名单 `leak_problems`；
  - 学生输入为空集；
  - report 请求证据里的学生原文若被回显，会落到“不是受控值”或“出现了秘密”，正好当回显检测。
  - 实现时先核对 `VariationCandidate.content_version` 等字段能过受控值检查；不能过就把这个字段的形状登记进白名单，记进 lessons。
- **teach**（新增 `teach_problems`，参照 `present_problems`、`lesson_catalog_problems`）：
  - 用例标注的答案类秘密在任何位置都不许出现，讲解文本也算；
  - 只豁免这几类内容叶子：`segments[].text / latex / dsl / script` 与 `verified_statements[].statement`；其余位置仍只许受控值；
  - 请求里的 `conversation` 与 `recent_evidence` 的文字内容不许原样回显；
  - 不许出现 `answer_field_paths` 判定的答案类字段。

## 四、学习服务接入（默认做，待人确认 2）
| 调用点 | 接入后的变化 |
|---|---|
| plan（`plan.py`） | 用宽松模式：别科前缀与未登记节点仍静默丢弃（现状），另记计数日志；其余规则（数值、证据草稿、600 分钟、效力）照常 |
| generate_variation（`practice/service.py`） | 先过 `verify_output`，再过现有 `check_picks`；新增 evidence、semantics、排除题与条数的核对 |
| teach（`lesson/service.py` 两处） | 先过 `verify_output`，再走现有段落与 stage 核对；新增 hint 等级、evidence、学科与登记的核对 |
| report | 没有调用方，不接入 |

`prior_admission` 与登记情况由学习服务按现有方式查库，传给共享库，共享库仍不连库。

## 验收标准（可测试）
- [ ] 共享库单测：第一、二节每条规则至少一个通过例、一个拒绝例；拒绝消息只含编码化说明，不含原文。
- [ ] 一致性测试：适配器若带证据草稿，必须自己标 `semantics = practice` 与 `human_review_required = true`（不能比平台更松）；三科对四个方法的全部夹具用例通过 `verify_output` 与泄露检查，v1.0、v1.1 两遍都跑（`make conformance`）；参考适配器的四个方法通过。
- [ ] `mutation.py`：每条新规则至少一个故障注入被发现；“平台核对放过”类变异全部被发现。
- [ ] 学习服务：generate_variation、teach 的单测与库上测试覆盖“不过即不可用”；plan 覆盖“坏节点丢弃并计数、证据草稿判练习”；现有测试全过（`make check-group-learning-a`、`-learning-b` 的轻量组）。
- [ ] 三科适配器测试与 `make check-group-adapters`、`check-group-aya`、`check-group-contracts` 通过。
- [ ] README“检查边界”与 w13 T03 行更新；lessons 记录暴露出的适配器不符与处理。
- [ ] `make check-fast` 通过。

## 涉及的必停项（见 CLAUDE.md）
- packages/contracts：**是**。改的是共享核对库与一致性测试，不改契约文本。实现 PR 首行 `[NEEDS-HUMAN]`。
- 判分与掌握计算、迁移、RLS、计量、人设、第三方：否。
- 学习服务行为变更：plan 的坏节点处理不变（仍丢弃）；generate_variation、teach 新增的核对不过即不可用。

## 依赖与输入
- 无迁移，无新依赖。
- PR 拆分（默认）：
  - PR 1：共享库、一致性测试、参考适配器、三科适配器修正（`[NEEDS-HUMAN]`）；
  - PR 2：学习服务接入。
  - 若 PR 1 暴露的适配器不符太多，再把适配器修正单拆出来。

## 待人确认
2026-12-19 经菜单确认：
1. **证据草稿**：允许，但只进复核（平台判练习、标复核、不落库；见第一节第 2 条）。
2. **学习服务**：接入；plan 的坏节点仍静默丢弃，只记计数日志。
3. **teach 泄露检查的豁免**：按默认，只豁免 `segments` 的 text / latex / dsl / script 与 `verified_statements[].statement`。讲解文本的人设与内容质量仍靠人设回归与讲评课自检。
4. **PR 拆法**：按默认，PR 1 是共享库、测试与适配器，PR 2 是学习服务接入。

仍待人定：
5. **契约的复核原因要不要加“带了证据草稿”这一类**（默认：先不加，用平台内部标记 `evidence_drafts_present`）。要加就是契约变更，另起。
