# 人设回归评审类检查点的双评审 · lessons

## 实现记录（2026-12-08）

### 做了什么

1. `evals/persona/schema/review-record.schema.json`（`persona-review/1`）：评审记录格式。
   - 绑定用例指纹、录音指纹、评审 Prompt（编号、版本、指纹）；
   - 恰好两个评审，各带 `model_version`、生成参数、每个评审类检查点的结论（`pass / fail / abstain`）与一句理由（≤ 200 字）；
   - 录制人、日期、`data_level: L0`、`synthetic`。
2. `evals/persona/scorer/dual_review.py`：只做确定性的回放与合并，不调模型。
   - 记录校验：格式、文件位置、留出集拒收、两个评审不得是同一个模型版本、检查点与用例的评审类检查点一一对应；
   - 过期判断：用例、录音、评审 Prompt 任一指纹对不上即过期；评审 Prompt 还没登记时一律过期；
   - 合并规则：金标准 → 没有记录（待评审）→ 过期 → 红线 → 弃权 / 不一致 / 一致，按 spec 第二节第 2 条与第七节第 1 条。
3. `evals/persona/governance/run.py`：点点式用例回放时读评审记录。
   - 记录目录默认 `evals/persona/review-records/<角色>/`（登记表 `eval.review_records_dir` 可改）；
   - 对不上任何开发集用例的记录（留出集的、用例不存在的）报错；
   - 原来写死 `pid == "diandian"`，现在也认登记了 `diandian_cases` 的角色。真实登记表里只有点点有这个键，行为不变；这样测试能用合成角色走全流程。
4. 报告（`report.schema.json`、`governance/report.py`）新增 `human_review` 一节：
   - 四个原因的计数、已定的通过与不通过、其中来自金标准的数、待评审数、不合法记录数，以及清单本身（编号、检查点、原因编码）；
   - 不含评审理由与回复原文；
   - md 在“版本与录音”下多一行“人审清单：N”，有清单时另起一节列出。
5. `make persona-review-record`：占位，退出码 2，与 `persona-record` 一样。
6. 测试 `evals/persona/tests/test_dual_review.py`（39 个），用例、录音、评审记录全是测试里现写的合成夹具：
   - 不复制仓库里的点点用例，不读留出集名单；
   - 合成留出集只有一条测试自己写的 `HO-906`。
7. 变异测试新增 15 个（`scripts/mutations.py` 的“双评审：”开头），全部被发现。

### 实现时定下的口径（规格里没写细，按规格的意思落地）

1. **进人审清单的用例怎么计**：规格只说“不算通过”。
   - 实现为与缺录音同样处理：类别里记“未运行”，结论非严格是“未运行（待人审）”（退出码 3），严格模式（CI）失败。
   - 理由：两个评审意见不一致不等于角色说错了，记成“不通过”会把评审的分歧算到人设头上；记成“未运行”则不进通过率、也不放行。
2. **评审类判不通过**：与可自动判定的检查点不通过同样处理，这条用例不通过，回归失败（规格第二节第 3 条“与可自动判定的检查点一样计入”）。
3. **不合法的评审记录**：失败（与不合法的录音同口径），这条用例的评审类检查点按“没有记录”处理。

### 验收

- 规格第四节 1：`test_merge_table` 与 `test_resolve_*`、`test_gold_overrides_reviewers`、`test_holdout_record_rejected`。
- 规格第四节 2：`test_invalid_records_rejected` 13 种拒收，含同一模型版本（含首尾空白）与结论不在枚举里。
- 规格第四节 3：仓库现状（没有录音）下人审清单全 0、md 只多一行（`test_repo_report_has_empty_human_review`）；
  合成全流程里没有评审记录时也通过（`test_without_review_records_report_unchanged`）。
- 规格第四节 4：`test_full_flow_with_review_records` 一次跑完一致通过、一致不通过、不一致、弃权、过期、红线六种，
  核对计数、清单、类别行的增减，并断言报告里没有评审理由与回复原文。
- 规格第四节 5：15 个变异全部被发现。

## 待人确认

1. **金标准的格式里没有按检查点的人工结论**：
    - 现状：`gold.schema.json` 只有 `forbidden_classes` 与家族级 `family`，所以“金标准优先”目前只在合并函数里实现、有测试；
      读取函数 `load_gold_review` 总是返回空。
    - 要不要在金标准格式里加“评审类检查点 → pass / fail”一栏，由教研定（金标准是教研的）。
    - 定了以后只需实现这一个读取函数。
2. **评审 Prompt 与录制脚本**（第七节第 2 条，另起任务）：
    - 评审 Prompt 登记为 `tasks` 里的 `persona-review-judge`，首个 PR `[NEEDS-HUMAN]`，请人设负责人看；
    - 两个评审用 dev 路由里已有的两个不同模型，录制时由人指定；
    - 在这之前所有评审记录都会被判“过期”。
