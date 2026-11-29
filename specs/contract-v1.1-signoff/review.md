# 插件 API v1.1 评审清单与表决表

- 用途：插件 API v1.1（`packages/contracts/openapi/plugin-api.v1.1.yaml`，候选版）签字前逐项过一遍。按 `specs/contract-v1.1-signoff/spec.md` 第二节第 1 条起草，格式照 v1.0（`specs/contract-conformance-sprint1/v1.0-review.md`、`docs/reviews/contract-v1.0-ballot.md`）。
- **2026-11-29 用户确认全部按默认结论签字**（签字人“用户（对话确认）”）：下表各节“默认结论”与第九节表决栏都按此记，结论内容未改。签字后的切换见 PR 2（`spec.md` 第二节第 3 条，`lessons.md` PR 2）。
- 起草时：每项最后一列的“默认结论”都是起草人的建议，签字人可以逐项推翻。本清单只整理仓库里已写下的内容与问题，不改契约。
- 截至 2026-11-29，行号以本清单所在提交为准（`文件:行号`）。
- 缩写：
  - 【v1.1】= `packages/contracts/openapi/plugin-api.v1.1.yaml`
  - 【检查】= `packages/contracts/scripts/check_contract.py`
  - 【题面】= `specs/present-item-contract/lessons.md`
  - 【提问】= `specs/stage-point-to-ask-answer/lessons.md`
  - 【会话】= `specs/stage-lesson-session/spec.md`
  - 【目录】= `specs/lesson-catalog/lessons.md`
- “破坏性”：v1.1 以已签字的 v1.0 为底只做增量，“只做增量”由【检查】:727 `check_v11_additive` 逐项断言。下表除特别注明，都是新增可选字段、新增方法或新增 schema，1.0.0 的请求与响应不受影响。

## 一、整体

| # | 问题 | 选项 | 默认建议 | 破坏性 | 影响 | 默认结论（2026-11-29 已签字） |
|---|---|---|---|---|---|---|
| G1 | 签字范围：v1.1 起初只有题面（V1），之后在草稿内追加了讲评课的三块（V2–V4）（【提问】:50 P1，【目录】:53 C1，【v1.1】:13、27、39、47） | a. 整版签 V1–V4；b. 只签 V1，V2–V4 挪到 v1.2 候选版 | a | 否 | 全部 | a：整版签 |
| G2 | 讲评课各块是“草稿内追加”，没有另开 v1.2（【提问】:37-41） | a. 认可草稿内追加；b. 拆出 v1.2 | a（另开 v1.2 要改三处版本常量、版本协商、适配器版本表与一致性测试） | 否 | 契约、三科、学习服务 | a：认可，随整版签字冻结 |
| G3 | “只做增量”的口径：v1.0 的全部 schema、路径与示例逐字保留，只改三处版本常量；`Method` 枚举、能力声明多 `present_item` 与 `list_lessons`（【v1.1】:7-11，【检查】:727） | 采纳 | 采纳 | 否 | 契约检查 | 采纳；签字后 `check_v11_additive` 照旧守住 |
| G4 | 签字后的缺省版本（`spec.md` 第五节第 3 条） | a. 保持 1.0.0，1.1.0 显式指定才用；b. 缺省切到 1.1.0 | a（文砺不认 1.1.0；切缺省会牵动三科能力声明与 Gate 0 样例） | 否 | 共享库、三科、学习服务 | a：保持 1.0.0 |
| G5 | 合成内容包（`AYA_CONTENT_PACK`、`AYA_LESSON_PACK`）现在借用候选契约开关（`spec.md` 第五节第 4 条；`adapters/aya/src/content.ts:304`、`adapters/aya/src/lessons.ts:218`） | a. 照旧借用，只给测试与演练；b. 改名为专门的演练开关 | a（b 要改部署清单与三处启动代码，另起） | 否 | 阿鸦、部署清单 | a：照旧借用 |

## 二、V1 题面 `present_item`（PLT-12，`specs/present-item-contract`）

| # | 问题 | 选项 | 默认建议 | 破坏性 | 影响 | 默认结论（2026-11-29 已签字） |
|---|---|---|---|---|---|---|
| P1 | 新增只读方法 `present_item`：按题目引用返回题面，不判分、不产生证据、不计量，不写关于学生的陈述（【v1.1】:356、13-25） | 采纳 | 采纳 | 否（新方法） | 阿鸦、知行实现；文砺不按 1.1.0 应答 | 采纳 |
| P2 | 上下文 `PresentItemContext`：不带 `student_ref` 与 `usage_id`，`idempotency_key` 可选且只用于日志关联，允许 L1（【v1.1】:1805；【题面】:40 第 7 条） | a. 采纳；b. 与 `RequestContext` 一样要求学生与幂等键 | a | 否 | 学习服务、两科 | a；【题面】:34 第 1 条“仍须带学生与幂等键”与现契约不符，已在原处注明过时 |
| P3 | 受限富文本：段落 → 文字 / 行内公式 / 图片三种片段；文字拒收尖括号、控制字符（含 C1）、双向控制、零宽、行段分隔符；公式只许可打印 ASCII，拒收链接、图片、宏定义、文件读写与 HTML 类命令；图片只给 `objstore://` 引用（【v1.1】:1875、1890、1904；【题面】:34 第 1 条） | 采纳 | 采纳 | 否 | 阿鸦、知行、平台白名单 | 采纳 |
| P4 | `content_state`：题库没有可展示题干时 `withheld`，只给题型、选项键与作答格式；版权 `restricted` 必须 `withheld`（【v1.1】:1984、1868；【题面】:14 第 3 条） | 采纳 | 采纳 | 否 | 阿鸦（真实内容包一律 withheld）、知行 | 采纳 |
| P5 | 题面不含答案、解析、采分点、Rubric、提示、错因陷阱：各层 `additionalProperties: false`，契约检查另有答案类字段名黑名单（【v1.1】:1984；【检查】:462） | 采纳 | 采纳 | 否 | 契约检查 | 采纳 |
| P6 | 题面总字数 ≤ 8000（按码点）JSON Schema 表达不了，由适配器投影与平台白名单（`starbuddy_contract.present`）校验（【v1.1】:1984） | 采纳 | 采纳 | 否 | 两科、学习服务 | 采纳 |
| P7 | 作答格式不得从答案推出：多选 `max_choices` 取选项数，填空按题型统一给 `number` 或 `expression`（【v1.1】:1959） | 采纳 | 采纳 | 否 | 两科 | 采纳 |
| P8 | 选项键 `[A-Za-z0-9]{1,8}`（【v1.1】:1946）。平台诊断路径现在只认单个大写字母（【题面】:44 第 11 条） | a. 契约照现在的宽口径；平台口径另议；b. 契约收紧到单个大写字母 | a（阿鸦只用 A–D，契约不必跟平台的现状收紧） | 否 | 契约；平台另议 | a：契约不改 |
| P9 | 能力声明里 `present_item` 必填；Gate 0 契约覆盖率仍按六个学科方法统计，只读方法单列、不进分母（【v1.1】:2164；【题面】:39 第 6 条） | 采纳 | 采纳 | 否（1.1.0 的能力声明必填，1.0.0 不变） | 三科能力声明、覆盖率报告 | 采纳 |
| P10 | 题面不产生证据：`evidence_ids` 为空、不带 `evidence`；`semantics` 按题目准入（【v1.1】:2045） | 采纳 | 采纳 | 否 | 两科 | 采纳 |
| P11 | 错误沿用 Problem：`ITEM_NOT_FOUND`、`CONTENT_VERSION_NOT_FOUND`、`SUBJECT_MISMATCH`、`RATE_LIMITED`；0.9.0 / 1.0.0 请求调用回 501，没有新增错误码（【v1.1】:356、23-25） | 采纳 | 采纳 | 否 | 三科 | 采纳 |

## 三、V2 讲评课提问（`specs/stage-point-to-ask-answer` PR ①）

| # | 问题 | 选项 | 默认建议 | 破坏性 | 影响 | 默认结论（2026-11-29 已签字） |
|---|---|---|---|---|---|---|
| Q1 | `TeachRequest.question`（`TeachQuestion`）：讲评课引用、DSL 版本、已播放步数、锚点与三种意图编码，不收自由文字；“再讲一遍”在前端本地处理，不进契约（【v1.1】:1190、1257） | 采纳 | 采纳 | 否（新增可选字段） | 阿鸦、学习服务 | 采纳 |
| Q2 | `answer_submitted`（布尔）：缺省按未提交，提示与回答都按“提交前不露答案”守门（【v1.1】:1195） | 采纳 | 采纳 | 否 | 阿鸦、学习服务 | 采纳 |
| Q3 | 条件规则：带 `question` 时只能是 `mode: lesson`，且 `conversation` 为空（【v1.1】:1225） | 采纳 | 采纳 | 否 | 契约 | 采纳 |
| Q4 | 带提问的回答只用 `text` 片段：跨请求与响应，JSON Schema 表达不了，由适配器自检（【提问】:42） | 采纳 | 采纳 | 否 | 阿鸦 | 采纳 |
| Q5 | `cursor` 上限直接取讲解 DSL 的最大步数 100：将来 DSL 上限改了契约要跟着改，一致性检查会报出来（【提问】:51 P2；【v1.1】:1257） | 采纳 | 采纳 | 否 | 契约检查 | 采纳 |
| Q6 | 锚点类型、意图、id 规则与 `packages/stage` 一致，由契约检查直接读 TS 源码比对（【v1.1】:1248；【检查】:622） | 采纳 | 采纳 | 否 | 契约检查 | 采纳 |

## 四、V3 打开讲评课（`specs/stage-lesson-session` ③b-1）

| # | 问题 | 选项 | 默认建议 | 破坏性 | 影响 | 默认结论（2026-11-29 已签字） |
|---|---|---|---|---|---|---|
| L1 | 讲评课怎么从适配器交给平台（【会话】:86 第 4 条，已按默认实现） | a. `TeachRequest.lesson_ref` + `whiteboard_dsl` 片段的 `script`；b. 新增只读方法 `present_lesson`，平台另行计量 | a（按节计量照 `teach` 的消耗类口径走） | 否 | 阿鸦、学习服务、BFF | a |
| L2 | `TeachRequest.lesson_ref`（`LessonRef`）与条件规则：只在 lesson 模式、不带 `question`、`conversation` 为空（【v1.1】:1198、1231、1239） | 采纳 | 采纳 | 否 | 阿鸦、学习服务 | 采纳 |
| L3 | `whiteboard_dsl` 片段的 `script`（`StageScript`：台词与可选的预制答疑）与条件规则：只跟着讲解 DSL 走（【v1.1】:1290、1294、1301、1333） | 采纳 | 采纳 | 否 | 阿鸦、学习服务、前端 | 采纳 |
| L4 | 台词正文 pattern 比 `packages/stage` 严（拒收尖括号等，1–60 字）（【v1.1】:1319）。阿鸦加载与 `build:lessons` 构建时已按契约口径核对（`specs/lesson-catalog` C2，#67） | 采纳 | 采纳 | 否 | 阿鸦 | 采纳 |
| L5 | 跨字段规则（引用的台词都在、角色等于讲解权）由平台用 `packages/stage` 的 `validateStagePair` 核对，不合格不下发（【v1.1】:39-45） | 采纳 | 采纳 | 否 | 学习服务 | 采纳 |

## 五、V4 讲评课目录 `list_lessons`（`specs/lesson-catalog` PR A）

| # | 问题 | 选项 | 默认建议 | 破坏性 | 影响 | 默认结论（2026-11-29 已签字） |
|---|---|---|---|---|---|---|
| C1 | 新增只读方法 `list_lessons`：一科已发布的讲评课，不计量、不产生证据，没有讲评课时为空数组（【v1.1】:391、47-51） | 采纳 | 采纳 | 否（新方法） | 阿鸦实现；知行 `implemented: false`；文砺不按 1.1.0 应答 | 采纳 |
| C2 | 请求复用 `PresentItemContext`：口径正合目录，但名字带 present（【目录】:47 第 1 条；【v1.1】:2058） | a. 复用，不改名；b. 改成中性名字，两个方法一起改 | a | b 是（改 schema 名，影响两科与平台） | 契约、两科、学习服务 | a：复用，不改名 |
| C3 | 目录条目只有讲评课引用、节点、题（可选）、标题、步数；不含讲解 DSL、台词、预制答疑与答案（【v1.1】:2069；【检查】:534） | 采纳 | 采纳 | 否 | 阿鸦、学习服务 | 采纳 |
| C4 | 标题 1–40 字、字符口径与台词正文一致；步数 1–100，与讲解 DSL 上限一致（【v1.1】:2069） | 采纳 | 采纳 | 否 | 阿鸦、契约检查 | 采纳 |
| C5 | 能力声明里 `list_lessons` 必填，不实现的写 `implemented: false`（【目录】:48 第 2 条；【v1.1】:2164） | 采纳 | 采纳 | 否（1.1.0 必填） | 三科能力声明 | 采纳 |

## 六、不在契约签字范围、只登记（平台侧，各自另议）
- 【题面】:36 第 3 条：版权 `unverified` 的题面能否给学生看（合规，由平台按合规规则决定；契约只把版权状态如实给出，`LicenseState` 描述已写明）。
- 【题面】:43 第 10 条：停在 1.0 的学科调 `present_item` 一律当“没有题面”，没有单独的告警或计数（学习服务的可观测性）。
- 【题面】待人确认第 2、4、5、8、9 条：内容包格式、判分来源、是否引入 KaTeX、LaTeX 命令表维护、预取重试次数。都是实现与运维问题，不影响契约。
- 讲评课的计量、结算时机、会话有效期与提问上限（【会话】第五节第 1–3 条）：计量规则另有必停流程，不在契约里。

## 七、核对记录
- 起草时逐项核对了候选版与各 lessons 写的已实现行为：
  - 知行 1.1.0 能力声明 `list_lessons: { implemented: false }`，回 501；
  - 文砺只认 0.9.0、1.0.0；
  - `PresentItemContext` 不带学生、幂等键可选；
  - 台词正文与目录标题的 pattern 和阿鸦构建时的核对逐字一致（阿鸦 `tests/lesson-release.test.ts` 核对）。
- 唯一不一致是 P2 一行写的【题面】:34 第 1 条（文档过时，契约与实现一致），已在原处注明，不改契约。

## 八、签字后会发生什么（PR 2，`spec.md` 第二节第 3 条）
| 动作 | 现在 | 出处 |
|---|---|---|
| 契约文件写签字记录 | 说明首段写“候选版，待评审签字” | 【v1.1】:7-11；先例 `packages/contracts/openapi/learning-internal.v1.yaml:6` 的 `info.x-signoff` |
| 共享库去掉候选门槛 | `CANDIDATE_VERSIONS = {"1.1.0"}`；缺省 1.0.0 不变 | `packages/contracts/python/starbuddy_contract/contract.py:26`、`:32` |
| 阿鸦、知行去掉候选门槛 | `CANDIDATE_CONTRACT_VERSIONS = ["1.1.0"]` | `adapters/aya/src/contract.ts:18`、`adapters/zhixing/src/contract.ts:19` |
| 学习服务的题面来源与讲评课不再要求候选开关 | `LEARNING_PRESENT_ITEM_SOURCE=adapter`、`LEARNING_LESSON_TICKET_SECRET` 都要求候选开关；staging 拒收候选开关本身（不变） | `services/learning/learning/config.py:174`、`:231`、`:241` |
| 契约测试去掉候选开关 | 1.1.0 的四行带 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1` | `Makefile:476`、`:478`、`:483`、`:488` |
| 合成内容包照旧要候选开关（G5） | 不变 | `adapters/aya/src/content.ts:304`、`adapters/aya/src/lessons.ts:218` |
| 文档 | 契约 README 版本策略、部署清单里候选开关的用途 | `packages/contracts/README.md`；`deploy/config/env-inventory.yaml`；`deploy/flags/staging.yaml` |
| Gate 0 样例 | 不重生（缺省版本不变），PR 2 核对逐字节不变 | `spec.md` 第二节第 3 条 |
| 之后 | 讲评课上 staging（`specs/stage-lesson-staging` PR 2） | `specs/stage-lesson-staging/spec.md` 第三节第 3 条 |

## 九、表决表
签字人在“表决”栏填“同意 / 修改 / 否决”；选“修改”时在表后写明改成什么。也可以整版一句话确认“全部按默认结论”（v1.0 即如此）。

| 块 | 编号 | 默认结论 | 表决 |
|---|---|---|---|
| 整体 | G1 | 整版签 V1–V4 | 同意 |
| 整体 | G2 | 认可草稿内追加 | 同意 |
| 整体 | G3 | 只做增量的口径 | 同意 |
| 整体 | G4 | 缺省版本保持 1.0.0 | 同意 |
| 整体 | G5 | 合成内容包照旧借用候选开关 | 同意 |
| V1 题面 | P1、P3–P7、P9–P11 | 采纳 | 同意 |
| V1 题面 | P2 | 采纳（不带学生、幂等键可选） | 同意 |
| V1 题面 | P8 | 选项键宽口径，契约不改 | 同意 |
| V2 提问 | Q1–Q6 | 采纳 | 同意 |
| V3 打开讲评课 | L1 | `lesson_ref` + `script` | 同意 |
| V3 打开讲评课 | L2–L5 | 采纳 | 同意 |
| V4 目录 | C1、C3–C5 | 采纳 | 同意 |
| V4 目录 | C2 | 复用 `PresentItemContext`，不改名 | 同意 |

修改意见：无（2026-11-29 用户对话确认“全部按默认结论签字”）。
