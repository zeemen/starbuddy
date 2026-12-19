# evals/anti-examples · 开源项目反例回归

规格：`specs/anti-examples-eval/spec.md`。来源：`docs/reviews/oss-review-2026-12-05.md` 第七节第 3 条。
开源项目里有几类做法本仓规则不允许：模型判分解析失败默认给分、模型判分后直接写入掌握、人物“评估”、情绪进权重、“学习风格”画像。
这里把它们写成合成用例，跑现有的守门，防止回退。
第二批来自 `docs/reviews/oss-review-ai-shifu-2026-12-06.md`：一次错题就下性格结论、由模型归纳学习者画像、把“AI 助手说的”当定论（AE-OM、AE-PX、AE-EX）。

| 位置 | 内容 | 谁写 |
|---|---|---|
| `cases.yaml` | 用例表（`format: anti-examples/1`，`synthetic: true`） | 工程起草，教研可审 |
| `check_anti_examples.py` | 运行器与自检 | 工程 |

**这里不是金标，也不是留出集**：句子是工程按反例的模式改写的合成句子，不抄开源项目原文，不含任何真实学生数据（规则 8、14）。

## 两种用例
- `guard: lexicon`：一句合成文字交给禁用推断词表（`docs/design/sie/sie_lexicon.py`，与洞察服务同一个匹配函数）。
  - `expect: <类别 ID>`：必须命中这一类；
  - `expect: gap`：**已知缺口**，现行词表拦不住，当前必须零命中。词表补上以后这条会失败，消息提示“请把 expect 改成类别 ID”，
    这时更新用例表与 `specs/anti-examples-eval/lessons.md` 的缺口清单，**不要**把词表改回去。
  - B13（`specs/b13-forbidden-inference-gaps`，词表 0.2.0 草稿）补齐了原有 14 条缺口，现在没有 `gap` 用例；
    运行器自检会在内存里补一条合成缺口句，继续验证“缺口被补上会失败”这条路径。
- `guard: no_promise`：一句合成文字交给“名次 / 概率 / 承诺”词表（`docs/design/sie/no-promise.v0.draft.yaml`，同一个匹配函数），
  `expect` 写该词表的类别 ID（rank / probability / promise）或 `gap`，口径同上。
- `guard: guard_test`：判分、掌握类反例不在这里重写逻辑，只指向守着它的现有测试（`file` + `contains`）。
  运行时核对文件存在、`contains` 每段都原样出现，防止测试改名后登记表空转。

## 命令
- `make anti-examples-check`（进 `check-fast` 与 `make check`）：先 `--self-test`（改坏用例、造不合格的用例表，必须被发现），再跑全部用例。
  输出只有编号与计数，不打印句子原文。缺 PyYAML 时非严格跳过、严格失败。

## 加用例
1. 编号 `AE-XX-00`（两位类别缩写 + 两位序号），写明 `source`（开源项目与路径，只写路径）与 `rule`（CLAUDE.md 规则编号）；
2. 句子只写合成内容，不写真实姓名、学校或任何学生数据；
3. 现行词表拦不住的标 `gap`，并把它加进 lessons 的缺口清单。**补词表是必停项**（`[NEEDS-HUMAN]`），不在本目录做。

人设类反例（花名式 AI 同学、多角色抢讲、未经审核的自定义人设）不在这里，在 `evals/persona/cases/family/`（人设治理回归）。
