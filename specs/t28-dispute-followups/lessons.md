# T28 异议的两个尾巴：lessons

## PR 1（2026-12-19）：库、契约与学习服务——新增任务原因 `slip_followup`

做了什么：
- **迁移 0090 草稿**：`platform.retest_task.reason` 的 CHECK 多一个值 `slip_followup`，加列注释。down 遇到这类行（不论开着还是已关闭）就中止并报出条数，
  由人处理后再回滚。库测试 `db/tests/79zzg_retest_slip_followup.sql`：
  - 枚举正好是旧的六个值加新值；
  - 不带轮次、不引用掌握记录；
  - 每单元最多一条开着的；
  - 撤销后可再建；
  - 原因建好后不能改。

  库变异 4 个（`DBMUT_FILTER=失误练习`）。部署手册 3.2、3.3、4.4 第 7f 步，核对清单 3-7、4-12g 已同步。
- **learning-internal 1.2.0 候选**：
  - `VerificationRequest.reason` 由常量改为枚举 `[verify_self_report, slip_followup]`，`slip_followup` 时 `item_count` 必须为 1（schema 用 if / then）。
  - `/cancel` 两种原因都撤。
  - `info.x-signoff` 仍记 1.1.0，新增 `info.x-candidate`，写明版本与开关。
  - 契约检查核对签字记录不被改写、候选标记写了开关、原因枚举不多不少。
  - 新增反例 5 个；变异 10 个，其中 1 个替换旧的“去掉原因常量”。
- **学习服务**：
  - `schedule_verification` 收 `slip_followup`，只建任务、不改掌握，按异议幂等。
  - 任务 ID 在原算法的输入后面加 `|slip_followup`；`verify_self_report` 的算法不变，已建的任务 ID 不受影响。
  - 同一单元已有开着的同原因任务时返回那一条。
  - 撤销两种都撤。计数分开记：`verification_*` 与 `slip_practice_*`。
  - 掌握重算不碰它：`REPLAY_REASONS` 不含它。全量重算挑单元、对账挑学生时，和 `verify_self_report` 一样排除它（`DISPUTE_REASONS`）。
  - 复测列表的处理：
    - `PURPOSE = practice`；
    - `KIND = retest`；
    - 用本任务票据做满 1 道有判分的作答就算做完（`SLIP_ITEMS = 1`，不看 `verify_items_per_task`）。
  - 前端 DOM 泄露检查加上 `slip_followup`。
- **候选开关**：学习服务签字前只在 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1` 时接受 `slip_followup`，否则 400 `INVALID_REQUEST`。
  撤销不受开关限制。staging 带这个开关拒绝启动（`learning/config.py`），所以签字前 staging 不会有这类任务。

## PR 2（2026-12-20）：洞察服务——“那次只是失误”建练习、跟着异议收尾

做了什么（只改洞察服务，不改迁移、契约、判断模板、禁用词表与可见范围）：
- **提出时建**：`raise_dispute` 的 `one_off_slip`，判断是节点判断（`target_type = node`、有学科、`value.level` 是字符串）时，
  在写异议的同一事务里经 `VerificationScheduler.practice` 调学习服务 `/internal/v1/verification`（`reason = slip_followup`、`item_count = 1`）。
  - 只在本事务新建的异议上建（`created_at = now()`）。同一人对同一判断的未结束异议原样返回，不再调学习服务。
  - 考试类等非节点判断照旧只记录，不调学习服务。
  - 建不成（409 单元不可用、400 候选开关没开、5xx、超时、连接错误、未配置学习服务）：异议照记、照常回 200，只计数 `slip_practice_failed`。
  - 建成之后本事务失败：和“我其实会”一样补偿撤销，计数 `slip_practice_cancelled` / `slip_practice_cancel_failed`。
- **收尾时撤**：本人撤回、定时清理拒绝（判断终结、过期或不再对学生可见）、观察期满结案，三种都在**事务提交之后**撤销还开着的练习。
  - 任务 ID 不存（0032 不许 `one_off_slip` 带任务引用）：按同一异议与单元再调一次 `/verification` 取回（按任务 ID 幂等，已关闭的原样返回），再调 `/cancel`（只撤 open 的）。
  - 撤销失败只计数 `slip_practice_cancel_failed`，不影响已提交的结案。
  - 同一学生同一单元还有别的未结束“那次只是失误”异议时不撤：学习服务每单元每种原因只开一条，那道练习可能是共用的。
  - `sweep_disputes` 新增可选参数 `scheduler`，不给时只结案不撤。目前它没有接进命令行（`jobs_cli` 没有调它），接入时要把学习服务调度器传进来（见待人确认 6）。
- **对外不变**：洞察服务契约、`next_step = observe_followups`、响应形状都不改，也不对学生说“给你安排了一道练习”。没有新增任何文本，不涉及“粗心”等措辞。
- 变异测试脚本加了 `INSIGHTMUT_FILTER`（只跑名字含某段文字的变异，对照照跑全部），CI 不设。

## PR 3（2026-12-20）[NEEDS-HUMAN]：迁移 0091——“我其实会”冲突结案

背景：验证结果低于判断所述时，学生的异议不成立，原判断也按常规生命周期推翻（refuted）。0032 的流转表里“验证中”只能到
resolved_supported（要求判断已推翻、结论码 `verification_supported`）或 resolved_unsupported（要求判断成立、结论码
`verification_not_supported`），两条都不对，异议只能一直停在验证中，`sweep_disputes` 每轮计一次 `i_know_stuck`（SIE-03 偏离 1）。

做了什么：
- **迁移 0091 草稿**（`db/migrations/0091_insight__dispute_below_claim.{up,down}.sql`，人执行）：
  - `insight.dispute_step_allowed` 加一行 `i_know: verifying → resolved_unsupported`，结论码 `verification_below_claim`；其余 16 行、IMMUTABLE、固定 search_path 与授权不变。
  - `insight.dispute_guard()` 换成按结论码核对判断状态：`verification_not_supported` 仍要求判断 established；`verification_below_claim` 要求判断 refuted。守卫的其余部分与 0072 逐字相同。
  - 不改表、权限与已有数据。down 发现有按 `verification_below_claim` 结案的异议就中止（check_violation，报条数），没有就把两个函数换回 0032 / 0072 的版本（与原文逐字核对过）。
- **洞察服务**：`sweep_disputes` 遇到“我其实会”在验证中、判断已 refuted 时，在保存点里改成 resolved_unsupported + `verification_below_claim`，计 `i_know_below_claim`。
  - 库里还没执行 0091 时守卫拒绝（23514）：保存点回滚，只计 `i_know_stuck`，整轮清理不回滚，所以服务和迁移不受部署先后约束。
  - 判断撤回（withdrawn）、仍待验证等其他情况照旧计 `i_know_stuck`，不结案（见待人确认 8）。
  - `dispute.STEPS` 同步加这一行；单元测试改成核对“最新定义流转表的迁移”（0032 与 0091），并核对 0091 down 恢复的正好是 0032 的 16 行。
- **对外不变**：契约、BFF、前端都不改。异议列表只显示状态码（resolved_unsupported 早已有占位文案键），结论码不显示（`apps/web/src/trust/view.ts`），所以这条终点对学生、家长没有新文本。
- 部署手册：3.2 副本演练改为九批；3.3 第 2 步说明 0091 不随首批；4.4 新增第 7g 步（plan / up / 核对 / 回滚 `down --to 0090`），第 7f 步改为带 `--to 0090`；核对清单新增 4-12h。
- 洞察服务的异议定时清理目前没有接进命令行（待人确认 6），所以执行 0091 后不会自动出现这类结案，要等清理有了定时入口。

## 待人确认（每条都有默认，按默认做了）

1. **内部契约的候选开关**：learning-internal 不按请求选版本，学习服务只有一份契约文件，所以候选门槛放在服务端的取值检查上。
   - 默认：复用插件契约的开关 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT`。staging 已经禁止这个开关，也已登记在 `deploy/flags/staging.yaml` 的 dev_only。
   - 备选：另起一个专用开关。缺点是要多登记一处，还要新写 staging 禁用的检查。
   - 签字后要做的事：
     - `x-signoff` 改成 1.2.0；
     - 删掉 `x-candidate` 与 `mastery_routes.CANDIDATE_REASONS` 的门槛；
     - `check_contract.py` 的 `INTERNAL_V1_SIGNED` 改成 1.2.0。
2. **月度计划（0054）的“到期复测任务”计数**按所有开着的任务算，会算进 `slip_followup`。默认就这样：它对学生就是一道复测，不单独排除。
3. **PR 2 撤销练习任务时怎么拿到任务 ID**（spec 第三节 PR 2 写“由异议 ID 与单元复算”）：
   - 任务 ID 的算法（命名空间与输入）只在学习服务里。洞察服务要复算，就得复制这个常量，两边各存一份。
   - 默认（PR 2 时再定）：洞察服务按同一异议与单元再调一次 `/verification`（按 ID 幂等，已关闭的也原样返回），拿到 ID 后再撤，不复制常量。
   - 缺点：如果当初建任务失败了，这次会先建一条再撤掉。
   - 备选：把算法写进契约描述，两边按同一规则复算。
   - PR 2 按默认做了。另一个缺点：当初没建出自己的任务、而是复用了同单元别的异议开着的那条时，取回的是那一条。
     PR 2 用“同单元还有别的未结束异议就不撤”挡住了常见情况；剩下的情况只是少一道练习。
4. **学习服务的计数**：`engine.stats` 是进程内计数，不是 Prometheus 指标。spec 写的“按原因计数”目前只有这一处。
   默认不新增指标：PR 2 在洞察服务侧加 `slip_practice_failed` 计数。

5. **staging 在签字前每条“那次只是失误”都会计一次 `slip_practice_failed`**：学习服务没开候选开关时回 400，按失败计数，异议照记；
   收尾时取回任务 ID 也会 400，计一次 `slip_practice_cancel_failed`。默认接受这个噪声，签字去掉门槛后自然消失。
   备选：洞察服务另加开关，签字前不调。
6. **`sweep_disputes` 还没有定时入口**：PR 2 之前就没有接进 `jobs_cli`。接入时要把学习服务调度器传进来，否则只结案不撤练习。
   默认不在本 PR 接入（不扩大范围），记在这里。
   （2026-12-20 已接：命令行 `insight.jobs disputes` 与调度器任务 `disputes`，见 specs/sie-dispute-sweep-job。调度器拿不到学习服务令牌，
   它起的这一轮只结案、不撤练习；本机命令行配了学习服务时会撤。）
7. **“我其实会”撤回时仍不撤验证任务**（3c 的口径不变）；PR 2 只给“那次只是失误”加了撤销。是否也给 `i_know` 撤回加上，留给人定。

8. **判断被撤回（withdrawn）时验证中的“我其实会”**：PR 3 只给判断已推翻（refuted）的情况加了结案，0091 的守卫也只放行 refuted。
   判断被撤回（例如家长删除了依据）时异议仍停在验证中、每轮计 `i_know_stuck`，这是 PR 3 之前就有的行为。
   默认维持（不扩大范围）；备选是按“判断不再可见”拒绝（`rejected` + `claim_no_longer_visible`，0032 已有这条流转），同时要撤验证任务。
9. **0091 的回滚遇到已有 `verification_below_claim` 结案时**：默认中止，由人决定怎么处理这些行（例如改回验证中）后再回滚；down 脚本不改数据。

## 校验

- `make db-test`：通过（含 79zzg，4219 项断言）。
- `make contract-test`、`make contract-mutation`：通过（367 个变异全部被发现，learning-internal v1 66 个）。
- 学习服务：test_mastery_api / test_mastery_db / test_retest_service / test_retest_pure / test_mastery_store 共 141 项通过。
- `make mastery-mutation`（纯函数 104、库上 72）、`make retest-mutation`（纯函数 34、库上 43）：全部被发现。
- `DBMUT_FILTER=失误练习 make db-mutation`：4 个全部被发现。洞察服务 `tests/test_kge04_db.py` 11 项通过。
- `deploy/tests/test_runbooks.py`：23 项通过。
