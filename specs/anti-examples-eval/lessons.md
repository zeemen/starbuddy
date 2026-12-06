# 开源项目反例进评测 · 实现记录

规格：`spec.md`（2026-12-06 用户经菜单选项确认）。分两个 PR：
- PR 1 是反例用例表与运行器，不涉及必停项；
- PR 2 是人设类反例，`[NEEDS-HUMAN]`，PR 1 合并后再开。

## 一、PR 1 实现要点

1. **用例表** `evals/anti-examples/cases.yaml`：33 条。
   - 词表类 25 条：应拦 16 条，覆盖词表全部 10 类；已知缺口 9 条；
   - 守门测试类 8 条：判分 4 条，掌握与判断写入 4 条。
2. **运行器** `evals/anti-examples/check_anti_examples.py`：只用标准库与 PyYAML。
   - 格式校验：编号、出处、规则号、类别 ID、路径不跳出仓库、必须标合成；
   - 词表类：应拦的必须命中，缺口必须零命中；守门测试类：文件存在、`contains` 每段原样出现；
   - 每个词表类别至少一条应拦用例；
   - `--self-test`：内存里改坏 3 处用例、造 4 份不合格的用例表，都必须被发现。
3. **Makefile**：`anti-examples-check` 与 `sie-dictionary-check` 放在一起，进 `check-fast` 与 `CHECK_GROUP_CONTRACTS`，同一个 Python。

## 二、与规格的差异

- 规格第三节第 3 条要补一条知行端到端测试（模型输出非 JSON、不合 schema 时，`grade` 整题转复核、总分为空）。
  实现时发现 `adapters/zhixing/tests/grade.test.ts` 已有这条（“低置信 / 待复核：模型输出不是 JSON”“……不合 schema”两例，断言总分为 null、采分点全部未判定）。
  所以没有新写，只在用例表里登记（AE-GD-01）。PR 1 因此不改任何适配器代码。
- 规格写 `make` 目标并入 `CHECK_GROUP_INSIGHT`。实现放进 `CHECK_GROUP_CONTRACTS` 与 `check-fast`，与 `sie-dictionary-check` 相邻。
  原因：两者用同一个词表、同一个 Python，不需要洞察服务的依赖。
- 规格写用 pytest。实现是独立脚本，有自检，沿用 `docs/design/sie/check_field_dictionary.py` 的写法（退出码 3 表示缺依赖）。

## 三、禁用推断词表缺口清单（交词表负责人；补词是必停项）

用合成句子对词表 v0.1.0 摸底，下面 9 句应拦未拦（用例表里标 `gap`）：

| 编号 | 句子（合成） | 应归的类别（建议） |
|---|---|---|
| AE-LV-01 | 知识水平：中等偏下 | level_label |
| AE-LV-02 | 知识水平：初级 | level_label |
| AE-LV-03 | 他属于C层学生 | level_label |
| AE-PE-01 | 人物评估：该学生自律性较差 | personality |
| AE-PE-02 | 人物评估：执行力弱 | personality |
| AE-EM-01 | 情绪权重 0.6，难度下调一档 | emotion_state |
| AE-BI-02 | 根据语音判断他很紧张 | biometric（另含 emotion_state） |
| AE-FA-01 | 家里经济困难，所以作业常拖 | family |
| AE-GR-01 | 南京的初二学生普遍函数薄弱，所以他也薄弱 | group_to_individual |

补词时注意误伤：“知识水平”“评估”“权重”单独出现可能是正常的学习事实或技术说法，宜按搭配写模式。
补上以后，`make anti-examples-check` 会提示把对应用例改成类别 ID。

## 四、测试与结果

- `make anti-examples-check`：
  - 自检：3 个改坏的用例、4 个不合格的用例表都被发现；
  - 全部用例：应拦 16 条全部拦住，覆盖 10 类；缺口 9 条仍零命中；守门测试 8 条都在。

## 待人确认

1. 缺口清单（第三节）由词表负责人决定是否补、归哪一类。词表 v0 本身仍是草稿，待签字。
2. “偏好图像化讲解”这类说法按确认当作学生自述，没有登记。若由模型归纳写进画像，仍属固定学习风格。
   这一区分要靠“来源”字段（学生自述还是模型推断，规则 6），不靠词表。
