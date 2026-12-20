# Gate 0 回放的计量经 BFF（w13 B06 ④）· 规格

状态：**已确认（2026-12-20）**：方案 B；第六节其余五条全部按推荐默认（每种作答模式 1 名、单列 `bff_slice.csv`、只做诊断会话、缺 BFF 依赖整段跳过并标 skipped、不标 NEEDS-HUMAN）。

## 一、来源与问题
- `specs/e2e-integration-sprint5/lessons.md` 设计要点 5：联调回放直接调学习服务内部接口（`/internal/v1/{diagnose,grade}`，复测经进程内写入服务），
  写入前的计量记录由 `learningtest.provision_meter` 以超级用户代建，所以 Gate 0 证据包里的“计量零新增”是**没有经过 BFF 的零**；
  真正的“消耗类请求带 usage_id 与幂等键、预留 → 结算 → 回滚”只由 `db-test`（70、78）与 `bff-test` 证明。
- `docs/gates/w13-debt-and-decisions.md` B06 ④：处理意见“BFF 学习写入路由稳定后回放改经 BFF”，目前“未变”。
- 现在 BFF 的学习写入路由已稳定：诊断会话（`POST …/diagnosis/sessions`、`/probe`、`/answer`，只收 aya、zhixing）、错题再练
  （`POST …/practice/{subject}/answer`、`/entries/{entry_id}/next`，开关 practice）、复测（`…/retest/{subject}/…`，开关 retest），
  都按 meteredCall / meter_practice 预留与结算。

## 二、关键约束（决定方案）
1. **BFF 没有“按指定题号批改”的路由**。现回放是固定脚本：每名学生按 `cohort.py` 的步骤对指定题目作答（三科 grade、道法过程诊断）。
   经 BFF 时题目由学习服务选（诊断会话自适应选题；再练、复测凭票据取题），学生只能“对这道题答对 / 答错”。
2. **语文（wenli）没有 BFF 诊断入口**；再练与复测按开关与学科白名单（`SUBJECTS` 含 chinese）开放，但需要先有错题条目。
3. 证据包与 `sample/` 逐字节比对（`test_e2e_cohort.py`，只豁免提交号与工作区状态）；回放整体改道会改变事件、节点、复测的全部计数。
4. 起 BFF 的做法已有：`starmap.py` 在一次性库上登记合成家长的 +999 号码与 `bff_app` 角色、起 BFF（短信捕获桩）并用真实会话登录。

## 三、方案
- **A. 整体改经 BFF**：20 名学生都登录，诊断走 BFF 诊断会话，批改走再练，复测走复测票据；作答模式从“对指定题作答”改成“按模式决定答对 / 答错”。
  证据包全部重生，节点与事件计数口径变；语文只能经再练（且要先有错题）。改动大，且削弱现在“三科同一学生模型”的确定性对账。
- **B. 增量：保留现回放做基线，另加一段“经 BFF 的计量切片”（推荐）**：
  在同一一次性库、同一学习服务上，取少量合成学生（建议每种作答模式 1 名，共 4–5 名，另建、不与基线 20 名混用），经 BFF 真实会话：
  1. 开始数学诊断会话（预留 diagnosis_full）→ 走完探针与作答 → 会话结束结算；同一幂等键重发 → 重放、不新增；
  2. 开始后放弃一个会话 → 预留释放（不扣）；
  3. 若开关 practice / retest 在联调栈可开：做一题再练（meter_practice 计次）并重发同键 → 不重复计次。
  新增断言 `metering_via_bff` 写进 `checks.json`：本切片学生的 `usage_reservation` / `usage_ledger` / `practice_log` 增量与调用一一对应
  （结算数 = 完成会话数，释放数 = 放弃数，重放零新增），基线 20 名的“计量零新增”照旧（并改写说明：零是基线回放不经 BFF，经 BFF 的一段另见此断言）。
  证据包只多一项检查与说明，事件、节点、复测计数不变（切片学生不进 `students.csv` / `events.csv`，或单列一节，见第六节 3）。
- **C. 不改回放，只改文档**：把 B06 ④ 记成“维持现状，计量幂等证据 = db-test 70/78 + bff-test”，关闭该项。

## 四、方案 B 的范围
- `tools/e2e-cohort/e2e_cohort/`：新 `bff_slice.py`（起 BFF、登记合成号码、登录、按脚本调 BFF 路由；复用 `starmap.py` 的进程组与清理做法，
  抽公共部分时不改截图行为）；`runner.py` 串在基线回放与断言之后；`checks.py` 加 `metering_via_bff`；`evidence.py` 输出新检查。
- 反例：切片里故意去掉一次结算 / 同键重发换新键时断言能发现（与现有反例同一套做法）。
- `sample/` 重生（只多一项检查与说明）；`docs/gates/gate-0-evidence.md` 取证后附注、w13 B06 ④ 状态、lessons 设计要点 5 更新。
- 依赖：`services/bff` 的 `npm ci`（`e2e-cohort` 目标现在只在截图时需要它；改后联调本身就需要，缺依赖时按现规则跳过 / 严格模式失败）。

## 五、不做
- 不改计量函数、BFF 路由与学习服务（只调用）；不改迁移与契约；不碰生产；只用合成数据（+999 号码、一次性库）。
- 不把基线回放改道（方案 A 不做，除非第六节选 A）。

## 六、待人确认
1. 选方案：**B（推荐）** / A / C。
2. 切片规模：每种作答模式 1 名（4–5 名，推荐）还是只 2 名（完成 + 放弃）。
3. 切片学生进不进 `students.csv` / `events.csv`：**不进，单列 `bff_slice.csv`（推荐）**，还是并入（会改基线计数）。
4. 再练与复测进不进切片：**只做诊断会话（推荐，开关在联调栈上不需另配）**，还是连再练、复测（需在联调栈开 practice / retest 开关并造错题条目）。
5. `e2e-cohort` 目标因此需要 BFF 依赖：缺依赖时**整段跳过并在 checks.json 标 skipped（推荐）**，还是让整个目标跳过。
6. 是否需要 `[NEEDS-HUMAN]`：本任务只调用计量、不改计量逻辑；建议**不标**，但它新增了计量相关的证据断言，若要求按“计量逻辑”处理则标。
