# 道法过程诊断的平台入口 · 实现记录

- 规格：`spec.md`（2026-11-30 用户确认，第八节五条都按默认）。一个 PR；不改契约、迁移、计量放行口径、掌握计算。

## 一、改了什么
| 位置 | 改动 |
|---|---|
| `services/learning/learning/service.py` | 诊断模式放行 `intake`、`gap_test`、`process`（`DIAGNOSE_MODES`）。`process` 只在插件契约 1.0.0 及以后放行，每道作答必须带不重复的 `attempt_id`，调用方不得带 `prior_evidence`（422）。指纹按原请求算好之后，再由 `store.process_prior` 组装既往证据。适配器返回后核对：作答证据必须就是库里那几次作答的作答证据，且不能多出新证据，否则 502 `ADAPTER_RESULT_REJECTED`，一行不写 |
| `services/learning/learning/store.py` | 新增 `process_prior`：按 `attempt_id` 在 `platform.attempt` 找本学生、本学科的作答，联到它的作答证据。题目、时间、原文、提示等级，以及写入情境（作答情境、证据等级、通道、地图版本）都要与本次请求一致，否则 422；C 级 422。既往证据 = 作答证据 + `payload.source_evidence_id` 指向它的采分点片段，内容取自 `platform.evidence_event`。`persist` 新增 `new_attempts`：过程诊断不写作答行、不做 `ATTEMPT_ID_CONFLICT` 检查；作答证据按已有的“同一证据重试”逻辑跳过，只写观察与错因 |
| `tools/e2e-cohort/` | 每名学生在 `zhixing-grade-1` 之后加一步 `zhixing-diagnose-process`（`Step.refs` 沿用那一步的 `attempt_id`）；新增断言 `diagnose_observations`；生成器版本 `e2e-cohort@0.2.0`；样例在干净工作区重生 |
| 测试 | `services/learning/tests/test_e2e_zhixing.py`：真实知行适配器端到端 4 条。`tests/test_process_diagnose.py`：假适配器 5 条，含转给适配器的既往证据逐字段取自库、502 两种、`intake` 照旧新建作答、0.9.0 拒收。`tests/test_e2e_cohort.py`：生成器、断言名单、反例 1 条 |
| `services/learning/scripts/internal_v1_mutations.py` | 新增 12 个变异，测试集加上上面两个文件；58 个变异全部被发现 |
| 文档 | `tools/e2e-cohort/README.md`；`specs/e2e-integration-sprint5/lessons.md` 偏离第 1 条、后续第 4 条；`docs/gates/w13-debt-and-decisions.md` 在 2026-11-30 核对表后加“本节之后的更新”（原表不改行） |

## 二、实现时定下的细节
1. **共享核对库不用改**：`packages/contracts/python/starbuddy_contract/checks.py` 的 `verify` 对诊断一视同仁。过程诊断的作答证据 ID 与判分时相同，同时在“本次证据”和“既有证据”里，引用闭合照常成立。所以没碰契约目录。
2. **“引用已有作答”在学习服务里分支，不改表**：`platform.attempt` 不写新行，`ingest_request.attempt_ids` 记的是被引用的那几次作答。摘要里的 `attempt_ids` 也是它们，掌握重算按这些作答找单元，与判分后那次相同，属于重算一遍，结果不变。
3. **作答证据 ID 由适配器按内容派生**（attempt_id、题目、时间字符串、原文）。调用方换一种时间写法（如 `Z` 与 `+08:00`），派生出的 ID 就会不同。
   - 学习服务先按时间值比对（相同时刻算一致，放行），适配器再按字符串派生；
   - 结果会落到“作答证据不是库里那条”的 502，不会多写一条作答证据。
   - BFF 入口接上时要沿用判分时的原字符串，见第四节第 1 条。
4. **地图版本也比对**，但测试库里合成内容没有绑定地图，两边都是空，所以没有专门的地图版本反例。换成了 C 级（申诉）作答的反例。
5. **C 级先单独判**：申诉作答是 C 级，写入情境比对也会不一致，单独判是为了报“C 级不进学习者模型”这条更明确的原因。变异“C 级作答报‘对不上’”因此能被测试发现。
6. **观察照现有规则写**（第八节第 3 条）：键盘作答 A 级，`learner_model_updated = true`；适配器标 `low_confidence`，摘要 `human_review_required = true`。观察照写进 `skill_observation`，与其他低置信诊断相同。
7. **联调数字**（重生后的样例）：
   - 道法证据事件仍是 54 条：过程诊断不产生新证据；
   - 诊断观察：数学 80、语文 60、道法 51；
   - 节点查询行 201 → 214（道法节点多了来自诊断的观察）；
   - 断言 12 → 13 条，全部通过。
   - Gate 0 证据包（`docs/gates/gate-0-evidence.md`）里“十二条断言”“201 行”等字样，按第八节第 4 条留到下次刷新时改。

## 三、检查
- `make learning-test CONTRACT_STRICT=1`：4174 条通过，2 条预期失败（xfail，与本任务无关）。
- `make internal-v1-mutation CONTRACT_STRICT=1`：58 个变异全部被发现（本机 2 分 18 秒）。
- `make e2e-cohort` 所在的 `tests/test_e2e_cohort.py`：18 条通过，样例逐字节一致。
- `make check` 严格模式（本机分段跑，HEAD `1050433`，2026-12-01）：
  - 人设、契约、阿鸦、适配器、学习服务两组：全部通过（`db-test` 3408 项断言，内部写入变异 58 个全部被发现）。
  - BFF 与前端：只有 `apps/web/e2e/glyphs.spec.ts` 的 DPR 2 亮色、暗色两例失败，196 条通过。这两例是本机 Chromium 的已知差异，CI 上通过。
  - KGE、知识、洞察：全部通过，只有 `knowledge-mutation` 一处要说明：
    - 整组跑时对照组没过；单独复现，对照 678 条全过。
    - 单独重跑这个目标：220 个变异里 219 个被发现，剩下 1 个（“审查：部分给分规则的多余键被丢掉”）超过单条 120 秒限时，记为漏检。
    - 这一条单独跑 10 秒就被 `test_rubric_points` 发现。原因是本机负载高（整轮 33 分钟，平时约 10 分钟），本任务也没碰知识服务。
  - `db-mutation`：分片 1/2，653 个变异全部被发现；分片 2/2，653 个变异全部被发现。

## 四、待人确认
1. **BFF 与前端入口**（另起规格）：要定的有——
   - 什么时候触发过程诊断：每判完一道道法题、攒够几道，还是学生主动点；
   - 算不算一次消耗：现在走的是与其他诊断相同的预留核对；
   - 页面怎么显示：观察带复核标记，按规则 11 要经判断账本；
   - 时间字符串沿用判分时的原文（第二节第 3 条）。
2. **Gate 0 证据包正文**：H1 行的断言条数、节点行数、“道法只有批改”的说法，下次刷新时改（第八节第 4 条）。
   （2026-12-20：快照正文不改，在 `docs/gates/gate-0-evidence.md` 文末加“取证之后的附注”写明 13 条断言、214 行、道法已有过程诊断。）
