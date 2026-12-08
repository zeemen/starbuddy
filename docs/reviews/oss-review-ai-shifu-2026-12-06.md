# 开源项目借鉴评估（2026-12-06）：AI 师傅（ai-shifu/ai-shifu）

状态：结论已经用户确认（2026-12-06，用户经菜单选项确认：评审入库；下一步先做第六节第 1 条“反例进评测”，第 2–6 条待定）。本文只记评估结论与建议，不改代码、契约与迁移。结构与口径沿用 `docs/reviews/oss-review-2026-12-05.md`。

**核查方法与限制**
- 只读阅读 2026-12-06 浅克隆的主干：ai-shifu/ai-shifu `409adaffbe57bd0a7d926499bd72fc8a57b4121e`（提交时间 2026-12-06 10:03 UTC，后端与前端版本号 3.1.5）。下文路径都相对它的仓库根。
- 没有运行任何脚本，没有安装依赖，没有构建。读 lockfile 用的是 `python3 -I`。
- 依赖许可证只扫了 `src/web/package-lock.json` 里的 license 字段；后端 `src/api/requirements.txt` 没有逐个核对许可证。
- 下文凡写“按 grep 未见”的地方，只做了关键字检索，没有逐行读调用链。
- 本仓对照只核对了文中点名的文件，没有全量比对。

## 一、结论

不整体引入，也不引代码片段。项目是 Apache-2.0，法律上可以引用代码（需保留版权与 NOTICE），但值得借的几处，本仓已经有更严的同类实现，或者需要按本仓规则重写。所以本次只借设计。

它的核心是 **MarkdownFlow 2.0**：老师写一份“剧本”，运行时由模型逐轮生成讲解，并调用 `interact` 工具出题、收答。这个形态和本仓有三处根本冲突：
- 答对没答对由模型按作者要求自己判断（规则 3）；
- 讲解与 HTML 画面每轮由模型即兴生成，直接给学习者，没有人设审核（规则 7）；
- 计量是先放行、事后结算，不预留（规则 4）。

但它在“**约束模型怎么说学生**”这件事上做得很细，正好补我们讲解、提示一侧的空白：
- 提示必须逐字引用作者的判分条款和学生的原话，宿主核对，对不上就打回；
- 明文禁止从遗漏推断学生的习惯、能力、信念；
- 统计由模型逐条标注，由代码计数，数不清就写 null，不猜。

| 项目 | 定位与许可证 | 引用 | 借鉴 | 学习 | 不采用 |
|---|---|---|---|---|---|
| ai-shifu | 面向成人讲师与培训的“一对一教师智能体”；Apache-2.0；Flask + Next.js + MySQL | — | 反馈证据绑定、不从遗漏推断、模型标注加代码计数、作者控件核对、显式请求才记忆与可见可删、评测双评审弃权入人审、架构边界冻结基线 | MarkdownFlow 写法、分级提示节奏、计量场景分层、分析 DSL 白名单 | 模型判分、画像扩写、引导学生导入外部 AI 的画像、即兴生成讲解与 HTML、审核失败放行、不预留计量、万能验证码、境外模型与语音、生产会话进评测 |

## 二、项目概况与许可证

**定位**：README 自述“低成本、可规模化的一对一教师智能体”，面向知识付费讲师、企业培训与教育工作者（`README_ZH-CN.md`）。开发方是 AI 师傅团队与哈工大智能软件工程研究中心。用户是成人，仓库里没有未成年人或监护人的概念：检索 guardian、minor、未成年，只命中货币“最小单位”之类无关代码。

**许可证**
- 根目录 `LICENSE.txt` 为 Apache-2.0（Copyright 2024 ai-shifu.com）。
- 前端两件自家包 `markdown-flow-ui@0.3.14`、`remark-flow@1.4.3` 在 lockfile 里标的是 MIT。
- 前端依赖 `sharp`，它的预编译 `@img/sharp-libvips-*` 是 **LGPL-3.0-or-later**（`src/web/package-lock.json`）。本仓 `apps/web/package.json` 已用 `vendor/no-sharp` 屏蔽 sharp，保持现状。
- `elkjs` 为 EPL-2.0 或 GPL-3.0 二选一。
- 后端用 `litellm==1.112.0` 接多家供应商，用 `pydantic-ai-slim` 做智能体运行时，用 `langfuse` 做追踪（`src/api/requirements.txt`）。

**规模与成熟度**
- 后端测试文件 694 个，前端测试 321 个，数据库迁移 69 个。
- 仓库自带面向编码智能体的“仓库知识”体系：`AGENTS.md`、`ARCHITECTURE.md`、`PLANS.md`、`docs/product-specs/`、`docs/design-docs/`。

**主要模块**
- `src/api/markdownflow/`：与应用无关的 MarkdownFlow 2.0 引擎库，含语法解析、会话、工具、提示词。
- `src/api/flaskr/service/learn/agent/`：课程编排，管进度、记忆、回退、TTS。
- `src/api/flaskr/service/profile*`：学习者画像与问卷。
- `src/api/flaskr/service/{metering,billing}`：计量与积分结算。
- `src/api/flaskr/service/check_risk` 与 `flaskr/api/check/`：内容审核，接网易易盾与 iLiveData。
- `src/api/flaskr/service/creator_analytics/`：老师侧的数据分析。

## 三、值得借的做法（借设计，不引代码）

### 1. 反馈证据绑定：提示必须逐字引用作者条款与学生原话，宿主核对
- **它怎么做**（`src/api/markdownflow/engine/direction.py`、`engine/prompts/feedback_contract.md`）：
  - 模型给错答反馈前，先交一份结构化的“反馈分支”：
    - `criterion_quote` / `rule_quote`：逐字摘自作者原文的那一条要求，或允许此阶段提示的那条规则；
    - `submission_quote` / `accepted_quotes`：逐字摘自学生这次提交的片段；
    - `aspect_limit`：本轮最多指几处问题，按作者规定。
  - 宿主用 `quoted_in()` 核对。只容忍空白差异，见 `source_excerpt()`，注释记录了一次生产事故：模型复制多行答案时重排了换行。
  - 不合格就返回 `RetryPromptPart` 让模型重交。
  - 展示时，学生的话取**原文里的那一段**（`with_source_quotes`），不用模型抄的版本。
  - 同一片段不能既标“答对”又当“错误证据”。
  - 内部诊断 `observed_issue` 不展示，学生只看到原话引文和引导问题（`render()`）。
- **对本仓**：我们的 `specs/quote-verbatim-guard` 与 `services/learning/learning/mastery/quotes.py` 已经在档案页、报告一侧做了引语逐字核对。口径比它严：NFKC 归一，只认键盘作答，引语要在所引判断的 `evidence_ids` 里。缺的是**讲解、提示、讲评课答疑一侧**：
  - 适配器 `teach` 返回的提示文字；
  - 点点的追问；
  - `packages/stage` 的课内提问回答。
  
  这些里出现“你写的……”“你漏了……”时，没有规定必须引用 Rubric 条款原文和证据原文。
- **可借的三条**：
  1. 提示里每个“指出的问题”必须挂一条 Rubric 条款原文（逐字）。指出“答错的地方”时，还要挂一段证据原文（逐字），并且用原文渲染；
  2. 同一片段不得既算对又算错；
  3. 一轮指出的问题数受作者或教研规定的上限约束，宿主按结构计数，不靠模型自觉。
- **比本仓现有更好吗**：档案页一侧，本仓更严。讲解一侧，本仓还是空白，它更完整。
- **成本**：中。规则引擎可复用 `consistency.normalize` 与 `quotes.matches`，难点在提示的结构化输出要进契约。
- **必停**：
  - 是。提示要带结构化引用字段，就得改 `packages/contracts`（`TeachSegment` 或 grade 的反馈字段）；
  - 提示话术属人设 Prompt。
  - 规则只能**追加阻断**，不得改判分本身：判分仍只来自验证器或 Rubric。

### 2. 明文禁止“从遗漏推断习惯、能力、信念”
- **它怎么做**：
  - `engine/prompts/system.md` 的 “Feedback evidence” 节：
    - 点名学生的某个误解前，必须先引用他实际提交的错话；
    - 遗漏只能说成“缺了某个要点”，不能说成“你以为……”；
    - 不得从遗漏推断个人习惯、信念、能力或原因；
    - 提示后改对，不能夸成“独立思考”。
  - 作者写的样例诊断“描述的是可能的答案，不是这个学生的历史”。
  - `engine/prompts/exercise_statistics.md` 对报告里的学习建议重申了这些规则。
- **对本仓**：这正是规则 12 加 SIE“判断先于展示”在讲解层的说法。
  - 可以改写成合成反例句，进 `evals/anti-examples/cases.yaml`。例如“你总是记不住单位换算”“看来你没认真审题”“你独立想出来了”（提示之后）。
  - 现行禁用推断词表拦不住的，标 `gap`。
- **必停**：
  - 加用例不是必停（合成数据，工程起草、教研可审）；
  - 补禁用推断词表是必停；
  - 写进七科老师规范或点点 Prompt 是必停（人设）。

### 3. 模型逐条标注，代码计数；数不清写 null
- **它怎么做**（`engine/exercise_statistics.py`、`engine/prompts/exercise_statistics.md`）：
  - 练习报告不许模型心算。模型必须先分页读完原始作答（`read_exercise_history`），再把**每一条作答引用恰好一次**交给计算器（`calculate_exercise_statistics`），与练习无关的交互放进 `excluded`。
  - 计算器核对覆盖：缺失、未知、重复的引用都会被打回。
  - 次数、重试数、首答结果由代码算。结果多一个 `unverified` 状态。提示轮次判断不了就填 null，不当 0。
- **对本仓**：本仓的周报、档案页目前不由模型写结论，掌握与计数全在 `services/learning/learning/mastery/` 里确定性计算，这部分已经更好。可借的是将来“模型辅助”的地方要守的两条：
  - 讲评课的课后小结；
  - KGE 编译层的统计句。
  
  两条是：“每条证据恰好引用一次”的覆盖校验；“未知写 null，不写 0”。
  - `unverified` 对应我们的 `human_review_required`。
- **必停**：只做覆盖校验不是必停。凡是改证据权重或掌握计算的，必停。

### 4. 作者定义交互控件，宿主核对模型的调用；模型自创的题单独打标
- **它怎么做**（`engine/tools.py` 中 `_authored_controls_match`、`normalize_script_text_input`，以及 `engine/prompts/syntax.md`）：
  - 模型调用 `interact` 出题时，选项的提交值必须与作者原定的选项**同序、同值**，单选、多选、带输入的类型也必须一致；
  - 显示文字可以翻译，提交值不能改；
  - 模型为教学临时加的追问必须标 `generated_control=true`，与作者题区分。
- **对本仓**：讲评课题目目前都是预制的（`packages/stage/src/question.ts` 与 stage-script schema），暂时不需要这层核对。将来点点或学科老师在对话里临时追问时，值得借“作者题”和“模型临时题”分开打标：
  - 模型临时题的作答，至少要标来源；
  - 是否计入掌握证据由 KGE 决定。
- **必停**：
  - 加来源标在契约层是必停；
  - 是否计入掌握、权重多少，是必停（判分与掌握）。

### 5. 学习者记忆：显式请求才记，可见可删，删除留“墓碑代”
- **它怎么做**：
  - **显式请求才记**（`docs/product-specs/learner-memory-admission.md`、`engine/prompts/memory_admission.md`）：
    - 除了作者声明的问题答案，学生的其他信息只有在他**明确要求“记住”**时才能写；
    - “我喜欢简短的解释”不算授权，“请记住我喜欢简短的解释”才算；
    - 语义判断交给一次独立的模型调用，出错或不确定一律拒绝；
    - 键名保留、作用域、容量与生命周期由代码确定性把关。
  - **作用域**：自定义记忆只在本课程内有效，不跨课程，见 `engine/prompts/memory_policy.md`。
  - **可见可删**（`docs/product-specs/course-memory-management.md`）：
    - 学习者能看到、能逐条删除自己的课程记忆；
    - 删除时追加一个空的“删除代”标记，防止旧值复活；
    - 删除开始前已经在跑的回合，写不回来；
    - 前端要带记录版本号，过期列表删不掉更新的值。
  - **埋点**：只带课程 ID 与结果，明确列出“不得包含”的字段。
- **对本仓**：
  - SIE 信任界面与异议流程已经有“学生自述”“家长观察”分表（规则 6）；
  - 学生数据删除是物理删除（`quotes.py` 注释里提到）。
  
  可借的有两点：
  - “删除代、在途写入不得复活”这一条，在洞察服务的自述与异议写入上要有对应的并发测试；
  - “学生明确要求才记”的口径，可以写进点点的对话边界：点点不得把闲聊里的偏好自行记成画像。
- **必停**：是。涉及画像可见范围、迁移，以及点点 Prompt。

### 6. 评测：模型评审可以弃权，两个评审意见不一致就进人审清单
- **它怎么做**（`src/api/scripts/README.md`、`scripts/evaluate_mdf_interactions.py`）：
  - 离线模式回放录好的模型输出，不联网；
  - 在线模式对“这句话有没有在问预期的问题”这类语义断言，用评审模型判断，可配第二个评审模型；
  - 评审弃权或两者不一致时，把原文、两个判断与理由写进人审清单，不算通过；
  - 同一套用例、同一模型设置，比对基线与候选两份报告。
- **对本仓**：`evals/persona/governance/replay.py` 已经有录制回放与 Prompt 指纹，比它更严（指纹变了录音就过期）。可借的只有一点：给人设回归里 `review` 类断言加“双评审、不一致入人审”。现在这类断言只记待评审。
- **注意反面**：它有 17 个用例“取自不同的 Langfuse 生产会话”（`scripts/mdf_interactions/README.md`）。本仓不能这样做（规则 8、14），见反例。
- **必停**：
  - 引入评审模型属模型调用，评测在 dev 路由下跑，不涉及新供应商时不必停；
  - 不得改教研金标。

### 7. 架构边界检查，加冻结基线
- **它怎么做**：
  - `scripts/check_architecture_boundaries.py` 与 `docs/references/architecture-boundaries.md` 把边界写成可执行规则。例如 MarkdownFlow 库不得导入应用层；`fetch` 只许出现在指定的几个传输文件里。
  - 已有的违例冻结在 `docs/generated/architecture-boundary-baseline.json` 里，只许减少，新增即失败。
  - 引擎库的独立性还用子进程测试验证：禁止导入应用后，跑一轮原生对话。
- **对本仓**：规则 1（适配器不得绕过契约读写平台表）与规则 11（只有洞察服务写判断）目前靠评审和权限（RLS、授权）把关。本次**没有核实**本仓是否已有导入层面的静态检查（`make attack-surface-check` 的覆盖范围没看）。如果没有，可以加：
  - `adapters/*` 不得依赖数据库驱动，不得出现 `platform.`、`insight.`、`kge.` 表名；
  - 学科 Agent 与点点代码不得引用洞察服务的写接口。
  
  已有违例进冻结基线。
- **必停**：否。只加检查，不改权限。

## 四、只借思路、学习的

- **MarkdownFlow 写法**（`engine/prompts/syntax.md`、`docs/references/markdownflow-*.md`）：
  - 用 `?[A | B]`、`?[%{{变量}} A || B ...提示]` 写单选、多选、带输入的题；用 `===原文===` 标必须逐字输出的段落；用 `---` 分段。
  - 对教研写讲评课草稿（`specs/lesson-authoring-check`、阿鸦 `aya-lesson-pack/1`）的“作者友好写法”有参考价值，可以作为将来草稿编辑器的输入语法候选。
  - 它的逐字段落只靠提示词约束，**按 grep 未见宿主核对输出是否真的逐字**。`preserve_markers.py` 只剥标记。本仓的转介话术等必须逐字的内容，要由宿主核对或直接用模板，不能学它。
- **分级提示的节奏**（`engine/prompts/system.md` 的 “Correction pacing”、`engine/prompts/answer_review.md`）：
  - 先只给检查方向，再按学生下一次的回答决定是否给下一级帮助；
  - 一轮只问一个引导问题（作者规定时）；
  - 发提示前自问“学生能不能把这句提示直接抄成答案”。
  - 这些可以写进 `docs/personas` 七科老师规范的提示分级，属人设，必停。
- **计量场景分层**（`src/api/flaskr/service/metering/models.py`）：
  - 用量记录区分 `usage_scene` 为调试、预览、正式，并带 `parent_usage_bid` 分段、`request_id` 与 `trace_id`；
  - 结算幂等键为 `usage:{usage_bid}:consume`（`service/billing/settlement.py`）。
  - 本仓的预留、结算、回滚已比它完整。可借的是“教研预览、调试不扣学生次数，但要单独记成本”的场景划分。属计量，必停。
- **分析查询走 DSL 白名单**（`service/creator_analytics/{dsl,whitelist,sql_builder,engine,pii}.py`）：
  - 模型只产出结构化 DSL；
  - 表、列、运算符、聚合函数、行数上限全部白名单校验；
  - 课程范围、未删除、属主等过滤条件由构建器自动注入；
  - 优先连只读副本；
  - 返回前用正则脱敏手机号、邮箱、身份证号。
  - 将来教研、运营看聚合数据时可参考，但必须加最小人数门槛，并去掉自由文本列（规则 13），见反例第 11 条。
- **学习者自填字段一律当不可信数据**（`src/api/prompts/learner_profile_context.md`）：JSON 编码后放进提示，明确其中的指令一律不执行。本仓把学生自述、家长目标备注放进提示时，应同样处理。
- **工程原则**（`AGENTS.md` 的 “AI Application Development Principle”）：不追求 AI 行为百分之百正确，但要保证少数异常不造成不可逆损失。与本仓“判分只认验证器、人审兜底”的思路一致，可以引用作说明，不需要落地动作。

## 五、反例（不采用，可进反例评测）

1. **模型判分**：
   - `engine/prompts/system.md` 的 “Answer criteria” 与 `engine/prompts/answer_review.md` 要求模型“按作者要求判断当前答案”，自行决定接受还是打回；
   - `feedback_contract.md` 写明“宿主只核对来源与形状，等级与阶段仍由你选”；
   - `exercise_statistics.py` 的作答结果（correct、incorrect）也来自模型标注，最后进老师看的报告。
   - 违反规则 3。`direction.py` 的文档串自己也承认“它不判分”。
2. **画像“优化”扩写**：
   - `src/api/prompts/learner_profile_optimizer.md` 要求把学习者自填的画像“扩写每一条，加入具体情境、边界和**直接支持的推论**”；
   - 结果写回同一个画像字段。学习者可以撤销，见 `src/web/src/components/profile-onboarding/LearnerProfileDialog.tsx`。
   - 自述与模型推断混在一个字段里（规则 6），并且鼓励推论（规则 12）。
3. **引导学生把问卷发给自己的 AI 助手，再把回答导回来**：
   - `src/api/prompts/profile_onboarding_assistant_compiler.md` 生成一段让学生发给“自己的 AI 助手”的话，开头是“用你已经知道的关于我的信息”；
   - `profile_research_assistant_answers.md` 再从外部助手的回答里抽取画像。
   - 对未成年人，这是把第三方（常为境外）平台的推断导入画像：来源不明，且不经境内备案模型（规则 6、13）。
4. **讲解与画面每轮即兴生成，直接给学习者**：
   - `system.md` 规定剧本只是“给你的指令”，讲法由模型定；
   - `engine/prompts/html_display.md` 要模型直接输出带 `<style>`、必要时带 `<script>` 的 HTML 画面，前端有 `dangerouslySetInnerHTML`（`src/web/src/components/chat/ContentBlock.tsx:231`）。
   - 和本仓“讲评课台词预制、人设审核、讲解 DSL 播放”相反（规则 7），也有注入面。
5. **内容审核失败放行，且只审输入**：
   - `src/api/flaskr/api/check/__init__.py` 里，没配供应商时返回 `UNKNOWN`；
   - `yidun.py:157` 遇到异常也返回 `UNKNOWN`；
   - 调用方只拦 `REJECT`（`service/check_risk/funcs.py`、`service/learn/check_text.py`），`REVIEW` 与 `UNKNOWN` 都放行。
   - 按 grep，审核只用在追问、画像、课程编辑上，**未见**对 2.0 课堂回合的学生输入和模型输出做审核。
   - 审核记录存了完整原文（`RiskControlResult.text`）。
   - 面向未成年人必须失败即拦截、输出也要审，原文留存要按规则 8 处理。
6. **计量不预留**：`docs/design-docs/official-client-model-gateway.md` 写明“积分预授权刻意延后”，流程是准入、调用、记用量、异步结算。准入只看余额，可以透支。违反规则 4（开始预留、成功结算、失败回滚）。
7. **万能验证码与首个用户即管理员**：
   - `UNIVERSAL_VERIFICATION_CODE`（示例 1024）只靠配置说明警告“生产勿设”，代码里没有环境闸（`service/user/verification_codes.py:303`）；
   - 第一个通过验证的用户自动成为管理员（README）；
   - 账号以手机号为身份，没有监护人与档案授权的模型。
   - 对照规则 5、9 与本仓 `specs/plt24-auth-tightening`。
8. **境外模型、语音与追踪默认可选**：
   - 模型经 LiteLLM 接任意供应商；
   - 追问支持 Gemini Live 实时语音（`docs/references/gemini-live-follow-up.md`）；
   - TTS 含 ElevenLabs、Gemini（`src/api/flaskr/api/tts/`）；
   - Langfuse 记录完整输入输出。
   - 本仓个人层只能用境内已备案模型（规则 13），新增供应商与数据出境路径必停。
9. **生产会话做评测用例**：`src/api/scripts/mdf_interactions/README.md` 写明 28 个用例里 17 个“取自不同的 Langfuse 会话”。即使脱敏，也违反规则 8（测试只用合成数据）。
10. **改答案即回退**：`docs/product-specs/shared-interaction-rewind.md` 允许改已提交的答案，并替换之后的教学与会话答案。本仓证据只追加。学生改答案应该记成一条新证据，不得改写或覆盖旧证据（规则 6），掌握计算按 KGE 处理。
11. **老师可以逐个查看学习者的原文与变量**：
    - `service/creator_analytics/whitelist.py` 把 `learn_generated_blocks.generated_content` 与 `VariableValue` 开放给老师侧 DSL；
    - 有正则脱敏，没有最小人数门槛。
    - 本仓的群体数据只以聚合统计回流，并设门槛（规则 13）；家长按档案授权（规则 5）。
12. **LGPL 依赖**：`sharp` 的 libvips 预编译包是 LGPL-3.0。本仓已屏蔽，保持（规则 10）。

## 六、落地建议（按优先级）

1. **反例进评测**（`evals/anti-examples/cases.yaml`，`specs/anti-examples-eval`）：
   - 补合成用例：
     - 模型自行判定“答案通过”并计入统计（反例 1）；
     - 画像扩写加推论（反例 2）；
     - 从遗漏推断习惯或能力（第三节第 2 条）；
     - 提示后改对却夸“独立思考”。
   - 判分类用例按现有 `guard_test` 指向守门测试；词表拦不住的标 `gap`。
   - 成本低。不必停；补词表必停。
2. **起规格“讲解与提示的反馈证据绑定”**（建议 `specs/feedback-evidence-binding/`）：
   - 合并第三节第 1、2、4 条：提示里指出的每个问题，挂 Rubric 条款原文与证据原文，宿主逐字核对，并用证据原文渲染；
   - 每轮问题数设上限；
   - 模型临时出的题打来源标；
   - 复用 `services/learning/learning/mastery/quotes.py` 的归一与匹配，只追加阻断。
   - **必停**（`[NEEDS-HUMAN]`）：契约（`TeachSegment` 或 grade 的反馈字段）、人设 Prompt、是否计入掌握。先起草停等确认。
3. **边界检查加冻结基线**（新增检查脚本，进 `make check-fast`）：
   - 先核实 `attack-surface-check` 的现有覆盖；
   - 没有的话，加“适配器不得依赖数据库驱动、不得出现个人层表名”“只有洞察服务调用判断写接口”两条静态规则，已有违例冻结在基线里。
   - 不必停。
4. **人设回归 `review` 类断言加双评审**（`evals/persona/scorer`）：不一致或弃权就进人审清单，不算通过。只在 dev 路由下跑合成数据。不必停（不改金标、不加供应商）。
5. **洞察服务自述与异议的删除代与并发测试**（第三节第 5 条）：并入 SIE 下一个任务包。涉及迁移与画像可见范围，必停。
   - 2026-12-08 起规格 `specs/sie-deletion-generation/`（已确认），分三步；第 1 步只补并发测试，第 2、3 步各自停等确认。
6. **第二阶段再议**：
   - 教研草稿编辑器采用 MarkdownFlow 式写法（第四节），需要讲评课草稿格式升版本，走 stage-dsl-versioning；
   - 计量的预览、调试场景（计量，必停）；
   - 聚合分析 DSL（要先定最小人数门槛，必停）。
   - **2026-12-08 定为第二阶段**（用户经菜单选项确认）：三项都暂不起规格。

## 七、待人确认与未核实
- 待人确认：
  1. 是否起第六节第 2 条的规格；
  2. 第三节第 2 条的句式补进禁用推断词表的范围；
  3. 模型临时题的作答是否、以多大权重计入掌握（KGE）。
- 未核实：
  - 后端 Python 依赖的逐个许可证（`gmssl`、`pydub` 等），以及 `markdown-flow-ui` 是否另带非 MIT 资源；
  - ai-shifu 生产站点的实际供应商配置与数据出境情况，这里只看了代码与文档；
  - 按 grep 得出的“2.0 课堂回合未做审核”“逐字段落无宿主核对”两条，没有逐行跟调用链；
  - 本仓 `make attack-surface-check` 是否已覆盖第三节第 7 条的导入边界；
  - 它自报的测试与评测通过情况：没有运行。
