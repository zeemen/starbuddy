# B16 14 周岁以上学生本人的导出与删除 · lessons

## PR 1（迁移草稿 0088）与 spec 的出入
1. **“近期”没有改 0079，另起一个函数**：spec 第三节第 1 条写“`auth_session_recent_login` 加一个学生分支”。
   但 `db/tests/79zx_auth_recent_login.sql` 断言学生模式会话一律不算近期登录，家长删除确认靠的正是这一点（学生模式下不能冒用
   家长的近期登录去确认家长的删除）。加分支会让同一个函数对两类会话给出两种语义，BFF 调错一个参数就串用。
   改为新函数 `platform.auth_session_recent_handoff(text, interval)`：只认有效的学生模式会话（`origin = 'guardian_handoff'`、
   学生账号），签发时间在窗口内（1 分钟到 1 小时，BFF 用 10 分钟）。0079 不动。
2. **对方已有未结束的请求时冲突，而不是“返回那一条”**：spec 写“家长或本人已有一条时，再发起返回那一条（幂等）”。
   但按第六节 #3、#4，本人与家长互相不能确认、撤回对方的请求，学生也读不到家长发起的请求；把对方那一条的 ID 交给发起人，
   他拿到的是一个自己既看不到也操作不了的请求。所以：
   - 本人已有本人发起的未结束请求 → 返回它（幂等）；
   - 家长已有 → 本人发起回冲突（23514“已有未结束的删除请求”）；
   - 本人已有 → 家长发起回同样的冲突；
   - 家长之间维持现状（任一绑定家长发起，返回已有那条）。
   “同一学生同时只有一条未结束的请求”仍由 0035 的唯一索引保证。BFF（PR 2）把这个冲突映射成一个问题码，前端提示“已有一条删除申请在处理中”。
3. **撤回不看年龄**：`cancel_own_erasure` 只核对“仍是本人账号”，不核对满 14 周岁。理由：资格可能在发起后失去（出生年月被家长改了），
   本人应当还能撤回自己的申请，否则就只能等它执行。发起与确认仍要求满 14 周岁。
4. **执行时作废的新原因**：本人发起的请求到期执行时，学生账号已停用或档案已删除 → 作废，原因 `account_inactive`（家长发起的仍是
   `link_revoked`）。约束把两类原因与发起人类型绑定：`guardian`、`link_revoked` 只用于家长发起的，`self`、`account_inactive` 只用于本人发起的；
   `self` 的撤回人必须是发起人本人。
5. **导出受众怎么落到行上**：清单加 `export_audience` 列只决定“哪些主题给谁”；行一级（判断按 `visibility`、自述按对家长生效）靠导出构建
   函数在本事务里设 `starbuddy.export_audience`，清单的行过滤读它，构建结束清空。家长导出改为经同一个内部函数（`export_build`，
   不授任何应用角色），口径不变：家长目标、家长观察、家长留言三个主题只给家长，判断只导出对家长可见的，孩子自述只导出已对家长生效的 5 项。
6. **受众列不留默认值**：迁移用默认值 `both` 回填已有行后去掉默认值，以后新登记的表必须写明受众（spec 写“迁移里逐行写明”）。
   否则新增一个只给家长的主题时，忘了写就会默认给学生导出。
   代价：在 0088 之上重放更早迁移的 up（往清单插行、不写受众）会失败。学习服务的
   `tests/test_review_console.py::test_before_migration_0085_old_rules` 原来直接在全部迁移之上跑 0085 的 down / up，
   改为先按倒序回滚 0085 之后的全部迁移、测完按顺序再执行（真实环境里它们不可能先于 0085 存在），以后新增迁移不用再改这个用例。
7. **撤回原因的新值暂不进前端白名单**：`self`、`account_inactive` 只出现在本人发起的请求上，本人入口挂开关、默认关，PR 1 期间不会出现。
   `services/bff/tests/enum-drift.integration.test.ts` 把“删除撤回原因”登记为有意更窄（写明随 PR 3 补文案并去掉登记）；BFF 原样透传，
   前端遇到不认识的值降级为空，不报错。`services/bff/openapi/trust.v0.yaml` 的枚举随 PR 2 同步（spec 第三节第 2 条）。
8. **字段字典**：spec 第三节第 4 条写“字段字典（导出受众）”。`docs/design/sie/field-dictionary.md` 只描述字段，没有导出一栏；
   受众记在清单（`platform.personal_table_registry.export_audience`，列注释写明含义）。字典不改。

## 验证（PR 1）
- `make db-test`：通过（4176 项断言，含 79zze 新增的 78 项与 0088 单独 down → up）。其间一次失败在 79zc（月计划家长视图），
  是原有的随机内容误报（整段 JSON 里找子串 `105`，时间戳与随机 ID 偶尔含它），与本任务无关，已由 zeemen/starbuddy#192 修复并合入本分支；重跑通过。
- `DBMUT_FILTER=本人权利 db/tests/mutations.sh`：44 个变异全部被发现（受众列默认值、资格的年龄 / 月末 / 时区 / 本人、近期学生模式的来源 / 窗口 / 作废、
  三个家长主题与两类行过滤、导出受众变量、本人与家长互相借用和撤回、确认的年龄与超时、冷静期、执行时的绑定与账号核对、守卫、约束、读策略、
  列权限、导出包兑换）。
- 0088 替换了六个已有函数的函数体，原有变异里有 4 个按旧文本找模式（导出暂存“占用不再核绑定”，SIE-03“不核对发起人绑定”
  “撤回不限绑定”“下载凭据原文入库”），已改为按新文本 / 新位置（导出构建函数）找。相关组重跑：导出暂存 35、SIE（含 SIE-03）69、
  今日计划快照 30、删除覆盖 13、家长读自述 13、家长诉求 20、导出届别 4、攻击面 55、近期登录 13、认证 29、提醒计时 22，
  只有 `SIE-03 删除：守卫认函数属主 authz` 漏检——在干净的 main 上同样漏检（0069 起守卫对 authz 先走自己的分支，到不了
  `erasure_in_progress`），与本任务无关，已另起任务。全量 db-mutation（1251 个，单机约 4 小时）没有在本机跑完：按 `check.yml`，
  改迁移的 PR 合并前由人手动触发 scope=mutation。
- `bash db/tests/update-snapshots.sh`：授权快照多出 8 个函数（6 个授 BFF、2 个只属主）、发起人类型列对 BFF 的读权限、本人读策略。
- `make attack-surface-check`：scope.md 函数表 182 个与快照一致。
- `deploy/scripts/deploy-check.sh`：手册第 7c 步改为带 `--to 0087`、新增第 7d 步，副本演练改为六批，核对清单 3-7、4-12d、新增 4-12e 与变更记录。

## PR 2（BFF 路由）与 spec 的出入与说明
1. **路径**：spec 第三节第 2 条的 `POST /student/data/export`、`/student/data/erasure`（GET / POST）、`…/{request_id}/confirm`、`…/cancel`，
   另加 `POST /student/data/export/{export_job_id}/download`。spec 写“下载走现有一次性兑换”：兑换机制（库里暂存 0081、只占用写完才作废、
   最多 3 次）与家长共用一段代码（`redeem`），但家长的下载路径带 `student_id`、只给家长会话，所以本人另有一条路径。
2. **“不是学生会话”的 404**：路由 `auth = session`，加 `studentOnly404`（与家长诉求的 `guardianOnly404` 对称）：家长会话在请求体、CSRF、
   Origin、限流之前就得到与表外逐字节相同的 404。不满 14 周岁、出生年月为空、档案已删除在 handler 里 404（先问
   `platform.student_self_rights_eligible`，库函数再核一次，42501 也映射 404）。
3. **冲突不另设问题码**：本人发起时家长已有未结束的请求（PR 1 第 2 条的 23514）回现有的 409 `STATE_CONFLICT`。这条路由上 409 只有这一种含义
   （另一种是档案已删除，此时资格已失去、先 404），前端（PR 3）据此提示“已有一条删除申请在处理中”。没有新增问题码，`trust.v0.yaml` 的枚举不变。
4. **限流桶与家长同名**（`export.account.hour`、`export_download.account.hour`、`erasure.account.hour`、`trust_read.session.minute`）：
   按账号 / 会话计数，学生与家长各算各的，`config/auth.json` 不改。库里的每个学生 24 小时上限（导出 10 次、删除 5 次）与家长合计。
5. **查看与撤回不看年龄**（承接 PR 1 第 3 条）：不满 14 周岁且没有本人发起过的请求时，列表与表外同一个 404；有（发起后失去资格）照样列出，
   本人可以撤回。发起、确认、导出、下载都要求满 14 周岁。
6. **BFF 读不到发起人列**：0035 的列权限不给 BFF `requested_by`。本人的请求靠 0088 的读策略 `erasure_request_self_read`（本人发起、仍是本人账号）
   加显式的 `requested_by_kind = 'student'`。学生会话下没有别的读策略放行（家长的那条要求有效绑定）。
7. **家长端**：删除状态列表每条加 `initiator`（`guardian` / `student`，只是类型，不给账号），`cancel_reason` 枚举加 `self`、`account_inactive`
   （接口定义里抽成 `CancelReason`）。家长确认、撤回孩子本人的请求：库函数只认发起人，404；家长拿的确认凭据不是本会话对这条请求签发的，
   先在凭据核对处得到 403 `CONFIRMATION_REQUIRED`（家长本来就能在列表里看到这条，不算泄露存在性）。家长再发起回 409。
   前端白名单（`apps/web/src/trust/view.ts` 的 `CANCEL_REASONS`）仍不含两个新值，`enum-drift` 的“有意更窄”登记留到 PR 3。
   但洞察服务的禁用推断测试（`services/insight/tests/test_forbidden_inference_sie03.py::test_every_code_has_a_placeholder_mapping`）
   要求接口定义里的每个撤回原因在 `apps/web/src/shell/copy.ts` 的 `ERASURE_CANCEL_REASON` 都有占位键（映射缺了前端才可能去渲染原文），
   所以本 PR 先加两个占位（`data.cancel_reason.4`、`.5`，没有文案），文案随 PR 3 人写人审。第一次推送时漏了，CI 的 insight 组发现。
8. **日志**：本人操作记 `audit_event`（`self_export`、`self_export_download`、`self_erasure_request`、`self_erasure_confirm`、`self_erasure_cancel`）
   与账号摘要，不记凭据与账号原文。没有新增日志字段（`LOG_FIELDS` 与三个 Python 服务逐项相同，`audit_event` 已在清单里）。
9. **一处只在兑换时拦下的情形**：学生会话看不到家长发起的删除请求（RLS），所以家长那条已确认（冷静期中）时，本人导出在 BFF 这一层
   拦不住——导出任务照建（计入每个学生 24 小时 10 次），兑换时库里的占用函数（0088）查到已确认的删除请求，回 404。数据不会出去；
   代价是一次无用的导出任务和一个 404。要在发起时就拦，需要一个授给 BFF 的库函数回答“这个学生有没有已确认的删除请求”（迁移，必停），见待人确认第 5 条。

## 验证（PR 2）
- 全量 bff-test（`tests/*.test.ts`，一次性 Postgres）：通过。
- `tests/self-data-rights.integration.test.ts`（新）：9 个用例全部通过（开关关、家长会话与表外同一个 404（含缺 CSRF、错 Origin、坏 JSON）、
  不满 14 周岁与出生年月为空、本人导出与兑换（含本人自述、不含三个家长主题，家长导出口径不变）、删除全流程（幂等、错凭据、换会话、
  学生模式超过 10 分钟、冷静期内不能导出、本人撤回、撤回原因 self、留痕）、家长先发起时的冲突与看不到、失去资格后查看与撤回、日志）。
- `tests/route-matrix.integration.test.ts`：六条本人路由登记样例；授权矩阵加“家长会话与表外同一个 404”；阳性对照时 S 临时满 14 周岁；
  限流用不满 14 周岁的兄妹撞桶；跨用户 CSRF 的循环排除 studentOnly404（由矩阵里两个学生会话核对）。
- `tests/trust.integration.test.ts`（家长删除状态带 `initiator`）、`tests/trust-units.test.ts`（staging 设 `self_data_rights` 拒绝启动）、
  `tests/shell-openapi.test.ts`、`tests/mutation-anchors.test.ts` 通过。
- `BFFMUT_FILTER=本人权利： tests/mutations.sh`：新增 11 个变异全部被发现（多行原文要写 `\\n`，第一次写成真换行时两条被截断、变到了家长代码上，已改）；原有“诉求：去掉学生 404 守卫”的原文随 server.ts 改写。

## PR 3（前端“我的数据”页）与 spec 的出入与说明
1. **入口怎么知道“满 14 周岁”**：前端不推断年龄。学生壳的布局在开关 `self_data_rights` 打开时多请求一次本人删除申请列表
   （`GET /student/data/erasure`），200 才在入口行出现“我的数据”，404 不出现；开关关时不发这条请求（4-H“信任界面预留”验收不变）。
   代价是开关打开后学生每次翻页多一次 BFF 请求。没有改 `/me` 加资格字段：那要改 BFF 的会话接口，不在本 PR。
2. **页面**：`/s/{id}/data`（`src/trust/SelfDataPage.tsx`）。同一个本人列表 404 时整页 404，与不存在同一个结果；导出、删除两个面板与
   家长页共用（`DataPanels.tsx` 加 `self`，换成本人那一组 server action 与本人下载路由 `/s/{id}/data/download`）。
   发起后又失去资格（PR 2 第 5 条）时列表仍是 200，页面照样显示，导出按钮会得到 404 的提示；这种情形只在出生年月被改或账号停用时出现，没有另做。
3. **二次确认的“近期”提示**：学生没有验证码登录，`REAUTH_REQUIRED` 在本人页显示“请家长重新打开学生模式”（占位），不给“重新登录”链接。
4. **家长端**：每条删除申请带 `data-initiator`；孩子本人发起的标“孩子本人申请”（占位），不显示撤回按钮（只有本人能撤回，第六节 #3）。
   `initiator` 缺失（BFF 比前端旧）时按家长发起处理，撤回按钮照旧显示，不因部署先后丢掉家长的撤回。
5. **撤回原因白名单**：`view.ts` 的 `CANCEL_REASONS` 加 `self`、`account_inactive`；`services/bff/tests/enum-drift.integration.test.ts`
   去掉 PR 2 留下的子集例外，与库的取值一致。
6. **文案**：`copy.ts` 新增 `SELF_DATA`（入口、标题、导出与删除说明、家长知情说明、近期提示、列表标题）与 `DATA_RIGHTS.initiatorStudent`，
   一律 `{{TODO_COPY:…}}` 占位，人写人审（必停）。面向学生的“家长能看到删除申请和状态”对应第六节 #4 的默认。
7. **开关**：前端 `TRUST_FEATURES` 加 `self_data_rights`，不进 `STAGING_TRUST_FEATURES`（与 BFF 一致，第六节 #5）。
   端到端只在 trust-on 一套打开（前端与第二个 BFF）。
8. **e2e 的合成学生**：种子里的孩子都没有出生年月。本人用例临时给 GP 设 `2010-01-01`、结束时恢复（一次性测试库）；
   没有改种子：别的用例与库测试在 GP 上的行为不变。爬取用的 GT、S1 仍不满 14 周岁，`/s/{id}/data` 在爬取表里登记为 404 页。
9. **没有加前端变异**：页面结构（开关闸门在读会话前、404 整页、本人页两个面板都是 `self`、家长页本人申请不给撤回、本人下载路由的核对顺序）
   由 `tests/trust.test.ts` 的静态断言钉住；行为由 trust-on 的本人用例覆盖。

## 验证（PR 3）
- 前端：`tsc`（含 e2e 配置）、`npm test`（353 通过）。
- BFF：`enum-drift.integration.test.ts` 去掉子集例外后通过。
- 端到端（本地，`PW_CHROMIUM_EXECUTABLE` 指向云端会话预装的 Chromium）：trust-on、trust-off 两套 100 个用例，97 通过，含新的本人用例
  （不满 14 周岁无入口与 404 → 满 14 周岁后导出、一次性下载、申请、二次确认 → 家长端“孩子本人申请”无撤回、再申请冲突 → 本人撤回）。
  失败的 3 个是 trust-off 的 `@visual` 符号样张页截图（约 2% 像素不同）：本 PR 没有改这页，差异来自预装 Chromium 与锁定版本不配套；
  CI 的常规检查不跑 `@visual`。

## 待人确认
1. **0088 跟着 0085 等**（与 B06、B18 同一个问题，第六节 #6）：0085 要等审核台新镜像上线、在职 staff 至少两名才执行，0086–0088 只能跟着等。
2. **上面第 2 条的冲突口径**：默认按冲突做。另一种是允许本人与家长各有一条未结束的请求（改 0035 的唯一索引），先执行的那条让另一条失效。
3. **本人导出里“两边都给”的主题**：除三个家长主题外都给学生。`disputes`（异议）的行过滤是 `raised_by = 当前账号`，
   所以本人导出只含本人提出的异议、家长导出只含该家长提出的，不用改。需要人看的是：
   - `exams`（考试记录）含家长录入的成绩（带 `entered_by_role`）；
   - `subscriptions`（家庭订阅）是家庭的付费状态（档位、来源、状态、起止日期）。
   默认都给（是关于这个学生的客观记录）。如果要把订阅排除在本人导出之外，改清单受众即可（迁移内容变更，必停）。
4. **家长打开学生模式冒充本人**：第六节 #2 已按默认接受；PLT-01 学生独立登录上线后，`auth_session_recent_handoff` 换成近期输入 PIN。
5. **家长那条已确认时本人导出在发起时就拦**（上面 PR 2 第 9 条）：默认不拦（兑换时库里拦下，数据不出去）。如果要在发起时拦，
   加一个授给 BFF 的库函数（迁移，必停）。
6. **本人路由与家长共用限流桶**（PR 2 第 4 条）：默认共用（按账号计数，互不影响）。如果要给学生单独的阈值，在 `config/auth.json` 另加桶（必停）。
