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
4. **学习服务的计数**：`engine.stats` 是进程内计数，不是 Prometheus 指标。spec 写的“按原因计数”目前只有这一处。
   默认不新增指标：PR 2 在洞察服务侧加 `slip_practice_failed` 计数。

## 校验

- `make db-test`：通过（含 79zzg，4219 项断言）。
- `make contract-test`、`make contract-mutation`：通过（367 个变异全部被发现，learning-internal v1 66 个）。
- 学习服务：test_mastery_api / test_mastery_db / test_retest_service / test_retest_pure / test_mastery_store 共 141 项通过。
- `make mastery-mutation`（纯函数 104、库上 72）、`make retest-mutation`（纯函数 34、库上 43）：全部被发现。
- `DBMUT_FILTER=失误练习 make db-mutation`：4 个全部被发现。洞察服务 `tests/test_kge04_db.py` 11 项通过。
- `deploy/tests/test_runbooks.py`：23 项通过。
