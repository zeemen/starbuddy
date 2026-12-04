# sie-node-name-render lessons

## 实现记录（2026-12-04）
- 渲染规则（`services/learning/learning/mastery/render.py`）：新增 `{node_name}`、`NODE_NAME_MAX = 64`、`NODE_NAMES_SQL`、`fetch_node_names`、
  `wants_node_name`、`node_name_missing`。`{node_id}` 含义不变；不传 `node_names` 时结果逐字不变（回归测试覆盖各类旧模板）。
- 调用点：
  - 首份报告：`jobs.first_report` 与 `service/tools.py` 的 `insight.report` 都经 `jobs.report_node_names` 取名；
  - 周报：`store_weekly.generate_for_student`；
  - explain 与对账卡陈述：`service/tools.py`，经 `InsightStore.node_names_for`；
  - 学情档案页：`profile.ProfilePages.ensure` / `read`，经 `_names`。
- 只为模板里有 `{node_name}` 的判断查库（`node_names_for` / `_names`），旧模板不多一次查询。
- 月度计划：只判断能否渲染，`{node_name}` 用中性替身，不查库，保证按快照重放的结果确定。偏离原 spec“与实际渲染同一结果”，已写进 spec 第七节。
- 不改契约、迁移、一致性检查、BFF 与前端；没有登记或修改任何真实模板。

## 测试
- `services/learning/tests/test_mastery_node_name_render.py`：渲染规则与档案页编译、读取（纯函数）。
- `services/learning/tests/test_mastery_profile_db.py::test_profile_page_shows_node_names_from_published_map`：
  以 `starbuddy_learning` 身份从已发布合成地图取名；地图里没有的节点这一句不显示，页面里不出现编码。
- `services/insight/tests/test_node_name_render.py`：首份报告、周报只去掉缺名的那句，其他渲染失败照旧阻断；
  RenderedStatement 缺名不出；月度计划替身。
- `services/insight/tests/test_node_name_db.py`：以洞察服务应用身份只读到已发布、active 的节点名；草稿版本与已停用节点取不到。
- 变异：
  - `mastery_mutations.py` 纯函数组加 6 条，库上组加 1 条；
  - `insight/tests/mutations.sh` 加 4 条；
  - 修正了两条原文随本次改动变化的旧变异（渲染调用点不传禁用推断匹配、首份报告不跑禁用推断）。

## 待人确认
- 没有新的。用 `{node_name}` 的节点模板草稿见 `specs/staging-first-deploy-checklist/lessons.md` 3-14 一节：用户 12-04 定为首次直接登记 @1
  （节点模板还没登记过，不需要新增版本），可见范围上限 `{agent,student,guardian}`；文案仍待产品、教研审，登记属必停（手册 3.3 第 4 步）。
