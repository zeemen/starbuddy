# 测试与真实时钟脱钩 · 实现记录

- 规格：`spec.md`（2026-11-30 用户确认，第五节五条都按默认）。一个 PR，只改测试、测试脚本与 `Makefile` 注释，不改产品代码、迁移、契约。

## 一、拨钟排查怎么做的
- 工具：本机临时装的 libfaketime（`apt-get install faketime`，不进仓库、不进 CI）。`faketime -f '+365d'`、`'+1095d'` 包住 `make` 与 `pg-ephemeral.sh`；
  Postgres 服务进程同样被拨钟（`SELECT now()` 返回 +1 年、+3 年），`now()` 与测试进程的时钟一致。
- 跑了：`db-test`、`bff-test`（含全部集成测试）、`learning-test`、`insight-test`、`knowledge-test`、`internal-test-tool-test`、`scheduler-test`、
  `gate1-test`、`kge-import-test`、`kge-items-test`、`kge-coverage-test`、`kge-daofa-import-test`、`kge-calibrate-test`，以及 `apps/web` 的单测（`tests/*.test.ts`）。
- 另把 BFF 集成测试在 +1 到 +6 天各跑一遍，核对新的计量时钟起点（按日期变化）不依赖星期几（第三节第 4 条）。

### libfaketime 自身造成、与日期无关的失败（不是日期炸弹，不改）
1. **Postgres 的 `statement_timeout`、`lock_timeout`、闲置超时在 libfaketime 下不触发**（`SET statement_timeout = 1000; SELECT pg_sleep(5)` 跑满 5 秒；
   试过 `FAKETIME_DONT_FAKE_MONOTONIC`、`FAKETIME_FORCE_MONOTONIC_FIX`、`FAKETIME_NO_CACHE`，都一样）。受影响的用例：
   - `db/tests/run.sh` 并发场景 16、16b（来源清单锁等待上限）：排查时用一份去掉这两段的临时副本跑（不入库），其余场景照跑；断言数 3408 → 3406 就是这两条；
   - BFF `tests/db-timeouts.test.ts` 的 4 条（语句超时、事务闲置、超时后闸门名额归还、预留中途语句超时）；
   - 学习服务 `test_review_console.py::test_source_domain_lock_timeout`、`test_today_snapshot.py::test_freeze_waits_on_advisory_lock`，
     以及在子进程里重跑前者的 `test_responses_coverage_review.py::test_every_review_route_has_a_2xx_through_its_response_model`。
   这些用例在正常时钟下都通过。
2. **`FAKETIME_DONT_FAKE_MONOTONIC=1` 时 Python 的 `time.sleep` 报 `OSError: [Errno 22]`**：第一轮学习服务 61 个 ERROR 全是这个；去掉该变量后消失，后面各轮都不设。
3. **测试显式给子进程的环境变量里没有 `LD_PRELOAD`、`FAKETIME`**：`services/bff/tests/diagnosis.integration.test.ts` 起的学习服务进程不被拨钟，
   库和 BFF 在 +1 年、学习服务在真实时间，年级推算不一致（422 NO_TARGETS）。排查时临时把这两个变量传给子进程（不入库），13 条全部通过。

## 二、找到并改了的日期炸弹
| 位置 | 原因 | 何时会炸 | 改法 |
|---|---|---|---|
| 四张按月分区表（证据、作答、计量流水、调用记录）——所有起一次性库的测试 | 迁移只预建到 2027-12，之后靠定时任务续建（迁移草稿 0062）；一次性测试库从不跑定时任务 | 2028-01-01（UTC）起，任何按 `now()` 写这几张表的测试；往后推几十天的测试更早 | 新增 `db/tests/partition-window.sql`：迁移之后补齐当前 UTC 月往前 12、往后 6 个月的分区（相当于定时任务已按时运行）。接入 `pg-ephemeral.sh`（直接执行方式）、`db/tests/run.sh`、`services/learning/tests/pgharness.py`、`services/insight/tests/pginsight.py`、`services/knowledge/tests/pgkge.py`、`tools/kge-coverage/tests/coverage-db.sh`、`tools/kge-import/tests/items-db.sh`、`tools/kge-import/tests/daofa/db-lib.sh` |
| `db/tests/60_metering.sql`、`79zh_model_call_log.sql` | 断言分区总数正好 16、15 个 | 补了分区窗口之后立即（以及定时任务真正运行的任何库） | 改为核对迁移预建的那些月份都在、没有 DEFAULT 分区；断言意图（迁移预建范围、不建 DEFAULT）不变 |
| `db/tests/40_constraints.sql`、`60_metering.sql` 的“分区范围外写入直接失败” | 范围外的时刻写死 2030-01-01、2031-01-01 | 2029 年起这两个时刻落进分区窗口 | 改为 `now() + interval '5 years'`（总在窗口与预建范围之外） |
| `db/tests/79zg_internal_test.sql` 学生 T | 出生年月写死 2013-05，用来表示“不满 14 周岁” | 2027-05 起 T 满 14 周岁 | 出生年月按当前时间往前推 13 年 |
| `db/tests/70_metering_functions.sql`、`78_metering_v2.sql`、`79l_meter_guard.sql` 的计量时钟 | 夹具学生的届别在建档时按真实 `now()` 推算，年级按计量时钟推算（`platform.current_grade`）；计量时钟写死在 2026–2027 学年 | 真实时间每过一个 9 月 1 日，夹具学生在计量时钟下低一个年级；约 2029-09 起九年级学生成了六年级，选科报 `GRADE_OUT_OF_RANGE`（+1 年时还能过，是因为八年级仍在 7–9） | 70 号新增 `t.sy(ts)`：把写成 2026–2027 学年的时刻按真实当前学年平移整年（保持月日、钟点与相互间隔）；三份文件里计量时钟的设定与相关比较都经 `t.sy()`。今天（2026–2027 学年）平移量为 0，值与原来完全相同 |
| `db/tests/run.sh` 并发场景 17 | 沿用场景 15 固定的“当天”计量时钟，而合成学生 Z1 的届别固定为 2028（79za 按建档时刻推算） | 2028-09-01 起 Z1 已毕业，前提不成立 | 本场景内把计量时钟固定到北京时间 2028-08-31 10:00（同 79za 的做法），结束后恢复；“已毕业的一届”取“在两个时钟下都已毕业”的那一届，让后面 0051、0052 回滚测试的前提照旧成立 |
| `services/bff/tests/harness.ts` 的计量时钟起点 | 写死 2026-10-15；建档按真实 `now()` 推届别，年级按计量时钟推 | 2027-09-01 起九年级学生在计量时钟下是八年级，诊断 422 NO_TARGETS | 起点改为北京时间“前天”的 00:00Z（`syntheticDayStart()`；若前天属上一学年，取本学年 9 月 1 日），宵禁用例的时刻改用 `atBeijing(时, 分, 天偏移)`（诊断、再练、复测三份集成测试）。总在真实时间之前，且与之同一学年 |

## 三、实现时定下的细节
1. **分区窗口放在测试库里，不放迁移**：迁移的设计是“预建到 2027-12，之后由定时任务续建”（0062），测试库补窗口只是模拟定时任务已经运行，不改变迁移行为；
   `db/tests/79zj_data_maintenance.sql` 自己删掉将来几个月的分区再核对续建，不受影响。
2. **`t.sy()` 平移整年而不是换成相对“今天”**：这几份文件依赖精确的月日、钟点（宵禁、北京时间 0 点切日、14 天试用到期），平移整年保留这些；
   平移后星期几会变，计量逻辑不看星期。
3. **BFF 计量时钟起点取“前天”**：取“昨天”时，宵禁用例推到“次日 05:00”可能晚于真实时间；“前天”保证整个测试里计量时钟都在真实时间之前。
   往后推几十天的测试（Gate 0 场景推 31 天）在 8 月底运行时会跨学年，那些测试不看年级；分区窗口覆盖往后 6 个月。
4. **星期几**：BFF 集成测试在 +1 到 +6 天各跑一遍，结果见第五节。
5. **只改测试写法，不改断言意图**：没有删除、跳过任何测试。`db/tests` 里经 `t.sy()` 的时刻在本学年平移量为 0，取值与原来相同；
   BFF 计量时钟起点换成了近期日期，用例核对的仍是同样的钟点、间隔与结果。

## 四、29 个带“2026-11-30 及以后”日期字面量的文件
| 文件 | 结论 |
|---|---|
| `db/tests/40_constraints.sql`、`60_metering.sql`、`70_metering_functions.sql`、`78_metering_v2.sql`、`79l_meter_guard.sql`、`79zh_model_call_log.sql`、`run.sh` | 已改（第二节） |
| `db/tests/76_kge_map.sql`、`77_policy.sql`、`79b_kge_review_signoff.sql`、`79c_staff_auth.sql`、`79d_onboarding.sql`、`79k_auth_session.sql`、`79o_exam_prediction.sql`、`79v_policy_signoff.sql`、`79y_policy_decisions.sql`、`79z_policy_followups.sql`、`79za_policy_pr4.sql` | 安全：拨钟 +1、+3 年通过。字面量是合成的发布日期、届别年份（2027–2033）或显式设定的计量时钟（79za 的 2028-08-31、2025-08-31 前后，学生届别由显式 `created_at` 推算），不与真实时钟比先后 |
| `db/tests/mutations.sh` | 安全：攻击面变异显式建 2028-01 分区再授权；分区窗口已有该月时 `ensure_monthly_partitions` 不重建，授权照样生效 |
| `services/bff/tests/auth.integration.test.ts`、`cohort.integration.test.ts`、`staging-otp-units.test.ts` | 安全：拨钟通过。时刻都经注入的时钟传入，学生届别由显式建档时刻推算 |
| `services/learning/tests/test_review_console.py`、`test_review_internal_test.py` | 安全：拨钟通过（只有上面第一节第 1 条的锁等待用例失败） |
| `tools/internal-test/tests/internal-test.test.ts` | 安全：拨钟通过；时刻都是传入的参数 |
| `apps/web/tests/internal-test.test.ts`、`practice.test.ts`、`review.test.ts` | 安全：拨钟通过；日期只用于格式化与展示 |
| `apps/web/e2e/practice.spec.ts`、`review.spec.ts` | 只做静态核对，没有拨钟跑（端到端要起整套服务）：practice 的 `2026-12-01 10:00` 是合成学习服务桩里的常量，只核对显示；review 的 2026-10-15 是过去的合成作答时刻，2032、2033 是合成政策年份。都不与真实时钟比先后 |

## 五、检查
- 拨钟：见第一、二节；`db-test` 在正常、+1 年、+3 年都通过（拨钟时去掉场景 16、16b）。其余目标在 +1、+3 年除第一节列出的 libfaketime 用例外全部通过；BFF 全部 541 条在 +3 年 537 通过、4 条是语句超时类。
- 星期几：BFF 全部集成测试（285 条）在 +1 到 +6 天各跑一遍，全部通过。
- `make knowledge-mutation CONTRACT_STRICT=1`（正常时钟，本机 4 核）：对照不再超时。第一次跑 219/220，“审查：部分给分规则的多余键被丢掉”一条超过单条 120 秒；把这条变异单独打到源码上跑对应的 `tests/test_service_db.py` 只用 7 秒就失败（被发现），重跑整套 220/220 全部被发现（26 分钟）。那一次超时没有复现，照实记录。
- 正常时钟下 `make check` 严格模式（2026-11-30，本机 4 核；全量超过会话里单个后台任务的时长上限，按 `check` 先决目标的原顺序分段跑；
  `d62eb69` 与 `4d4a59a` 之间只差本文件一行，测的是同一份代码）：
  | 段 | 提交 | 内容 | 结果 | 用时 |
  |---|---|---|---|---|
  | 1 | `d62eb69` | persona、contracts、aya、adapters 四组 | 通过（`db-test` 3408 项断言） | 36 分钟 |
  | 2 | `4d4a59a` | learning-a、learning-b | 通过 | 28 分钟 |
  | 3 | `4d4a59a` | bff-web | 除 `web-test` 外通过：`bff-mutation` 572 个变异全部被发现（新脚本）、`stage-mutation` 115 个、`claims-mutation` 10 条全部被发现；`web-test` 只有 `e2e/glyphs.spec.ts` DPR2 两例（light、dark）失败，e2e 196 通过、2 失败 | 90 分钟 |
  | 4 | `4d4a59a` | kge-tools、kge-model、knowledge、insight | 通过；`knowledge-mutation` 220 条、`insight-mutation` 273 条全部被发现 | 80 分钟 |
  | 5 | `4d4a59a` | `db-mutation` 分片 1/2、2/2 | 通过，各 653 个变异全部被发现（共 1306） | 42 + 42 分钟 |
  - `glyphs.spec` DPR2 两例是本机 Chromium 与 CI 的渲染差异（unlit 填充比例超上限 0.1），#76 时同样出现；CI 上同一检查在 https://github.com/zeemen/starbuddy/actions/runs/46319970886 通过。与本 PR 改动无关（本 PR 不动前端代码与星图字形）。

## 六、待人确认
- 与另一个会话重复：#76 期间建的建议任务卡“修 knowledge-mutation 对照超时”已被另开会话执行（分支 `claude/festive-turing-m6rdvh`，对照缺省 900 秒，没开 PR）。
  本 PR 也改了同一处（对照缺省 600 秒，另外把洞察服务、BFF 的变异脚本按同一写法拆开）。两边合一个即可，另一个分支不要再合，否则会冲突。
- 拨钟测试是否进 CI：本次按默认不进（libfaketime 为 GPL-2.0；且它会让 Postgres 的超时失效，进 CI 要先把那几类用例排除）。
