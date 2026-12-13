# 考试安排录入后生成预测（字段字典 `inner.g2.exam_prediction`）· 规格草稿

- 状态：**第七节六条已确认**（2026-12-13 用户经菜单确认，全部按默认）。规格已合并（#157）；实现 PR 首行写 `[NEEDS-HUMAN]`，实现记录见 lessons.md。
- 来源：字段字典状态核对（#156）。`inner.g2.exam_prediction` 的表已经建好，但写入函数没有任何调用方，所以一条预测也没有生成。
- 归属：开发计划 v2.0 SIE-03“预测与对账”。它接在考试范围（`specs/sie-exam-scope`，#152–#155）之后。
- 依据：
  - SIE V1.1 第五章：录入范围与日期后估算 80% 区间，考试当天零点冻结，出成绩后对账；
  - 迁移 0034：考试安排、预测、对账；
  - `specs/sie-03-dispute-reconcile` 的 lessons.md：预测算法、F1（可见范围取配置与模板上限的交集，交集为空就报错）、M3；
  - CLAUDE.md 规则 2（判断只由洞察服务写入）、11（判断先于展示）、12（不推断）。
- **必停项**：本规格默认方案**不改**迁移、契约、可见范围、判断模板、预测算法。下面两处要人决定：
  - 签字配置要加一个定时任务，频率由人填；
  - 签字配置 `sie03.signed.json` 的 `prediction_visibility` 至少要含 `agent`，否则任务报错退出。

  实现 PR 首行写 `[NEEDS-HUMAN]`（第七节第 6 条，已确认）。

## 一、现状（2026-12-13 只读核对，以 origin/main `7052526` 为准）

从录入考试安排到家长看到对账卡，一共五环，现在只通了两环：

| 环节 | 现状 |
|---|---|
| ① 录入考试安排（含范围） | 通。走 0034 `insight.submit_exam_plan`，范围按知识点名称选（0077、0078）；staging 开关 `reconcile` 开着 |
| ② 生成预测 | **断**。`Sie03Store.predict`（`services/insight/insight/store_sie03.py`）只经契约工具 `insight.predict` 调用。这个工具只收 `orchestrator` 调用方（`service/tools.py` 第 74 行），但 BFF、学习服务、调度器都不以编排层身份调洞察服务 |
| ③ 考试当天零点冻结 | 通。调度器 `freeze` 任务调 0034 `insight.freeze_due_predictions`，但没有预测可冻 |
| ④ 出成绩后对账 | **断**。`jobs.reconcile_exam` 没有调用方 |
| ⑤ 学生、家长看区间与对账卡 | **断**。BFF 的 `ExamViewClient` 没有接实现，两个 GET 回 503（SIE-03 PR③ 偏离 3）；预测判断目前只给 agent |

其他已核对的事实：
- 掌握行来源：`DbMasterySource` 直接读 `platform.mastery_estimate` 的节点键当前行，`create_app` 和 `jobs.py` 都已在用。
- 权限：`starbuddy_insight` 已有 `insight.exam_record` 的 SELECT（0022）和 `insight.exam_prediction` 的读写（0034）。**不需要迁移。**
- 洞察服务的定时任务命令 `python -m insight.jobs`（`jobs_cli.py`）有 `sync / metrics / sweep / weekly`。调度器给 `insight` 身份放行的是 `sweep / weekly / metrics`（`services/scheduler/scheduler/config.py`）。
- 签字配置骨架 `deploy/signed-config/sie03.skeleton.json` 里的 `prediction_visibility` 是空的。不填就会触发 F1：`Unavailable("prediction visibility")`。

## 二、目标

补上第②环：对每份**当前的、还没到冻结时间的**考试安排，按当前掌握情况生成或更新预测。预测只写 agent 可见的考试判断和 `insight.exam_prediction` 行。到了冻结时间，由已有的 `freeze` 任务冻结。

做完以后，第③环就有东西可冻，第④环（对账）也就有了前提。第④、⑤环另立任务包（见第四节）。

## 三、方案（默认：洞察服务定时任务）

1. **新子命令** `python -m insight.jobs predict (--student … | --all) [--limit N]`：
   - `--all` 取有当前考试安排的学生：`raw_score IS NULL AND superseded_at IS NULL AND exam_freeze_at(exam_date) > now()`。然后照现有做法过 `processing.keep_allowed`：已退出、已删除、没有有效同意的学生跳过。
   - 对每份安排，调用新的 `jobs.predict_plan(ops, student, plan_id, sie03)`：
     - 从安排行组出 `exam`：学科、类型（按 `EXAM_TYPES` 反查成契约类型）、日期、满分、范围；
     - 用 `DbMasterySource` 取掌握行，再调 `Sie03Store.predict`。
     - 算法、模板、可见范围、冻结规则一律沿用已有实现，不复制逻辑。
   - 结果按原因计数：`written`（新建）、`updated`（冻结前重算）、`insufficient_evidence`（409 证据不足）、`window_closed`（已到冻结时间）、`not_matching`（安排已变）。输出只有计数，不带学生 ID 和分数。
   - **可见范围没配**（`prediction_visibility` 和模板上限的交集为空）时，连库前先核对，整个任务退出码 2，报“预测可见范围未配置”，不逐个学生报错。
2. **配置**：任务读 `INSIGHT_SIE03`，与洞察服务同一份签字配置。非 test 环境不设、或用合成占位，都拒绝运行（与 F10 同口径）。
3. **调度**：
   - `services/scheduler/scheduler/config.py` 给 `insight` 身份放行 `predict`，环境变量加 `INSIGHT_SIE03`；
   - `deploy/signed-config/schedule.skeleton.yaml` 加 `predict` 一项，频率留空，由人填并签字。
   - 这项要排在 `freeze` 之前：考试当天零点之前最后一次重算，零点以后就不再改。
4. **重算口径**：冻结前每次运行都重算，掌握变了区间跟着变。已有预测时只更新同一条判断和同一行预测（M3）；判断已终结时回 409，计入 `not_matching`，不另建。
5. **测试**（合成数据）：
   - 单元测试：计数、可见范围预检、类型反查；
   - 库上测试：真实 0034 函数，新建、重算、冻结后不改、证据不足、已退出的学生跳过、安排被替换；
   - 调度器配置测试：放行名单、环境变量；
   - 变异测试：可见范围预检、`keep_allowed`、冻结窗口、只取当前安排，每处至少一条。

## 四、不做

- 不改预测算法、判断模板、可见范围（预测仍只给 agent）、契约、迁移。
- 第④环（出成绩后自动对账）、第⑤环（BFF 读通道与学生家长的可见范围）另立任务包。第⑤环涉及契约或迁移和可见范围，必停。
- 不在 BFF 录入考试安排的请求里同步触发预测。理由见第七节第 1 条的备选 B。
- 字段字典的状态不改。第二个任务包接上对账、真正在采之后，再走 `[NEEDS-HUMAN]` 改字典。

## 五、验收

- [ ] 合成库里录一份考试安排，有掌握行：跑 `predict --all`，生成一条预测和一条 agent 可见的考试判断；再跑一次，结果相同（幂等）。
- [ ] 掌握变了以后再跑，同一行预测被更新；过了冻结时间再跑，不改。
- [ ] 没有掌握行的学生计入 `insufficient_evidence`，不写任何行。
- [ ] `prediction_visibility` 为空时，退出码 2，库里没有写入。
- [ ] 调度器只给 `insight` 身份放行 `predict`；骨架里频率为空。
- [ ] `make check` 通过；`make insight-test`、`make insight-mutation` 中新增的变异全部被拦下。

## 六、PR 拆分

只开一个实现 PR，内容包括：洞察服务子命令、`jobs.predict_plan`、调度器放行、骨架加一项、测试、部署手册。部署手册里写明：要填频率，`prediction_visibility` 要含 `agent`。另外在本目录写 `lessons.md`。

## 七、待人确认（括号里是默认）

1. **由谁触发**（默认 A）
   - A. 洞察服务定时任务（本规格）。不改契约，不在用户请求路径上；缺点是录入后要等到下一次运行才有预测。
   - B. BFF 在录入考试安排成功后调 `insight.predict`。契约规定这个工具只给编排层，所以要改契约（必停），而且把洞察服务放进了录入请求的路径。
   - C. 学习服务在会话开始时以编排层身份调。要新建学习服务到洞察服务的客户端和令牌，改动最多。
2. **重算口径**（默认：冻结前每次运行都重算）。备选：只在第一次生成，之后不动。
3. **可见范围没配时**（默认：整个任务退出码 2）。备选：照常跑，逐个计 `visibility_unavailable`、退出码 0。
4. **学科范围**（默认：所有有考试安排的学科都跑，没有掌握行的计证据不足）。备选：只跑掌握配置已签字的学科（目前只有阿鸦）。
5. **范围**（默认：本任务包只做第②环）。备选：第②、④环一起做，把对账也接成定时任务（要定“成绩录入后多久对账”，并核对逐节点得分率的来源）。
6. **实现 PR 是否标 `[NEEDS-HUMAN]`**（默认：标）。默认方案不碰迁移、契约、可见范围，但它新增了一条定时写判断的路径，并改了签字配置骨架，按“判断与签字配置”从严处理。
