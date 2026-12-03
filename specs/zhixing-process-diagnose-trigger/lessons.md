# 道法过程诊断的触发 · 实现记录

- 规格：`spec.md`（2026-12-01 用户确认，第八节六条都按默认）。一个 PR，首行 `[NEEDS-HUMAN]`：新增一个计量放行口径。
- 不改契约、迁移、BFF、前端、掌握计算、`evals/` 金标、人设。

## 一、改了什么
| 位置 | 改动 |
|---|---|
| `services/learning/learning/process_after.py`（新） | `after_grade(ingest, 判分信封, 摘要)`：开关开、学科是道法、摘要不是 C 级时，由判分信封派生过程诊断信封（同一道作答、同一写入情境，幂等键 `process_key(判分键)`，新 `request_id`），进程内调 `ingest("diagnose", …, "1.0.0")`。有时间预算；从不抛出，返回并计数 ok / dedup / error / timeout |
| `services/learning/learning/meter.py` | 新增 `follows_counted_grade(usage_id, 判分键)`：按判分那次的 usage_id、幂等键、方法 `grade` 核对，只放行 `counted`。直接 HTTP 的 `DIRECT` 不变 |
| `practice/answer.py`、`retest/service.py` | 判分 `ingest` 返回之后、组装响应之前调 `process_after.after_grade`（在单元锁外）。响应不变 |
| `config.py` | `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE`（只收不设、0、1，缺省关）、`LEARNING_PROCESS_DIAGNOSE_BUDGET_SECONDS`（缺省 3，(0, 10]）；`_budget` 改为按变量名报错 |
| `metrics.py` 与登记 | `starbuddy_learning_process_diagnose_total{subject, outcome}`；`deploy/observability/metrics-inventory.yaml`、`deploy/config/env-inventory.yaml`、`deploy/flags/staging.yaml`（新项 `process_diagnose_after_grade`，保持关）、`deploy/runbooks/staging-first-deploy.md` 第 5 节“保持关”清单 |
| 测试 | `tests/test_process_after.py`（20 条：信封派生、键、跳过、七种结果、放行口径与真实计量核对五种、配置）；`tests/test_e2e_zhixing.py` 新增 5 条（真实知行适配器：再练 / 复测两种用途写入观察并回放、开关关、超时与拒收、真实计量下搭判分计次）；`test_practice_service.py`、`test_retest_service.py` 各一条接线 |
| `scripts/internal_v1_mutations.py` | 新增 15 个变异（两处接线、开关、学科、C 级、派生键两种、写入情境、失败外溢、时间预算、回放计数、放行口径三种、开关缺省值），测试集加上上面四处；73 个变异全部被发现（本机 4 分 27 秒） |
| 文档 | `services/learning/README.md` 一段；`spec.md` 标确认，指标清单路径与结果取值按实现改正 |

## 二、实现时定下的细节
1. **结果取值沿用指标枚举**：`obs.ENUMS["outcome"]` 是四个服务与 BFF 共用、测试核对一致的枚举，枚举外记 `other`。
   规格草稿写的 replayed / failed 不在里面，改用已有的 `dedup`（回放）与 `error`（拒收或出错），不扩枚举。
2. **派生信封原样带写入情境**：`ingest` 原样复制（复测的用途是 `retest` 还是 `practice` 由票据锚点决定），否则
   `store.process_prior` 的写入情境比对会对不上。复测的 `attempt_id` 由键与锚点派生，判分信封里已经是它，过程诊断直接沿用。
3. **时间字符串天然一致**：判分信封的 `occurred_at` 是学习服务自己写的 UTC `isoformat()`，过程诊断用同一个字符串，
   适配器派生出的作答证据 ID 与判分时相同。上一任务第二节第 3 条的问题在这条路上不存在。
4. **在单元锁外调**：过程诊断不读写再练 / 复测的条目，放在锁外，免得多占锁。
5. **重放会再走一遍**：同一张票据、同一个键重试时判分回放，过程诊断的派生键已成功就回放（`dedup`），失败过的键会重新执行。
   换了内容的同键（例如测试里改了 usage_id 的信封）按幂等规则 409 `IDEMPOTENCY_CONFLICT`，记 `error`。
6. **超时取消的善后**：`asyncio.wait_for` 取消时，正在执行的过程诊断请求留在 `pending`，要等租约（90 秒）过期后，下一次重放才能接管。
   与同步重算掌握的做法相同，没有另加处理。
7. **延迟**：本机库上测试、真实知行适配器、假模型供应商，连续 20 道。
   - 判分：中位数 27.4 毫秒，p95 36.3 毫秒；
   - 判分后的过程诊断：中位数 16.0 毫秒，p95 20.1 毫秒。
   - 只照实记录，不设门槛（规格第六节）。
8. **接线测试借用阿鸦**：再练、复测的库上测试用的是阿鸦的合成题与假适配器。
   - 接线用例把 `PROCESS_SUBJECTS` 临时设成阿鸦；假适配器照真实阿鸦对 `process` 回 422 `MODE_NOT_SUPPORTED`。
   - 这样同时验证了“过程诊断失败不影响作答”。
   - 道法真正写入观察的路径由 `test_e2e_zhixing.py` 用真实适配器覆盖。

## 三、检查
- `tests/test_process_after.py`、`tests/test_e2e_zhixing.py`、两处接线用例：通过。
- `make internal-v1-mutation CONTRACT_STRICT=1`：73 个变异全部被发现。
- `make deploy-check`：335 条通过。
- `make check` 严格模式（`CONTRACT_STRICT=1`，本机分段跑）：
  - 人设、契约、阿鸦、适配器、学习服务两组：通过（学习服务 4202 passed）。
  - BFF 与前端：196 条通过；`apps/web/e2e/glyphs.spec.ts` DPR 2 明暗两例失败，是已知的本机差异（CI 上通过），本 PR 不动前端。
  - KGE 工具与模型、知识、洞察：通过，只有 `knowledge-mutation` 220 个变异里 1 个超时（“审查：部分给分规则的多余键被丢掉”），
    是上一任务记过的负载问题；单独套用这个变异跑它的测试，10 秒内被发现（`test_rubric_points` 失败）。本 PR 不动知识服务。
  - `make db-mutation`：分片 1/2、2/2 各 653 个变异全部被发现。

## 四、待人确认
1. **计量口径**（PR 首行 `[NEEDS-HUMAN]`）：判分那次的自练计次放行随后的过程诊断写入，不另扣次。
   - 不改 `platform.learning_meter_check`、迁移与 BFF；
   - 只在学习服务进程内构造，直接经 HTTP 的诊断仍要预留。
2. **staging 是否打开**：本 PR 保持关（`deploy/flags/staging.yaml` 的 `process_diagnose_after_grade`）。
   合并后视计数与延迟，另提只改这一项的 PR。
3. **漏跑的补跑**：本 PR 不做。
   - 如果 `outcome` 为 error / timeout 的计数多，再加 `python -m learning.jobs process-diagnose-backfill`；
   - 派生键保证补跑幂等。
4. **道法作答的来源**：产品里道法作答目前只有再练与复测，诊断会话只支持阿鸦。
   道法的第一批错题从哪里来，不在本任务范围，记在这里备查。
