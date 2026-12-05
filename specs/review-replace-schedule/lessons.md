# review-replace 接入调度器 · 实现记录

规格：`spec.md`（2026-12-05 用户经菜单选项确认，第九节五条均按默认）。一个 PR，不写 `[NEEDS-HUMAN]`（第九节 #4）。

## 一、实现要点

1. **白名单**：`services/scheduler/scheduler/config.py` 的 learning 身份子命令加 `review-replace`。
   - 配置校验只核对子命令名（`args[0]`），参数只按字符集核对；“不带 `--since`、不带 `--subject`”靠合成时间表的快照测试与变异保证，
     与 `metrics --all --skip persistence` 的做法相同。
   - learning 身份登记的附加变量前缀 `LEARNING_MASTERY_CONFIG_*` 对 `review-replace` 也合法（身份级白名单），所以“`review-replace`
     声明掌握配置”不会被配置校验拒绝；合成时间表不声明，测试与变异核对它没有附加变量、子进程环境里也没有掌握配置。
2. **合成时间表**：`every 10m`，`args: [review-replace]`。
3. **签字骨架**：加一项，`schedule` 留空；签字配置说明第 8 节加一段（只填频率，不填就要运维手动跑）。
4. **手册**：首次部署手册 `migration_0066` 一行、核对表 `migration_0066` 与 `schedule.signed.yaml` 两行、开关矩阵 `review_console` 说明同步。
   staging 调度器容器本来就有 learning 身份的两个变量（`mastery-sweep` 在用），`review-replace` 不声明附加变量，`deploy/tests` 的
   “任务声明的变量都设好”检查不受影响。

## 二、测试

- `test_config.py`：合成时间表快照加 `review-replace`（`every 10m`、learning、`learning.jobs`）；参数恰好是 `("review-replace",)`、
  无附加变量、不补跑；身份白名单快照；拒绝：改成 `admission-recompute`、换 scheduler / insight 身份、启动补跑、`LEARNING_ADAPTER_*`、带注入字符的参数。
- `test_runner.py`：`--dry-run` 计划数 13 → 14；`review-replace` 子进程环境只有基础变量与 learning 身份的两个变量，没有掌握配置。
- `test_db_e2e.py::test_review_replace`：一次性库上造一条由教研账号经真实领取、结案函数以 `upheld` 结案的待复核判分（`seed_resolved_review`，
  作答与题目沿用 `seed_answer`），不传掌握配置跑 `--once review-replace`：写出一条不需复核、来源是该任务、置信度照抄的判分并取代原判分；
  第二轮不再写。
- 变异（`services/scheduler/scripts/mutations.py`）：纯函数组新增 7 条（不放行、连带放行准入重算、调度器身份也放行、频率、带 `--since`、
  只跑一科、带掌握配置），库上组新增 1 条（任务调起的是掌握对账）。

## 三、结果

- `make scheduler-test` 265 项通过；`make scheduler-mutation` 纯函数组 109 条、库上组 12 条全部被发现。
- `make check-fast`、`make deploy-check` 通过。`make check` 全量交给 CI。

## 待人确认

（无新增。staging 的频率由人在签字时间表里填写。）
