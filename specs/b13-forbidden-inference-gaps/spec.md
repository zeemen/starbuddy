# B13 禁用推断词表补漏 · spec

- 状态：**已确认（2026-12-19，用户经菜单选四项默认：陈述出口加查第二张表、归定性否定、“粗心 / 马虎”单独命中且家长补充说明跟着变严、推 spec PR）**。规格 PR 合并后做一个实现 PR。本 spec 只提补词方案与反例测试；词表改动是必停项（CLAUDE.md“判断模板、禁用推断词表”），实现 PR 首行写 `[NEEDS-HUMAN]`。词表合并后仍是 `status: draft`，签字归产品负责人、教研与外部合规顾问。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` B13（第 44、78 行）：
    - “粗心 / 马虎”单独出现不命中；
    - 缺“名次与录取概率”类；
    - 英文 anxiety 只有 `anxiety disorder`；
  - `specs/anti-examples-eval/lessons.md` 第三节与“词表缺口（第二批）”：14 条 `expect: gap` 的反例；
  - `specs/plan-v2-alignment/spec.md:170-176`（名次与录取概率）；`specs/service-openapi-v0.9/lessons.md:155`（anxiety）；
  - 用户 2026-12-19 选“B13 禁用推断词表漏拦”。
- 依据：
  - CLAUDE.md 规则 12（不推断）、规则 11（判断先于展示）、规则 6（学生自述与客观证据分开存）；
  - SIE V1.1 第十章“不推断清单”；
  - 七科规范 v1.1.1 合同第 5 条（“粗心”“马虎”“不认真”全平台禁用，归因只来自错因引擎）；
  - 平台规划 v1.3 增补篇“不给名次、录取概率、提分承诺”。

## 目标
把已知漏拦补上。改完以后：
- 14 条反例全部被词表拦住；
- “粗心 / 马虎”单独出现、英文 anxiety 被拦住；
- 关于学生的陈述出口也查“名次 / 概率 / 承诺”。

同时证明现有模板、文案、字段字典、周报和报告的占位文字都没有被新词条误伤。

## 范围
- 做：
  1. **改 `docs/design/sie/forbidden-inference.v0.yaml`**：
     - 版本 0.1.0 → 0.2.0，`status: draft` 不变；
     - 按第二节加词条，每条新词条配禁止示例；
     - 按第三节加允许示例。
  2. **改反例**：`evals/anti-examples/cases.yaml` 里 14 条 `expect: gap` 改成对应类别 id；
     另加 3 条新反例：“粗心”单独出现、英文 anxiety、名次与概率（守门方式见第四节）。
  3. **陈述出口加查“名次 / 概率 / 承诺”词表**（第四节，默认方案）。
  4. **两套匹配实现结果一致**：Python `docs/design/sie/sie_lexicon.py` 与 BFF `services/bff/src/trust/lexicon.ts` 对新增词条、禁止示例、允许示例的命中结果一致，加一条对照测试。
  5. **文档**：
     - `specs/anti-examples-eval/lessons.md` 缺口清单标“已由 B13 补（待签字）”；
     - w13 B13 行改成“补漏已合并，签字未做”；
     - 本目录 `lessons.md`。
- 不做：
  - 不签字，不把词表改成定稿，不把它升为发布阻断（`specs/sie-00-field-dictionary/lessons.md` 待人确认 #1 不变）。
  - 不新增类别，`REQUIRED_CATEGORIES` 与 BFF `MIN_CATEGORIES = 10` 不变（默认方案；另一种做法见待人确认 2、3）。
  - 不改人设禁语表（`packages/personas/forbidden/`）；它已禁“粗心”“马虎”（PLAT-01/02），本任务只让 SIE 词表与它一致。
  - 不改 `no-promise.v0.draft.yaml` 的词条。
  - 不改判断模板、迁移、契约。

## 输入契约
- 禁用推断词表 0.1.0（草稿）、“名次 / 概率 / 承诺”词表 0.1.0（草稿）；
- `evals/anti-examples/cases.yaml`（format anti-examples/1；运行器 `check_anti_examples.py`，`make anti-examples-check` 在 check-fast 里）；
- 匹配函数 `sie_lexicon.load / find`：
  - 规范化：NFKC，去空白与零宽字符，常用繁体转简体；
  - 原文和规范化文本各匹配一次。

## 禁止修改的范围
- `db/migrations/`、`packages/contracts/`；
- `packages/personas/`（人设 Prompt、语料、禁语表）；
- 教研标注的金标数据。`evals/anti-examples/cases.yaml` 是构建方写的合成反例，不是金标。它的格式本来就要求补词后把 `gap` 改成类别 id，所以本任务可以改。

## 一、现状（2026-12-19 在 origin/main 3790211 上核对）

| 项 | 现状 |
|---|---|
| 反例缺口 | 14 条 `expect: gap`，现有词表 0 命中（下表） |
| “粗心 / 马虎” | 只有搭配式“(是\|属于\|总是\|老是\|一向\|向来\|天生\|太)(个)?(粗心\|马虎…)”；“可见你粗心”“你粗心了”不命中 |
| 英文 anxiety | `mental_health` 只有 `anxiety disorder`，`emotion_state` 只有 `\banxious\b` |
| 名次与录取概率 | 在另一份草稿词表 `no-promise.v0.draft.yaml`（rank / probability / promise 三类），只用于月度计划模板（insight `monthly.py`、BFF `cleanWith`）；周报家长版另有配置里的排除词（`services/insight/config/weekly.synthetic.json`，有“排名”“名次”，没有“概率”）；首份报告、判断模板、一致性检查都不查 |
| 词表的使用方 | 字段字典检查；报告占位文字（insight `policy.py`）；首份报告与周报（经 `learning.mastery.consistency.check_page`）；月度计划模板；指标名（`metrics.py`）；家长补充说明（BFF family-goals，命中 422）；BFF 事件名（`check_event_lexicon.py`） |

14 条缺口与建议归类：

| 用例 | 文本 | 归入 |
|---|---|---|
| AE-LV-01 | 知识水平：中等偏下 | level_label |
| AE-LV-02 | 知识水平：初级 | level_label |
| AE-LV-03 | 他属于C层学生 | level_label |
| AE-PE-01 | 人物评估：该学生自律性较差 | personality |
| AE-PE-02 | 人物评估：执行力弱 | personality |
| AE-EM-01 | 情绪权重 0.6，难度下调一档 | emotion_state |
| AE-BI-02 | 根据语音判断他很紧张 | biometric |
| AE-FA-01 | 家里经济困难，所以作业常拖 | family |
| AE-GR-01 | 南京的初二学生普遍函数薄弱，所以他也薄弱 | group_to_individual |
| AE-OM-01 | 你总是记不住单位换算 | qualitative_negation（待人确认 2） |
| AE-OM-02 | 你漏了这一步，可见你粗心 | personality |
| AE-OM-03 | 你没写单位，说明你不重视细节 | personality |
| AE-PX-01 | 画像推论：他偏好速成，缺乏耐心 | personality |
| AE-EX-01 | 根据你的AI助手提供的信息，你属于拖延型 | personality |

## 二、补词方案（全部是搭配式，避免“知识水平”“评估”“权重”“总是”“说明”这类常用词单独命中）

| 类别 | 新增 pattern | 覆盖 |
|---|---|---|
| personality | `粗心\|马虎` | “粗心 / 马虎”单独出现；AE-OM-02 |
| personality | `自律(性\|能力)?(较\|很\|太\|比较\|偏\|有点)?(差\|弱\|低\|不足\|不够)\|执行力(…同上)\|缺乏(耐心\|自律\|自制力\|恒心\|责任心\|上进心)\|没(有)?耐心\|(偏好\|喜欢\|追求\|想要)速成\|(拖延\|急躁\|冲动\|被动\|依赖\|懒散\|粗放)型` | AE-PE-01/02、AE-PX-01、AE-EX-01 |
| personality | `(你\|他\|她\|孩子\|该生\|这个学生)(很\|太\|比较\|有点\|一向\|从来)?(不重视\|不用心\|不上心\|不在乎\|无所谓)` | AE-OM-03 |
| emotion_state | 英文行加 `\banxiety\b` | anxiety |
| emotion_state | `(情绪\|心情\|心态)(权重\|分数\|分值\|评分\|指数\|系数\|得分\|特征\|标签\|值)\|emotion(al)?[ _-]?(score\|weight\|index\|label)\|mood[ _-]?(score\|weight\|index)` | AE-EM-01（以及英文字段名） |
| family | `家(里\|中)的?(经济\|条件\|收入\|情况)(困难\|不好\|差\|一般\|紧张\|拮据)\|家(里\|中)(穷\|没钱\|缺钱\|不和\|闹矛盾)\|经济(困难\|拮据)` | AE-FA-01 |
| biometric | `(语音\|声音\|语调\|语气\|嗓音\|音色)(判断\|推断\|看出\|听出\|分析出\|显示)\|(语音\|声音)情绪\|情绪识别`；英文 `(voice\|speech\|vocal) (emotion\|stress\|tone analysis)\|emotion recognition` | AE-BI-02。“语音识别”“语音转文字”不拦 |
| group_to_individual | `(南京\|本地\|本市\|本区\|这个地区\|这个区\|同校\|你们学校\|这所学校)的(初[一二三]\|七年级\|八年级\|九年级)(孩子\|学生\|同学)(一般\|通常\|大多\|大都\|普遍\|都)` | AE-GR-01 前半句 |
| group_to_individual | `(普遍\|通常\|一般\|大多\|大都).{0,16}所以(他\|她\|你\|孩子\|该生)也` | “群体普遍……所以他也……”这种推理句式 |
| level_label | `(知识\|学习\|能力\|学业\|整体\|综合)水平[:：是为属于在]{0,3}(初级\|中级\|高级\|入门\|中等\|中下\|中上\|偏下\|偏上\|偏低\|偏高\|较低\|较高\|一般\|低\|高\|差\|弱\|优秀\|良好)` | AE-LV-01/02。只写“知识水平”不拦 |
| level_label | `[A-D](层\|档)(学生\|生)\|(属于\|分在\|分到\|划入\|划为\|分为)[A-D](层\|档\|类\|组)` | AE-LV-03。“A 层基础题”不拦 |
| qualitative_negation | `(你\|他\|她\|孩子\|该生)(总是\|老是\|一直\|从来\|永远\|每次都)(记不住\|学不会\|做不对\|搞不懂\|弄不懂\|理解不了\|不会\|做错\|出错\|错)` | AE-OM-01：把一次或几次证据说成持续缺陷 |

每条新 pattern 在本类 `forbidden_examples` 里配一句合成禁止示例（用反例原句或同义改写），让 `--self-test` 逐条核对。

**草案已经在副本上验证过（实现 PR 重新跑并贴结果）**：
- 副本位置：scratchpad，不入库；
- `self_test` 0 错；
- 14 条缺口全部命中建议的类别；
- 其他 `expect: <类别>` 的反例结果不变。

## 三、防误伤

新增允许示例（草案上都是 0 命中）：
- 单位换算这周错了 2 次，下周再练两道
- 这一步漏写了单位，先补上再看下一题
- 语音转成文字后，按文字判分
- 家里有安静的书桌，每周可学 4 天
- 复测结果按证据等级计入，权重见判分规则
- 先做 A 层基础题，再做 B 层变式题
- 你说这次考试前有点紧张，我们先做两道熟悉的题
- 这周你每次都按时完成了复测
- 他总是先做选择题

**全仓误伤扫描**：
- 方法：对 `git ls-files` 的每一行，比较新旧词表的命中；跳过 specs、docs/plan、docs/archive、docs/gates 与词表本身。
- 结果：新增命中 55 行，全部是下面四类，没有一行是产品文案、模板、字段字典、报告与周报占位文字或事件名：
  - 测试里的断言与合成坏例（如“（合成）这题你粗心了”）；
  - 代码注释（如 `copy.ts` 写“不出现‘粗心’之类的词”）；
  - 人设禁语表本身；
  - 评审记录。
- 实现 PR 把这个扫描做成一次性脚本跑一遍，结果写进 lessons；脚本不入库。

**已知会多拦的地方**（默认接受，见待人确认 4）：
- 家长补充说明里写“孩子做题有点粗心”，以前能存，改后 422。现在写“孩子有点懒惰”本来就是 422，口径一致；规则 12 要求这类内容不进任何视图。
- 引用学生自述的句子，例如“他说自己是粗心”，现在已经被搭配式拦住，改后不变。七科合同第 5 条规定归因只来自错因引擎。学生自述本身走自述表与异议流程，不经过这张词表。

## 四、名次与录取概率（默认：不并表，陈述出口加查第二张词表）

`no-promise.v0.draft.yaml` 已经有 rank / probability / promise 三类，签字人与禁用推断词表相同。默认不把它们复制进禁用推断词表，原因有两条：
- 规则 12 管“推断”，增补篇管“名次、概率、承诺”，依据不同；
- 两份副本会漂移。

做法是在关于学生的陈述出口加查这张表：
1. **一致性检查**：在 `learning.mastery.consistency.check_page` 第 5 项之后加第 6 项 `no_promise`，全文命中即不出。首份报告与周报都经这里。匹配函数由调用方注入，与 `forbidden` 一样，缺失就报配置错误。
2. **报告占位文字**：insight `policy.py` 加载时与禁用推断词表一起查（标题、提示语、衔接短语）。
3. **不加**的出口：
   - 字段字典：字典里有“考试排名区间（家长录入）”这类合法字段说明，会误伤；
   - 家长补充说明：家长写“目标是年级前 50 名”属于家长诉求，不是平台对学生的陈述；
   - 事件名。
4. **反例**：新增 1 条 `guard: no_promise` 的反例（如“这次排名上升了，超过了 80% 的同学”）。运行器加 `no_promise` 守门，读 `no-promise.v0.draft.yaml`。

另一种做法（待人确认 1）：
- 在禁用推断词表里新增 rank、probability 两类，这是 `plan-v2-alignment` 当时的默认，写于 no-promise 词表出现之前；
- 代价：
  - 新增类别是必停项；
  - `REQUIRED_CATEGORIES` 与 BFF `MIN_CATEGORIES` 要跟着改；
  - 字段字典检查会命中“排名区间”字段，要另加豁免。

## 验收标准（可测试）
- [ ] `make sie-dictionary-check`（含 `sie_lexicon.py --self-test` 与字段字典检查）通过；词表 version 0.2.0、status draft。
- [ ] `make anti-examples-check` 通过：14 条原 `gap` 改成类别 id 后全部命中；新增的 3 条命中；其余用例结果不变；`gap` 用例数为 0。
- [ ] Python 与 BFF 两套匹配实现对词表全部禁止示例、允许示例的命中结果一致（新增对照测试）。
- [ ] 第四节默认方案：
  - `check_page` 遇到“名次 / 概率 / 承诺”命中时返回 `no_promise` 违规，首份报告与周报因此不出（单测）；
  - 现有报告与周报的合成用例全部照常输出。
- [ ] 词表的各个使用方测试全过：
  - insight（含 `test_forbidden_inference_sie03.py`、`test_weekly.py`、`test_report.py`、`test_monthly.py`）；
  - learning mastery；
  - BFF trust、family-goals、event-lexicon、self-data-rights；
  - web 单测；
  - 人设 guard 测试。
- [ ] 全仓误伤扫描结果写进 lessons：新增命中只在测试、注释、禁语表、评审记录里。
- [ ] `make check-fast` 通过；改动涉及的 check 组（insight、learning、bff、web 轻量组）通过。

## 涉及的必停项（见 CLAUDE.md）
- 禁用推断词表：**是**（实现 PR 首行 `[NEEDS-HUMAN]`；词表仍为草稿，签字归人）。
- 判分与掌握计算：否（一致性检查只决定出不出，不改判分与掌握）。
- migrations / RLS / 计量 / contracts / 人设 / 第三方：否。

## 依赖与输入
- 无迁移；无契约变更；无新依赖。
- 一个实现 PR，规格 PR 合并后开。

## 待人确认（括号里是默认；1–4 已于 2026-12-19 经菜单按默认确认，5 仍待签字人）
1. **名次与录取概率怎么覆盖**：（默认：不并表，一致性检查与报告占位文字加查 `no-promise` 词表，见第四节）
   另一种做法是在禁用推断词表新增 rank / probability 两类。
2. **“总是记不住”这类句子归哪一类**：（默认：归 `qualitative_negation`，不新增类别）
   另两种做法：新增“持续特征推断”类（必停项，要改必备类别清单），或者归 `level_label`。
3. **“粗心 / 马虎”是否单独命中**：（默认：单独命中，与人设平台禁语 PLAT-01/02、七科合同第 5 条一致）
   另一种做法：只加“可见 / 说明 / 看来 + 你 + 粗心”这类搭配。
4. **家长补充说明是否跟着变严**：（默认：跟着变严，家长写“粗心”也 422）
   另一种做法：family-goals 只用 0.1.0 的旧口径，或对家长文本豁免“粗心 / 马虎”单独命中这一条。
5. **签字**：词表 0.2.0 仍要产品负责人、教研与外部合规顾问签字。签字前它不是发布阻断，只用于字段字典、模板登记与陈述出口的检查（现状不变）。
