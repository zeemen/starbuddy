# 考试范围按知识点名称选 · lessons

## 起草时的核对（2026-12-12，origin/main `ac37d32`）
- 字典 `inner.g2.exam_scope` 的 note 写“SIE-01 只收考试日期与自由文本范围说明（exam_record.scope_note，建档表单暂不收）”，但 0034 之后考试安排走 `insight.submit_exam_plan`，范围存节点 ID、没有 `scope_note` 参数；成绩录入（0022 的 `submit_exam_record`）才收 `scope_note`。本规格以 0034 的考试安排为准，`scope_note` 见第七节第 4 条。
- 范围文本框在 staging 已上线（开关 `reconcile` 随 trust_ui 打开），端到端 `trust-on.spec.ts` 直接填编号（含一条非法小写编号的 422 用例），改选择器后这些用例要一起改。
- 知识服务没有“按学科列节点”的接口，BFF 也没有知识服务客户端；星图 v1 是 BFF 直接查 `kge.map_version` + `kge.knowledge_node`（0011 的 RLS 只放行已发布、active）。本规格沿用这条路径，不新增知识服务调用。
- 任何学科都没有 `mapping_state='verified'` 的教材投影，按章节选暂时做不了。

## 待人确认
- 规格第七节六条——**已定（2026-12-12 用户经菜单确认，全部按默认）**：
  1. 按 领域 → 主题 → 知识点 勾选，每个主题有“整个主题”，服务端展开成知识点 ID 存下，最多 64 个；
  2. 库里也核对：迁移 0077 让 `insight.submit_exam_plan` 要求每个 ID 都在该学科当前已发布地图里、`active`、`node` 层，BFF 同样核对；
  3. 没有已发布地图的学科：选择器为空并提示，不能录考试安排；
  4. 不加自由文本范围说明 `scope_note`；
  5. 详情页知识点已调整时显示“（这个知识点已调整）”，不提醒重选；
  6. 文案用占位，待教研定稿。
