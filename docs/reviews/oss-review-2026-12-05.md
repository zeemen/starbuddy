# 开源项目借鉴评估（2026-12-05）：gbrain、Omni-Edu、DeepTutor、OpenMAIC

状态：结论已经用户确认（2026-12-05，用户经菜单选项确认三项建议，见第六节）。本文只记评估结论与待办，不改代码、契约与迁移。
页面版（含结论分布图）：claude.ai 私有页面“开源项目借鉴评估”，内容与本文相同。

**核查方法与限制**
- 只读阅读 2026-12-05 浅克隆的主干：
  - garrytan/gbrain：`3a9497e0`
  - haolpku/Omni-Edu：`0ab1c76`
  - HKUDS/DeepTutor：`a3bbcc7`
  - THU-MAIC/OpenMAIC：`cc2172d`
- 没有运行代码，没有下载模型权重，也没有扫描传递依赖。
- 未核实的：libheif-js 与 PPTist 的确切许可证；Omni-Edu 的权重许可证与 Hugging Face 模型卡；各项目自报的评测分数。

## 一、结论

四个项目都不整体引入。可落地的是 14 条设计借鉴、2 处代码片段引用（DeepTutor，Apache-2.0，保留版权声明）。

整体引入会和我们的规则冲突：
- 模型直接给分；
- 推断“学习风格”或情绪；
- 默认调用境外接口；
- 带 copyleft 依赖。

这些做法在四个项目里都有具体代码，拿来做反例测试（第五节第 4 条）。

| 项目 | 定位与许可证 | 引用 | 借鉴 | 学习 | 不采用 |
|---|---|---|---|---|---|
| gbrain | 成人 agent 记忆库；MIT | — | 逐句核对、两区页面、来源分层、乐观并发、确定性 lint | Git 为真相源、MCP 动词 | 整体依赖、情绪推断、公私同库 |
| Omni-Edu | 教育微调模型；代码 Apache-2.0，权重许可证未说明 | — | 教学指令分类、数据去污染流程 | 第二阶段 T8 离线评测 | 首期学生链路 |
| DeepTutor | 成人自学工作台；Apache-2.0 | 检索评测指标、引文核对 | 出题三段式、精确比对、策略快照、证据边 | 分步解题、监护人授权、可视化 | 整体部署、模型判分、学习风格画像、境外外联 |
| OpenMAIC | 多智能体课堂；MIT（`mathml2omml` 为 LGPL） | — | 音频随台词作废、课程体检、按角色限台词长度 | KaTeX 守卫、导演循环 | 模型判分、AI 同学、一键生成、LGPL 子包 |

## 二、gbrain

**定位**：给成人 agent 用的 Markdown 记忆库。

- **技术栈**：Bun + TypeScript，MCP 接口。
- **成熟度**：0.x，8 个月发了 1202 个版本。
- **默认模型**：Voyage、Anthropic、OpenAI。
- **依赖**：间接依赖 libheif-js（上游为 LGPL，未核实）。

**与 WeKnora 的关系**：只是部分重叠，WeKnora 管文档检索，gbrain 的长处在页面级治理。不作为第二套知识库引入，否则会和 WeKnora、`kge.*` 形成三个真相源，违反规则 2。

**借鉴**
- **编译后逐句核对**（`src/core/cycle/synthesize-verify.ts`）：引语、数字在原文里找不到，就整句移出正文，放进待核对清单。
  - 对应我们 KGE 编译层的“缺引用即阻断”、讲评课的引文核对。
- **页面分两区**（`docs/guides/compiled-truth.md`）：
  - 上区是可整段改写的当前结论，下区是只追加的时间线；
  - 更正只能新增一条，不改旧条。
- **来源冲突两边都记**（`docs/guides/source-attribution.md`）：对应规则 6 的来源列。
- **写入必须带 `expected_revision`**（乐观并发）：适用于编译器与人工审核同时改一页的情况。
- **确定性 lint**（`src/commands/lint.ts`）：查模型客套开头、占位日期、坏引用、空段。

**不采用（反例）**
- 人物页的“Assessment”段，以及按“家庭”等标签计算情绪权重（`src/core/cycle/emotional-weight.ts`）：违反规则 12。
- 个人与公共同库，只靠 `visibility: private` 区分：违反规则 13。

## 三、Omni-Edu

**定位**：基于 Qwen 系基座做全参数 SFT 的教育模型，有 4B、9B、27B 三档。27B 的基座就是选型文档第二阶段的自部署候选 Qwen3.8-27B。

**许可证与用途**
- 代码是 Apache-2.0；权重许可证仓库未说明。
- 训练数据混有 CC BY-NC、CC BY-NC-SA 等不可商用来源（`data_preparation/.../pedagogical_action/clean.py:870` 等）。
- 作者把用途限定为研究、原型、教师辅助，输出要先由教育者审阅（README“Intended use and limitations”）。

**能力缺口**
- 没有语音能力，没有安全对齐数据，没有语文作文数据。

**适配度（按任务分层）**

| 任务 | 适配度 |
|---|---|
| T8 后台批量（知识点标注、提示与变式草稿） | 可评估 |
| T1 教学对话 | 首期不行：人设、未成年人保护都没对过 |
| T2 解题判分 | 不能定分：规则 3 |
| T3、T4、T5、T6、T7、T9 | 不适合 |

**合规**
- 自部署微调模型对外服务，大概率要自己做大模型备案（选型文档第 05 节）。
- 这和首期“只用已备案服务、不微调”的路线冲突。

## 四、DeepTutor

**定位**：港大 HKUDS 的成人自学工作台。Apache-2.0，Python FastAPI + Next.js，v1.7.5，约千个测试文件。

- **与 WeKnora 的关系**：它内置了 WeKnora 检索管线（`deeptutor/services/rag/pipelines/weknora/`，只读调用 knowledge-search），和 ADR 16 的边界一致。
- **整体部署有冲突**：
  - 依赖里有 PyMuPDF（AGPL）、edge-tts（LGPL，调微软）；
  - 会让模型判分并写入掌握（`deeptutor/learning/semantic_assessment.py`），违反规则 3；
  - 画像要模型归纳“身份、学习风格、知识水平”（`deeptutor/services/memory/prompts/zh.yaml:140`），违反规则 11、12。

**引用**（保留 Apache-2.0 声明）
- 检索评测指标：Recall@k、nDCG、MRR，都是纯函数（`deeptutor/services/rag/eval/`）。
- 引文核对：引文不在原文里就抛 `SourceQuoteMismatch`（`deeptutor/learning/lesson_evidence.py`）。

**借鉴**
- 出题三段式：探索 → JSON 计划 → 逐题生成，加结构校验与一次修复（`deeptutor/agents/question/pipeline.py`）。
  - 用在 `generate_variation` 时，后面必须接验证器复解与教研审核。
- 精确比对快速通道、题目契约指纹；有歧义一律判不对（`deeptutor/learning/grading.py`）。
- 下一步学什么由掌握状态算出；学习路径绑定复习策略的冻结快照（`deeptutor/learning/policy.py`、`deeptutor/learning/review_strategy.py`）。
- 记忆里的事实带指回原始轨迹的证据边：可用在信任界面上，让用户看到“这句话的依据”。

## 五、OpenMAIC

**定位**：清华 THU-MAIC 的多智能体互动课堂，v1.6.1。

- **许可证**：根目录仍是 MIT；`mathml2omml` 仍是 LGPL-3.0，只有导出链路引用它。
- **ADR 07 仍可执行**：事实更新见 ADR 07 第 7 节。

**借鉴**（只借设计，不引代码）
- **语音资产化**：speech 引用预生成的音频，台词一改就标 `audioInvalidated`。
- **课程体检**（`packages/@openmaic/dsl/src/course-issues.ts`）：查有台词没音频、指向悬空、空动作。
- **按角色限台词长度**：老师 70 字、助教 60 字、学生 40 字。

**学习**
- `safeKatexOptions`：禁用公式宏，`trust=false`。
- 导演循环统一分派发言权，每个智能体有动作白名单 `allowedActions`。

**不采用**
- 测验让模型判分，**JSON 解析失败时默认给一半分**（`app/api/quiz-grade/route.ts:96`），违反规则 3，作反例。
- AI 同学人设（“显眼包”“好奇宝宝”，`lib/orchestration/registry/built-in.ts`）、多智能体自由讨论、用户自定义人设不经审核。
- 一键生成的课程直接给学生；音色克隆；HTML 字符串板书与 iframe 组件（有注入面）。
- `mathml2omml`、`pptxgenjs`、`generation` 包。

## 六、用户确认（2026-12-05，菜单选项，均按推荐）
1. **先起“编译后逐句核对”规格**：KGE 编译层与讲评课。每句的数字、状态、引文必须在所引原子或原文里原样找到，对不上的移出正文进复核。
   - 档案页部分涉及画像，属必停，本次不碰。
   - 规格见 `specs/compile-claim-verify/`（另起）。
2. **Omni-Edu 记入第二阶段待办**（第七节）。首期不动。
3. **ADR 07 追加第二次事实补记**：见 ADR 07 第 7 节。决定本身不变。

## 七、第二阶段待办（不在阶段 0–1 范围）
- **Omni-Edu 离线评测**：
  - 前提：
    - 法务核实权重许可证，以及不可商用训练数据的影响；
    - 合规确认自部署是否触发自行备案；
    - 新增模型供应商（必停，`[NEEDS-HUMAN]`）。
  - 做法：在开发环境用 vLLM 跑 FP8 版，以 `openai_compat` 供应商挂在 dev 路由下。
    - 只评 T8 知识点标注、提示与变式草稿；
    - 对照组：Qwen3.8-27B 原版基座、现用百炼模型；
    - 指标用教研金标（只读），不碰留出集；
    - 全程合成数据，不进学生链路。
- **其余落地项（按建议顺序）**：
  1. 讲解 DSL 音频资产引用与课程体检。DSL 要升版本，走 stage-dsl-versioning。
  2. WeKnora 检索验收引用 DeepTutor 的指标函数，写进 `weknora-validation-plan.md`。
  3. 反例进评测：模型判分默认给分、写入掌握，人物“评估”，情绪权重，“学习风格”画像。禁用推断词表属必停。
  4. `generate_variation` 三段式，接验证器复解与教研审核台。
