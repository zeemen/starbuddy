# B16 导出包加入原始作答 · lessons

## 实现 PR（迁移草稿 0089，2026-12-18）

### 与 spec 不一致的地方
1. **spec 第三节第 2 条写“授权快照不变（构建函数不变，不新增授权）”，不对。**
   - 0088 的 `platform.export_build` 是 SECURITY DEFINER，属主是 `starbuddy_authz`，不是迁移属主；
     authz 对 `platform.evidence_event` 只有 0065 授的五列（`evidence_id`、`kind`、`occurred_at`、`payload`、`student_id`）。
   - `responses` 主题要导出 `subject`、`item_id`，不补授权，导出会因列权限报错。
   - 做法：0089 补授 `GRANT SELECT (subject, item_id) ON platform.evidence_event TO starbuddy_authz`，down 收回；
     授权快照（`db/tests/expected/privileges.txt`）多两行；79p “authz 只读证据五列”的断言改为七列。
     authz 仍读不到幂等键、请求 ID、准入状态等列，BFF 对证据表仍没有任何读权限（0082 不变）。
   - `platform.attempt`：authz 自 0035 起有整表 SELECT，不用补。
2. **字段字典的可见范围与导出口径不一致（spec 没写到）。**
   - 79p 有一条安全审查 N1 的断言：导出列必须是字段字典里对家长可见的字段或通用元数据。
   - 字典里 `inner.g3.evidence_events`（落库 `platform.evidence_event.payload`）与 `inner.g3.answer_confidence`
     （落库 `platform.attempt.self_report`）的 `visibility` 都只有 `agent`。
   - 做法：79p 把 `platform.attempt`、`platform.evidence_event` 加进这条断言的例外表名单，注释写明理由
     （导出是数据权利，不是画像视图；口径见 spec 第六节 #1、#4），两个主题的列与 kind 由新测试 79zzf 逐项核对。
     **字典本身没改**（可见范围属于必停项，见下面待人确认 #1）。

### 做了什么
- 迁移草稿 0089 up / down：清单两行登记导出主题，补授 authz 两列；up 结尾核对两行都登记上了。
- 库测试：
  - 新文件 `db/tests/79zzf_export_raw_answers.sql`：清单两行的主题、列、行过滤、受众；authz 与 BFF 的列权限；
    家长导出与本人导出都含两个主题，行与内容对得上（含没有作答行的诊断书写），没有验证器轨迹、判分点片段、交互信号，
    没有别的学生，没有白名单外的列与幂等键原值；导出审计记下两个新主题。
  - 79p：authz 证据列断言改为七列；“导出不含 payload 键”改为只看 `responses` 以外的主题；N1 断言加两张表的例外（见上）。
- 库变异：新组“导出作答”11 个（行过滤不限 kind 或带上验证器轨迹、原文或作答记录带幂等键、原文带准入状态、
  作答记录不导出自评、两个主题只给家长、原文不导出、authz 读不到学科、authz 多读准入状态），全部被发现。
  相邻的“查看原文”“本人权利”“SIE-03”三组重跑，全部被发现。
- BFF：不改代码。`tests/self-data-rights.integration.test.ts` 加一条用例：合成学生有一条作答与一条验证器轨迹，
  本人导出、家长导出都有 `attempts`、`responses` 各一行，没有验证器轨迹与幂等键。
  BFF 测试库里没有可用的题目，用例里登记一个合成课程版本与一道待审合成题，只为满足证据与作答的题目外键。
- 文档：部署手册 3.2（副本演练改七批）、3.3 第 2 步、4.4 第 7d 步（加 `--to 0088`）与新增第 7e 步；核对清单 3-7、4-12e、
  新增 4-12f、修订记录；手册测试 `deploy/tests/test_runbooks.py` 同步；`docs/gates/human-checklist.md` 迁移最新到 0089；
  渗透测试范围 `export_student_data` 一行；w13 B16 行；B17 spec 第五节第 4 条加后续说明。

### 待人确认
1. **字段字典要不要记“可导出”。** 现在字典的 `visibility` 只描述页面与视图给谁看；作答原文与自评只给 agent，
   但 0089 起会进家长导出与本人导出。可选：
   - 默认：字典不改，导出口径以清单为准（79p 的例外注释指向本 spec）；
   - 另一种：字典加一个字段（例如 `exportable_to`）或在两项的 `note` 里写明“经导出给家长与本人”，79p 改为读这个字段。
   字典属于“画像可见范围”，改动须人确认。
2. **包的大小**沿用 spec 第六节 #5 的默认（不另设上限，超 8 MB 导出失败）。导出构建按整行 JSON 文本排序，
   作答原文多时排序成本随之增长；试点期量级很小，暂不处理。上线后如有学生接近上限，另起任务做分批或按时间段导出。
3. 上线前以专业法律意见为准（spec 第六节 #1），这一条随 0089 的执行一起由人确认。
