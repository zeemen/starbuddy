# B22 · BFF 进程内状态落库 · 规格草稿

- 状态：**已确认（2026-12-15，用户“五条按默认，先推 spec PR”）**：第五节五条都按默认；规格 PR 合并后从 PR 1 开始实现，每个实现 PR 首行 `[NEEDS-HUMAN]`。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` B22（阻断级，“pilot 前须落库或换存储”）；
  - `specs/launch-test-2026/plan-from-1203.md` 第五节第 3 条；
  - `docs/gates/human-checklist.md` 2026-12-15 更新 P1。
  - 用户 2026-12-15 选“B22 进程内状态落库 spec”。
- **依据**：
  - `specs/unified-shell-sprint4/lessons.md`（需要的 db 变更、待人确认 H4）；
  - `specs/sie-03-dispute-reconcile/lessons.md`（PR③ 删除确认、导出暂存）；
  - 迁移 0029（会话）、0035（删除与导出）、0063（留存清理）；
  - CLAUDE.md 规则 2、5、8、9、13。
- **必停项判断**：
  - 三处都要新增库函数或表（迁移），并授权给 BFF（权限），实现 PR 首行 `[NEEDS-HUMAN]`；
  - 迁移只写草稿，由人先在副本演练再执行；
  - 导出暂存若选对象存储，属新增存储服务，同样必停（第五节第 3 条）。

## 一、现状（2026-12-15 核对 main）
B22 原列四处进程内状态。洞察服务的异议幂等已在 zeemen/starbuddy#135 改为持久表，剩下三处都在 BFF：

| # | 状态 | 代码 | 现在怎么记 | 多实例或重启的后果 | 现在的兜底 |
|---|---|---|---|---|---|
| 1 | 连续使用提醒计时（学生连续用了多少分钟） | `services/bff/src/shell/rest.ts` `MemoryRestStore` | 进程内 Map，键是会话令牌的带密钥 HMAC，存 `since`、`last` 两个时间戳 | 各实例各记各的，提醒可能晚出现；重启从头计 | dev / test 以外，没声明单实例部署就不启用提醒（`rest_reminder_disabled` 告警，`main.ts`） |
| 2 | 删除二次确认要求的“近期登录”（10 分钟内经验证码登录过） | `services/bff/src/trust/proof.ts` `RecentLogins` | 登录成功时（`http/routes.ts`）记进程内 Map | 换实例或重启后一律算“不是近期登录”，要求重新登录 | 从严，不会误放行，只是多要一次登录 |
| 3 | 导出包暂存（库函数一次性返回整包与下载凭据，下载前要暂存） | `services/bff/src/trust/exports.ts` `MemoryExportStore` | 进程内 Map，键是凭据的 sha256，最长 1 小时，有条数与字节上限，占用—提交—释放三步兑换 | 只有发起导出的实例能兑换；重启后凭据作废，家长要重新导出 | 无（多实例时兑换会随机 404） |

另外核对到两点：
- **第 2 处不需要新加列**。近期登录就是“这个会话是经验证码签发的，签发时间在 10 分钟内”。`platform.auth_session` 已有 `origin` 与 `created_at`（0029），BFF 记录登录时刻的位置正好是会话签发处。缺的只是一个只读函数：0029 的 `auth_session_resolve` 不返回签发时间，BFF 又读不到会话表。
- **第 3 处的整包只在库函数返回时出现一次**：`platform.export_student_data` 返回整包与凭据，库里只存凭据的 sha256。所以要么把包存起来（库表或对象存储），要么改成下载时按凭据重新生成。

## 二、默认做法
三处分三个实现 PR，每个 PR 一份迁移草稿加 BFF 改动，互不依赖，按风险从低到高排。

1. **PR 1 · 近期登录查会话签发时间**（只读函数，不加列）
   - 新函数 `platform.auth_session_recent_login(p_token text, p_window interval) RETURNS boolean`：
     - 属主 `starbuddy_authz`，`SECURITY DEFINER`，只授 BFF 角色；
     - 会话有效（未撤销、未过期、未闲置超时、账号 active，口径同 `auth_session_resolve`），`origin = 'otp'`，且 `created_at > auth_now() - p_window`，返回 true；其他一律 false，不区分原因；
     - 时钟用 `platform.auth_now()`，与会话其他函数一致；
     - 不更新 `last_seen_at`（纯读）。
   - BFF：`RecentLogins` 换成调这个函数，窗口沿用 `REAUTH_WINDOW_MS`（10 分钟）。登录处不再记录。删掉进程内 Map。
   - 行为变化：换实例、重启后，10 分钟内登录过的家长不再被要求重新登录。从严的方向不变，`guardian_handoff` 会话（学生模式）一律不算。
2. **PR 2 · 连续使用提醒计时落库**
   - `platform.auth_session` 加两列：`rest_since timestamptz`、`rest_last timestamptz`，可空，旧会话为空即“从头计”。
   - 新函数，都只授 BFF，属主 `starbuddy_authz`：
     - `platform.auth_session_rest_touch(p_token text, p_break interval) RETURNS TABLE (since timestamptz, now timestamptz)`；
     - `platform.auth_session_rest_ack(p_token text) RETURNS timestamptz`。
   - 规则照搬 `rest.ts` 的 `restState`：两次请求之间停了 ≥ 建议休息分钟数，或学生点了“知道了”，就从头计；否则累计。
     - 规则阈值（连续分钟数、休息分钟数）仍由 BFF 配置传入；
     - 库里只存两个时间戳。
   - 只对学生会话（`guardian_handoff`）生效；家长会话调用返回空。
   - BFF：`MemoryRestStore` 换成库实现，删掉 `rest_reminder.single_instance` 开关和启动告警。多实例、重启都一致。
   - 0063 留存清理按会话整行删，新列随之清掉，不用另加清理。两个时间戳不是关于学生的陈述，也不进画像（规则 11、12）。
3. **PR 3 · 导出包暂存落库**（默认库表，第五节第 3 条可改）
   - 新表 `platform.export_package`：
     - 列：`download_ref_digest bytea PRIMARY KEY`（同 `export_job` 的摘要）、`export_job_id`、`student_id`、`account_id`、
       `body bytea`（整包，大小上限沿用 8 MB）、`expires_at`（取 min(1 小时, 任务 expires_at)）、`attempts`、`claim_seq`、`claim_until`；
     - 只授 BFF 经函数访问，不给表的直接读写权限。
   - 三个函数照搬 `MemoryExportStore` 的语义：
     - `export_package_put`：总条数、总字节上限在函数里核对，超了返回 false，调用方回 503；
     - `export_package_claim`：凭据、任务、学生、账号都对上、未过期、没有有效占用、次数未满（3 次），才返回包与占用序号；
     - `export_package_finish(digest, claim_seq, committed boolean)`：提交即作废；释放则解除占用，次数用完时作废。
   - **随删除与解绑清掉**：
     - 表进 0035 个人层表清单，删除执行时按学生删；
     - 家长解除绑定时，按学生加账号删（对应现在的 `purgeStudent`）；
     - 0063 留存清理加一条“过期即删”。
   - 公共层与个人层分离（规则 13）：这张表只放这个学生自己的导出包，不进任何公共层，不做统计。
   - BFF：`MemoryExportStore` 换成库实现，接口 `ExportStore` 不变，下载路由不动。
4. **测试**：
   - 每个 PR 有库测试（迁移 up / down、权限只授 BFF、函数各分支），以及 BFF 单测与现有路由测试换实现后照过；
   - 多实例一致性：两个 BFF 实例共用一个测试库，A 实例登录、B 实例删除确认通过；A 实例导出、B 实例兑换成功；A、B 交替请求，提醒计时连续；
   - RLS 与权限变更按规则 5 附测试；
   - 变异：每个 PR 几条关键规则改坏，测试要能发现；
   - `make check` 与 `make db-test` 通过。

## 三、不做
- 洞察服务异议幂等：已在 zeemen/starbuddy#135 落库。
- 分学科闸门的计数（`subject-gate.ts`）与限流计数：本来就按实例计，多实例时口径另定，不在 B22 原列四处之内。
- 对象存储接入：只在第五节第 3 条选了对象存储时另起，必停。
- 改提醒阈值、删除确认窗口、导出包上限这些数值：沿用现值。

## 四、验收
- 三个 PR 各自合并后，对应的进程内 Map 删除，`main.ts` 不再有 `rest_reminder_disabled` 告警，lessons 与 w13 文档 B22 标为完成。
- 多实例一致性测试通过；迁移在副本上演练 up / down 通过（由人执行）。

## 五、待人确认（括号里是默认）
1. **近期登录用会话签发时间**：经验证码签发、10 分钟内的会话算近期登录（默认）；还是另加“最近一次验证码登录时刻”列（同一账号多会话时更细，但要加列）。
2. **提醒计时只对学生会话**（默认）；家长会话是否也要提醒。
3. **导出包暂存放哪**：
   - （默认）库表 `platform.export_package`，不新增服务，包最长存 1 小时，随删除与解绑清掉；
   - 对象存储：新增存储服务，必停，要先定云厂商与驻留（ADR 09、10）；
   - 不暂存：下载时按凭据在库里重新生成。不存第二份，但包的内容变成“下载那一刻”，与“导出那一刻”可能不同。
4. **三个 PR 的顺序**：PR 1 → PR 2 → PR 3（默认，按风险从低到高）；或先做提醒计时（来源写明“pilot 前必须完成”）。
5. **迁移编号**：按合并时的下一个空号（现在 main 最新是 0078）。
