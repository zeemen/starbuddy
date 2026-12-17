# B12 审核台两人审核 · 经验与待人确认

## 实现（2026-12-17）
- 迁移草稿 0084（`db/migrations/0084_platform__review_two_person.{up,down}.sql`）：
  - 新表 `platform.draft_submission`（线、对象、摘要、提交人、提交时间；同一人同一摘要唯一）。只读与只追加（复用签字记录的两个拒改触发器）、staff 守卫、强制 RLS 无策略，只有 `starbuddy_authz` 能读写；进个人层表清单，标 `exempt`（staff 操作记录）。
  - `kge.submit_map_version`、`platform.submit_content_version`：只收草稿，回传摘要不符拒绝，重复提交幂等，只授 `starbuddy_review`。
  - `platform.draft_submitters`：当前摘要的提交人，要求 active staff，只授 `starbuddy_review`（审核台显示“是不是本人提交”、批准人数不算提交人）。
  - `kge.sign_review`（地图版本）、`platform.sign_content_version` 签字前查：当前摘要没人提交 → SB12N；签字人是提交人 → SB12S。批准与驳回都查。
  - 两个发布函数：当前摘要须有人提交；只数最近一次驳回之后、不是提交人的批准；结构性两名、非结构性一名。
- 审核台：提交接口两条（`POST .../map-versions/{id}/submit`、`POST .../content-versions/{id}/submit`）；差异视图与内容视图加 `submission`；批准人数与“可以发布”不算提交人；改节点后自动以改稿人提交改后内容；0084 未执行时提交接口 503 `SUBMIT_UNAVAILABLE`，其余照旧。
- 前端：草稿页加“提交审核”、提交状态一行；本人提交的内容批准与驳回按钮置灰并说明原因。
- 种子、导入工具测试、压测写入路径、端到端都补了第三名合成 staff 作提交人；`tools/kge-import` 道法投影核对生成的 SQL 说明改为“先提交、再由不是提交人的 staff 签字”。
- 测试：库测试新增 `db/tests/79zza_review_two_person.sql`（七节）；变异新增“两人审核”一组 26 个；审核台库上变异新增 9 个；
  审核台测试另有一条在 0084 down 之后按旧规则跑通、再 up 恢复（spec 验收第 2 条）。
- 发布走查（`tools/release-walkthrough`）加第三名合成教研提交地图版本与内容版本，样例只多出提交人。
- Gate 0 联调证据包样例随 0084 重新生成：BFF 读不到的清单表 50 → 51（新表 `platform.draft_submission`），其余不变。

## 与 spec 的偏差
1. **改稿自动提交**（spec 没写）：审核台改节点后以改稿人名义提交改后内容。理由：改稿人就是这份内容的提出人，不自动提交的话改稿人可以不提交、等别人提交后自己签。代价：改稿人不能再签自己改过的内容（spec 第五节 #1 的意图正是这样）。
2. **错误码**：spec 验收第 3 条写 `SELF_SIGN`；实现用 `SUBMITTER_SIGN`（库里 SB12S）。页面签字原有的 `SELF_SIGN` 是“作者不能签”，含义不同，分开免得前端提示混淆。另加 `NOT_SUBMITTED`（SB12N）与 `SUBMIT_UNAVAILABLE`（503）。
3. **自定义 SQLSTATE**：SB12N、SB12S 两个自定义码，审核台按码映射成固定说明，不靠消息文本。
4. **对象列不加外键**：`object_id` 同时指地图版本与内容版本两张表，不加外键；提交函数自己核对对象存在且是草稿。
5. **0084 之前的旧批准**：执行前已有的批准记录没有提交记录；执行后这份草稿要先有人提交，且提交人不是那名批准人时，旧批准照常计数（库测试第 5 节）。
6. **`draft_submitters` 要求 staff**：spec 没写；攻击面矩阵要求审核台签字身份能调的函数都核对当前账号，所以改成 plpgsql 并调 `platform.review_current_staff()`。

## 待人确认
1. 改稿自动提交（偏差 1）是否保留。另一种：改稿不自动提交，但改稿人另记为“修改人”，同样不能签。
2. 0084 执行时机：手册 4.4 第 7a 步写的前提是审核台新镜像已上线、在职 staff 至少两名（结构性三名）。v0 走查只有一名教研期间不执行（spec 第五节 #4 默认）。
3. 编译页面这条线不在本次范围（spec 第二节第 5 条，已有自签检查），以后页面要不要也走“提交审核”，另议。
