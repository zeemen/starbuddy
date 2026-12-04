# 判断陈述显示节点名 · 实施记录

## 第一步（学习服务）
- 名称校验放在 `node_names.display_name`，渲染规则在代入 `{node_name}` 时调用它；`node_name_missing` 也用它——校验只有一份。
- `{node_name}` 只取自调用方传入的名称表，判断 `value` 里的同名键不生效（有测试与变异）。`{node_id}` / `{target_id}` 未改，
  现有 `test_mastery_profile.py`、`test_report.py` 里的编码断言逐字未动。
- 档案页摘要：只对用了 `{node_name}` 的判断追加 `name|claim_id|名称` 行，所以现有页面的摘要与 `COMPILER_VERSION` 都不变，上线后不会整体重编。
- 档案页取名在保存点（`conn.transaction()` 嵌套）里做：取名失败不让外层事务失效，只当作全部查不到。
- 跨语言口径测试单独放在 `tests/test_node_names_bff_parity.py`：掌握变异测试的临时目录只复制学习服务，读不到 BFF 源码。

## 第二步（洞察服务）
- 取名只在需要时碰库：`render.names_wanted` 只挑“对象是节点、模板用了 `{node_name}`”的判断，没有就不查。现有模板都用 `{node_id}`，
  所以上线后 explain、报告、周报的查询次数与以前相同，直到人登记用 `{node_name}` 的新模板版本。
- `store.node_names_or_empty`：库错误、超时一律当作全部查不到（句子不出，不退回编码），日志只记 `event = node_names_unavailable`
  与 `error_class`。首份报告、周报跳过的条数记 `event = node_name_missing` + `counts`（工具日志另带 `tool`，周报带受众 `weekly`）。
  都用已登记的日志键，没有新增 `LOG_FIELDS`（新增要同步 BFF 与 IaC）。
- 首份报告、周报：缺名的判断在分节之前就去掉，所以不占每节条数上限，一节全被去掉时这一节连同衔接语不出；全部去掉时是现有的
  `no_visible_claims`（周报因此是 `empty`，不写快照）。`ReportResult` / `WeeklyResult` 新增 `skipped_names`，只进日志，不进报告正文与契约。
- `insight.reconcile` 的陈述也接了取名，但对账判断对象是考试，`names_wanted` 永远为空——只是保持调用点一致。

### 偏离默认 #5（已确认：2026-12-04 用户同意按备选实现）
- spec 第八节 #5 的默认是“月度计划把名称算进 `inputs_digest`、`input_refs` 记录取名用的 `map_version_id`，重放按版本取名”。
  实现时核对迁移 0054：`insight.valid_monthly_refs` 用 `monthly_keys` 固定了 `input_refs` 的九个键，加一个键就被库里的 CHECK 拒收，
  只能改迁移（必停，且超出本任务）。
- 所以按 #5 里写明的备选实现：**月度计划的资格判断不看名称**。`monthly._renders` 对节点判断用中性占位名“知识点”代入 `{node_name}`，
  其余规则（变量、编码、长度、禁用推断）照常；对账等非节点判断不代入。`inputs_digest` 与重放都不依赖地图里的名称，行为与以前逐字节相同。
- 代价：月度计划可能挑中一条“节点暂时没有名称”的待点亮判断；月度计划本身不显示判断文字，展示处（`insight.explain` 等）取不到名称时
  那一句不显示。现有模板都不用 `{node_name}`，两种做法今天的结果完全相同；差别只在人登记新模板版本之后出现。
- 若仍要默认做法：另起任务包改 0054 的 `valid_monthly_refs`（迁移，必停），再把名称并入 `inputs_document`。
