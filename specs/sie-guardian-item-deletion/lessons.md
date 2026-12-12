# 家长逐条删除其余字段 · lessons

## PR 1 实现记录（2026-12-11）：字段字典

### 做了什么
- D 类（作答过程中的逐条记录）3 项 `guardian_deletable` 改 false：`middle.g5.behavior_events`、`inner.g3.answer_confidence`、`middle.g7.confidence_probe`。
  note 写明经整档删除（0035）一并删除，行为事件另有保留期清理（0063）。
- E 类（证据、掌握与推断）21 项改 false。note 写明经整档删除一并删除，认为结论不对时走异议。
  `inner.g2.exam_prediction` 另写明随所属考试记录的逐条删除级联删除（0034 外键）。
- B′ 类：`outer.g8` 的 5 项指向 `platform.guardian_report`，仓库里没有服务读写这张表，状态由 live 改 planned，note 写明去向。
  `storage` 暂不改指：字典检查要求指向 `insight.guardian_report` 的字段与迁移 0022 的字段白名单不多不少，改指要随加白名单的迁移一起做。
- 仍为 true 的有三类，后续 PR 补逐条删除入口：
  - `outer.g1` 三项（自述 / 家长观察）、`outer.g8.cooperation_capacity`：0069 已有；
  - 考试记录四项：PR 2、PR 3；
  - `through.g9.focus_subject`、`through.g9.near_term_goal`：PR 4、PR 5；
  - `through.g9.disputes`：家长可见的自述，检查规则要求 true；提出人可撤回（3c），删除走整档删除。是否另开逐条删除见待人确认。

### 验证
- `make sie-dictionary-check`、`make check-fast` 通过。

## PR 2 实现记录（2026-12-11）：考试记录逐条删除（库层，迁移 0072）

### 做了什么
- 新函数 `insight.delete_exam_record(p_student, p_record)`：属主 authz、SECURITY DEFINER、只授 BFF。
  身份按 `is_self_student` / `is_linked_guardian` 判定，都不是报 42501；只删录入人本人录的当前行，
  否则 P0002 NOTHING_TO_DELETE（不区分“没有这条”和“不是你录的”）。同一学生同一录入方加咨询锁。
- 按规格第八节的三项决定：删安排时成绩行保留、只把 `plan_record_id` 置空，预测与对账卡按外键级联；
  被 data_error 异议指着的记录可删，异议可按 fact_corrected 结案（判断仍须先撤回，PR 3 由洞察服务做）；物理删除不留墓碑。
- 守卫（0069 的 `guard_fact_update`、0034 的预测与对账卡守卫、0032 的异议守卫）各加一个分支，只认属主 authz 且本事务设的
  `starbuddy.report_delete = exam_record:<学生>:<记录>`；断开关联只许改 `plan_record_id` 一列。
  对账卡守卫里读预测表要嵌在“放行参数存在”之内：整档删除的 eraser 没有预测表的 SELECT。
- 测试：79zr（谁能删、级联、守卫只认删除函数、异议结案）；79p、80 加 0072 的例外；授权快照加 6 行；
  变异测试“考试删除：”8 个、攻击面 1 个，全部被发现。

### 踩过的坑
- 79zr 起初用 `:'S1'` 拼放行参数，而 `S1` 这个 psql 变量的值本身带引号，拼出的参数多一层引号，
  几条“应被拒绝”的断言其实是因为参数不对才被拒，没测到守卫本身。变异“断开关联可顺带改别的列”漏检才暴露。
  改为 `:S1`，并加一条对照断言：参数对上时同样的调用确实能删。**写“应被拒绝”的断言时，要有一条同路径的成功对照。**

### 验证
- `make db-test`（3743 项断言）、`DBMUT_FILTER=考试删除 make db-mutation`（8/8）、`DBMUT_FILTER=攻击面：考试删除 make db-mutation`（1/1）、
  `make attack-surface-check`、`make check-fast` 通过。

## PR 3-1 实现记录（2026-12-11）：建档视图列出可删的考试记录（迁移 0073）

### 做了什么
- 只改 `insight.onboarding_view`（其余照 0069）：`exams` 每条加 `mine`；新增 `exam_plans`（id、科目、类型、日期、满分、录入方、mine），
  可见范围与 `exams` 相同。`exams` 仍只列有成绩的行，BFF 接口定义里 `raw_score` 必填不受影响；安排不给范围节点。
- BFF 的建档视图接口定义（`services/bff/openapi/onboarding.v0.yaml`）同步加 `mine` 与 `exam_plans`；BFF 原样透传，代码不用改。前端类型随 3-3。
- 测试：79zs（学生、两位家长各自的 mine；不给账号 ID；安排字段；不串户；mine 与删除函数一致——标 mine 的能删，不标的 P0002）；
  变异“建档视图：”5 个，全部被发现。

### 验证
- `make db-test`、`DBMUT_FILTER=建档视图 make db-mutation`（5/5）通过。
## PR 3-2 实现记录（2026-12-11）：洞察服务撤回已删考试记录上的判断

### 做了什么
- `Sie03Store.retire_deleted_exams(student)`，一个事务：
  1. 事实指向已删记录、仍在验证中的“数据有误”异议：相关判断撤回（fact_corrected）、异议以 fact_corrected 结案（与 `settle_fact_corrections` 共用 `_settle_corrected`）；
  2. 以已删记录为对象（`target_type = 'exam'`：预测判断挂安排、对账判断挂成绩行）的未终结判断撤回（fact_corrected）。
  只看“记录已不存在”，被替换的记录仍归 `settle_fact_corrections`；不重算掌握（考试判断不由掌握行生成）。
- `_fact_corrected` 认“记录已删除”（与 0072 的异议守卫一致）。不改的话，`sweep_disputes` 会把“判断已终结、记录已删”的数据有误异议按 rejected 结案。
- 内部接口 `POST /internal/v1/exam-record/deleted`（`service/exam_deleted_route.py`，接口定义 `openapi/exam-record-deleted-internal.v0.yaml`，不进 packages/contracts）：
  只收 BFF；必须带 actor（student / guardian），库内经 `insight.verify_actor` 再核，不通过 404；请求不带记录 ID，按学生扫，幂等；只回条数。
- 兜底：`insight.jobs sweep`（调度器每天 02:30 已在跑）一并执行 `sweep_deleted_exams`，输出多一个 `deleted_exams`（学生数、撤回数、结案数）。
- 不动的：对账时被转成待验证的节点判断（`exam_deviation`，不可逆），删记录不恢复；撤回的考试判断留在账本里（状态 withdrawn），
  其中只有推断值（预测区间、相对区间的位置），没有记录本身的分数或日期。

### 验证
- `tests/test_sie03_db.py` 新增两条：删成绩 → 对账判断撤回、异议结案、预测判断不动、重复调用幂等、鉴权与请求体；删安排不通知 → 兜底扫描撤回预测判断；
  判断先终结时 `sweep_disputes` 不把这类异议按 rejected 结案。
- 变异测试新增 8 条（insight-mutation）。

## PR 3-3 实现记录（2026-12-11）：BFF 删除路由、通知洞察服务、前端删除按钮

### 做了什么
- BFF `POST /bff/v0/students/{id}/onboarding/exams/delete`（请求体 `{exam_id}`）：先读建档视图拿调用者身份，再调 0072 `insight.delete_exam_record`；
  不是本人录的、别家、已删过一律与不存在同一个 404；ID 不是小写 UUID 422。
- 删除在库里提交之后调洞察服务 `POST /internal/v1/exam-record/deleted`（`src/onboarding/exam-deleted.ts`，令牌同其他洞察服务客户端，时限 3 秒，不跟随重定向，
  只认 200 且条数合格）。actor 按库里判断的身份：学生本人 → student，家长 → guardian，actor_ref 为当前账号。通知失败不改变回答（每天扫描兜底）。
  不配 `BFF_INSIGHT_URL` 时不通知，照常删除。
- 前端：建档页考试那一步列出“已录的考试”（成绩与安排），本人录的带“删掉这条”；家长看到孩子录的只标“孩子录的”，没有按钮。
  列表放在“跳过 / 下一步”之后：回车提交用的是表单里第一个提交按钮，不能是删除。信任界面考试页（开关 reconcile）底部加“删除这场考试安排”。
- 内部测试退出后（409 TEST_EXITED）这条路由与 3a 的删除一样被拦（不在 ALLOW_AFTER_EXIT），与 3a 一致。

### 验证
- BFF：`tests/onboarding.integration.test.ts` 新增一条（越权 404 逐字节相同且不通知、ID 422、删成通知带身份、通知失败仍 200、物理删除、日志不带 ID）；
  `tests/exam-deleted-client.test.ts`（请求形状、只认 200、超时与断连回 false）；路由矩阵与阳性对照（阳性对照现录一条自己的再删，不动 S 的考试安排）。
- 变异 9 条（`BFFMUT_FILTER=删考试`）全部被发现。
- 端到端：建档页（家长看到孩子录的没有删除按钮；两页并发删同一条，后一页提示已不在；学生只看到并删掉自己录的）；信任界面考试页删除安排后回到录入页，再删提示 NOT_FOUND。

## PR 4 实现记录（2026-12-11）：迁移 0074，家长读、导出、逐条删孩子的 5 项自述

### 做了什么
- 名单 `insight.guardian_visible_self_field`（5 个字段，外键到 `insight.report_field` 的 self 一侧）带生效时间 `visible_since`，**迁移里留空、不生效**。
  可见判断 `insight.self_report_guardian_visible(字段, 填写时间)`：已生效且填写时间不早于生效时间（第十节第 1 条）；只给属主函数与导出用，不授应用角色。
- 读取 `insight.child_self_reports(学生)`：只给有效绑定家长、只授 BFF；回字段 → {值、代号、填写时间}，不回填写人；名单外自述照旧读不到。
- `insight.delete_self_report` 加家长分支：名单外字段家长照旧 42501；名单内但家长看不到的回答一律 P0002（先判可见再核代号，不透露代号）；
  墓碑填写人记删除者（第十节第 3 条）。学生本人的删法不变。
- 导出主题 `child_self_reports`：只导当前、有值、对家长可见的回答，三列（字段、值、填写时间；第十节第 2 条）。
- 字典检查第 10 条：迁移名单与字典里“storage 指向自述、visibility 含 guardian”的字段不多不少，带两个反例自检。
- 建档视图不改：学生端照旧，家长读孩子回答走新函数（BFF 与前端在 PR 5）。

### 生效怎么做（PR 5）
- PR 5 改学生端提示（“这 5 项家长能看到”）时，另起一个迁移只做 `UPDATE insight.guardian_visible_self_field SET visible_since = now()`，
  与提示同一次上线。生效之前填的回答家长永远看不到，孩子重填之后才看得到。

### 验证
- `db/tests/79zt_child_self_reports.sql`：签名与授权、名单、没生效、生效前填的、生效后填的、改过只见当前值、导出三列且只导当前值、
  家长删（旧代号 55000、名单外 42501、没填 P0002、墓碑记家长、删后重填）、学生照样能删、解除绑定后读删都不行。
- 授权快照多出 7 条（新函数、名单表的 SELECT），`db/tests/update-snapshots.sh` 重新生成。
- 变异 11 条（`DBMUT_FILTER=家长读自述：`）。

## PR 5 实现记录（2026-12-12）：BFF 与前端家长读删孩子的 5 项回答，学生端提示改文案，生效迁移 0075

### 做了什么
- 迁移 0075：`UPDATE insight.guardian_visible_self_field SET visible_since = now() WHERE visible_since IS NULL`（只设一次，重复执行不挪动）；
  回滚置空，回到 0074 的状态（已被家长删掉的回答不恢复）。
- BFF：
  - 建档视图（GET `/onboarding`）家长身份另带 `child_reports`（库函数 `insight.child_self_reports`），学生身份不带；与 `reports`（家长自己的）分开。
  - 新路由 `POST /students/{id}/onboarding/child-answers/delete`（`{field_id, expected_generation}`）：路由级 `guardianOnly404`（学生会话在请求体、CSRF 之前得到与“不存在”逐字节相同的 404），
    `deleteChildAnswer` 再核一次家长身份，库里 `insight.delete_self_report` 的家长分支第三次核对；名单外、看不到、已删一律 404，旧代号 409。
  - 两个删除函数的参数校验合并为 `deleteArgsOk`。
- 前端（文案是占位，待教研定稿）：
  - 学生端首页提示改为“这几题从现在起新填或改过的答案家长能看到，也能删掉”；名单内的三道题（重点科目、近期目标、每周时间）题目上另有“这一题的答案家长能看到”标记。
  - 家长端首页提示同步改；首页下方单独一节“孩子填的”，每条标“孩子填的 + 填写日期”，带删除按钮（删的是孩子那一行，孩子可重填）；与家长自己的回答（各步骤页）分开。
  - 删除结果：删成、孩子刚改过（409）、已不在（404）各有提示。
- 测试的调整：`79p_erasure` 里“学生自述不导出给家长”的样例改用名单外的 `middle.g6.stated_interests`（名单内 5 项生效后按 0074 导出，79zt 覆盖）；
  `79zt` 开头先核对 0075 已生效，再置空按 0074 的状态测。

### 验证
- 库测试通过；`DBMUT_FILTER=家长读自述：` 13 条全部被发现（新增“生效迁移没设生效时间”“生效时间设在将来”）。
- BFF：`onboarding.integration.test.ts` 新增一条（家长读到值、代号、填写时间且不带填写人；学生会话 404 且请求体错误也先 404；另一户、名单外、家长观察字段 404；
  坏代号 422、旧代号 409；删后两边都没有、墓碑记家长、再删 404、孩子重填后家长又能读到）；首条用例改为核对 `child_reports` 与 `reports` 分开。
  路由矩阵登记（阳性对照：学生现填一条，家长按读到的代号删）、内部测试退出后 409。`BFFMUT_FILTER=建档：` 14 条全部被发现。
- 端到端 `onboarding.spec.ts` 新增一条：学生端提示与题目标记（名单外的题没有）；家长端“孩子填的”三条、名单外回答不出现、无障碍检查；删除后墓碑记家长、孩子那边为空、重填后家长又看到。

## 待人确认
- **上线顺序（PR 5）—— 已定（2026-12-12 用户确认）**：先部署改好提示的前端，再执行 0075（生效时间取迁移执行时刻）。部署与迁移由人按 `deploy/runbooks` 执行；staging 首次部署手册目前只到 0066，按用户确认先只记在这里，0067–0075 排进部署计划时再写进手册并按此顺序。反过来的话，迁移与前端切换之间孩子在旧提示（“家长看不到”）下填的回答会对家长可见。
  前端先上、迁移后上的间隔里提示说“家长能看到”而实际看不到，偏保守，可以接受。具体发布窗口由人安排。
- PR 5 的学生端、家长端提示与“孩子填的”一节都是占位文案，待教研定稿；家长端只在建档首页列出孩子的回答，没有放进各步骤页（同一题两边并排）。若要并排，只改前端。
- 删除没有二次确认 —— 已定（2026-12-12 用户经菜单确认）：保持现状，考试记录、建档答案、孩子的回答都是点了就删，按钮旁写明不能恢复。以后若要二次确认，只改前端。
- 通知失败时的撤回时效 —— 已定（2026-12-12 用户经菜单确认）：保持每天的扫描兜底，以已删记录为对象的考试判断最多再显示一天；不加 BFF 重试，不改扫描频率。
- `through.g9.disputes` 异议只能撤回 —— 已定（2026-12-12 用户经菜单确认）：字典保持 `guardian_deletable: true`，note 写明提出人可撤回（3c）、删除走整档删除，不开逐条删除；检查规则不加例外。
