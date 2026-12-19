# B13 禁用推断词表补漏 · 实现记录

规格：`spec.md`（2026-12-19 用户经菜单确认四项默认）。一个实现 PR，首行 `[NEEDS-HUMAN]`（改禁用推断词表，必停项）。

## 一、改了什么
1. **词表 0.1.0 → 0.2.0**（`docs/design/sie/forbidden-inference.v0.yaml`）：
   - `status: draft` 不变；
   - 按规格第二节加 14 条搭配式 pattern（personality 4 条、emotion_state 2 条、family、biometric 2 条、group_to_individual 2 条、level_label 2 条、qualitative_negation）；
   - 每条配禁止示例，新增 9 条允许示例；
   - 类别数仍为 10，`REQUIRED_CATEGORIES` 与 BFF `MIN_CATEGORIES` 不变。
2. **反例**（`evals/anti-examples/`）：
   - 14 条 `gap` 改成类别 ID；
   - 新增 AE-CS-01（“粗心”单独出现）、AE-AX-01（anxiety）、AE-RK-01（名次，`guard: no_promise`）；
   - 运行器加 `no_promise` 守门。没有 gap 用例时，自检在内存里补一条合成缺口句，继续验证“缺口被补上会失败”这条路径；
   - 自检从 3+4 项增到 4+5 项。
3. **陈述出口查“名次 / 概率 / 承诺”**（规格第四节）：
   - `consistency.check_page` 加关键字参数 `no_promise`，传入即全文再查，违规编码 `no_promise`；
   - 新增 `consistency.default_no_promise_matcher()`，找不到词表就报配置错误；
   - insight `shared.no_promise_matcher()`；首份报告与周报缺省取它，正文与固定文字（提示语、标题）都查；
   - 报告占位文字加载时（`policy.py`）、周报占位加载时（`weekly.py`，放在排除词检查之后，保持原有报错顺序）也查。
4. **两套匹配实现对照**：
   - 新增 `services/bff/tests/lexicon-parity.test.ts`；
   - 两张词表的全部示例、反例句和 6 句绕过写法交给 BFF 与 Python 两边匹配，命中类别逐句一致。
5. **变异**：
   - insight `mutations.sh` 新增 8 条（报告、周报各 4 条：缺省匹配换空、固定文字不查、一致性检查不传、加载时不查）；
   - `mastery_mutations.py` 新增 1 条（一致性检查放过名次概率承诺）；
   - 4 条既有变异的匹配文本随 `check_page` 调用改成两行而更新（报告 / 周报“不跑一致性检查”“家长版允许引语”）。

## 二、与规格的差异
1. **学情档案页（`learning.mastery.profile`）没有接 `no_promise`**：
   - `platform.profile_page.violations` 的编码由迁移 0037 的 `valid_profile_violations` 枚举限定，新编码写不进去；
   - 接上要改迁移（必停项），超出本任务；
   - 所以 `no_promise` 做成调用方注入：不传时 `check_page` 行为与 B13 之前一致，档案页不变。
   - 规格写的“匹配函数缺失就报配置错误”落在 insight 的缺省取值上：词表文件不在时 `default_no_promise_matcher` 抛 `ConfigError`。
2. **月度计划保留自己的 `monthly.no_promise_matcher`**（带 path 参数供测试用），没有改成调 `shared`；两处加载同一个文件、同一个 `sie_lexicon.load`。

## 三、测试与结果
- `make sie-dictionary-check`：通过（v0.2.0，10 类，允许示例 22 条；字段字典 54 个字段不命中；事件名 15 个不命中）。
- `make anti-examples-check`：自检通过（4 个改坏的用例、5 个不合格的用例表都被发现）；应拦 36 条全部拦住，覆盖 10 类；缺口 0 条；名次类 1 条拦住；守门测试 13 条都在。
- insight 全量 pytest：612 passed（新增报告、周报、占位加载 3 组用例）。
- learning 全量 pytest：4505 passed、2 xfailed（另含新增 1 条一致性用例）。
- BFF：
  - tsc 通过；
  - `trust-units`、`event-lexicon`、`lexicon-parity`、`family-goals-units`、`monthly-plan-units` 通过；
  - `family-goals`、`monthly-plan`、`trust` 集成测试 57/57（临时库）。
- 变异：insight-mutation 333 条全部被发现；mastery-mutation 纯函数组 104 条、库上组 65 条全部被发现。
- insight 组轻量检查（insight、scheduler 280、gate1 75）通过；web 单测（读词表的 7 个文件）74/74；persona-guard-test 通过；`make check-fast` 通过。
- **全仓误伤扫描**（一次性脚本，不入库）：
  - 方法：对 `git ls-files` 每行比较 origin/main 的 0.1.0 与 0.2.0 的命中；跳过 specs、docs/plan、docs/archive、docs/gates、词表本身与反例表；
  - 结果：新增命中 55 行，分布在人设禁语表与其测试、web 与适配器测试里的反例断言、知识服务词表测试、`copy.ts` 的两行注释、评审记录、`79m_dispute.sql` 的断言说明、一条意图评测注释；
  - 没有一行是产品文案、模板、字段字典、报告与周报占位文字或事件名。

## 待人确认
1. **签字**：词表 0.2.0 仍是草稿，需产品负责人、教研与外部合规顾问签字；签字前不做发布阻断（`specs/sie-00-field-dictionary/lessons.md` 待人确认 #1 不变）。
2. **学情档案页接“名次 / 概率 / 承诺”**：要给 0037 的违规编码枚举加 `no_promise`（迁移，必停项）。
   - 默认：先不接。学生、家长看档案页时，BFF 只读陈述引用（`profile_page_statement_v`），不读编译出的衔接语；
     文字取洞察服务 `insight.explain` 渲染的判断句（`trust-routes.ts` 档案页说明）。所以档案页编译文字目前不直接对学生、家长显示。
3. **家长补充说明变严**：家长写“孩子做题有点粗心”，以前能存，现在返回 422（用户已选默认“跟着变严”）。
   - 提示文案 `family_goals.result_text_not_accepted` 仍是占位，要人写。
