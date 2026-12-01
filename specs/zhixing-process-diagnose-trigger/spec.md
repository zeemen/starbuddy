# 道法过程诊断的触发：再练、复测作答判分后由学习服务在进程内接着跑 · 规格草稿

状态：**已确认（2026-12-01，用户“按建议，默认值都同意，开始实现”）**：第八节六条都按默认。实现记录见 lessons.md。
关联：`specs/zhixing-process-diagnose/`（平台入口，已合并）lessons 第四节第 1 条“BFF 与前端入口”· w13 B03 · Gate 0 H1。

## 一、目标
道法学生在产品里作答之后，过程诊断能真的跑起来，观察进同一学生模型；不再只有联调脚本会调 `mode = process`。
上一个任务留下四个问题：什么时候触发、算不算一次消耗、页面怎么显示、时间字符串要沿用判分时的原文。本规格给出一种做法，把四个问题一起答掉，
而且**不加 BFF 路由、不改前端、不改契约**。

## 二、现状（2026-12-01 核对）
1. **产品里道法作答只有两条路，都在学习服务进程内判分**：
   - 错题再练：`services/learning/learning/practice/answer.py` 组装 GradeIngest，进程内调 `IngestService.ingest("grade", …, "1.0.0", meter=METER.COUNTED)`；
   - 复测与验证题：`services/learning/learning/retest/service.py` 第 205 行走同一条路径。
   - 两者都在 `subjects_enabled` 里有 `zhixing`（practice、retest 的缺省配置都是 `["aya", "zhixing"]`）。诊断会话只支持阿鸦（`diagnosis/service.py` 第 198 行）。
2. **判分信封由学习服务自己拼**：`attempt_id` 由幂等键派生（再练 `v4_shaped(f"{key}|attempt")`，复测 `attempt_id_for(key, 锚点)`），`occurred_at = 票据签发时间.astimezone(utc).isoformat()`。
   过程诊断要的“判分时的原字符串”学习服务手里就有，不经 BFF、不经前端。
3. **计量**：再练、复测作答由 BFF 按题库自练计次（`platform.meter_practice`），学习服务按 `METER.COUNTED`（状态 `counted`、方法 `grade`）核对。
   `MeterBasis` 已支持指定 usage_id / 幂等键 / 方法（诊断会话就是这样复用会话那笔预留的，`meter.diagnosis_session`），不需要改迁移 0058 的函数。
4. **同步重算的先例**：`service.py` 落库提交后另起事务同步重算掌握，有时间预算，超时或失败只记计数，不影响作答，漏掉的由对账任务补。
5. **作答接口只回判分结论与条目状态**（规则 3、11），不回观察、掌握、错因。前端道法科目页仍是“即将开放”占位（`apps/web/src/subjects/politics/Entry.tsx`），
   再练、复测列表里道法已经可见（`PRACTICE_SUBJECTS`、`RETEST_SUBJECTS` 含 `politics`）。

## 三、默认做法（一个 PR，`[NEEDS-HUMAN]`：涉及计量放行口径）
1. **触发时机**：道法的再练、复测作答**判分落库成功之后**，学习服务在同一请求里、进程内接着对**这一道作答**跑一次过程诊断。
   - 只对 `zhixing`；阿鸦、文砺的适配器不支持 `process`，不跑。
   - 判分结论不论对错、不论是否待复核都跑（过程诊断看的是采分点命中情况，不是对错）。
   - 幂等重放（同键同内容）也走一遍：过程诊断自己的键已成功就直接回放，不再调适配器；上次漏掉的这次补上。
2. **怎么调**：进程内调 `IngestService.ingest("diagnose", body, "1.0.0", meter=…)`，复用上一个任务的整条路径（库里组装既往证据、核对作答证据、只写观察）。
   - `attempts` 就是刚才判分信封里的那一道（同一个 `attempt_id`、`item_ref`、`occurred_at` 字符串、`response`、`hint_level_used`），时间字符串天然一致；
   - 幂等键由作答的键确定地派生：`v4_shaped(f"{key}|process")`；`request_id` 新生成；
   - 写入情境（通道 keypad、用途 practice / retest）照判分那次的服务端写法，不由调用方自报。
3. **计量：不另扣次，搭这道作答的计次**（第八节第 2 条）。
   - 新增 `meter.follows_counted_grade(usage_id, key)`：按**判分那次**的 usage_id 与幂等键、方法 `grade` 核对，只放行 `counted`，`trusted_purpose = True`。
   - 只在进程内构造；直接经 HTTP 的 `/internal/v1/diagnose` 仍只认 `reserved`（`METER.DIRECT`），不变。
   - 不改 `platform.learning_meter_check`、不改迁移、不改 BFF 的计次。
   - 这是新的放行口径（一笔诊断写入由一次判分的计次放行），按仓库总则属于计量规则变更，PR 首行写 `[NEEDS-HUMAN]`。
4. **失败不影响作答**：
   - 过程诊断有时间预算（缺省 3 秒，配置项），超时、适配器 4xx/5xx、502 `ADAPTER_RESULT_REJECTED` 都只记计数（按结果分：ok 写入 / dedup 回放 / error 拒收或出错 / timeout，沿用指标的结果枚举），作答照常返回；
   - 不重试；漏掉的靠同一作答的重放补，或日后的补跑任务（第八节第 5 条）。
   - 计数登记进 LT-05 指标清单（`deploy/observability/metrics-inventory.yaml`），标签只有学科与结果，不带学生、键、题目。
5. **开关**：学习服务配置项 `process_diagnose_after_grade`，缺省关；staging 打开与否另行决定（第八节第 6 条）。开关关时行为与现在逐字节相同。
6. **显示**：**本任务不新增任何对学生、家长可见的内容**（规则 11）。作答接口的响应不变；观察只进 `skill_observation`，
   日后经洞察服务生成判断后才可能被展示，那是 SIE 的事，不在本任务。
7. **联调**：`tools/e2e-cohort` 现在用直接调 `mode = process` 模拟这一步，保持不变（它测的是平台入口）。本任务的端到端用学习服务库上测试覆盖，
   不改联调样例，不触发 Gate 证据重生。

## 四、不做
- BFF 路由、前端按钮或页面：触发放在学习服务内部，学生不需要也不能主动发起过程诊断。
- 异步任务表、补跑任务（第八节第 5 条）。
- 诊断会话（阿鸦）、阿鸦与文砺的过程诊断。
- 掌握计算、证据权重、观察的写入规则、判断模板。
- Gate 0 证据包正文的刷新（上一任务第八节第 4 条，另做）。

## 五、输入契约与禁止修改的范围
- 依赖：插件 API 1.0.0（已签字）、learning-internal 1.1.0（已签字）、practice-internal、retest-internal v0（0.1.0，本任务不改）、知行适配器 0.1.0、迁移 0001–0064。
- 不改：`packages/contracts/`、`db/migrations/`、`platform.learning_meter_check`、BFF 计次、前端、掌握计算、`evals/` 金标、人设。
- 改：`services/learning/learning/meter.py`（新增一个进程内放行口径）、`practice/answer.py` 与 `retest/service.py`（判分后接着调）、学习服务配置与指标登记、测试。
- **遇到以下情况就停下问人**：作答接口响应需要加字段；需要新表或迁移；BFF 需要改计次；过程诊断的延迟让再练作答的 p95 明显变差（第六节最后一条的量法）。

## 六、验收标准（可测试）
- [ ] 开关关：再练、复测作答的库上测试与现在完全相同（不调适配器的 `process`、不写观察）。
- [ ] 开关开，道法再练作答一次：
  - 判分照常；随后写入来自过程诊断的观察，算法版本 `zhixing-process-diag@0.1.0`，`source_request_id` 是过程诊断请求；
  - 不新增作答行、不新增证据事件；作答响应与开关关时逐字段相同；
  - 同一张票据重试（幂等重放）：判分与过程诊断都回放，观察不重复。
- [ ] 开关开，道法复测作答同上。
- [ ] 开关开，阿鸦再练作答：不调 `process`，不写额外观察。
- [ ] 失败不影响作答：适配器超时、回 4xx/5xx、回 502 被拒三种，作答都 200 且结果不变，过程诊断一行不写，对应计数加一。
- [ ] 计量：`follows_counted_grade` 只放行判分那次的 `counted`；换 usage_id、换键、换学生、状态不是 `counted` 都 409 且不落库；
      直接 HTTP 的 `/internal/v1/diagnose` 仍只认 `reserved`（原有测试不变）。
- [ ] 变异测试：`internal_v1_mutations.py` 增补本任务的关键检查（放行口径、派生键、开关、失败不外溢），全部被发现。
- [ ] 不改契约、迁移、BFF、前端、掌握计算：对这几处 diff 为空。
- [ ] 延迟：库上测试里记一次开关开 / 关的再练作答耗时，写进 lessons（不设门槛，只照实记录）。
- [ ] `make check` 严格模式、`make check-fast` 通过。

## 七、涉及的必停项
- **计量：是**。新增一个进程内放行口径（判分计次放行随后的过程诊断写入），不改函数与额度，但属于扣次规则的口径变化，PR 首行 `[NEEDS-HUMAN]`。
- migrations / RLS / contracts / 人设 / 第三方：否。
- 判分与掌握计算：否。观察照上一任务确认的规则写入。

## 八、待人确认（括号里是默认）
1. **触发放在哪**（学习服务进程内，判分落库之后接着跑）。另两种：BFF 在作答成功后另发一次 `/internal/v1/diagnose`（要新预留、要带原时间字符串、多一次往返）；
   或前端让学生点“分析我的答题过程”（要新页面和文案，文案属于人设范围）。
2. **算不算一次消耗**（不算，搭这道作答的计次；需要你确认这条计量口径）。另一种是单独预留一笔，但学生看不到这次诊断，单独扣次说不清。
3. **每道都跑还是攒够几道**（每道都跑：适配器按题出观察，攒批不会让单题结论更好，只会让失败面更大）。
4. **时间预算**（3 秒，配置项）。知行过程诊断不调模型，本机一次在几十毫秒量级；超时说明出了问题，不该拖住学生。
5. **漏掉的要不要补跑**（本任务不做补跑任务，只记计数）。如果计数显示漏得多，再加 `python -m learning.jobs process-diagnose-backfill`，派生键保证补跑幂等。
6. **staging 是否打开**（本 PR 不改 staging 配置；合并后视计数与延迟另提一个只改配置的 PR）。
