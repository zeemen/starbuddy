# 家长逐条删除：字段字典标“家长可删”而还没有入口的字段 · 规格草稿

- 状态：**草稿，待确认**（2026-12-11 起草）。用户 2026-12-11 经菜单确认“先起草 spec，停等确认”，不改代码。
- 来源：`specs/sie-deletion-generation/lessons.md` 待人确认“字段字典与 3a 的差异”第 1、3 条。第 2 条（`middle.g6` 三项改为家长不可逐条删）
  已于同日确认，单独一个 PR，本规格不再包含。
- 归属：开发计划 v2.0 SIE-03“导出与删除”的后续；接 `specs/sie-deletion-generation` 第 3 步 3a（建档答案逐条删除，迁移 0069）。
- 依据：
  - SIE V1.1 第十章：家长可查看、导出、更正、删除全部个人数据（上线前以专业法律意见为准）；
  - 指标：家长删除请求生效，覆盖个人层全部表与档案页；
  - CLAUDE.md 规则 2（单一真相源）、5（RLS 变更必须附测试）、6（自述、观察、客观证据分表）、11（判断只由洞察服务写）。
- **必停项**：
  - 迁移、RLS 与权限；
  - 画像可见范围（字段字典）；
  - 掌握计算与证据（KGE）；
  - 判断账本。
  PR 首行写 `[NEEDS-HUMAN]`。

## 一、现状（2026-12-11 只读核对，以 origin/main 为准）

字段字典 `docs/design/sie/field-dictionary.v0.9.yaml` 里 `guardian_deletable: true` 的字段共 43 个。扣掉 `middle.g6` 的三项（已定改为 false），按“现在怎么删”分五类：

| 类 | 字段 | 落库 | 现在能怎么删 |
|---|---|---|---|
| A 家长可见的学生自述 | `outer.g1.weekly_available_time` / `devices` / `tutoring` 的自述版；`through.g9.focus_subject`、`through.g9.near_term_goal` | `insight.self_report` | 学生本人逐条删（0069）；家长只能整档删除（0035）。库里家长读不到孩子的自述（0022 表注释），家长导出包也不含（0035 中 `self_report` 没有导出主题）。字典却写家长可见。 |
| B 家长自己的观察 | `outer.g1.*` 家长版、`outer.g8.cooperation_capacity` | `insight.guardian_report` | 家长逐条删自己写的（0069，3a 已做） |
| B′ 家长自己的观察（旧表） | `outer.g8.study_routine` / `sleep_schedule` / `accompany_style` / `expectation` / `school_communication` | `platform.guardian_report.content` | 库里 RLS 已允许写的人删自己的（0006 `greport_delete`），但仓库里没有任何服务读写这张表（2026-12-11 全仓搜索），字典却标 live。 |
| C 考试记录 | `inner.g2.exam_score` / `exam_rank_band` / `exam_difficulty_note`（`exam_scope` 为 planned） | `insight.exam_record`（录入人在 `source_column`） | 只能整档删除。表上有 `superseded_at`，但没有函数写它（sie-01 lessons 第 6 条）。预测按外键级联（0034）。 |
| D 行为与作答旁的自述 | `middle.g5.behavior_events`、`inner.g3.answer_confidence`、`middle.g7.confidence_probe` | `insight.behavior_event`、`platform.attempt.self_report`、`insight.confidence_probe` | 整档删除；行为事件另有保留期清理（0063）。 |
| E 证据、掌握与推断 | `inner.g3.*`（掌握、复测时间、错因、证据事件）、`inner.g4.*`、中圈指标 `insight.learner_metric`、`through.g9.*`（干预、快照、星亮历史）、`inner.g2.exam_prediction`、`inner.g2.graded_paper_upload` | `platform.*` / `insight.*` / `kge.*`；多项 planned | 只能整档删除。掌握由证据计算（KGE），删一条证据要重算掌握；判断经 `basis_kind / basis_id` 引用这些行。 |

`through.g9.disputes`（异议）：提出人可以撤回（3c，#136），撤回不删行；整档删除时一并删除。

## 二、要做什么（每类给出默认做法；确认后再拆 PR）

1. **A 家长可见的学生自述 —— 默认：不扩大可见范围，字典改为与库一致。**
   - 字典里这 5 项的 `visibility` 去掉 `guardian`，`guardian_deletable` 改 false，note 写“只由学生本人逐条删除（0069），家长经整档删除一并删除”。
     口径与 `middle.g6` 相同：孩子自己说的话不给家长看，也不透露填没填。
   - 字典检查脚本不用再改：2026-12-11 的 PR 已放宽为“家长可见的自述字段必须家长可删”。
   - 可选：保留家长可见，新增家长读这 5 项的视图与导出主题。这样会扩大实际可见范围，要新迁移（RLS），还要改 BFF 与前端。
2. **B′ 旧表 `platform.guardian_report` —— 默认：字典这 5 项标 planned，改指 `insight.guardian_report`。**
   - 现在没有任何服务写它，这 5 项实际没有采集。
   - 改指的表与 `outer.g8.cooperation_capacity` 相同，等家长观察的采集入口做的时候一起接上，逐条删除沿用 0069。
   - 0069 的字段白名单要加这几项，属迁移。旧表的去留留给 ADR 决定。
3. **C 考试记录 —— 默认：录入人逐条删除自己录的那条，照 3a 的做法。**
   - 新迁移加 `insight.delete_exam_record`：
     - 属主 authz，只授 BFF；
     - 只删 `source_column` 与当前身份相同的行；
     - 物理删除，级联删预测；
     - 若有判断以这条记录为依据，由洞察服务按现有判断生命周期把判断转为不再成立（规则 11）。
   - BFF 加路由，前端在考试页加删除按钮。
   - 这一步还牵涉判断账本：被删记录支撑的判断怎么处理，见第七节第 3 条。
4. **D 行为与作答旁的自述 —— 默认：不开放逐条删除。** 这些是作答过程中的逐条记录，单条对家长没有意义。整档删除加保留期清理已经覆盖。
   字典这几项改 `guardian_deletable: false`，note 写明删除途径。
5. **E 证据、掌握与推断 —— 默认：不开放逐条删除。** 删一条证据要重算掌握，牵涉 KGE 计算，属必停。认为结论不对时走异议（更正事实、验证题）。
   字典这几项改 `guardian_deletable: false`，note 写明“经整档删除；认为结论不对时走异议”。

## 三、不做什么
- 不执行迁移，不碰任何环境的数据库；迁移只写草稿，先在副本演练。
- 不改掌握计算、证据权重、判断模板。
- 不改整档删除（0035）与删除封口（0067）。

## 四、验收标准（按默认）
1. 字典里 `guardian_deletable: true` 的字段，每一个都有实际的逐条删除入口（库函数 + BFF 路由 + 前端），并有测试覆盖。
   其余字段都是 false，note 写明删除途径。字典检查脚本据此通过。
2. 考试记录逐条删除：
   - 录入人能删自己录的；
   - 删不了另一方录的，也删不了别的学生的，这两种情况的 404 响应相同；
   - 预测随之删除；
   - 有库测试、BFF 集成测试、变异与端到端。
3. 被删考试记录支撑的判断，按第七节第 3 条确认的做法处理，并有测试。

## 五、风险
- A 类的默认会让字典里家长可见的字段变少，与 SIE 第十章“家长可查看全部个人数据”的字面要求有出入。是否以整档导出、整档删除视为满足，上线前要听法律意见。
- C 类删除牵涉判断账本：删掉的事实如果还被“成立”的判断引用，就违反规则 11（展示的陈述必须引用成立或假设状态的判断）。

## 六、步骤（确认后）
1. PR 1：字典改动，即 A、D、E 类改为不可逐条删，B′ 标 planned 并改指。只改字典与 note，不碰代码。
2. PR 2：考试记录逐条删除的迁移与库测试。
3. PR 3：洞察服务处理受影响的判断，BFF 路由，前端与端到端。
4. B′ 的采集与删除随家长观察采集入口一起做，不在本规格内。

## 七、待人确认（括号里是默认）
1. **A 类家长可见的学生自述：**（默认：不扩大可见范围，字典去掉 guardian、改为不可逐条删；可选：开放家长读与导出这 5 项。）
2. **D、E 类：**（默认：不开放逐条删除，字典改 false；认为结论不对走异议。）
3. **考试记录被删后，引用它的判断怎么处理？**（默认：洞察服务把以它为依据的判断转为不再成立，下次重算时按剩余证据重新生成；不保留被删记录的任何副本。）
4. **考试记录谁能删？**（默认：录入人删自己录的。学生录的家长删不了，家长录的学生也删不了，与自述、观察同一口径。）
5. **B′ 旧表 `platform.guardian_report`（没有服务读写）：**（默认：字典这 5 项标 planned、改指 `insight.guardian_report`，随家长观察采集入口一起做；旧表去留由 ADR 定。）
