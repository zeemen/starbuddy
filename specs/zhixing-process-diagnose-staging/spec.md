# 道法过程诊断在 staging 打开 · 规格草稿

状态：**已确认（2026-12-03，用户“按建议，默认值都同意，开始实现”）**：第七节五条都按默认。实现记录见 lessons.md（pending 比第四节第 1 条多一项 `model_provider`，原因见 lessons 第二节第 1 条）。
来源：`specs/zhixing-process-diagnose-trigger` 第八节第 6 条与 lessons 第四节第 2 条：合并后另提一个只改这一项开关的 PR。
该任务的 PR（zeemen/starbuddy#79，首行 `[NEEDS-HUMAN]`：计量口径）已于 2026-12-03 由人合并。
用户 2026-12-03 说“已合并，按建议起草下一步的规格”。

## 一、目标
让 staging 里道法的再练、复测作答在判分之后接着跑过程诊断，用 `starbuddy_learning_process_diagnose_total` 的计数和作答延迟，判断这条路在真实部署形态下是否稳定。
只动 staging 的开关与编排、加一条告警、改运行手册。**不改代码逻辑**，也不改 pilot、生产。

## 二、现状（2026-12-03 核对）
1. **开关矩阵**：`deploy/flags/staging.yaml` 的 `process_diagnose_after_grade` 是 `state: "off"`，`LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 不设。
   - `deploy/compose/staging.yaml` 与 `deploy/k8s/staging.yaml` 的学习服务都没有这个变量；
   - 运行手册 `deploy/runbooks/staging-first-deploy.md` 第 5 节把它列在“保持关”。
2. **它依附的两项本身还没生效**：再练（`practice`）、复测（`retest`）在 staging 是 `state: "on"`，但都挂着 `pending: [migration_0058, signed_content]`：
   - 0058（计量核对函数）未执行时，学习服务在 staging 起不来；
   - 签字的再练、复测配置到位之前，没有道法的再练、复测题可做。
   - 所以过程诊断在 staging 真正跑起来，最早也要等这两项解除。
3. **staging 集群还暂停着，没有建**（LT-03）。本规格的 PR 只改仓库里的配置，不 apply、不部署。
4. **知行适配器**：staging 编排里已经有 `LEARNING_ADAPTER_ZHIXING_URL`（同 Pod 的 8782 端口）。`mode = process` 由知行适配器 0.1.0 直接支持，不需要候选契约开关。
5. **观测**：计数器已登记在 `deploy/observability/metrics-inventory.yaml`，标签只有学科与结果（ok / dedup / error / timeout）。
   - `deploy/observability/alerts.yaml` 没有针对它的告警；
   - 作答延迟由已有的 `StarbuddyHighLatencyP95` 覆盖（学习服务整体 p95）。
6. **一致性测试**：`deploy/tests/test_flags_matrix.py::test_compose_and_k8s_flags_match_matrix` 只核对 BFF 与前端的开关变量，学习服务的开关不在核对范围里。
   - `LEARNING_TODAY_SNAPSHOT` 等学习服务开关目前靠人手保持矩阵与编排一致。
7. **复核**：过程观察照上一任务的规则写进 `skill_observation`，摘要带 `human_review_required = true`，但不进统一复核队列。
   - 这与阿鸦、文砺的低置信诊断相同；只有诊断会话的步骤会以 `process_observation` 进队。

## 三、一个前提问题
上一任务写的是“合并后视计数与延迟，再决定是否打开”。但开关关着就不会有计数，staging 也还没建，所以这个顺序走不通。
默认做法改为：**现在就在 staging 把它标为打开，pending 跟随再练、复测**。等 0058 与签字配置解除后，它随再练、复测一起生效；生效后看计数与告警，有问题就把这一个变量设回关。
回滚只要改一个环境变量并重启学习服务。不涉及迁移和数据：已写入的观察保留，不需要清理。

## 四、默认做法（一个 PR；不涉及必停项）
1. **开关矩阵** `deploy/flags/staging.yaml`：
   - `process_diagnose_after_grade` 改为 `state: "on"`，`pending: [migration_0058, signed_content]`（与再练、复测相同）；
   - `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 的 `value` 改为 `"1"`；
   - `notes` 改写：依附再练、复测；计量口径已随 #79 合并确认；回滚方法；
   - 时间预算 `LEARNING_PROCESS_DIAGNOSE_BUDGET_SECONDS` 不设，用缺省 3 秒。
2. **编排**：`deploy/compose/staging.yaml` 与 `deploy/k8s/staging.yaml` 的学习服务加 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE: "1"`。
3. **一致性测试**：`test_compose_and_k8s_flags_match_matrix` 增加学习服务。
   - 核对范围：矩阵里学习服务开关中取值是常量的变量（`"0"`、`"1"` 这类），要求与 compose、k8s 的设置一致；
   - 配置路径占位（`<签字配置路径>`）与地址类变量不在核对范围；
   - 这样以后学习服务的开关也不会只改矩阵不改编排。
4. **告警** `deploy/observability/alerts.yaml` 新增 `StarbuddyProcessDiagnoseFailing`（warning）：
   - 条件：近 30 分钟 `outcome` 为 error 或 timeout 的占比超过 20%，且同期总数不少于 20 次（避免样本太少时误报）；
   - `threshold` 照惯例写“占位缺省，待人签字”；
   - 描述里写明：作答不受影响；处理方法是看学习服务日志 `event = process_diagnose_after_grade` 的 `code`，必要时把开关设回关。
5. **运行手册** `staging-first-deploy.md`：
   - 第 5 节：从“保持关”清单移出；在 `migration_0058` 与 `signed_content` 两行的“依赖它的项”里加上 `process_diagnose_after_grade`（测试核对每个 pending 项列出依赖它的每个 id）；
   - 第 6 节走查加一步：内部成员做一道道法再练，计数器 `subject = zhixing, outcome = ok` 加一，作答页面与开关关时没有区别；
   - 第 7 节回滚加一行：把这个变量设回关并重启学习服务。

## 五、不做
- pilot、生产打开（另起；`deploy/flags/` 目前只有 staging 矩阵）。
- 补跑任务（上一任务第八节第 5 条；看 staging 计数再说）。
- 过程观察进统一复核队列（第二节第 7 条；如要做，涉及复核原因枚举与迁移，另起）。
- 调整时间预算、改作答响应、任何对学生或家长可见的内容（规则 11）。
- apply、部署、建集群（集群创建仍暂停；任何 apply 前按约定先给 plan 摘要、等确认）。
- 仪表盘新面板（`deploy/observability/dashboards/`）：计数可以先在已有的学习服务面板里临时查询，需要时再加。

## 六、验收
- [ ] `make deploy-check` 通过，其中：
  - 矩阵结构测试：`process_diagnose_after_grade` 为 on，pending 与再练、复测一致；
  - `test_learning_settings_accept_matrix`：学习服务能按矩阵的取值启动；
  - 扩展后的一致性测试：compose 与 k8s 的学习服务设了 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE: "1"`。反向验证：删掉 compose 里这一行，测试失败；
  - 运行手册测试：第 5 节 pending 表列出新的依赖 id，“保持关”清单不再含它；
  - 告警检查（`check_observability.py`）：新告警字段齐全，表达式里的指标在清单里，threshold 写明待人签字。
- [ ] `make check-fast` 通过。改动只在 `deploy/` 与本规格目录，不跑全量 `make check`（不动服务代码、契约、迁移）；如果评审要求，再补跑。
- [ ] 不改 `services/`、`apps/`、`adapters/`、`packages/contracts/`、`db/migrations/`、`evals/`：对这几处的 diff 为空。

## 七、待人确认（括号里是默认）
1. **现在就标为打开、跟随再练与复测生效**（是）。另一种做法是 staging 起来后先关着跑一段再开，但关着不会产生任何计数，等于没有可看的东西。
2. **告警阈值**：30 分钟内失败与超时占比超过 20%，且至少 20 次（是，占位，待人签字）。
3. **时间预算在 staging 不改**（3 秒）。
4. **过程观察维持不进复核队列**（维持，与其他低置信诊断一致；要进队另起规格）。
5. **计量口径以 #79 合并视为已确认**（是）。如果合并时并未确认这一条，请指出，本规格停下。
