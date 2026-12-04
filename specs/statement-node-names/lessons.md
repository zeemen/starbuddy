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

## make check（2026-12-04）
- 这台云端机器只有 4 核，`make check` 串行跑要超过 2 小时，会撞上后台任务的时限，所以按 CI 的做法分开跑：11 个 `check-group-*`，库变异按
  `DBMUT_SHARD` 分 4 片。人设、契约、适配器、学习服务两组先在一次串行全量里跑过；其余各组在最终代码上分别跑过，结果都留在日志里。
- 修了一处本任务带来的问题：洞察服务变异“首份报告不跑禁用推断”的原文没跟上 `build_first_report` 新增的 `names` 参数（bedd6d4），
  修后 285 条全部被发现。
- 前端端到端：仓库锁定的 Playwright 要 1194 版浏览器，本机预装的是 1243 版，所以设 `PW_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium`
  （playwright.config 里留的开关），200 条全部通过。
- 与本任务无关、main 上就有的问题（已确认另起任务，本 PR 不修）：`services/knowledge/tests/mutations.sh` 用 `IFS=$'\t' read` 拆字段时，
  bash 把连续两个制表符并成一个，“替换为”留空的变异被读错（测试文件路径被当成替换内容，测试栏为空，结果跑整套测试）。
  其中“审查：部分给分规则的多余键被丢掉”一条因此跑整套（约 3 分钟），超过 120 秒限时被记作漏检，`knowledge-mutation` 报 1/220 失败；
  按正确方式套上这条变异，`tests/test_service_db.py::test_rubric_points` 8 秒内就能发现。`services/insight/tests/mutations.sh` 有 8 条同样写法，
  目前恰好能通过。
- 负载相关的超时：`knowledge-semantic-mutation` 本身是 4 条并行，与库变异同时跑时有 1 条超过 180 秒；单独重跑 112 条全部被发现。
