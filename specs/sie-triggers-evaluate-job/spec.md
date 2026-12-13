# 触发规则定时评估（字段字典 `through.g9.interventions`）· 规格草稿

- 状态：**第七节五条已确认**（2026-12-13 用户经菜单确认，全部按默认）。实现 PR 不标 `[NEEDS-HUMAN]`，等本规格合并后再做。
- 来源：2026-12-13 字段字典只读盘点。字典 `through.g9.interventions` 的注释写着“触发规则的评估与下发已有库函数，但还没有接进任何
  定时任务或命令，所以还没有在采”。做法沿用 #158（预测）、#160（对账）：把已有的库函数接进 `insight.jobs` 和调度器。
- 依据：
  - SIE V1.1 第七章（触发规则：提醒、证据化鼓励、降负）、第九章（intervention_log）；
  - 迁移 0033 的头注释：签字前只能是建议，只有洞察服务写，学科服务可读，学生、家长看不到；
  - `specs/sie-03-dispute-reconcile` 的 lessons.md“触发规则 v1”一节；
  - CLAUDE.md 规则 11（判断先于展示）、规则 12（不推断）。
- **必停项判断**：本规格只接“评估”（写建议），不接“下发”。
  - 不改迁移、契约、判断模板、规则参数、可见范围。
  - 建议只对 Agent 可见。眼下也没有任何服务读它（见第一节），学生、家长看不到任何变化。
  - 所以实现 PR **不标** `[NEEDS-HUMAN]`（第七节第 5 条，已确认）。

## 一、现状（2026-12-13 只读核对，以 origin/main `34e1317` 为准）

- **评估**：`Sie03Store.evaluate_triggers(student, params)`（`services/insight/insight/store_sie03.py`）在一个事务里完成，并取学生锁。
  - 读该学生成立、假设且未过期的判断，近 `encourage_lookback_days` 天的判断流转，最近一次活动时间
    （`insight.behavior_event` 的 session_start 与 `platform.attempt`），以及“连错后退出”事件。
  - 按 `triggers.evaluate` 出建议，规则有三族：
    - 提醒 `reminder.review_due`：节点判断 `review_due_within_days` 天内到期；
    - 证据化鼓励 `encourage.progress`：窗口内升为成立、现在仍成立；
    - 降负 `reduce_load.break` / `reduce_load.exit_after_errors`：引用中圈指标判断（`reduce_load_metric_keys`）。
  - `dedup_days` 天内同规则、同动作、同判断集合的建议不重复写。
  - 写入前用 `check_suggestions` 再核一次，库里 0033 的守卫再核第三次：所引判断必须是同一学生、未过期、成立或假设。
  - 写入 `insight.intervention_log`，`status = suggested`，并记下 `params_version`。
- **下发**：`dispatch_triggers` 把 suggested 改成 dispatched。
  - 要求配置已签字，且 `insight.intervention_rule_signoff` 有同规则、同参数版本的登记。这张表没有任何应用角色能写，默认为空。
  - 下发时还要编排层给的 `result_ref`（计划任务引用），**编排层目前没有这一步**。
- **调用方**：两者都没有。`jobs.evaluate_triggers` / `jobs.dispatch_triggers` 只在测试里调用。
- **读取方**：0033 授学习服务只读，但学习服务（编排层、今日计划）里**没有读 `insight.intervention_log` 的代码**。
  所以即使接上评估，建议也只是落库，没有任何界面或计划会用到它。
- **权限**：`starbuddy_insight` 已能写 `insight.intervention_log`、读判断与流转（0033、0010），也能读 `behavior_event` 和 `platform.attempt`。**不需要迁移。**
- **保留期**：`intervention_log` 只追加，只随整档删除（0035）删除；0063 的保留期清理不包括它（见第七节第 4 条）。

## 二、目标

每天对每个学生评估一次触发规则，把建议写进 `insight.intervention_log`。规则签字、编排层接上读取之后，下发才有东西可发。

## 三、方案（默认：洞察服务定时任务，与 #158、#160 同一做法）

1. **新子命令** `python -m insight.jobs triggers (--student … | --all) [--limit N]`：
   - `--all` 取“有成立或假设、未过期判断的全部学生”，照样先过 `processing.keep_allowed`。
   - `--limit` 是本次最多处理的学生数（1–100000），超出时输出 `truncated`。
   - 逐个学生调 `jobs.evaluate_triggers`，不改评估逻辑、规则参数和去重。
   - 计数：
     - `students`：处理的学生数；
     - `suggestions`：按规则键分项的新增建议条数，例如 `reminder.review_due: 3`；
     - `failed`：某个学生被核对拒收的次数，即 `check_suggestions` 的 `ValueError` 或库守卫的 `CheckViolationError`。
       拒收时该学生整笔回滚，继续处理下一个；有拒收时退出码 1（与周报 `failed` 同一口径）。
   - 输出只有计数，不带学生 ID 与判断 ID。
2. **配置**：读 `INSIGHT_SIE03`（规则参数在 `triggers` 段），test 以外必须设，合成占位只允许 test。
   评估不要求签字（只写建议），下发才要求，与库函数现有行为一致。
3. **不接下发**：`dispatch_triggers` 不进命令行，也不进调度器（第四节）。
4. **调度**：
   - 调度器给 `insight` 身份放行 `triggers`，附加变量沿用 `INSIGHT_SIE03`；
   - 合成时间表默认每天一次（`daily 04:50`），排在到期扫描 `sweep`（02:30）与中圈指标 `metrics`（03:20）之后，让评估读到当天的判断状态；
   - 签字骨架里频率留空，由人填。
5. **测试**（合成数据）：
   - 库上测试：
     - 提醒、鼓励、降负各出一条；
     - 再跑一次在 `dedup_days` 内不重复；
     - 只处理点名的学生；
     - 引用的判断已终结时不写；
     - 被处理判据滤掉的学生不处理；
     - `--limit` 截断；
   - 命令行测试：只输出计数；test 以外必须设 `INSIGHT_SIE03`；有拒收时退出码 1；
   - 调度器配置测试；
   - 变异测试覆盖上面每条判断。
6. **字段字典**：`through.g9.interventions` 仍是 planned（没有读取方，学生、家长看不到）。只把注释改成“评估已接定时任务，频率待签；
   下发要等规则签字与编排层读取”。字典只改注释，不改可见范围。

## 四、不做

- 不接下发（`dispatch_triggers`）：规则参数没签字（`intervention_rule_signoff` 为空），编排层也没有给 `result_ref` 的那一步。
- 不让学习服务（编排层、今日计划）读建议：这会改变今日计划的内容，另立任务包。
- 不改规则、参数、去重天数、动作编码，不加保留期（要迁移，必停）。
- 不改字段字典的状态与可见范围。

## 五、验收

- [ ] 合成库：一个学生有一条 3 天内到期的节点判断，跑 `triggers --all` 写一条 `reminder.review_due` 建议；当天再跑不重复。
- [ ] 有窗口内升为成立的节点判断时写 `encourage.progress`；有中圈指标判断、且中断超过 `break_days` 时写 `reduce_load.break` 的三个动作。
- [ ] 建议全部是 suggested，没有一条 dispatched；`intervention_rule_signoff` 不被读写。
- [ ] 输出不含任何 UUID；拒收时退出码 1，其余学生照常处理。
- [ ] `make check` 通过；新增变异全部被拦下。

## 六、PR 拆分

只开一个实现 PR，内容包括：子命令、`jobs.evaluate_students`（循环与计数）、调度器放行、骨架加一项、字典注释、测试、部署手册，
并在本目录写 `lessons.md`。

## 七、待人确认（括号里是默认；2026-12-13 已全部按默认确认）

1. **只接评估、不接下发**（默认：是）。下发要等规则签字（SIE 负责人与教研）和编排层读取，两者都另立任务包。
2. **频率**（默认：合成时间表每天 04:50；签字骨架留空由人填）。`dedup_days = 1` 配上每天一次时，一条将到期的判断在到期前
   `review_due_within_days`（3）天里每天会各出一条提醒建议。要不要放宽去重，属规则参数，本规格不改。
3. **没有读取方时要不要先落库**（默认：要）。先积累建议，用来观察规则触发的频率和分布；坏处是存了一批暂时没人用的推断。
   备选：等编排层接上读取再一起上线。
4. **保留期**（默认：本规格不加）。`intervention_log` 只随整档删除，0063 的保留期清理不包括它，每天每个学生可能新增几条。
   加保留期要改迁移（必停），登记为后续任务。
5. **实现 PR 是否标 `[NEEDS-HUMAN]`**（默认：不标）。理由：不改迁移、契约、模板、可见范围，建议只对 Agent 可见且没有读取方。
   如果你认为“新增一条定时写推断记录的路径”本身就应该请人确认，就标上。
