# Gate 0 证据包

- 依据：`docs/archive/开发计划-v2.0（已被v3.0取代）.html` 第六章“阶段 0 验收清单”（第 414–427 行）；执行方法 `.claude/skills/gate-check/SKILL.md`（参数 0）。
- **本版取证：2026-11-30，证据对应 `main` 的 `91cb9d2`**（#75 合并）。取证从工作树 `ff191f1` 开始，它比 `91cb9d2` 只多一份规格文档（`specs/gate0-evidence-refresh-1129/spec.md`）。`make check` 第一次运行暴露了一个测试日期炸弹，修复（`ae91fd9`，只改 `db/tests/78_metering_v2.sql`）之后在 `ae91fd9`、`38bc081`、`7c1f683` 上分段重跑；这三个提交之间只差本文件，测的是同一份代码（见“运行检查”）。
  规格见 `specs/gate0-evidence-refresh-1129/`。上一版（2026-10-01，锁定 `d0ba0f7`，及其后的“记录”附注）见 git 历史。
- 文中路径一律指 `91cb9d2` 上的文件。仓库历史经过整体重导入，多数文件的“最后修改提交”都落在少数几个批量提交上，不再逐文件标提交号；需要时以 `git log -- <路径>` 为准。
- 判定只取三种：**满足 / 不满足 / 无法自动判断（需人）**。本文件**不下总体结论**，Gate 0 是否通过由人决定。
- 规则 14：留出集只引用教研负责人交回的报告；本次取证没有打开任何留出集文件（`evals/persona/diandian/holdout.txt`、`evals/kge-tagging/run_holdout.sh`）。但 `make check` 里的 `eval-persona` 会**程序读取**点点留出集的冻结名单（`evals/persona/diandian/compare.py` 的 `HOLDOUT_PATH`、`evals/persona/diandian/run.py` 的 `read_holdout`），本次运行同样如此。
- 文中“合成”指固定种子生成的合成数据与 test 环境假供应商，不代表真实学生或真实模型表现（规则 8）。
- 债务与决策编号（B = 阻断级待决、T = 技术债）引自 `docs/gates/w13-debt-and-decisions.md`；B 类的现状以该文件“2026-11-30 核对（阻断级）”一节为准，T 类以“2026-11-09 核对”一节为准。

## 判定一览

| # | 类型 | 条件 | 判定 | w13 编号 |
|---|---|---|---|---|
| H1 | 硬 | 三科能写入同一学生模型（原“四科”，2026-10-01 改） | 不满足 | B03、B04 |
| H2 | 硬 | 家长隔离与扣次幂等通过 | 不满足 | B05、B06、B17、B24、T17 |
| H3 | 硬 | 点点跨模型一致性有明确结论 | 不满足 | B07、T50 |
| H4 | 硬 | 数学、道法知识切片过门 | 不满足 | B08、B09、B10、B11、B12、T33 |
| H5 | 硬 | 画像底线 | 不满足 | B13、B14、B15、B16、B17、B18、T24 |
| S1 | 软 | 契约测试覆盖率 | 满足 | T02、T03 |
| S2 | 软 | 页面优先对照评测 | 不满足 | B08、T30 |
| S3a | 软 | 人设家族级回归在 CI 中运行 | 无法自动判断（需人） | T05、T08 |
| S3b | 软 | 发布闸门三科各有一个版本（原“四科”） | 不满足 | T01 |
| S4 | 软 | 监管分类意见；境内试点环境 | 无法自动判断（需人） | B20、B23 |
| S5 | 软 | 单位经济首版 | 无法自动判断（需人） | T39 |

分项判定同样只用上述三个判定词；括号里可以补充说明（范围、依据、需谁决定），但不引入第四种判定。条件级判定以上表为准。

与上一版（2026-10-01）相比，条件级判定的变化见文末“与上一版的差异”。

---

## H1 · 三科能写入同一学生模型（硬；原“四科”）　判定：**不满足**

计划要求的证据：20 名测试学生三科事件与节点查询记录；星图截图（计划原文为“四科”，2026-10-01 用户决定改为三科，英语搁置不计）。不满足的依据：合成配置下掌握不落到节点（节点一律 `evidence_only`）、基线复测走不到（只在已准入合成题的切片里走通，见“复测”分项）、星图截图没有点亮星。

| 分项 | 证据 | 分项判定 |
|---|---|---|
| 20 名学生三科事件写入同一学生模型 | `tools/e2e-cohort/sample/`（`summary.md`、`checks.json`、`events.csv`、`students.csv`、`nodes.csv`、`retests.csv`、`run_metadata.json`）：合成学生 20 名，三科（数学 aya、语文 wenli、道法 zhixing）都有事件的 20 名；证据事件 aya 232、wenli 140、zhixing 54；十二条断言全部通过；报告头标“**合成联调，不是内测结论**”。**样例来源**：`run_metadata.json` 记 `commit = 1878a83…`、`worktree_dirty: false`（干净工作区重生，w13 T10 已完成），插件契约 1.0.0（已签字，`specs/contract-v1.0-signoff`）、`learning-internal` 1.1.0。`services/learning/tests/test_e2e_cohort.py` 把每次联调渲染出的证据包与样例逐字节比对，随 `learning-test` 进入 `make check`。 | 无法自动判断（需人：合成证据能否作 Gate 证据，`specs/e2e-integration-sprint5/lessons.md` 待人确认 #3） |
| 节点查询记录 | `nodes.csv` 201 行，状态**全部** `evidence_only`。复测与掌握已由 KGE-04 第二步的真实调度驱动（`run_metadata.json` 的 `retest_scheduler`），但联调用的是合成、未签字的数学掌握配置，数学证据在重放里全部不计入（`checks.json`：插件诊断没有判分结果；阿鸦合成内容包题目全部未准入，判分带 `content_not_admitted`、待复核）；知行、文砺没有掌握配置。 | 不满足（合成配置下掌握不落到节点） |
| 复测 | 基线：`retests.csv` 0 次；断言 `retest_via_retest_task` 显示“通过（0 次，未走到）”：计入 0 条（插件诊断没有判分 `no_grade`；联调的 6 道阿鸦题未准入 → 判分待复核 `pending_review`）→ 没有节点键掌握 → 没有复测任务。没有编造复测。切片（2026-12-20，`specs/e2e-retest-admitted-synthetic` 方案 B）：基线全部断言之后另建 4 名合成切片学生，只做 8 道经发布闸门签到 `admitted` 的合成阿鸦题（`SYN-RT-*`，自拟题干与答案；合成内容包副本的准入依据是全零占位摘要，切片阿鸦进程只为读这份副本开候选版开关），复测由 `platform.retest_task` 驱动、经同一 grade 写入路径执行：R01、R02 各 1 次（rung0，复测做对 / 做错，都计入掌握重放），R03（高提示做对，只有 `hint_followup`）、R04（做错）不执行；断言 `retest_via_admitted_slice` 通过，明细 `retest_slice.csv`。 | 无法自动判断（需人：已准入合成题的切片走通真实调度复测 2 次；基线因内容未准入与诊断无判分仍 0 次；合成切片能否作 Gate 证据由人定） |
| 星图截图 | `tools/e2e-cohort/sample/starmap/`（`S01-student.jpg`、`S01-guardian.jpg`、`S02-student.jpg`、`S03-student.jpg`、`starmap.json`、`provenance.md`）：`status = captured`，页面是星图 v0（“掌握未写库，无点亮星”），截图时 `worktree_dirty: true`。另有星图 v1 截图 `tools/e2e-cohort/sample/starmap-v1/`，标“**未启用**”（开关默认关，test 环境、合成数据），只说明页面样子，不是同一学生模型的证据。 | 不满足（截图里没有任何点亮的星；截图生成于未提交的工作区） |
| “四科”改“三科” | 已决定（2026-10-01 用户决定：Gate 0 “四科”改为“三科”，英语搁置不计；`specs/adapter-echo-sprint3/lessons.md`；w13 B02 已关闭）。 | 满足（口径已定） |

其他偏离（`specs/e2e-integration-sprint5/lessons.md`）：道法没有诊断，只走批改与复测；三科内容包只有九年级；计量零新增是“没有经过 BFF 的零”（w13 B06 ④）。

---

## H2 · 家长隔离与扣次幂等通过（硬）　判定：**不满足**

计划要求的证据：渗透测试报告；计量并发、断线、重试、回滚测试。

| 分项 | 证据 | 分项判定 |
|---|---|---|
| 渗透测试报告（第一轮） | `docs/security/pentest/` 只有交接包模板（`coverage.md` 空白模板、`findings.csv` 只有表头、`report-template.md`、`scope.md`、`rules-of-engagement.md`）；`specs/household-pentest-sprint3/lessons.md`：“**渗透测试本身没有执行**”；仓库内没有 `docs/security/pentest/<日期>-round1/`（w13 B05）。 | 不满足（报告不存在） |
| 渗透测试报告（第二轮：用户入口、会话、真实部署拓扑） | `specs/household-pentest-round2/spec.md` 状态（2026-11-07 核对）：仓库侧回归已随统一壳 4-H 的 H6 实现（`services/bff/tests/route-matrix.integration.test.ts`、`auth.integration.test.ts`），R 类（部署拓扑）与 S2 待 staging 部署后补测，**渗透测试本身未执行**，执行方与时间窗待人定。该 spec 写明两轮都完成、严重与高级别发现全部关闭或书面接受之后，硬条件“家长隔离”才算有证据（w13 B05）。 | 不满足（报告不存在） |
| 自动化隔离基线 | `db/tests/20_rls_household.sql`；`db/tests/80_attack_surface.sql`（每表 ENABLE + FORCE RLS、SECURITY DEFINER 函数核对、授权与策略快照、可见性矩阵、函数越权矩阵，T17 已扩到全部应用 schema）；渗透夹具 `db/pentest/`（`make pentest-env-test`）；攻击面清单 `docs/security/attack-surface.md` 与 `docs/security/check_attack_surface.py`；联调断言 `isolation_rls`、`guardian_links_backed`（H1）。**前提**：结论**仅在一次性库按序应用全部迁移（0001–0064）时成立**：0010–0064 除 0016 外文件头都写着草稿，仓库里没有任何执行或副本演练记录；staging 已有 RDS，但库里没有数据（w13 B24，`specs/launch-lt03-cloud-staging/lessons.md`）。另：已绑定家长在库层可读学生全部证据，含诊断作答与过程原文（w13 B17）。 | 满足（仅限一次性库按序应用全部迁移的范围；共享环境需人确认迁移执行，B24） |
| 计量并发 / 断线 / 重试 / 回滚 | 库层：`db/tests/70_metering_functions.sql`（同 key 重试、失败回滚、预留后断线由过期任务退回、过期后同 key 重试）、`db/tests/78_metering_v2.sql`、`db/tests/79l_meter_guard.sql`。BFF 层：`services/bff/tests/gate0.integration.test.ts`（23 项）场景 1–6（20 连接并发扣同一额度恰好 1 个成功、预留提交后断线同 key 重试只扣一次、提交前连接被杀不留痕、结算前失败回滚、过期与结算并发不死锁、24 小时复看、选科 / 单日上限 / 试用并发）；单独运行结果见文末“单独命令”。压测：`tools/loadtest/sample/baseline.md`“计量一致性（压测后）”零泄漏，但批改没有 BFF HTTP 入口，压测经计量驱动桩直接调用 BFF 的 `meteredCall`，且为本机 small 档。扣次相关的口径（w13 B06）：转人工复核按成功扣 1 次，2026-11-24 定为维持现状（`specs/review-pending-metering/spec.md`）；诊断预留过期，迁移草稿 0058 让有效期内开始的诊断在预留过期后仍可写入，但“10 分钟内没交题则过期不扣”的口径本身未改；模型路由接口调模型前按 `usage_id` 核对计量、按 (学科, `usage_id`, 幂等键) 进程内去重（B06①，迁移草稿 0086 待人执行；执行前仍是“已接受风险”，`services/learning/learning/route_guard.py`）；联调回放不经 BFF。 | 无法自动判断（需人：B06 签字；自动化部分只在库层与 BFF `meteredCall` 范围内满足） |

---

## H3 · 点点跨模型一致性有明确结论（硬）　判定：**不满足**

计划要求的证据：三家模型对照报告与决策记录（w13 B07）。

| 分项 | 证据 | 分项判定 |
|---|---|---|
| 对照工具 | `evals/persona/diandian/`（`run.py`、`compare.py`、`r2report.py`、`r2_criteria.yaml`、`postproc/`、`revisions/`）。 | 满足（仅工具具备，不是结论） |
| 对照报告 | `evals/persona/reports/` 只有 `r1-sample-fake/`、`r2-sample-fake/`（三家**假候选**的流程样例）。`specs/diandian-consistency-r2-sprint3/lessons.md`：“**真实首轮与二轮没有跑**”。`docs/compliance/vendors.md` 已登记模型供应商草稿条目，但“**目前没有任何已批准的真实供应商**”。 | 不满足（真实三家对照未跑） |
| 决策记录 | `specs/diandian-consistency-r2-sprint3/adr-08-decision-record.md` 状态“草稿，待真实二轮与签字”，结论未勾、依据栏与签字栏空白（ADR 08 本身已于 2026-10-09 采纳，这份是二轮结论的决策记录）；留出集汇总未交回。 | 不满足 |
| 留出集封存 | **构建方已接触留出集原文，需重新封存**（`specs/diandian-consistency-r2-sprint3/lessons.md`；w13 B07），仓库里没有重新封存的记录。ADR 04、08 已于 2026-10-09 采纳（`docs/adr/README.md`），但 ADR 08 #3 通过标准“无默认，需讨论”（`docs/reviews/decisions-2026-10-09.md`）；点点在登记表里没有 Prompt（`packages/personas/registry.yaml`），后处理 `safe_reply` 仍是占位。另见文首：`eval-persona` 程序读取冻结名单。 | 无法自动判断（需人：教研负责人重新封存） |

---

## H4 · 数学、道法知识切片过门（硬）　判定：**不满足**

计划门槛：课标承接 100%；留出集无处可标 < 2%；kappa ≥ 0.7；打标 Top-1 ≥ 90%；核心节点页面发布率 100%；道法采分点一致率 ≥ 90%。人工产出（编纂规范 v1、页面仓库、各 `gold/` 目录）均未到位：仓库里没有任何 `evals/*/gold/` 目录（w13 B08）。

| 指标 | 工具 / 证据 | 分项判定 |
|---|---|---|
| 课标承接 100% | `services/knowledge/knowledge/m1.py`（`curriculum_coverage`）。节点—课标承接关系没有表，库上数据时恒为“不可计算：承接关系未入库”（w13 B09，未变：0011 只有 `aligned_to` 边类型）。仓库内没有真实 M1 报告。 | 不满足（未产出） |
| 留出集无处可标 < 2% | `evals/kge-tagging/run_holdout.sh`（教研负责人在封存环境执行，规则 14）；没有教研交回的报告。 | 无法自动判断（需人：待教研报告） |
| kappa ≥ 0.7 | `evals/kge-tagging/kappa.py`；`evals/kge-tagging/gold/` 不存在，`fixtures/` 为合成格式样例。 | 不满足（未产出） |
| 打标 Top-1 ≥ 90% | `evals/kge-tagging/top1.py`；`evals/kge-tagging/fixtures/tagging-report.json` 为合成（`map_version 9.9.9-syn`）。 | 不满足（未产出） |
| 核心节点页面发布率 100% | `services/knowledge/knowledge/m2.py`；道法 viewpoint 节点挂不了页面（`specs/kge-m2-gate-sprint5/lessons.md` 偏离 #3 / A1；w13 B11）；道法教材投影在现 schema 上写不成 verified（w13 B10）；核心节点清单待教研签字（A2、A5）；审核台同一 staff 可自改自签自发（w13 B12）；B10–B12 在 0037–0064 里都没有对应的迁移，未变。没有真实 M2 报表。 | 不满足 |
| 道法采分点一致率 ≥ 90% | `evals/daofa-grading/grading.py`，`fixtures/` 为“合成、非金标”，报告标“流程样例”。 | 不满足（未产出） |

`make kge-m2` 需执行人给真实输入，不进 `make check`；`services/knowledge/tests/test_m2.py` 只证明合成夹具上的计算流程。M1 报告快照摘要已补（`specs/kge06-weekly-revision/lessons.md`）；T33 只剩留出集执行人。

---

## H5 · 画像底线（硬）　判定：**不满足**

计划要求：对学生家长可见的陈述 100% 引用判断；禁用推断 0；C 级识别内容不生成结论；删除覆盖全表。

| 分项 | 证据 | 分项判定 |
|---|---|---|
| 可见陈述 100% 引用判断 | 首份报告 `services/insight/insight/report.py` 每句带判断 ID，检查不过不出报告；周报迁移草稿 `db/migrations/0036_insight__weekly_report.up.sql` 与 `db/tests/79r_weekly_report.sql` 逐句核对判断；信任界面 `data-claim-id`。**运行时核对已做**（w13 T21 已完成，`specs/tech-debt-batch2`）：`apps/web/e2e/claim-binding.ts` 用一次性库里的判断账本核对页面上每个 `data-claim-id`（属本学生、状态可展示、未过期，待验证只画虚线；推翻、撤回与别的学生的判断 ID 不出现；占位模板句只出现在带 ID 的元素里），接入首份报告、月计划、星图 v1、信任界面四处 e2e；T21 没覆盖“为什么”页与考试、对账卡（端到端环境没有洞察服务 explain，`specs/tech-debt-batch2/lessons.md`）。**合成模板，没有真实陈述**：洞察服务只有 `syn.*` 占位模板，`services/bff/config/shell.json` 的 `external_claim_templates` 为空，壳内与周报都不显示任何判断陈述（w13 B14）；授权再核对已接线：缺省 `DbActorVerifier` 调迁移草稿 0044 的 `insight.verify_actor`，函数不可用时一律不通过，所以 0044 执行前真实环境里 `insight.explain` / `insight.dispute` 仍不可用；导出、删除经洞察服务回 501，接线二选一未定（w13 B15）。B14 未变：`TODO_COPY` 占位随新功能还在增加。星图 v0 星上没有 `claim_id`，按规则 11 过渡条款运行（w13 T24）。 | 无法自动判断（需人：B14 模板登记、0044 执行与导出删除接线、过渡期展示口径） |
| 禁用推断 0 | `services/insight/tests/test_forbidden_inference_sie03.py`（五类来源零命中、各带注入反例），随 `insight-test` 进入 `make check`。词表 `docs/design/sie/forbidden-inference.v0.yaml` 仍是 `status: draft`、未签字，“粗心”单独出现仍不命中（只拦特质句式）；英文 `learning style` 已有词条，anxiety 只有 `anxiety disorder`；“名次与录取概率”放在另一份草稿词表 `docs/design/sie/no-promise.v0.draft.yaml`，同样未签字（w13 B13）。 | 无法自动判断（需人：B13 词表签字与口径） |
| C 级识别内容不生成结论 | **三层都已排除 C 级**：①学习服务：证据等级由学习服务推导，C 级不更新学习者模型（`services/learning/learning/attributes.py`、`services/learning/tests/test_evidence_attributes.py`）；②KGE 掌握计算：C 级证据不计入，B 级封顶、旧证据与未准入内容按 B（`services/learning/learning/mastery/evidence.py` 第 3、7 步）；③洞察服务（2026-11-29，`specs/sie-evidence-level-claims`）：生成判断前在同一事务里读证据等级，C 级证据不进 `insight.claim.evidence_ids`、只有 C 级的单元不生成判断，“成立”至少要一条 A 级证据、等级未知按 B（`services/insight/tests/test_evidence_levels.py`，含库上用例）。画布与语音：LT-04（2026-10-20）起学习服务对一切非键盘通道一律回 400（`services/learning/learning/attributes.py`），现在等级只可能是 A（键盘）或 C（申诉）；ADR 15 输入通道服务上线后是否封顶 B 或部分放行，由人定（`specs/launch-lt04-learning-internal-v1/lessons.md`）。申诉期间原 A 级证据不降级，2026-11-22 定为维持现状（`specs/appeal-original-evidence`）。仍未覆盖：`skill_observation` 没有等级标记（要迁移；目前不会被触发：C 级不写能力观察，B 级现在产生不出来）。 | 无法自动判断（需人：输入通道服务上线后的定级口径；`skill_observation` 等级标记） |
| 删除覆盖全表 | `db/tests/79q_erasure_coverage.sql`：按值全库扫描，执行后内容标记零处、ID 标记只剩按理由保留的豁免表。w13 B16 部分完成：档案页已有表并登记进删除清单（迁移草稿 0037）；迁移草稿 0083（`specs/b16-erasure-coverage-gaps`）给 staff 七表加库层守卫、删除执行置空 `trial_claim` 的学生键、验证码表进删除清单，限流表靠留存清理兜底（0063 草稿，最长 2 天）；导出包暂存已落库并进清单（0081 草稿）。库外存储（对象存储、备份、日志）、只追加的计量流水、14 周岁以上学生本人的导出与删除入口仍未处理。另：家长在库层可读诊断过程原文（w13 B17）：迁移草稿 0082 收回 BFF 对证据、作答、观测、错因、判分、判分维度 6 张表的读权限（`specs/b17-guardian-evidence-scope`），由人执行后关闭。 | 不满足（B16 缺口待人确认） |

---

## 软条件

### S1 · 契约测试覆盖率　判定：**满足**

插件契约 1.0.0（`specs/contract-v1.0-signoff`）与 1.1.0（2026-11-29，`packages/contracts/openapi/plugin-api.v1.1.yaml` 的 `info.x-signoff`，`specs/contract-v1.1-signoff`）都已签字；缺省版本仍是 1.0.0，覆盖率报告按 1.0.0 那一遍计（`Makefile` 的 `conformance` 目标注释：“Gate 0 仍取上面 1.0.0 那一遍”）。通过线（开发计划 v2.0 第六章）：阿鸦 6/6、知行与文砺 ≥ 5/6。下表报告都由本次 `make check` 生成（2026-11-30 01:22 UTC，见“运行检查”）。

| 科目 | 证据 | 分项判定 |
|---|---|---|
| 阿鸦 | `conformance-aya.json`：contract 1.0.0，adapter 0.2.0，6 / 6（diagnose 4、plan 4、teach 5、grade 21、generate_variation 5、report 4 项用例，0 失败）。另跑 1.1.0 一遍（`conformance-aya-v1.1.json`）：同样 6 / 6，只读方法 present_item 7、list_lessons 3 项通过。 | 满足 |
| 知行 | `conformance-zhixing.json`：contract 1.0.0，adapter 0.1.0，5 / 6（teach 未实现；diagnose 4、plan 4、grade 13、generate_variation 4、report 4 项用例，0 失败）。1.1.0 一遍同样 5 / 6，present_item 4 项通过，list_lessons 未实现。 | 满足 |
| 文砺 | `conformance-wenli.json`：contract 1.0.0，adapter 0.1.0，5 / 6（teach 未实现；diagnose 5、plan 4、grade 10、generate_variation 4、report 4 项用例，0 失败）。文砺不在 PLT-12 范围，不跑 1.1.0。 | 满足 |
| 开口成章 | 已搁置，按三科口径不计入本条（2026-10-01 用户决定）。 | 满足（不计入，口径已定） |

上一版的“三科版本口径不一致”已消除：三科都在已签字的 1.0.0 下计。仍记录、供人参考（不影响通过线）：一致性夹具由实现会话起草、需独立复核（w13 T02，未做）；平台侧核对与泄露检查只覆盖 grade、diagnose（w13 T03，未做）。

### S2 · 页面优先对照评测　判定：**不满足**

`evals/kge-compile/compare_retrieval.py`；仅有 `evals/kge-compile/reports/sample-synthetic/compare-retrieval.md`，报告头“**流程样例，不是评测结论**”，12 题合成金标，少于 50 题下限。`evals/kge-compile/gold/` 不存在（w13 B08）。没有真实结论报告，也没有“未达标以切块检索为主路径”的书面决定（w13 T30 卡在人）。

### S3a · 人设家族级回归在 CI 中运行　判定：**无法自动判断（需人）**

- **CI 在跑**：`.github/workflows/check.yml` 的 persona 分组在每个 PR 与推送到 main 上跑 `make check-group-persona-light`（严格模式），并上传 `persona-report`。其中 `eval-persona` 目标本身包含人设变异测试（`evals/persona/scripts/mutations.py`），所以人设回归的变异也随每次 PR 运行；其他组的 `*-mutation` 目标要在 Actions 里手动选 scope=mutation（工作流文件头注释写明了这一代价）。最近一次 PR 上的运行：#75 的 check run 46279543945，`make-check (persona)` 通过。
- **回归内容**：本次 `make check` 中 `eval-persona` 通过，输出仍是“**录音 有效 0 / 过期 0 / 缺失 0**”：没有任何录音参与回归，只覆盖评分器自检、家族级检查器与治理检查，不含真实或录制的模型回复（仓库里没有人设 Prompt，`docs/personas/prompts/` 不存在）。2026-11-29 起回归也读已发布的讲评课内容包（`specs/lesson-persona-regression`），仓库里还没有，报告记“没有已发布的讲评课”。
- 需人：没有录音的回归能否算“人设家族级回归在运行”，以及变异测试改为手动之后的守护口径。

### S3b · 发布闸门三科各有一个版本（原“四科”）　判定：**不满足**

发布闸门的平台部分已实现（迁移草稿 0039 的 `platform.publish_content_version` / `change_admission`，发布门禁拒收非严格或带标记的 C9 检查；`specs/release-gate-sprint4`、`specs/tech-debt-batch3`）；没有任何一科的经闸门、真实签字的内容版本记录（w13 T01 卡在人）。阿鸦讲评课内容包的构建与审核记录（`specs/stage-lesson-staging`、`specs/lesson-authoring-check`）是讲评课自己的发布流程，仓库里还没有已发布的讲评课。英语搁置不计。

### S4 · 监管分类意见；境内试点环境　判定：**无法自动判断（需人）**

均在仓库外。仓库内有 `docs/adr/09-data-residency.md`、`docs/adr/10-domestic-hosting-selection.md`、`docs/compliance/vendors.md`（已登记模型与 OCR 供应商的草稿条目，**没有任何已批准的真实供应商**）；没有监管分类意见书、排期函或境内试点环境的验收记录。ADR 09、10 已于 2026-10-09 采纳，云厂商定为阿里云华北 2，staging 阶段 A / B（网络、RDS、OSS、日志、镜像仓库）已建、阶段 C 集群暂缓；ICP 与等保未启动（12 月只做内部 staging；`specs/launch-lt03-cloud-staging`、`specs/launch-test-2026/spec.md`；w13 B20）。同意与监护（B23）：staging 由人登记同意文本版本（`BFF_CONSENT_VERSIONS`），真实同意书模板、按年龄区分与 `purpose_grant` 都没有。

### S5 · 单位经济首版　判定：**无法自动判断（需人）**

`tools/loadtest/sample/cost-report.md`：数学、语文、道法 × 基本 / Plus / Pro / Max 的 P50 / P90 与敏感性分析；英语行“搁置，无数据”。报告头：“**合成估算：示例价、非真实会话数据**”。多科分摊口径、使用分布、价格待定（w13 T39，未做）。

---

## 运行检查

### make check

命令（仓库根目录，严格模式）：

```
make check CONTRACT_STRICT=1 PYTHON=.venv-contracts/bin/python PGBIN=/usr/lib/postgresql/16/bin PW_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium
```

本机 4 核，全量一遍超过两小时，超出会话里单个后台任务的时长上限，所以分段跑完。分段只是把 `check` 的先决目标（`check-core` 的十一组加 `db-mutation`）按原顺序拆开，命令参数不变。

| 段 | 提交 | 时间（UTC） | 范围 | 结果 |
|---|---|---|---|---|
| 0 | `ff191f1` | 00:39–01:00 | 全量 | **失败**，停在 `db-test`：“FAIL: 新家庭开通试用：14 天，配置取当前已发布版本”。原因见下方“日期炸弹”。 |
| 1 | `ae91fd9` | 01:03–03:03 | 全量，跑到 `bff-web` 组的 `bff-mutation` 时到达后台任务两小时上限被停 | 停止前全部通过（persona、contracts、aya、adapters、learning-a、learning-b 六组，以及 `bff-test`） |
| 2 | `38bc081` | 03:04–04:45 | `bff-web` 组其余：`bff-mutation internal-test-tool-test web-test web-claims-mutation stage-test stage-mutation`（`make -k`） | 只有 `web-test` 的 `glyphs.spec` 两例失败（见下），其余通过 |
| 3 | `38bc081` | 04:45–06:16 | `check-group-kge-tools check-group-kge-model check-group-knowledge check-group-insight`（`make -k`）。原本同一段接着跑 `db-mutation`，按速度估算会超过时长上限，跑到一部分时停掉，改为段 4 分片重跑 | 只有 `knowledge-mutation` 没跑成（见下），其余通过 |
| 4 | `38bc081`（1/2）、`7c1f683`（2/2） | 06:17–07:11、07:11–08:06 | `db-mutation`，按 CI 的做法分片（`DBMUT_SHARD=1/2`、`2/2`；CI 分 12 片） | 通过：两片各 653 个变异全部被发现，共 1306 个 |

`ae91fd9`、`38bc081`、`7c1f683` 之间只差本文件；运行期间工作树里的改动也只有本文件。

**日期炸弹（与本次取证无关，修复随本 PR 提交）**：`db/tests/60_metering.sql` 按真实 `now()` 发布合成配置 `synthetic-plan@1`，`db/tests/78_metering_v2.sql` 原来把正式额度配置 `v12-pilot@1` 的发布时刻写死为 `2026-11-30 00:00:00+00`，靠它晚于前者成为“当前已发布版本”（`platform.current_plan_config` 按 `published_at DESC, version DESC` 取）。真实时间过了这一刻，合成配置就成了最新，这条断言从此必败。修复改用 `clock_timestamp()`；之后 `make db-test CONTRACT_STRICT=1` 通过（3408 项断言）。修复前 `main` 上任何 PR 的 contracts 组都会因此失败。

**摘录**（各目标的最后一行或计数；完整日志的 sha256 见本节末）：

| 目标 | 输出 |
|---|---|
| eval-persona | 用例 120 条、九类、留出集 34 条、核心可自动判定 88%；评分器自检 120 条 × 两组、红线 6 条；人设治理回归“检查器自检 74/74，录音 有效 0 / 过期 0 / 缺失 0” |
| eval-persona-mutation | 119 个变异全部被发现（点点评分器 44、人设治理组件 51、一致性二轮 24） |
| persona-registry-check | 登记 Prompt 3 份，豁免 0 处 |
| voice-blind-mutation | 27 个变异全部被发现 |
| contract-test | 通过；v1.0、v1.1 均“已签字”合法；v1.1 33 个示例、只做增量，present_item 另加 107 个反例全部被拒绝 |
| mutation-test（契约） | 359 个变异全部被发现（服务契约 108、允许清单 3、v1.0 26、v1.1 79、知识服务 v0.10 40、learning-internal v1 57） |
| taxonomy-check | 通过（4 科 32 个编码，12 个待教研拍板）；警告：契约示例里的 `zhixing.locate` 不在映射表中 |
| attack-surface-check | 74 条攻击面、539 条引用有效；147 个 SECURITY DEFINER 函数与授权快照一致 |
| sie-dictionary-check | 54 个字段、9 个退役字段、词表 10 类；20 个反例全部被拦下；字段白名单 12 项 |
| log-field-check | 210 个文件 |
| conformance | 见 S1（报告生成于 01:22） |
| conformance-mutation | 39 类违约、67 次注入全部被发现 |
| db-test | 64 个迁移 up → down → up、逐个 down → up 通过；3408 项断言 |
| adapter-aya-mutation / adapter-client-mutation | 139/139；43 |
| learning 组变异 | model-router 99、diagnosis 52、mastery 89 + 60、practice 35 + 24 + 39、internal-v1 46、retest 24 + 34、today 24 + 46、review-console 19 + 4 + 5 + 3 + 3 + 2 + 17 + 11 + 4、mock-exam 108、staging 99 + 9，全部被发现 |
| migrate-rehearse / deploy-check | 一次性库上 64 个迁移的副本演练通过；compose 2 份、IaC 13 个文件（R01–R22）、可观测性 O01–O06 通过 |
| bff-test | 通过（单测 + Gate 0 六类场景集成测试） |
| bff-mutation | 572 个变异全部被发现 |
| web-test | `next build` 与单测、静态检查通过；e2e **196 通过、2 失败、1 跳过**（下） |
| web-claims-mutation | 10 条变异全部被 T21 爬取发现 |
| stage-mutation | 115 个变异全部被发现 |
| KGE 工具与模型组 | kge-chinese 42、kge-dedupe 106、kge-calibrate 194、kge-irt 120 个变异全部被发现；`kge-import-db`、`kge-items-db` 第二段跳过（没有 legacy/aya 只读副本，按设计） |
| knowledge 组 | knowledge-test 678 通过；knowledge-material 16、knowledge-cache 41、knowledge-semantic 112 个变异全部被发现；**knowledge-mutation 未跑成**（下） |
| insight 组 | insight-mutation 273、scheduler 102 + 11、gate1 98 个变异全部被发现 |
| db-mutation | 分片 1/2、2/2 各 653 个变异全部被发现（共 1306 个） |

**本机没有通过的两处**（都不是本次取证改动引起的）：

- `web-test` 的 `e2e/glyphs.spec.ts:85`“DPR 2 · 16px 三态与保持态可辨”light、dark 两例：unlit 填充比例 0.146，上限 0.1。本机 Chromium 与 CI 的渲染差异，之前的会话里同样出现。CI 上同一检查通过：`main` 上 #75 合并的推送运行 [46319970886](https://github.com/zeemen/starbuddy/actions/runs/46319970886)（`91cb9d2`，2026-11-29 22:50，结论 success，含 bff-web 组）。
- `knowledge-mutation`：“对照（未变异）没有通过（退出码 124），变异结果不可信”。`services/knowledge/tests/mutations.sh` 给对照那次 pytest 套了 `timeout 120`，而本机整套知识服务测试耗时 182 秒（`knowledge-test` 的 678 例），对照必然超时，一个变异都没测。这是脚本的超时设置跟不上测试规模，不是变异漏检。CI 上最近一次手动变异运行 [44864584821](https://github.com/zeemen/starbuddy/actions/runs/44864584821)（2026-11-21，结论 success）中通过。超时修正另起，不在本次范围。

日志 sha256（会话临时目录，不入库）：段 0 `007d2d18…a302249`、段 1 `74bc8154…5e43d69`、段 2 `911a305b…311f2f2`、段 3 `38732ca6…8617a8`，段 4 `44388cef…6afd886`（1/2）、`c0632848…be163dd`（2/2）。

### 单独命令（工作树 `ff191f1`）

| 命令 | 结果 |
|---|---|
| `cd services/bff && PGBIN=/usr/lib/postgresql/16/bin bash ../../db/tests/pg-ephemeral.sh -- node --no-warnings --test --test-concurrency=1 --test-reporter=spec tests/gate0.integration.test.ts`（沿用 bff-test 的一次性库方式） | 退出码 0；`ℹ tests 23`、`ℹ suites 1`、`ℹ pass 23`、`ℹ fail 0`、`ℹ cancelled 0`、`ℹ skipped 0`、`ℹ todo 0`（上一版 22 项） |

---

## 与上一版的差异

上一版：2026-10-01，锁定 `d0ba0f7`，之后有几处“记录”附注与 2026-11-29 的一处改动（#75）。

**条件级判定**：H1–H5、S2、S3b、S4、S5 不变。S3a 上一版写成“CI 已运行（2026-11-09），回归内容仍不含录音”，不是三个判定词之一；本版按口径写回“无法自动判断（需人）”，理由不变（见 S3a）。**S1 由“无法自动判断（需人）”改为“满足”**：上一版需人的原因是阿鸦只在未签字候选版下 6/6、三科版本口径不一致，现在 1.0.0 已签字、三科同在 1.0.0 下达到通过线。

**分项判定与理由的变化**：

| 位置 | 上一版 | 本版 | 理由 |
|---|---|---|---|
| H1 · 20 名学生三科事件 | 无法自动判断（需人：合成证据口径）；证据注明样例生成于未提交的工作区、在未签字候选契约下取得 | 判定不变；证据改为干净工作区、已签字的 1.0.0 | 样例已重生（w13 T10、B01） |
| H1 · 节点查询记录 | 不满足（掌握未写库） | 不满足（合成配置下掌握不落到节点） | KGE-04 第二步已合入，掌握与复测由真实调度驱动；合成、未签字的数学配置下证据全部不计入 |
| H1 · 复测 | 不满足（复测为桩） | 无法自动判断（需人：已准入合成题的切片走通真实调度复测 2 次；基线因内容未准入与诊断无判分仍 0 次；合成切片能否作 Gate 证据由人定）（2026-11-30 取证时为“不满足（真实调度在合成内容下走不到复测）”） | 同上；复测 32 次（桩）→ 基线 0 次；2026-12-20 起另有复测切片 2 次（`specs/e2e-retest-admitted-synthetic`，见文末附注） |
| H1 · 星图截图 | 不满足（未生成） | 不满足（截图里没有点亮的星；生成于未提交的工作区） | v0 截图已生成 |
| H1 · w13 编号 | B01、B02、B03、T10 | B03、B04 | B01、B02、T10 已关闭 |
| H2 · 第二轮渗透测试 | spec 为草稿 | 仓库侧回归已实现，测试本身未执行 | `specs/household-pentest-round2/spec.md` 2026-11-07 核对 |
| H2 · 自动化隔离基线 | 前提：按序应用 0001–0036 | 前提：按序应用 0001–0064 | 迁移增加到 0064，仍全是草稿（B24） |
| H5 · 可见陈述 100% 引用判断 | 运行时 DOM 爬取未做；`ActorVerifier` 缺省一律不通过 | 运行时核对已做（T21）；授权再核对已接线，待 0044 执行 | T21 已完成；B15 部分完成 |
| H5 · C 级识别内容不生成结论 | 洞察服务侧缺约束与测试（2026-11-29 改为“KGE 侧按等级过滤未做”） | 三层都已排除 C 级；剩输入通道服务上线后的定级口径与 `skill_observation` 等级标记 | 2026-11-29 的改动写错了 KGE 侧（它早已排除 C 级、B 级封顶）；非键盘通道自 LT-04 起一律 400 |
| H5 · 删除覆盖全表 | 不满足（档案页未覆盖；B16 缺口待人确认） | 不满足（B16 缺口待人确认） | 档案页已有表并进删除清单（0037 草稿） |
| S1 | 无法自动判断（需人：阿鸦只在未签字候选版 1.0.0 下 6/6，知行、文砺按 0.9.0 计） | 满足 | 插件契约 1.0.0、1.1.0 都已签字，三科都在 1.0.0 下计：阿鸦 6/6、知行 5/6、文砺 5/6，达到通过线；T02、T03 照旧记录 |
| S4 | ADR 10 草稿待签；`vendors.md` 没有任何供应商 | ADR 09、10 已采纳，staging 阶段 A / B 已建；`vendors.md` 有登记、没有已批准的 | B20 部分完成 |

## 取证之后的附注（2026-12-20，不改上面的快照）

上面各节是 2026-11-30 对 `91cb9d2` 的取证快照，数字照当时保留。之后联调样例 `tools/e2e-cohort/sample/` 随代码重生过几次，
下面几处与上文不同（判定都不变；完整重新取证按 w13 4.8 另做）：
- **断言 12 → 13 条**：新增 `diagnose_observations`（道法过程诊断，`specs/zhixing-process-diagnose`，2026-11-30 合并），13 条全部通过。
- **节点查询记录 201 → 214 行**：多出的 13 行都是道法（zhixing 38 → 51），数学、语文行数不变；状态仍**全部** `evidence_only`，复测仍 0 次。
- **“道法没有诊断，只走批改与复测”已不成立**：学习服务的 `/internal/v1/diagnose` 接受 `mode = process`，联调每名学生加一步道法过程诊断
  （w13 B03 2026-11-30 的更新）。H1 其他偏离照旧：三科内容包只有九年级；计量零新增仍是“没有经过 BFF 的零”（w13 B06 ④）。
- **样例来源**：`run_metadata.json` 现在记 `commit = 3924e1d…`、`worktree_dirty: false`，`learning-internal` 1.2.0
  （T28 PR 1 的候选版，签字前门槛仍在），插件契约 1.0.0。证据事件数不变（aya 232、wenli 140、zhixing 54）。
- **计量切片改经 BFF（w13 B06 ④，`specs/gate0-replay-via-bff` 方案 B）**：断言 13 → 14 条，新增 `metering_via_bff`，全部通过。
  基线 20 名的回放不变（事件、节点、复测计数都不变），`rerun_zero_new_rows` 的说明里写明其中的计量零新增是基线不经 BFF 的零；
  另建 5 名合成切片学生（每种作答模式 1 名，不进 `students.csv` / `events.csv`，明细在新文件 `bff_slice.csv`），经 BFF 真实会话
  （短信验证码登录、同意接口、学生模式）走数学诊断会话，BFF 经真实 HTTP 调学习服务：完成 4 个会话各结算 1 笔 `diagnosis_full`、
  放弃 1 个会话释放 1 笔，流水只有 reserve / settle / release，没有自练计次；同键重发开始是重放、零新增，放弃后同键重发被拒（409），也不新增。
  这一段只覆盖诊断会话（再练、复测不在切片里）；计量幂等的完整证据仍以 db-test 70/78 与 bff-test 为准。样例随之重生，
  `run_metadata.json` 的提交号随之更新。
- **复测切片（2026-12-20，`specs/e2e-retest-admitted-synthetic` 方案 B；KGE-04 第二步待人确认 S）**：断言 14 → 15 条，新增
  `retest_via_admitted_slice`，全部通过；H1“复测”分项按 2026-12-20 的决定改为“无法自动判断（需人：已准入合成题的切片走通真实调度复测 2 次；
  基线因内容未准入与诊断无判分仍 0 次；合成切片能否作 Gate 证据由人定）”（判定词仍是三种之一；H1 条件级判定仍是不满足：节点查询记录与星图截图两项不变）。基线 20 名学生、基线阿鸦进程（不开候选版开关）
  与基线全部断言、计数都不变：`students.csv`、`events.csv`、`nodes.csv`、`retests.csv`、`bff_slice.csv` 与之前逐字节相同，`checks.json`
  原有 14 项逐字相同、只在末尾多一项。切片在经 BFF 的计量切片之后另跑：8 道合成阿鸦填空题 `SYN-RT-*`（每个合成节点 4 道，自拟题干与答案，
  来源 `self_authored`、授权 `cleared`、审核等级 Q2）起栈时登记到阿鸦草稿内容版本（发布之前）、切片开始时由合成审核员经发布闸门
  （`sign_admission` → `change_admission`）签到 `admitted`；另起的阿鸦进程只在自己的进程环境里开候选版开关，仅为读合成内容包副本，
  副本的准入决定记录是全零占位摘要（与压测工具同一口径，不是真实准入依据，只在一次性库）。4 名合成切片学生（不进 `students.csv` /
  `events.csv`，明细在新文件 `retest_slice.csv`）：R01、R02 同一节点两道不同的题独立做对 → rung0 → 各复测 1 次（做对 / 做错，
  `ingest.purpose = retest`，都计入掌握重放，复测轮任务分别关闭为 passed / failed）；R03 用 3 级提示做对 → 只有 `hint_followup`，
  不执行；R04 做错 → 没有复测轮任务。切片判分全部 `human_review_required = false`；同键整轮重发全部是重放、零新增。
  `run_metadata.json` 多一项 `retest_slice`，写明切片阿鸦进程开开关的原因与准入依据是占位。样例随之重生。
