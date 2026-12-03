# 道法过程诊断在 staging 打开 · 实现记录

- 规格：`spec.md`（2026-12-03 用户确认，第七节五条都按默认）。一个 PR，只改 `deploy/` 与本目录，不涉及必停项。
- 不改 `services/`、`apps/`、`adapters/`、`packages/contracts/`、`db/migrations/`、`evals/`。不 apply、不部署（staging 集群仍暂停）。

## 一、改了什么
| 位置 | 改动 |
|---|---|
| `deploy/flags/staging.yaml` | `process_diagnose_after_grade`：`state: "on"`，`pending: [migration_0058, signed_content, model_provider]`，`LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 取值 `"1"`；notes 写依附关系、计量口径已随 PR 79 合并确认、回滚方法 |
| `deploy/compose/staging.yaml`、`deploy/k8s/staging.yaml` | 学习服务加 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE: "1"`；时间预算不设（缺省 3 秒） |
| `deploy/tests/test_flags_matrix.py` | 编排一致性核对加上学习服务的开关变量（`LEARNING_TODAY_SNAPSHOT`、`LEARNING_MODEL_CALL_LOG`、`LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE`：矩阵设的编排必须设同值，矩阵不设的编排也不能设）；结构测试核对这一项为开、pending 是再练、复测、道法三项的并集；学习服务按矩阵取值启动后开关为开、预算 3 秒 |
| `deploy/observability/alerts.yaml`、`check_observability.py` | 新组 `starbuddy-learning`，告警 `StarbuddyProcessDiagnoseFailing`（warning）：30 分钟内 error + timeout 占比 > 20% 且总数 ≥ 20，for 5m；阈值占位待人签字；列入必备告警 |
| `deploy/runbooks/staging-first-deploy.md` | 第 5 节：三个 pending 行列出本项，“保持关”清单移出；第 6 节走查第 4 步加道法过程诊断的核对；第 7 节回滚加一行 |

## 二、实现时定下的细节
1. **pending 多了 `model_provider`（偏离规格第四节第 1 条）**：规格写的是与再练、复测相同（0058、签字配置）。核对时发现道法判分要调模型，
   `daofa` 一项挂着 `model_provider`，模型供应商开通之前道法判分回 503 `ROUTE_UNAVAILABLE`，判分不成功就不会接着跑过程诊断。
   过程诊断本身不调模型，但它实际生效要等三项都解除，所以照实列三项；测试核对为再练、复测、道法三项 pending 的并集。
2. **notes 里不能写 `#`**：YAML 普通标量里“空格 + #”开始注释，会把续行截断成解析错误。PR 编号写成“PR 79”。
3. **一致性测试只纳入常量取值的开关**：配置路径占位（`<签字配置路径>`）与地址类变量在编排里是真实路径或地址，与矩阵取值本来就不同，不纳入。
   以后新增学习服务的 0/1 开关，要把变量名加进 `LEARNING_FLAG_VARS`（测试会核对清单与矩阵一致）。
4. **走查第 4 步的计量核对**：判分与过程诊断各经一次学习服务计量核对，所以 `starbuddy_learning_meter_check_total` 多一次放行；
   BFF 侧的计次只有这道作答一次。运行手册测试要求写进去的指标名都在登记清单里，不能写 `starbuddy_meter_*` 这种通配。

## 三、检查
- `make deploy-check`：335 条通过（告警检查规则 O01–O06 通过；本机没有 promtool）。
- 反向验证（改坏后测试失败，随即还原）：
  - 删掉 compose 或 k8s 里的 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE`：一致性测试失败；
  - compose 设了矩阵不设的 `LEARNING_MODEL_CALL_LOG`：失败；
  - pending 少 `model_provider`：结构测试与运行手册测试失败；
  - 改掉告警名：`check_observability.py` 失败。
- `make check-fast`：通过。
- 全量 `make check` 不跑：本 PR 不动服务代码、契约与迁移（规格第六节）。

## 四、待人确认
1. 告警阈值（30 分钟、20%、至少 20 次、for 5m）是占位，待人签字（与其他告警相同）。
2. staging 建起来、三个 pending 解除之后，按走查第 4 步核对一次，再决定 pilot 是否打开（另起）。
