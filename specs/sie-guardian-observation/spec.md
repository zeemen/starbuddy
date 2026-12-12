# 家长观察采集：字段字典 `outer.g8` 五项（B′ 类）的采集、读与逐条删除 · 规格草稿

- 状态：**第七节七条已确认**（2026-12-12 用户经菜单确认，全部按默认：五项收原文、旧表留表收回写权限、家校沟通放建档首页、其余四条按默认）。**第六节三步都已合并**：PR 1 规格 #148、PR 2 迁移 0076 #149、PR 3 前端与 BFF #150（2026-12-12）。迁移 0076 待人按 `deploy/runbooks/staging-first-deploy.md` §4.4 第 7 步执行；剩下的事见 lessons 的“收尾与遗留”。
- 来源：`specs/sie-guardian-item-deletion/spec.md` 第六节第 5 条——“B′ 的采集与删除随家长观察采集入口一起做，不在本规格内”；
  字段字典 `outer.g8.*` 五项的 note 写明“做家长观察采集入口时改落 insight.guardian_report，随迁移加字段白名单，逐条删除沿用 0069”。
- 归属：开发计划 v2.0 SIE-01“建档采集”的补项（外圈⑧家庭与外部支持）。
- 依据：
  - SIE V1.1 第三章：⑧ 家庭与外部支持——陪读方式、作息、家长期望与可配合程度，家长端采集，家长可见可删；可选采集清单里的“家长问卷（作息、陪读方式、期望与可配合程度）”；
  - CLAUDE.md 规则 2（单一真相源）、5（RLS 变更必须附测试）、6（学生自述、家长观察、客观证据分表，标来源）、8（只用合成数据）、12（不推断家庭关系与情绪）、13（个人层不进公共层）。
- **必停项**：
  - 迁移、RLS 与权限（白名单、取值形状、进度步骤、旧表权限）；
  - 画像可见范围（字段字典 `status`、`storage`、`visibility`）。
  PR 首行写 `[NEEDS-HUMAN]`。

## 一、现状（2026-12-12 只读核对，以 origin/main `b69c1c7` 为准）

| 字段 | 字典 | 落库 | 有没有入口 |
|---|---|---|---|
| `outer.g8.study_routine` 作息与学习安排 | planned，采集时机 onboarding | 指向 `platform.guardian_report.content`（0006，`topic = 'study_routine'`） | 没有：仓库里没有服务读写这张表 |
| `outer.g8.sleep_schedule` 作息时间 | planned，onboarding | 同上（`sleep_schedule`） | 没有 |
| `outer.g8.accompany_style` 陪读方式 | planned，onboarding | 同上（`accompany_style`） | 没有 |
| `outer.g8.expectation` 家长期望 | planned，onboarding；只作叙述文本，结构化诉求只在 `insight.guardian_goal`（0053） | 同上（`expectation`） | 没有 |
| `outer.g8.school_communication` 家校沟通情况 | planned，采集时机 periodic；录入提示不写学校、班级、老师姓名 | 同上（`school_communication`） | 没有 |
| `outer.g8.cooperation_capacity` 家长可配合程度（对照） | live | `insight.guardian_report.value` | 家长建档第 4 步；家长读、逐条删（0069）、代号（0068）、导出、整档删除都已有 |

已有可复用的部分：
- `insight.guardian_report`：多位家长各存各的，学生读不到；写入 `insight.submit_guardian_report`（带代号，0068），逐条删除 `insight.delete_guardian_report`（0069），
  都以白名单 `insight.report_field` 核对字段，取值由 `insight.valid_report_value` 按字段核对形状。
- BFF：`/students/{id}/onboarding` 的提交、删除路由不限定字段，字段名只核对格式，由库里的白名单决定收不收。
- 导出与整档删除：0035 的个人层表清单已含 `insight.guardian_report`（导出主题 `guardian_observations`）与 `platform.guardian_report`（`guardian_notes`）；删除封口（0067）两张表都挂了。
- 建档进度 `insight.onboarding_progress.step` 是固定列表（0022），新步骤要随迁移加。
- 没有任何服务（学习、洞察、知识）读 `insight.guardian_report`：字典里的 `teaching_decision`（排时段、休息提醒、周报配合建议）目前都没有实现。

## 二、要做什么（按第七节默认）

1. **落库**：五项都落 `insight.guardian_report.value`（来源 `guardian`），加进白名单 `insight.report_field`（`respondent = 'guardian'`），
   `insight.valid_report_value` 加五项的取值形状（第七节第 2 条）。字典这五项 `status` 改 live、`storage` 改指 `insight.guardian_report.value`，与白名单同一个 PR（字典检查要求两边一致）。
2. **旧表**：`platform.guardian_report` 不删表、不迁数据（仓库里从没写过），收回 BFF 的 `INSERT`，表注释写明“已停用，同一事实只在 `insight.guardian_report`”，防止成为第二真相源（规则 2）。
   删表另议（牵涉 0035 个人层表清单与导出主题，第七节第 3 条）。
3. **采集入口**：家长建档在“可配合程度”之后加四步（作息与学习安排、作息时间、陪读方式、家长期望），都可跳过；
   家校沟通情况采集时机是 periodic，本规格只在家长建档首页放一个“随时可填”的入口，不做定期提醒（第七节第 4 条）。
   建档进度步骤列表随迁移加五个步骤名。
4. **读与删**：家长在建档首页看到自己填的这几项，能改、能逐条删（沿用 0068 代号、0069 删除与现有前端组件）；另一位家长填的看不到（与 `outer.g1` 家长版、可配合程度一致）；学生看不到。
5. **不接消费方**：本规格只做采集、读、删、导出；不让任何服务读这五项去排计划、写周报或进模型提示（第七节第 5 条）。

## 三、不做什么
- 不执行迁移，不碰任何环境的数据库；迁移只写草稿，先在副本演练。
- 不接排计划、周报、点点或任何模型调用；不写判断模板，不进判断账本。
- 不改 `insight.guardian_goal`（结构化诉求）与月度计划权重；`expectation` 只是叙述文本。
- 不做家校沟通的定期提醒与考前提醒。
- 不删 `platform.guardian_report` 表，不改整档删除（0035）与删除封口（0067）。
- 题目与选项文案都是占位，待教研定稿；不涉及人设 Prompt。

## 四、验收标准（按默认）
1. 字典检查通过：五项 `status: live`、`storage: insight.guardian_report.value`，白名单多一项少一项都拦。
2. 库测试：
   - 五项各自的合法取值能写、非法形状（多键、空串、超长、控制字符、选项外的值）被拒；
   - 学生写不了、读不到；另一位家长读不到、删不了；未绑定家长 404；
   - 代号过期 409；逐条删除后重新填写可用；导出含这几项；整档删除清掉；删除封口生效后拒绝写入；
   - BFF 对 `platform.guardian_report` 的 `INSERT` 已收回；
   - 迁移 down → up 通过；变异测试覆盖白名单、取值形状与旧表权限。
3. BFF 集成测试：家长提交、读、删五项；学生提交家长字段被拒。路由矩阵不变（不新增路由）。
4. 前端：家长建档新增四步可填可跳过，建档首页显示这几项并可删；家校沟通在首页可填；单测与端到端覆盖；学生端不出现这几项。
5. `make check` 通过；`make sie-dictionary-check`、`make db-test`、`make bff-test`、`make web-test` 通过。

## 五、风险
- **自由文本里的敏感内容**：作息、陪读、期望、家校沟通都是家长写的原文，可能写进孩子的健康、情绪、家庭关系或学校老师姓名。
  本规格不让任何服务读它们，风险只在“存了、家长自己看、可删可导出”；以后要接排计划或进模型，必须另起规格，先过禁用推断（规则 12）与境内已备案模型（规则 13）。
- **与学生自述的落差**：字典写“与学生自述目标不同时两边都存，落差作为信号”。本规格两边都存、不合并，但不计算落差（没有消费方）。
- **留存**：`insight.guardian_report` 没有单独的保留期，跟随档案；整档删除与逐条删除可清。

## 六、步骤（确认后）
1. PR 1：本规格与 lessons（只有文档）。
2. PR 2：迁移 0076（白名单、取值形状、进度步骤、旧表收回 BFF 写权限与注释）、库测试、变异；字典五项改 live 与 storage。
3. PR 3：前端家长建档四步、建档首页列出与删除、家校沟通入口、单测与端到端；BFF 只补集成测试与 OpenAPI 说明（若需要）。
   部署：迁移 0076 先于新前端；迁移执行后旧前端不受影响（只是多了可写的字段）。

## 七、待人确认（括号里是默认）

1. **落库位置**（默认：`insight.guardian_report.value`，按字典 note）。备选：继续用 `platform.guardian_report`——但它没有代号、没有逐条删除函数、学生与家长的读写口径也不同，不推荐。
2. **取值形状**（默认：五项都是自由文本 `{"text": "…"}`，1–200 字，不含控制字符，与 `through.g9.near_term_goal` 同一个校验）。
   备选：
   - `sleep_schedule` 结构化为 `{"weekday_bedtime": "HH:MM", "weekend_bedtime": "HH:MM"}`（以后排计划“夜间不安排任务”可直接用）；
   - `accompany_style` 单选（如“不陪读 / 偶尔检查 / 陪着写作业”，编码与文案待定）。
   结构化需要教研定选项与编码；默认先收原文，结构化等有消费方时再加（与字典“结构化字段在 SIE-01 另建”一致）。
3. **旧表 `platform.guardian_report`**（默认：不删，收回 BFF 的 `INSERT`，保留 `DELETE` 与读，注释写明停用）。备选：迁移里直接删表并从 0035 的个人层表清单与导出主题 `guardian_notes` 里拿掉（牵涉删除与导出覆盖测试）。
4. **家校沟通的入口**（默认：只在家长建档首页放“随时可填”，不进建档步骤，不做定期提醒）。备选：也进建档步骤；或另起任务做定期提醒（如每月一次、考前一周）。
5. **消费方**（默认：本规格不接任何消费方，只采集、读、删、导出）。备选：同时让排计划读 `sleep_schedule`——需要第 2 条选结构化，并牵涉今日计划，另起规格更稳。
6. **录入提示**（默认：五项输入框下统一写“请不要写孩子的身体、心理情况，也不要写学校、班级、老师的名字”；家校沟通另按字典 note 提示）。文案待教研定稿。
7. **家长期望与 `insight.guardian_goal` 的关系**（默认：两处并存，期望只作叙述文本；月度计划只读 `guardian_goal`。
   家长诉求页 `apps/web/src/app/family/[studentId]/goals` 由开关 `family_goals` 控制，staging 保持关，所以期望这一题**不**指向那一页；
   以后打开 `family_goals` 时再加指引）。
