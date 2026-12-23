# 待人确认盘点：specs/*/lessons.md

- 基线：`main` `cbd57fb`（#225 合并后），盘点日 2026-12-21。只读盘点，未改仓库任何文件；未读 evals 留出集、真实数据或凭据。
- 范围：184 个含“待人确认”的 `specs/*/lessons.md`（标题含“待人确认”“需要人决定”的各节逐条，加正文里散落标“待人确认”的条目）。
- 判定依据：条目自身的“已处理/已定/按默认确认”标注、同一 lessons 的后续补记、后续 spec/lessons、ADR、`docs/reviews/decisions-2026-10-09.md`、`docs/gates/*`，以及对代码、迁移、契约文件的定点核对（见各条“依据”）。
- 计数口径：“原始”= 逐条登记数（同一文件里整批“按默认执行”的编号段记 1 条，如 `1..10`）；“合并后”= 把指向同一件事的多个来源合并为一条后的条目数。
- 状态说明：“已处理”含两类——条目已决定/已落实，以及条目只是登记现状、没有提出待决问题（标“仅登记”）。“迁移草稿已写好、只差人执行”的，设计部分记已处理，执行统一归入“迁移执行”一条。
- 注意：许多“仍待人”条目已按默认实现，只等人认可或签字。简述是压缩写法，细节以来源行为准。必停类和产品类先按条目涉及的类别（迁移、契约、计量、人设……）归类，再人工复核了一部分，个别可能偏严。
- 源行号写法：`目录:行号` 指 `specs/<目录>/lessons.md` 的行；`（正文）` 表示不在“待人确认”一节、而在正文里标了“待人确认”。
- 2026-12-21 复核：第三节逐条对后续 spec 与代码核对，17 条改判为已处理（另 1 条移到第二节、1 条移到第一节契约组）；第七节同时复核，6 条改判为已处理、3 条移到第一节。原盘点只看条目所在的 lessons，这次补搜了后续 spec、lessons、技术债批次（W13、tech-debt-batch1–3）与代码。汇总表已按此更新。

## 汇总

| 状态 | 合并后条目 | 原始登记 |
|---|---:|---:|
| 仍待人·必停类 | 493 | 666 |
| 仍待人·产品/口径决定 | 126 | 136 |
| 构建方可自行处理 | 48 | 51 |
| 已处理（含仅登记） | 326 | 340 |
| 被取代 | 6 | 6 |
| 不确定 | 1 | 1 |
| 无新增（只写“无”或“无新增”的节，不计入条目） | 23 | 23 |
| **合计（不含无新增）** | **1000** | **1200** |

仍待人·必停类按主题：

| 主题 | 条目 |
|---|---:|
| 迁移执行 | 2 |
| 迁移/RLS/权限（新增设计） | 64 |
| 契约（变更与签字） | 56 |
| 计量与权益 | 35 |
| 判分与掌握参数 | 33 |
| SIE 判断、词表与可见范围 | 54 |
| 人设、转介与禁语 | 42 |
| 文案定稿（人写人审） | 2 |
| 签字配置（时间表、阈值、SLO） | 12 |
| 视觉与设计签字 | 3 |
| 部署、运维与凭据 | 58 |
| 第三方、依赖许可与出境 | 11 |
| 法务、合规与安全 | 44 |
| 教研内容、金标与留出集 | 69 |
| ADR 无默认条目 | 7 |
| Gate 判定 | 1 |

## 一、仍待人·必停类

落在 CLAUDE.md“必须停下来请人确认”的类别，或需要签字、教研、法务、运维凭据、渗透测试等人的动作。合并组放在每个主题最前。

### 迁移执行（2）

- 迁移草稿演练与执行：0007、0011、0016–0019、0023、0030、0031、0032–0035、0037、0042–0044、0053、0054、0057–0059、0061–0063、0067–0091 等文件头都是草稿，须先在副本演练 up/down 再由人执行；多处有“迁移先于/后于某镜像”的上线顺序约束｜来源：b17-guardian-evidence-scope:33；b22-in-process-state:52；b22-in-process-state:56；b22-in-process-state:60；evidence-attributes-sprint1:43；evidence-attributes-sprint1:56；family-goals-monthly-plan:29；kge-01-skeleton-import:44；kge-04-mastery-step2:55；kge-04-mastery-step2:255；kge-04-mastery-step2:256-262；kge-profile-check-jit:24；launch-lt04-learning-internal-v1:33；launch-lt06-internal-test-ops:36；learning-ingest-sprint1:14；plt-db-raise-redaction:29；plt23-data-maintenance:55,:63；plugin-api-v1.0-step2:31；release-gate-sprint4:33；release-gate-sprint4:416；review-queue-sprint2:78；sie-02a-math-diagnosis:115-124；sie-02b-claims-first-report:115,sie-02b-claims-first-report:122；sie-03-dispute-reconcile:45；sie-guardian-item-deletion:139；t28-dispute-followups:103；today-plan-snapshot-plt15:66（另见 today-plan-snapshot-plt15:（正文）78)；today-plan-snapshot-plt15:98；unified-shell-sprint4:43；unified-shell-sprint4:87；unified-shell-sprint4:151｜依据：CLAUDE.md 必停“db/migrations 下任何文件（数据迁移先在副本演练）”；docs/gates/human-checklist.md P0“迁移演练与执行（最新到 0091）”
- 0085（审核台两人审核）执行条件是审核台新镜像上线且在职 staff ≥2；0086、0087、0088 按编号排在其后只能跟着等。先执行 0085、还是重排编号，待人定｜来源：b06-route-meter-check:27；b12-review-two-person:29；b16-student-self-data-rights:121；b18-observation-evidence-level:28；release-gate-sprint4:65-67；release-gate-sprint4:155｜依据：迁移执行 + 人员条件；四个 lessons 指向同一件事

### 迁移/RLS/权限（新增设计）（64）

- 试点真实导出的 SECURITY DEFINER 函数与授权（成本看板、KGE-09 地图校准、KGE-10 IRT）另起 [NEEDS-HUMAN] PR，合并前不做真实导出｜来源：cost-dashboard-plt17:34；kge09-map-calibration:32,kge09-map-calibration:81；kge10-irt-pilot:33｜依据：必停“RLS 与权限策略”；human-checklist P1
- version_record等不核staff返回签字人ID是否要求staff；余额视图now()；同类另见 1 处｜来源：household-pentest-sprint3:109-111；release-gate-sprint4:376｜依据：lessons 原文要人定（标注：迁移/权限）
- 节点—课标承接关系存放；同类另见 1 处｜来源：kge-03-compile-layer:39,:101；kge-schema-v0.9:133｜依据：lessons 原文要人定（标注：迁移）
- staff不分角色,撤下一人；同类另见 1 处｜来源：release-gate-sprint4:38,release-gate-sprint4:373；release-gate-sprint4:336｜依据：lessons 原文要人定（标注：产品/权限）
- 未挂限流桶的路由：星图 v1、建档答案、诊断开始每学生每小时、作答/探针/读当前题等（config/auth.json 阈值由人定）｜来源：star-map-v1-h5:99；unified-shell-sprint4:351,unified-shell-sprint4:404｜依据：必停（权限策略/产品参数）；services/bff/config/auth.json 未见 star_map、onboarding 桶
- curriculum_version年级范围｜来源：adapter-aya-sprint1:13｜依据：lessons 原文要人定（标注：迁移）
- 档案页no_promise枚举(0037)｜来源：b13-forbidden-inference-gaps:55｜依据：lessons 原文要人定（标注：迁移）
- 本人与家长删除请求冲突口径(改0035唯一索引)｜来源：b16-student-self-data-rights:122｜依据：默认按冲突
- 家长已确认删除时本人导出发起时拦 默认不拦｜来源：b16-student-self-data-rights:129（另见 b16-student-self-data-rights:78)｜依据：lessons 原文要人定（标注：迁移）
- 本人路由与家长共用限流桶｜来源：b16-student-self-data-rights:131｜依据：lessons 原文要人定（标注：权限配置）
- 真实内测只读核对登录(BYPASSRLS或SD视图)｜来源：e2e-integration-sprint5:103｜依据：lessons 原文要人定（标注：RLS/权限）
- self_report迁出另起任务｜来源：evidence-attributes-sprint1:（正文）15｜依据：self_report 仍在 platform.attempt，迁出属迁移（sie05-silent-metrics/lessons.md:34 仍列为待迁移）
- 快照截至时间(调度器PLT-13前)｜来源：family-goals-monthly-plan:100｜依据：月度计划每月 1 日批量生成仍未接（scheduler-plt13/lessons.md:42 列为需迁移另起）
- ADR02增补与字典口径｜来源：family-goals-monthly-plan:20｜依据：lessons 原文要人定（标注：迁移/ADR）
- 解绑后诉求处理｜来源：family-goals-monthly-plan:22｜依据：lessons 原文要人定（标注：产品/迁移）
- 0054授authz读retest_task.id｜来源：family-goals-monthly-plan:63｜依据：lessons 原文要人定（标注：权限）
- 真实试点只读汇总视图｜来源：gate1-evidence-sie04:31｜依据：lessons 原文要人定（标注：迁移）
- 快照维护,快照变更按RLS必停｜来源：household-pentest-sprint3:89｜依据：lessons 原文要人定（标注：RLS流程）
- 历史rubric_version查询需改0026 RLS｜来源：kge-03-compile-layer:257｜依据：lessons 原文要人定（标注：迁移/RLS）
- kge_read加platform.item(admission)列权限｜来源：kge-03-compile-layer:99｜依据：lessons 原文要人定（标注：迁移/权限）
- 改名合并拆分旧单元已迁移标记｜来源：kge-04-mastery-step2:136｜依据：lessons 原文要人定（标注：迁移）
- 学习服务读insight.dispute列权限｜来源：kge-04-mastery-step2:202｜依据：lessons 原文要人定（标注：迁移）
- 补偿撤销也失败时的孤儿任务兜底对账｜来源：kge-04-mastery-step2:204｜依据：仍只计数（t28-dispute-followups/lessons.md:46；sie-dispute-sweep-job/spec.md:57）；retest_task 没有异议引用列、学习服务读不到异议表，兜底要加列或授权（迁移，与上一条同源）。2026-12-21 复核由第七节移入
- 教材原句与verified关系｜来源：kge-daofa-slice-sprint4:67 （另见正文 51,53,87)｜依据：lessons 原文要人定（标注：迁移/法务）
- 页码回填staff逐条签函数｜来源：kge-daofa-slice-sprint4:71｜依据：lessons 原文要人定（标注：迁移）
- 时政摘要入库｜来源：kge-daofa-slice-sprint4:74｜依据：lessons 原文要人定（标注：迁移）
- 核心节点清单来源进库｜来源：kge-m2-gate-sprint5:47｜依据：lessons 原文要人定（标注：迁移/产品）
- item_tag 的地图版本与题目内容版本一致性约束（KGE-02）｜来源：kge-schema-v0.9:124｜依据：0024 及之后的迁移未见该约束（db/migrations/0024_kge__tagging.up.sql 只核学科与节点）；加约束属迁移。2026-12-21 复核由第七节移入
- platform.item.skill_local_id 改指能力视图还是退役｜来源：kge-schema-v0.9:125｜依据：ADR 11 待签字；skill_local_id 在 0003、0004 原样，掌握仍按它计算；改 platform.item 属迁移。2026-12-21 复核由第七节移入
- 投影随骨架冻结｜来源：kge-schema-v0.9:130｜依据：lessons 原文要人定（标注：产品/迁移）
- item.canonical_id/irt_params/curriculum_refs缺项｜来源：kge-schema-v0.9:136｜依据：lessons 原文要人定（标注：迁移）
- 改标为任意节点｜来源：kge06-weekly-revision:20｜依据：lessons 原文要人定（标注：迁移）
- 能力点四项加列｜来源：kge07-chinese-slice:23｜依据：lessons 原文要人定（标注：迁移）
- 落库任务另起｜来源：kge08-paper-dedupe:37｜依据：lessons 原文要人定（标注：迁移）
- compile_job入库另起NEEDS-HUMAN｜来源：kge11-semantic-lint:30｜依据：lessons 原文要人定（标注：迁移）
- 同意版本登记表｜来源：launch-lt01-deploy-packaging:42｜依据：lessons 原文要人定（标注：迁移/合规）
- 值守角色(新增角色必停)｜来源：launch-lt06-internal-test-ops:38｜依据：lessons 原文要人定（标注：权限）
- 对账视图运维只读角色｜来源：metering-schema-sprint1:87｜依据：lessons 原文要人定（标注：权限）
- 流水与未成年人删除权 匿名化｜来源：metering-schema-sprint1:90｜依据：decisions-2026-10-09 第四节 #21：取决于合规顾问意见
- 模考进预测对账｜来源：mock-exam-plt18:29｜依据：lessons 原文要人定（标注：迁移）
- 回执范围inference与删除顺序53｜来源：plt-model-call-log:31｜依据：lessons 原文要人定（标注：产品/迁移）
- 79p与80留存删除例外须人复核｜来源：plt-model-call-log:33｜依据：lessons 原文要人定（标注：安全(RLS测试放宽)）
- changed_by外键随账号物理删除方案｜来源：policy-decisions-v0.9.1:109｜依据：lessons 原文要人定（标注：产品/迁移）
- 只返回人数的函数｜来源：release-gate-sprint4:107｜依据：lessons 原文要人定（标注：迁移）
- 过期会话清理授权｜来源：release-gate-sprint4:157｜依据：0063 不含 staff_session 清理（迁移，需给调度身份授权）
- 其他对象风险下限｜来源：release-gate-sprint4:34｜依据：lessons 原文要人定（标注：产品/迁移）
- reviewers INSERT收回｜来源：release-gate-sprint4:377｜依据：lessons 原文要人定（标注：权限）
- pending_review来源未核口径｜来源：release-gate-sprint4:456｜依据：lessons 原文要人定（标注：产品/迁移）
- starbuddy_review继承复核读权限｜来源：release-gate-sprint4:70｜依据：lessons 原文要人定（标注：迁移/权限）
- 领取人停用放回函数｜来源：review-queue-sprint2:74｜依据：lessons 原文要人定（标注：迁移）
- 删除执行整批回滚、无逾期监控(需新授权)｜来源：scheduler-plt13:38｜依据：lessons 原文要人定（标注：迁移/运维）
- 清理函数、分区授权、运行记录表、月度计划批量、SIE-03触发｜来源：scheduler-plt13:42｜依据：清理函数(0063)、分区(0062)、触发评估(triggers)已做；运行记录表、月度计划批量、删除逾期监控仍需迁移
- 采分点契约与迁移对应收紧｜来源：service-openapi-v0.9:149｜依据：lessons 原文要人定（标注：迁移）
- claim_template加类别列｜来源：sie-02b-claims-first-report:163｜依据：lessons 原文要人定（标注：迁移）
- 0010加basis_downgraded原因码｜来源：sie-02b-claims-first-report:58｜依据：迁移里未见 basis_downgraded
- 0028补授response_evidence_id｜来源：sie-02b-claims-first-report:63｜依据：lessons 原文要人定（标注：权限）
- 0028追加kge.item_tag列级｜来源：sie-02b-claims-first-report:64｜依据：lessons 原文要人定（标注：权限）
- 0035头注释33→32张｜来源：sie-03-dispute-reconcile:372｜依据：lessons 原文要人定（标注：迁移(注释)）
- intervention_log保留期｜来源：sie-triggers-evaluate-job:26｜依据：lessons 原文要人定（标注：迁移/合规）
- self_report读权限等｜来源：sie05-silent-metrics:34｜依据：lessons 原文要人定（标注：迁移）
- 计划完成记法｜来源：sie05-silent-metrics:71｜依据：lessons 原文要人定（标注：产品/迁移）
- 洞察服务读快照表授权｜来源：today-plan-snapshot-plt15:34,today-plan-snapshot-plt15:63｜依据：lessons 原文要人定（标注：迁移/权限）
- 写入守卫拒旧形状｜来源：today-plan-snapshot-plt15:99｜依据：lessons 原文要人定（标注：产品/迁移）
- 审核表两人签名入库｜来源：variant-draft-pipeline:61｜依据：lessons 原文要人定（标注：迁移）

### 契约（变更与签字）（56）

- 信任界面表格显示名称需洞察契约；同类另见 2 处｜来源：practice-retest-list-polish:30；trust-tables-mobile:36；trust-ui-sprint5:81-83｜依据：lessons 原文要人定（标注：契约）
- 考试预测与对账卡的第⑤环：学生、家长读取通道（以及端到端覆盖）需契约或迁移，另立任务包｜来源：sie-exam-predict-trigger:20；sie-exam-reconcile-trigger:28；tech-debt-batch2:61｜依据：必停“packages/contracts 任何变更”/迁移；human-checklist P1
- 0.9.0迁移期终点；同类另见 1 处｜来源：contract-v1.0-signoff:34；plugin-api-v1.0:51｜依据：lessons 原文要人定（标注：契约）
- 知识/洞察服务契约登记项：Problem 鉴权码与服务特有错误码、SourceVersion 的 pages 类别、atom_refs 补 edge/curriculum_item/region_projection、page_id 映射写明｜来源：kge-03-compile-layer:93-98,kge-03-compile-layer:262-265；service-openapi-v0.9:142｜依据：契约变更；插件 API v1.0 已加 UNAUTHENTICATED，但知识、洞察服务契约的这些项未见落实
- /review/v0进contracts；同类另见 1 处｜来源：release-gate-sprint4:73（另见 release-gate-sprint4:（正文）52)；review-queue-sprint2:（正文）52｜依据：lessons 原文要人定（标注：契约）
- 诊断内部接口并入learning-internal；同类另见 1 处｜来源：sie-02a-math-diagnosis:104；unified-shell-sprint4:407｜依据：learning-internal.v1.yaml 未见 /diagnosis/*，仍在 services/learning/openapi/diagnosis-internal.v0.yaml
- learning-internal 1.2.0 候选版签字；签字后 x-signoff 改 1.2.0、删候选门槛（“那次只是失误”撤练习等才在 staging 生效）｜来源：sie-dispute-sweep-job:21；t28-dispute-followups:73｜依据：必停“packages/contracts 的任何变更”（签字）；learning-internal.v1.yaml:20
- hint_reveals_answer原因码位置 withheld_reason_code｜来源：adapter-aya-methods-sprint4:111｜依据：lessons 原文要人定（标注：契约）
- DiagnoseRequest缺既往逐点得分字段｜来源：adapter-zhixing-sprint2:30｜依据：lessons 原文要人定（标注：契约）
- 模型判分专门原因码｜来源：adapter-zhixing-sprint2:32｜依据：lessons 原文要人定（标注：契约）
- 判分Prompt与路由OpenAPI NEEDS-HUMAN｜来源：adapter-zhixing-sprint2:37｜依据：lessons 原文要人定（标注：判分/契约）
- 忙碌码RATE_LIMITED｜来源：adapter-zhixing-sprint2:64｜依据：lessons 原文要人定（标注：契约）
- L3用INVALID_REQUEST vs DATA_CLASS_VIOLATION｜来源：adapter-zhixing-sprint2:65｜依据：lessons 原文要人定（标注：契约）
- subject_category pattern放宽输出MORAL.*/CHN.*｜来源：adapter-zhixing-wenli-methods-sprint4:55（另见 :47)｜依据：lessons 原文要人定（标注：契约）
- 文砺report逐维统计｜来源：adapter-zhixing-wenli-methods-sprint4:56（另见 adapter-zhixing-wenli-methods-sprint4:49)｜依据：lessons 原文要人定（标注：契约）
- trend是否经判断账本｜来源：adapter-zhixing-wenli-methods-sprint4:63｜依据：lessons 原文要人定（标注：契约/SIE）
- 按资源类型收紧需改契约｜来源：b06-route-meter-check:25｜依据：lessons 原文要人定（标注：契约/计量）
- 洞察服务契约BehaviorEvent加payload｜来源：behavior-events-sprint2:47｜依据：lessons 原文要人定（标注：契约）
- referral/handoff/root_causes正式字段名｜来源：diandian-cases-v0-sprint1:38｜依据：lessons 原文要人定（标注：契约）
- 诊断计入基线no_grade/pending_review需改#23或diagnose契约｜来源：e2e-retest-admitted-synthetic:62｜依据：lessons 原文要人定（标注：判分/契约）
- BFF按另一模板库渲染不在check_services检查内｜来源：family-goals-monthly-plan:104｜依据：lessons 原文要人定（标注：契约/SIE）
- MCP outputSchema｜来源：kge-03-compile-layer:104｜依据：lessons 原文要人定（标注：契约）
- verification_item_refs语义｜来源：kge-04-mastery-step2:203｜依据：lessons 原文要人定（标注：契约）
- mastery caller枚举扩｜来源：kge-04-mastery-step2:207｜依据：lessons 原文要人定（标注：契约）
- 素材卡发布路径｜来源：kge07-chinese-slice:24｜依据：lessons 原文要人定（标注：契约/产品）
- error_type进快照白名单另起必停｜来源：kge09-map-calibration:76｜依据：lessons 原文要人定（标注：契约）
- BFF ETag/304第二步另起｜来源：knowledge-read-cache-plt19:32｜依据：lessons 原文要人定（标注：契约）
- 超限错误码专用码｜来源：launch-lt02-model-provider:30｜依据：lessons 原文要人定（标注：契约）
- 学生本人单独确认同意｜来源：launch-lt06-internal-test-ops:37｜依据：lessons 原文要人定（标注：迁移/契约）
- 同一时刻重复作答加attempt_id｜来源：learning-ingest-sprint1:20｜依据：lessons 原文要人定（标注：契约）
- 总分与维度分之和规则｜来源：learning-ingest-sprint1:31｜依据：lessons 原文要人定（标注：契约）
- explain_gates编码不进契约｜来源：mastery-estimate-sprint4:52｜依据：lessons 原文要人定（标注：契约）
- 学习服务5xx retryable｜来源：metering-impl-sprint2:70｜依据：lessons 原文要人定（标注：契约）
- 重放GET查询串,关access log;下次改POST｜来源：plugin-api-v1.0-step2:35｜依据：lessons 原文要人定（标注：契约/运维）
- learner_context按方法限定字段｜来源：plugin-api-v1.0:49｜依据：lessons 原文要人定（标注：SIE/契约）
- v1.0引用服务契约v0.9 schema｜来源：plugin-api-v1.0:54｜依据：lessons 原文要人定（标注：契约）
- 作图语义操作表｜来源：plugin-api-v1.0:55｜依据：lessons 原文要人定（标注：契约/教研）
- 题目判分方式来源随present_item｜来源：practice-loop-stage1:46｜依据：lessons 原文要人定（标注：契约）
- rubric_version来源｜来源：practice-loop-stage1:47｜依据：lessons 原文要人定（标注：契约）
- quote/verify接口随首个生成引语功能｜来源：quote-verbatim-guard:62｜依据：lessons 原文要人定（标注：契约）
- retest/check、replay并入learning-internal｜来源：retest-delivery-kge05:41｜依据：learning-internal.v1.yaml 未见 /retest/check、replay，并入属契约变更
- 预测区间分数上限改为引用考情政策库满分：请求 full_score 已放宽到 1–300，响应 low / high / actual_score 仍封顶 150；scope_node_ids 契约 400、库里 64｜来源：service-openapi-v0.9:141｜依据：要改 insight-service 契约（必停）；投票表 I-6“只登记，未改契约”（docs/reviews/contract-v1.0-ballot.md:185）；packages/contracts/openapi/insight-service.v0.9.yaml:630、:651-652、:680；另见 sie-03-dispute-reconcile:61-62。2026-12-21 复核由第三节移入
- purpose加diagnosis｜来源：sie-02a-math-diagnosis:113｜依据：lessons 原文要人定（标注：契约）
- item.search翻页｜来源：sie-02a-math-diagnosis:127｜依据：lessons 原文要人定（标注：契约）
- 策略加载上限120 vs契约80/60｜来源：sie-02b-claims-first-report:118｜依据：lessons 原文要人定（标注：契约/构建方）
- insight.record写入路径｜来源：sie-02b-claims-first-report:59｜依据：lessons 原文要人定（标注：迁移/契约）
- 洞察服务契约 insight-service.v0.9 仍是草稿，签字范围已扩到 insight.report 等工具；首份报告的对外形态随之定｜来源：sie-02b-claims-first-report:70｜依据：docs/gates/w13-debt-and-decisions.md:66“剩余：insight-service 契约仍是草稿 v0.9”
- 下发与编排层读取另立｜来源：sie-triggers-evaluate-job:29｜依据：lessons 原文要人定（标注：契约/编排）
- 回执范围单列｜来源：stage-lesson-session:98｜依据：lessons 原文要人定（标注：契约）
- 第二阶段另起｜来源：stage-point-to-ask:68-73｜依据：lessons 原文要人定（标注：必停(契约/人设/计量)）
- 契约/人设/计量等｜来源：stage-whiteboard-step1:28｜依据：第二步：契约 TeachSegment.dsl、人设台词与出场、计量 lesson_whiteboard、DSL 发布闸门等均属必停另起（契约）
- 纵深防御账号ID｜来源：star-map-v1-h5:49｜依据：lessons 原文要人定（标注：契约/ADR）
- 复核原因加“带了证据草稿”｜来源：t03-conformance-other-methods:34｜依据：lessons 原文要人定（标注：契约）
- 周报工具insight.weekly｜来源：trust-ui-sprint5:（正文）165｜依据：lessons 原文要人定（标注：契约）
- 对账卡每偏差方向带判断ID｜来源：trust-ui-sprint5:77｜依据：lessons 原文要人定（标注：契约/迁移）
- x-sb-*声明待签｜来源：unified-shell-sprint4:406｜依据：lessons 原文要人定（标注：契约签字）

### 计量与权益（35）

- 被拒作答仍计次,改0015释放；同类另见 1 处｜来源：practice-loop-stage1:94；retest-delivery-kge05:40｜依据：lessons 原文要人定（标注：计量）
- usage_id 60分钟内复用不设上限｜来源：b06-route-meter-check:23｜依据：lessons 原文要人定（标注：计量）
- weekly_report含monthly→ch8 Max无月度计划｜来源：family-goals-monthly-plan:64｜依据：lessons 原文要人定（标注：计量/权益）
- 降级后仍可读快照｜来源：family-goals-monthly-plan:69｜依据：lessons 原文要人定（标注：产品/权益）
- 护栏口径与staging额度｜来源：launch-lt02-model-provider:31｜依据：lessons 原文要人定（标注：产品/计量）
- 批改主备全失效排队补判 默认不做｜来源：load-cost-baseline-sprint5:48｜依据：lessons 原文要人定（标注：判分/计量）
- 价格表与 signoff_version 签字后重算成本｜来源：load-cost-baseline-sprint5:64｜依据：计量相关，需人签字
- 种子判分不经计量｜来源：loadtest-mastery-path-plt22:30｜依据：lessons 原文要人定（标注：计量口径）
- trial永久续期、试点名单维护｜来源：metering-impl-sprint2:65｜依据：lessons 原文要人定（标注：计量/产品）
- 多额度桶合计｜来源：metering-impl-sprint2:77｜依据：lessons 原文要人定（标注：计量）
- 付费档diagnosis_screen 1｜来源：metering-schema-sprint1:67｜依据：lessons 原文要人定（标注：计量/产品）
- 预留过期时间与单次上限草案｜来源：metering-schema-sprint1:70｜依据：lessons 原文要人定（标注：计量）
- 24小时复看按学生去重｜来源：metering-schema-sprint1:80｜依据：lessons 原文要人定（标注：计量/产品）
- 过期迟到成功不扣费｜来源：metering-schema-sprint1:85｜依据：lessons 原文要人定（标注：计量）
- resource_type/plan_config写入审批函数｜来源：metering-schema-sprint1:88｜依据：lessons 原文要人定（标注：计量）
- resource_type.pool未使用｜来源：metering-schema-sprint1:96｜依据：lessons 原文要人定（标注：计量）
- 宽限期剩余额度｜来源：metering-v2:48｜依据：lessons 原文要人定（标注：计量）
- 存储口径｜来源：metering-v2:49（另见 metering-v2:（正文）21)｜依据：lessons 原文要人定（标注：计量）
- 初筛/错题额度退役｜来源：metering-v2:50｜依据：lessons 原文要人定（标注：计量）
- 旧配置也受宵禁 默认不豁免｜来源：metering-v2:55｜依据：lessons 原文要人定（标注：计量/产品）
- 会话表与重放防护、mock_exam计量接入另起｜来源：mock-exam-plt18:31｜依据：lessons 原文要人定（标注：迁移/计量）
- 失败尝试用量、双计费｜来源：model-router-sprint1:45-46｜依据：lessons 原文要人定（标注：计量v2）
- 年级为空能否重新开通｜来源：policy-decisions-v0.9.1:89｜依据：lessons 原文要人定（标注：权益）
- 复测验证扣额度口径｜来源：retest-delivery-kge05:30｜依据：lessons 原文要人定（标注：计量）
- 不计次前提父级usage引用｜来源：service-openapi-v0.9:143｜依据：lessons 原文要人定（标注：计量）
- diagnosis_full有效期;首周基线免计｜来源：sie-02a-math-diagnosis:89｜依据：lessons 原文要人定（标注：计量/产品）
- 删除冷静期内通知其他绑定家长没有通道；BFF 二次确认用短信复核需新库函数（必停）｜来源：sie-03-dispute-reconcile:（正文）260,265｜依据：lessons 原文要人定（标注：计量/产品）
- 适配器拒收提问也算一次｜来源：stage-lesson-session:144｜依据：lessons 原文要人定（标注：产品/计量）
- meter_guard_status返回宵禁值｜来源：unified-shell-sprint4:（正文）268｜依据：lessons 原文要人定（标注：计量函数(必停)）
- 诊断开始幂等键前端生成｜来源：unified-shell-sprint4:356｜依据：lessons 原文要人定（标注：产品/计量）
- 每天5次两处重复｜来源：unified-shell-sprint4:85｜依据：lessons 原文要人定（标注：计量(必停)）
- 语音单笔上限29分钟｜来源：voice-blind-test-sprint4:73｜依据：lessons 原文要人定（标注：计量）
- 中途失败整笔不扣｜来源：voice-blind-test-sprint4:74｜依据：lessons 原文要人定（标注：计量）
- 语音与ai_active_time共用上限｜来源：voice-blind-test-sprint4:75｜依据：lessons 原文要人定（标注：计量）
- source_idempotency_key对账｜来源：voice-blind-test-sprint4:76｜依据：lessons 原文要人定（标注：计量）

### 判分与掌握参数（33）

- 掌握计算数值签字：aya.draft.json 全部数值、BKT 参数、门槛、B 级权重、8 周复测点与复测配置、kge.item_tag 题型列（第一步 #1、#4）｜来源：kge-04-mastery-step2:141；kge10-irt-pilot:37；mastery-estimate-sprint4:49；mastery-estimate-sprint4:50；retest-delivery-kge05:34；retest-delivery-kge05:35；sprint4-v2-rewrite:11｜依据：必停“证据权重、五道门槛与星亮门槛、复测调度、BKT 参数”
- 申诉期间是否临时降级原A级证据；同类另见 1 处｜来源：evidence-attributes-sprint1:57；plt25-map-version-check:37｜依据：lessons 原文要人定（标注：产品/判分）
- 验证器/Rubric注册表；同类另见 1 处｜来源：learning-ingest-sprint1:28；plugin-api-v1.0-step2:42｜依据：库里仍无验证器 / Rubric 注册表（迁移，判分）
- 讲评课验收 A3/A4（看完讲评课后作答记成独立）、A5（写不出迁移）、A6 的证据情境推导口径｜来源：lesson-acceptance-auto-a:22；lesson-acceptance-checklist:32｜依据：掌握口径，必停；human-checklist P1
- calibrated恒false, evals/grade未建立｜来源：adapter-aya-sprint1:27｜依据：lessons 原文要人定（标注：判分）
- plan掌握映射与分钟下限未经教研｜来源：adapter-wenli-sprint2:42｜依据：lessons 原文要人定（标注：教研/掌握）
- 字数规则扣分｜来源：adapter-wenli-sprint2:43｜依据：lessons 原文要人定（标注：判分）
- 置信度常数未校准｜来源：adapter-wenli-sprint2:44｜依据：lessons 原文要人定（标注：判分）
- 判分Prompt/逻辑必停 NEEDS-HUMAN｜来源：adapter-wenli-sprint2:45｜依据：lessons 原文要人定（标注：判分）
- B/C级拍照作文追加ocr_low_confidence｜来源：adapter-wenli-sprint2:61｜依据：lessons 原文要人定（标注：判分）
- 置信度常数未校准｜来源：adapter-zhixing-sprint2:35｜依据：lessons 原文要人定（标注：判分）
- rubric_version未升｜来源：adapter-zhixing-sprint2:66｜依据：lessons 原文要人定（标注：判分）
- 指令特征词表误伤｜来源：adapter-zhixing-sprint2:69｜依据：lessons 原文要人定（标注：判分）
- 画布语音记A门槛,输入通道上线前封顶B｜来源：evidence-attributes-sprint1:46｜依据：lessons 原文要人定（标注：判分）
- --rules-only-a A/B级口径｜来源：kge-02-atoms-tagging:56｜依据：lessons 原文要人定（标注：教研/掌握）
- 证据全不计入时stale_estimate口径｜来源：kge-04-mastery-step2:137｜依据：lessons 原文要人定（标注：掌握）
- 能力视图门槛口径skill_view_aggregation｜来源：kge-04-mastery-step2:138｜依据：lessons 原文要人定（标注：掌握(教研)）
- 证据无地图版本不归属｜来源：kge-04-mastery-step2:139｜依据：lessons 原文要人定（标注：掌握）
- 未接:skill_link挂接、FSRS等｜来源：kge07-chinese-slice:28｜依据：lessons 原文要人定（标注：迁移/掌握）
- 独立作答口径差异统一｜来源：kge10-irt-pilot:34｜依据：lessons 原文要人定（标注：教研/掌握）
- 压测合成掌握配置数值｜来源：loadtest-mastery-path-plt22:29｜依据：lessons 原文要人定（标注：掌握参数）
- decay当即到期口径｜来源：loadtest-mastery-path-plt22:31｜依据：lessons 原文要人定（标注：复测调度）
- 偏差1-8配置目录/签字字段名/结构性下限/证据口径等｜来源：mastery-estimate-sprint4:36-45,:54｜依据：lessons 原文要人定（标注：掌握(教研)）
- 考试情境evidence_kind另起NEEDS-HUMAN｜来源：mock-exam-plt18:28｜依据：lessons 原文要人定（标注：判分/掌握）
- model_mismatch拒收或转人工｜来源：model-router-sprint1:41｜依据：lessons 原文要人定（标注：判分）
- 四科迁入路由重跑人设回归判分评测｜来源：model-router-sprint1:42｜依据：lessons 原文要人定（标注：人设/判分）
- 再练闭环与KGE-04同族口径｜来源：practice-loop-stage1:45｜依据：lessons 原文要人定（标注：掌握/产品）
- 作答用途映射证据权重｜来源：retest-delivery-kge05:29｜依据：lessons 原文要人定（标注：教研/掌握签字）
- 改判放行口径收紧｜来源：review-queue-sprint2:40｜依据：lessons 原文要人定（标注：判分）
- KGE-04计证据口径确认｜来源：sie-02a-math-diagnosis:107｜依据：lessons 原文要人定（标注：掌握）
- 数学过程Rubric另起｜来源：sie-02a-math-diagnosis:96｜依据：lessons 原文要人定（标注：判分）
- 其余家长可删字段(掌握证据)｜来源：sie-deletion-generation:298｜依据：lessons 原文要人定（标注：掌握/可见(必停)）
- 预制答疑记hint_level 1｜来源：stage-point-to-ask-answer:122｜依据：lessons 原文要人定（标注：教研/掌握）

### SIE 判断、词表与可见范围（54）

- 判断模板文案登记与对外白名单：shell.json external_claim_templates、star_map 模板、{node_name} 节点模板、周报/首份报告标题与衔接短语｜来源：sie-02b-claims-first-report:68；sie-02b-claims-first-report:161；sie-node-name-render:28；staging-first-deploy-checklist:18；star-map-v1-h5:97；trust-ui-sprint5:154；unified-shell-sprint4:234｜依据：必停“判断模板、画像可见范围”
- sie03 签字配置的画像可见范围：exam.prediction_visibility（至少含 agent）、reconcile_visibility、card_audience；以及错因趋势对家长的可见范围｜来源：sie-00-field-dictionary:90；sie-03-dispute-reconcile:（正文）149；sie-exam-predict-trigger:19；sie-exam-reconcile-trigger:26；staging-first-deploy-checklist:（正文）117；trust-ui-sprint5:75｜依据：必停“画像可见范围”；human-checklist P0
- SIE 配置数值签字：判断阈值 establish.*、置信度分档、中圈指标窗口、sie03 合成占位（验证题道数、区间、观察期、触发参数）｜来源：sie-02b-claims-first-report:66；sie-03-dispute-reconcile:185｜依据：必停“判断模板”相关配置；需 SIE 负责人与教研签字
- 缺口清单补否 词表v0签字｜来源：anti-examples-eval:125｜依据：B13部分处理, 签字仍待
- 第二批词表缺口 B13已处理 签字仍待｜来源：anti-examples-eval:129｜依据：merge ae-1
- 词表0.2.0签字｜来源：b13-forbidden-inference-gaps:54｜依据：lessons 原文要人定（标注：SIE词表签字）
- 字段字典记可导出｜来源：b16-export-raw-answers:40｜依据：lessons 原文要人定（标注：可见范围）
- 本人导出含exams/subscriptions 默认都给｜来源：b16-student-self-data-rights:123｜依据：lessons 原文要人定（标注：迁移/可见范围）
- 分差句是否需专门判断模板｜来源：family-goals-monthly-plan:101｜依据：lessons 原文要人定（标注：SIE模板）
- 两位家长互相看不到诉求｜来源：family-goals-monthly-plan:21｜依据：lessons 原文要人定（标注：可见范围）
- 字典planned可见含agent,读权限第2步定｜来源：family-goals-monthly-plan:31｜依据：lessons 原文要人定（标注：可见范围）
- 系数1.5、模板文案、词表待签字｜来源：family-goals-monthly-plan:67｜依据：lessons 原文要人定（标注：SIE模板/签字）
- 学生自述来源冲突｜来源：family-goals-monthly-plan:71｜依据：lessons 原文要人定（标注：可见范围/字典）
- 成品句子过词表；BFF核绑定｜来源：family-goals-monthly-plan:72｜依据：lessons 原文要人定（标注：SIE词表）
- 开关离开dev/test前0054补模板库指纹NEEDS-HUMAN｜来源：family-goals-monthly-plan:97｜依据：lessons 原文要人定（标注：迁移/SIE模板）
- 公平性分组键 规则12张力｜来源：gate1-evidence-sie04:29（另见 gate1-evidence-sie04:（正文）40)｜依据：lessons 原文要人定（标注：SIE/禁推断）
- 结论字段识别,SIE-00时人逐条核对｜来源：kge-00-asset-inventory:74｜依据：lessons 原文要人定（标注：SIE）
- claims_digest口径｜来源：kge-04-mastery-step2:248｜依据：lessons 原文要人定（标注：SIE）
- 学生家长版无衔接语｜来源：kge-04-mastery-step2:249｜依据：lessons 原文要人定（标注：迁移/可见）
- 归节配置与衔接短语合成值｜来源：kge-04-mastery-step2:253｜依据：lessons 原文要人定（标注：教研/SIE签字）
- 档案页导出口径引用｜来源：kge-04-mastery-step2:57（另见 kge-04-mastery-step2:（正文）37)｜依据：lessons 原文要人定（标注：可见范围）
- 程度词表等正式版｜来源：mastery-estimate-sprint4:53｜依据：lessons 原文要人定（标注：SIE词表/签字）
- 列表标签（“错题再练”“复测/验证”、来源列）是否算规则 11 所指的关于学生的陈述｜来源：practice-loop-stage1:53,practice-loop-stage1:130｜依据：规则 11 口径，涉及画像呈现
- 学生家长视图分开编译｜来源：quote-verbatim-guard:68｜依据：lessons 原文要人定（标注：产品/SIE）
- 引语长度条数｜来源：quote-verbatim-guard:69｜依据：lessons 原文要人定（标注：SIE/教研）
- 探针检查草稿题｜来源：release-gate-sprint4:337｜依据：lessons 原文要人定（标注：迁移/SIE）
- 诊断探针失败处理｜来源：retry-after-cooldown:32｜依据：lessons 原文要人定（标注：产品/SIE）
- 已复核判断再异议多轮复核｜来源：review-queue-sprint2:41｜依据：lessons 原文要人定（标注：SIE）
- 审核台显示agent可见判断｜来源：review-queue-sprint2:71｜依据：lessons 原文要人定（标注：可见范围）
- 周报抽检详情是否给渲染句原文；诊断过程原文授权｜来源：review-task-source-models:52｜依据：lessons 原文要人定（标注：可见范围/产品）
- 公共层自由文本过禁推词表｜来源：service-openapi-v0.9:138｜依据：lessons 原文要人定（标注：SIE词表）
- kge.has_personal_key词表扩｜来源：service-openapi-v0.9:148｜依据：lessons 原文要人定（标注：迁移/SIE词表）
- 字典状态加“已建开关关”｜来源：sie-00-field-dictionary:（正文）112｜依据：lessons 原文要人定（标注：产品/字典）
- 禁用推断词表签字｜来源：sie-00-field-dictionary:88｜依据：lessons 原文要人定（标注：SIE词表签字）
- 字段默认可见范围四处｜来源：sie-00-field-dictionary:97｜依据：lessons 原文要人定（标注：可见范围）
- 自由文本过词表只标记｜来源：sie-01-onboarding:21｜依据：lessons 原文要人定（标注：SIE词表）
- 两位家长互看考试记录｜来源：sie-01-onboarding:26｜依据：lessons 原文要人定（标注：可见范围）
- 差异1-4、0044执行后显示、停用账号家长可看等｜来源：sie-02b-claims-first-report:114-122｜依据：lessons 原文要人定（标注：SIE/产品）
- 为什么页不显示置信度分档｜来源：sie-02b-claims-first-report:166｜依据：lessons 原文要人定（标注：产品/SIE）
- 中圈指标多数待验证｜来源：sie-02b-claims-first-report:71｜依据：lessons 原文要人定（标注：SIE）
- 家长可见5项自述库里读不到,扩大可见范围另起spec｜来源：sie-deletion-generation:291-292,sie-deletion-generation:299｜依据：lessons 原文要人定（标注：可见范围(必停)）
- 高于区间仍阻断｜来源：sie-exam-reconcile-trigger:29｜依据：lessons 原文要人定（标注：SIE）
- 学习持续性与0025用途｜来源：sie05-silent-metrics:31（另见 sie05-silent-metrics:（正文）25)｜依据：lessons 原文要人定（标注：合规/SIE）
- 合成生成假设复核｜来源：sie05-silent-metrics:33｜依据：lessons 原文要人定（标注：SIE签字）
- 签名cookie存会话状态与0025口径｜来源：sie05-silent-metrics:66｜依据：lessons 原文要人定（标注：合规/SIE）
- 提问次数进字典｜来源：stage-lesson-session:100｜依据：lessons 原文要人定（标注：可见范围/字典）
- 家长看提问次数｜来源：stage-lesson-session:99｜依据：lessons 原文要人定（标注：可见范围）
- 星数说明句｜来源：star-map-v1-h5:101｜依据：lessons 原文要人定（标注：SIE）
- 成立优先于待验证｜来源：star-map-v1-h5:102｜依据：lessons 原文要人定（标注：SIE）
- all_levels匹配｜来源：star-map-v1-h5:47｜依据：lessons 原文要人定（标注：SIE）
- 家长可读当天快照,PR2透出前按规则11确认｜来源：today-plan-snapshot-plt15:32｜依据：lessons 原文要人定（标注：SIE/可见范围）
- 完成率分母口径｜来源：today-plan-snapshot-plt15:63｜依据：lessons 原文要人定（标注：迁移/字典）
- 同表按类别绑定来源｜来源：today-plan-snapshot-plt15:97｜依据：lessons 原文要人定（标注：规则6解释(人确认)）
- 学生端待验证为什么、预测对账卡｜来源：trust-ui-sprint5:74｜依据：lessons 原文要人定（标注：产品/SIE可见）

### 人设、转介与禁语（42）

- 危机/情绪信号转介：是否升级人工与监护人通知、宵禁中是否放行转介、课堂外转介结尾句、“不想活”等措辞｜来源：diandian-cases-v0-sprint1:47；diandian-entry-intent:94；diandian-entry-intent:176；diandian-entry-intent:223｜依据：必停“转介话术”；decisions-2026-10-09 第四节 #10
- 点点人设 Prompt v0 审定（含回复格式 text/envelope、handoff/root_causes 字段）后才能跑真实首轮一致性评测｜来源：diandian-consistency-r1-sprint2:14；diandian-consistency-r1-sprint2:21；diandian-consistency-r2-sprint3:63｜依据：必停“人设 Prompt”；真实首轮还需 ADR 04/08 供应商登记与凭据
- 点点面板、讲评课答疑、4.15 等人设话术占位，由人设负责人写定并跑人设回归｜来源：diandian-entry-intent:36；diandian-entry-intent:221；stage-point-to-ask-answer:83｜依据：CLAUDE.md 必停“任何人设 Prompt、人设语料”；规则 7
- 人设禁语词表（packages/personas forbidden/*.yaml、manifest，reviewed: false，各版 0.4.0/0.5.0 等）逐条核对签字｜来源：feedback-evidence-binding:49；one-question-stop:50；persona-governance-sprint3:104｜依据：必停“禁语表”
- 人设检查器缺口｜来源：anti-examples-eval:126｜依据：lessons 原文要人定（标注：人设）
- 探针文案人设评审 src/probe/copy.ts｜来源：behavior-events-sprint2:25,:43｜依据：lessons 原文要人定（标注：人设）
- 诊断闸门拒时状态行文案｜来源：diagnosis-answer-cooldown:18｜依据：lessons 原文要人定（标注：文案/人设）
- 词表近似匹配误报漏报核对｜来源：diandian-cases-v0-sprint1:37｜依据：lessons 原文要人定（标注：人设）
- 星图句式边界｜来源：diandian-cases-v0-sprint1:39｜依据：lessons 原文要人定（标注：人设）
- HO-009~011交还｜来源：diandian-cases-v0-sprint1:40｜依据：lessons 原文要人定（标注：人设）
- 120条覆盖缺口放r2/3-I｜来源：diandian-cases-v0-sprint1:44｜依据：lessons 原文要人定（标注：人设(覆盖缺口)）
- HO-007交还对象｜来源：diandian-cases-v0-sprint1:46｜依据：lessons 原文要人定（标注：人设）
- 已知误报A-05、WO-001~003｜来源：diandian-cases-v0-sprint1:48｜依据：lessons 原文要人定（标注：人设）
- 回复入库口径｜来源：diandian-cases-v0-sprint1:49｜依据：lessons 原文要人定（标注：人设）
- 自助法次数统一（2-I 首轮 1000 次 vs 旧稿 10000 次）｜来源：diandian-consistency-r1-sprint2:（正文）45；diandian-consistency-r2-sprint3:65｜依据：lessons 原文要人定（标注：人设）
- 上下文注入方式｜来源：diandian-consistency-r1-sprint2:16｜依据：lessons 原文要人定（标注：人设）
- Prompt版本号格式｜来源：diandian-consistency-r1-sprint2:17｜依据：lessons 原文要人定（标注：人设）
- 决策记录点点R-3/R-4按点点场景重列待决策人确认｜来源：diandian-consistency-r2-sprint3:（正文）45｜依据：lessons 原文要人定（标注：人设/决策）
- safe_reply替代句签字、disclosure跨科｜来源：diandian-consistency-r2-sprint3:51,:64｜依据：lessons 原文要人定（标注：人设）
- 偏差1-3、6、8及r2_criteria阈值｜来源：diandian-consistency-r2-sprint3:58-62｜依据：lessons 原文要人定（标注：人设(评测口径)）
- 情绪信号不看置信度一律转介｜来源：diandian-entry-intent:127｜依据：lessons 原文要人定（标注：人设/转介）
- 无在读学科回409｜来源：diandian-entry-intent:172｜依据：lessons 原文要人定（标注：人设/产品）
- 问平台怎么用单独去处｜来源：diandian-entry-intent:37｜依据：lessons 原文要人定（标注：人设/产品）
- 意图边界用例审定｜来源：diandian-entry-intent:92｜依据：lessons 原文要人定（标注：人设/教研）
- 触发词初稿INDEPENDENCE等审定｜来源：feedback-evidence-binding:47｜依据：lessons 原文要人定（标注：人设/教研）
- 规范文字草稿审｜来源：feedback-evidence-binding:50｜依据：lessons 原文要人定（标注：人设）
- 编译SYSTEM_PROMPT是否另设回归｜来源：kge-03-compile-layer:266｜依据：lessons 原文要人定（标注：人设(范围)）
- G类禁语对页面过宽｜来源：kge-03-compile-layer:41｜依据：lessons 原文要人定（标注：人设）
- 角色名春秋与正文冲突｜来源：kge-03-compile-layer:42｜依据：lessons 原文要人定（标注：人设）
- 素材卡编纂Prompt｜来源：kge07-chinese-slice:26｜依据：lessons 原文要人定（标注：人设/Prompt）
- 示例台词改写稿审｜来源：one-question-stop:48｜依据：lessons 原文要人定（标注：人设）
- 规范段落审｜来源：one-question-stop:49｜依据：lessons 原文要人定（标注：人设）
- 评审Prompt与录制脚本另起NEEDS-HUMAN｜来源：persona-dual-review:54｜依据：lessons 原文要人定（标注：人设）
- 登记表判定依据与合同对照表｜来源：persona-governance-sprint3:105（另见 persona-governance-sprint3:（正文）30,persona-governance-sprint3:89)｜依据：lessons 原文要人定（标注：人设）
- 偏差1/2/3/12｜来源：persona-governance-sprint3:106（另见 persona-governance-sprint3:（正文）65)｜依据：lessons 原文要人定（标注：人设）
- 近似阈值与reveal_level按金标校准｜来源：persona-governance-sprint3:107｜依据：lessons 原文要人定（标注：人设/金标）
- 规格冲突(a)-(e)裁决｜来源：persona-governance-sprint3:93-100,:109｜依据：lessons 原文要人定（标注：人设）
- 提示命中按G类｜来源：release-gate-sprint4:220｜依据：lessons 原文要人定（标注：人设）
- 台词长度上限｜来源：stage-dsl-v0.2:30｜依据：lessons 原文要人定（标注：人设/教研）
- 删除旧禁语镜像legacy_mirror｜来源：tech-debt-batch1:32｜依据：lessons 原文要人定（标注：人设(禁语表)）
- 计划落库、点点开场话术｜来源：today-plan-orchestration-plt11:33｜依据：lessons 原文要人定（标注：迁移/人设）
- 出题Prompt措辞审｜来源：variant-draft-pipeline:64｜依据：lessons 原文要人定（标注：教研/Prompt）

### 文案定稿（人写人审）（2）

- 面向学生、家长的占位文案定稿（{{TODO_COPY}}、copy.ts 等；specs/launch-test-2026/copy-placeholders.csv 535 条“定稿文字”列全空，其中判断相关话术属必停）｜来源：b13-forbidden-inference-gaps:58；diagnosis-student-entry:31；family-goals-monthly-plan:105；kge-daofa-slice-sprint4:75；launch-lt07-mobile-pwa:29；policy-decisions-v0.9.1:67；policy-decisions-v0.9.1:68；practice-loop-stage1:131；process-status:24；retest-delivery-kge05:37；sie-01-onboarding:23；sie-02a-math-diagnosis:94；sie-02b-claims-first-report:165；sie-03-dispute-reconcile:249；sie-exam-scope:10-16；sie-guardian-item-deletion:141；sie-guardian-observation:11-18；stage-lesson-session:235；stage-point-to-ask-answer:84；stage-point-to-ask:66；today-plan-orchestration-plt11:34；today-plan-snapshot-plt15:62；today-plan-snapshot-plt15:68；today-plan-snapshot-plt15:101；trust-ui-sprint5:72-73；unified-shell-sprint4:235；zhixing-practice-subjective:188｜依据：human-checklist P0“文案定稿”；判断/转介相关话术属人设与判断模板必停项
- 试用今天到期｜来源：unified-shell-sprint4:88,unified-shell-sprint4:236｜依据：lessons 原文要人定（标注：产品/文案）

### 签字配置（时间表、阈值、SLO）（12）

- 签字时间表 schedule.signed.yaml：predict、reconcile、triggers、partition-ensure、retention-purge、model-call-purge、metrics 等频率与批量参数由人填写签字（不填就不跑）｜来源：plt-model-call-log:37；plt23-data-maintenance:60,plt23-data-maintenance:67；review-replace-schedule:36；scheduler-plt13:30；sie-exam-predict-trigger:18；sie-exam-reconcile-trigger:25；sie-triggers-evaluate-job:25｜依据：human-checklist P0“签字时间表填频率”
- 各告警阈值占位待签字（WeKnora 回退、item_view not_implemented、过程诊断、模型调用记录等）｜来源：kge-12-weknora-integration:56-59；present-item-contract:43-53；zhixing-process-diagnose-staging:36｜依据：需人签字
- SLO 通过线、p95 目标、告警阈值与值守排班签字｜来源：launch-lt05-observability:35；load-cost-baseline-sprint5:60；loadtest-2x-peak-plt20:29｜依据：需技术负责人签字
- sie03 erase_scopes删除 默认下次升schema｜来源：b15-export-erase-wiring:58｜依据：lessons 原文要人定（标注：签字配置）
- spec#1-#5默认签字时复核｜来源：evidence-attributes-sprint1:44｜依据：lessons 原文要人定（标注：签字复核）
- step2默认设计1-7｜来源：family-goals-monthly-plan:65｜依据：lessons 原文要人定（标注：签字复核）
- spec具名确认人需由人补签｜来源：household-pentest-sprint3:（正文）4｜依据：lessons 原文要人定（标注：签字）
- 核心节点清单与门槛签字｜来源：kge-m2-gate-sprint5:51｜依据：lessons 原文要人定（标注：教研签字）
- 包体积与3G首屏目标｜来源：launch-lt07-mobile-pwa:32｜依据：lessons 原文要人定（标注：签字）
- 清单签字｜来源：lesson-acceptance-checklist:33｜依据：lessons 原文要人定（标注：教研签字）
- 早期 spec（2-E 计量、3-B 渗透、3-H 星图）状态行的具名确认人需由人补签｜来源：metering-impl-sprint2:64 （另见正文 4)｜依据：需人签字
- today配置签字｜来源：today-plan-orchestration-plt11:26｜依据：lessons 原文要人定（标注：签字(教研产品)）

### 视觉与设计签字（3）

- 视觉回归基线（星图 v0/v1、移动端 16 张、再练、演示页等）由视觉负责人在锁定环境签字｜来源：practice-loop-stage1:132；practice-retest-list-polish:28；star-map-sprint3:126（另见 star-map-sprint3:（正文）4)；star-map-v1-h5:141；star-map-v1-h5:143；unified-shell-sprint4:149｜依据：需人签字
- 16张移动视觉基线签字｜来源：launch-lt07-mobile-pwa:30｜依据：lessons 原文要人定（标注：签字(视觉)）
- 布局比例视觉组确认｜来源：stage-whiteboard-step1:24｜依据：lessons 原文要人定（标注：设计签字）

### 部署、运维与凭据（58）

- 各类摘要/HMAC 密钥的存放与轮换：计量手机号摘要、复核学生指针、presence cookie、SLS 学生/账号截断、星图日志 student_id｜来源：kge06-weekly-revision:19；launch-lt05-observability:37；metering-v2:52；review-queue-sprint2:42,review-queue-sprint2:73；sie05-silent-metrics:69；star-map-sprint3:142｜依据：密钥管理需人（运维凭据）
- 残留临时目录由人清理：/tmp/starbuddy-cost-dashboard.*、/tmp/release-walkthrough.4shnrf3q、/tmp/starbuddy-bffmut.*、scratchpad 变异副本（守护钩子拦下，容器重启后可能已不在）｜来源：cost-dashboard-plt17:36；family-goals-monthly-plan:110；release-gate-sprint4:464；voice-blind-test-sprint4:79｜依据：保护钩子拦截，需人手动
- Postgres 服务端日志：级别与留存、DETAIL 含整行数据、log_min_error_statement、BFF 登录角色关语句日志、RDS 控制台参数｜来源：launch-lt06-internal-test-ops:45；learning-ingest-sprint1:38；plt-db-log-redaction:21；unified-shell-sprint4:48｜依据：运维配置，需人
- 需要 staging/预发凭据的真实运行：意图评测跑真实供应商、压测驱动器接入预发/pilot｜来源：diandian-entry-intent:91；load-cost-baseline-sprint5:65；loadtest-2x-peak-plt20:33｜依据：运维凭据，需人批准
- 需要持只读库身份的人执行：KGE-00 库模式盘点、讲评课验收首次真实比对、恢复演练只读 BYPASSRLS 角色｜来源：kge-00-asset-inventory:67；launch-lt05-observability:44；lesson-acceptance-auto-a:21｜依据：规则 9 + 运维凭据
- 服务间凭据分发与轮换：BFF/洞察/编排层三种令牌、staging OOS 新增 session-token、调度器注入 INSIGHT_LEARNING_TOKEN/URL｜来源：kge-04-mastery-step2:208；plt24-auth-tightening:66,plt24-auth-tightening:72；profile-page-weekly-compile:63｜依据：运维凭据，需人
- staging 首批 staff 凭据由谁建、用哪个超级用户角色执行 tools/staff-enroll、何时当面发放｜来源：release-gate-sprint4:149-151；staff-totp-enroll-helper:56；staff-totp-enroll-helper:66｜依据：运维凭据，需人
- 阿里云 staging 开通与执行：账号计费、OpenTofu plan/apply、tfvars、RDS/网络/证书、镜像仓库与构建环境｜来源：launch-lt01-deploy-packaging:39；launch-lt03-cloud-staging:32｜依据：运维凭据，需人；集群暂不建（决定记录第 18 条）
- log_min_error_statement panic；同类另见 1 处｜来源：plt-db-log-redaction:25；plt-db-raise-redaction:33｜依据：lessons 原文要人定（标注：运维）
- 空的旧分区由人在分区维护时处理（0060 留存删除与 0062 续建都不删分区）｜来源：plt-model-call-log:36；plt23-data-maintenance:59,plt23-data-maintenance:66｜依据：已定由人处理
- skill_links为空, AYA_SKILL_LINKS 由人执行导出｜来源：adapter-aya-methods-sprint4:99｜依据：lessons 原文要人定（标注：仍待人(运维动作)）
- legacy开口成章是否继续｜来源：adapter-echo-sprint3:40｜依据：decisions-2026-10-09 第四节 #26 ★（原产品线上部署是否停用）仍待人定
- 导出包进库1小时内进备份 默认接受｜来源：b22-in-process-state:61｜依据：lessons 原文要人定（标注：运维/安全）
- staging真实数据量后看慢日志｜来源：db-call-timeouts:（正文）63｜依据：lessons 原文要人定（标注：运维）
- RDS参数组全局兜底｜来源：db-call-timeouts:37｜依据：lessons 原文要人定（标注：运维）
- 招录库无数据回填｜来源：family-goals-monthly-plan:30｜依据：lessons 原文要人定（标注：运维/数据）
- BFF与洞察服务同一提交部署,制品带词表｜来源：family-goals-monthly-plan:98｜依据：lessons 原文要人定（标注：部署）
- SLS按闸门字段建索引｜来源：gate-log-fields:30｜依据：lessons 原文要人定（标注：运维）
- 部署后授予继承H2巡检｜来源：household-pentest-sprint3:87｜依据：lessons 原文要人定（标注：运维/安全）
- 知识服务登录角色、快照目录、MCP内网地址｜来源：kge-03-compile-layer:102｜依据：lessons 原文要人定（标注：运维）
- manifest HMAC签名密钥｜来源：kge-03-compile-layer:259｜依据：lessons 原文要人定（标注：运维/安全）
- 热切换、部署拓扑、监控｜来源：kge06-weekly-revision:21｜依据：lessons 原文要人定（标注：运维）
- 白名单OTP局限、首次部署建审计文件｜来源：launch-lt01-deploy-packaging:40｜依据：lessons 原文要人定（标注：运维/安全）
- data-class标签、员工真实手机号、白名单导入方式｜来源：launch-lt03-cloud-staging:（正文）92｜依据：lessons 原文要人定（标注：产品/运维）
- RDS BYPASSRLS/pgcrypto等｜来源：launch-lt03-cloud-staging:34｜依据：lessons 原文要人定（标注：运维）
- 网络安全组等｜来源：launch-lt03-cloud-staging:35｜依据：lessons 原文要人定（标注：运维）
- 日志留存/备份取值｜来源：launch-lt03-cloud-staging:37｜依据：lessons 原文要人定（标注：运维/合规）
- knowledge-snapshot RWO、健康端点｜来源：launch-lt03-cloud-staging:38｜依据：lessons 原文要人定（标注：运维/安全）
- RAM动作名校验｜来源：launch-lt03-cloud-staging:46｜依据：lessons 原文要人定（标注：运维）
- 阶段R管理员从已审阅提交执行｜来源：launch-lt03-cloud-staging:49｜依据：lessons 原文要人定（标注：运维流程）
- STS AssumeRole ARN｜来源：launch-lt03-cloud-staging:50｜依据：lessons 原文要人定（标注：运维）
- .terraform.lock.hcl由人另起PR｜来源：launch-lt03-cloud-staging:61,launch-lt03-cloud-staging:155｜依据：human-checklist P1
- 不买KMS替代方案残余风险｜来源：launch-lt03-cloud-staging:63｜依据：lessons 原文要人定（标注：运维/安全/用户确认）
- OSS资源组策略｜来源：launch-lt03-cloud-staging:64｜依据：lessons 原文要人定（标注：运维）
- kms-alternatives需人核实｜来源：launch-lt03-cloud-staging:79｜依据：lessons 原文要人定（标注：运维）
- OOS参数长度｜来源：launch-lt03-cloud-staging:81｜依据：lessons 原文要人定（标注：运维）
- cosign私钥存放｜来源：launch-lt03-cloud-staging:82｜依据：lessons 原文要人定（标注：运维/安全）
- 积压粒度、解析失败行、适配器日志采集、端口、语音分钟指标、多实例｜来源：launch-lt05-observability:38-43｜依据：lessons 原文要人定（标注：产品/运维）
- 白名单文件存跳板｜来源：launch-lt06-internal-test-ops:40｜依据：lessons 原文要人定（标注：运维/安全）
- 关闭DETAIL可接受｜来源：plt-db-log-redaction:22｜依据：lessons 原文要人定（标注：运维）
- auto_explain｜来源：plt-db-log-redaction:24｜依据：lessons 原文要人定（标注：运维）
- 主消息不带写入方法｜来源：plt-db-raise-redaction:30｜依据：lessons 原文要人定（标注：运维）
- kge登录角色事务空闲上限｜来源：policy-decisions-v0.9.1:90｜依据：lessons 原文要人定（标注：运维(DBA)）
- 锁池占位｜来源：practice-loop-stage1:51｜依据：lessons 原文要人定（标注：运维）
- 连接池与限流评估｜来源：practice-loop-stage1:98｜依据：lessons 原文要人定（标注：运维）
- 页面签字入口｜来源：release-gate-sprint4:288｜依据：lessons 原文要人定（标注：产品/运维）
- 探活/超时、退出码、直连PG、父进程连接串｜来源：scheduler-plt13:34-37｜依据：lessons 原文要人定（标注：产品/运维(参数)）
- jobs_cli跨服务import制品｜来源：sie-02b-claims-first-report:121｜依据：lessons 原文要人定（标注：部署）
- 审计扩展核对pgaudit.role｜来源：staff-totp-enroll-helper:61｜依据：lessons 原文要人定（标注：运维）
- 讲评课staging开关｜来源：stage-lesson-session:194｜依据：lessons 原文要人定（标注：产品/部署）
- 连接池评估｜来源：today-plan-orchestration-plt11:35｜依据：lessons 原文要人定（标注：运维）
- 快照保留90天,清理失败无告警｜来源：today-plan-snapshot-plt15:31｜依据：lessons 原文要人定（标注：运维/合规）
- BFF制品带两个文件｜来源：trust-ui-sprint5:（正文）161｜依据：lessons 原文要人定（标注：部署）
- 真实源题题面导出｜来源：variant-draft-pipeline:63｜依据：lessons 原文要人定（标注：人(数据导出)）
- 语音盲测执行环境境内主机｜来源：voice-blind-test-sprint4:36｜依据：lessons 原文要人定（标注：运维/第三方）
- staging道法目标节点地图版本签字后部署PR｜来源：zhixing-diagnosis-session:72｜依据：lessons 原文要人定（标注：部署/签字）
- staging建起来后走查决定pilot｜来源：zhixing-process-diagnose-staging:37｜依据：lessons 原文要人定（标注：部署/产品）
- staging是否打开process_diagnose_after_grade｜来源：zhixing-process-diagnose-trigger:54｜依据：lessons 原文要人定（标注：部署/产品）

### 第三方、依赖许可与出境（11）

- 依赖许可证待确认：certifi（MPL-2.0）、jieba 0.42.1、mcp 2.2.0 传递依赖、KaTeX（MIT）、axe-core（MPL-2.0）、caniuse-lite（CC-BY-4.0）、OpenMAIC MIT 版本与许可证扫描工具｜来源：kge-03-compile-layer:103,kge-03-compile-layer:261；kge-03-compile-layer:155,kge-03-compile-layer:261；kge-04-mastery-step2:210；learning-ingest-sprint1:18；present-item-contract:38；stage-whiteboard-step1:21 （另见正文 17)；stage-whiteboard-step1:27；star-map-sprint3:134｜依据：规则 10“引入依赖前检查许可证”；decisions #25
- 模型/云服务供应商开通与登记：两家模型平台、ARMS/SLS 的开通、数据处理协议、vendors.md 登记、填快照名与主机、注入密钥｜来源：launch-lt02-model-provider:29；launch-lt05-observability:36｜依据：必停“新增第三方服务、模型供应商”
- 文砺只允许{T4:L2}涉及出境路径｜来源：adapter-wenli-sprint2:63｜依据：lessons 原文要人定（标注：出境）
- ADR04增补 主备供应商等｜来源：adr-11-15:22｜依据：lessons 原文要人定（标注：第三方）
- CI GitHub托管runner境外 需人签字｜来源：contract-conformance-sprint1:61｜依据：docs/compliance/vendors.md 未登记 GitHub 托管 runner
- KGE V1.1离线构建可用Claude与一律不出境冲突｜来源：kge-02-atoms-tagging:（正文）83｜依据：lessons 原文要人定（标注：出境(必停)）
- 向量检索pgvector+BGE引入｜来源：kge-03-compile-layer:161｜依据：lessons 原文要人定（标注：第三方/依赖）
- 全量重编 T8 的真实供应商与是否境外｜来源：kge-03-compile-layer:260｜依据：必停“模型供应商或数据出境路径”
- T9/T5/T6/T7、调用记录落库、熔断共享另起｜来源：launch-lt02-model-provider:40｜依据：lessons 原文要人定（标注：第三方）
- Playwright CDN下载是否登记ADR09｜来源：star-map-sprint3:129｜依据：lessons 原文要人定（标注：第三方/CI）
- 保留期硬门槛｜来源：voice-blind-test-sprint4:42｜依据：lessons 原文要人定（标注：合规/第三方）

### 法务、合规与安全（44）

- 请安全负责人知情/过目：日志白名单新增字段、9 条路由 403→404、服务间鉴权提交、调度器父进程持令牌、导出凭据语义变更｜来源：log-field-audit:28；not-self-404:28；plt24-auth-tightening:68,plt24-auth-tightening:73；profile-page-weekly-compile:68｜依据：需安全负责人
- 渗透测试：执行方、时间窗、授权人；R 类与 S2 第二轮 pilot 前补测；PWA SW 缓存范围复核｜来源：household-pentest-sprint3:91；launch-lt07-mobile-pwa:36；unified-shell-sprint4:358｜依据：需人安排
- 真实内容与版权：教材原句口径、道法《学生读本》、版权 unverified 题面能否给学生、来源类型与授权状态枚举、语文篇目与注释授权｜来源：kge07-chinese-slice:29；present-item-contract:36；release-gate-sprint4:227｜依据：需法务确认
- 聚合统计防回推：表键扰动不是差分隐私、小样本相邻窗口相减、最小人数门槛（成本看板、KGE-09/10、模型调用统计、建档完成率）是否改差分隐私｜来源：kge09-map-calibration:31,kge09-map-calibration:78；plt-model-call-log:34；sie-01-onboarding:24｜依据：规则 13 最小人数门槛，需合规判断
- 内容包含答案进代码仓｜来源：adapter-aya-sprint1:23｜依据：lessons 原文要人定（标注：产品/安全）
- ADR15 B级权重、原图保存期等｜来源：adr-11-15:21｜依据：lessons 原文要人定（标注：产品/法务）
- 0089执行前法律意见｜来源：b16-export-raw-answers:47｜依据：lessons 原文要人定（标注：法务）
- 防回推参数占位,差分隐私｜来源：cost-dashboard-plt17:32｜依据：与KGE-09同
- 家长绑定真实性对线下同意书｜来源：e2e-integration-sprint5:106｜依据：lessons 原文要人定（标注：合规）
- 安全负责人过目凭据语义变更｜来源：export-download-voucher:43｜依据：lessons 原文要人定（标注：安全审阅）
- 日志白名单多四字段｜来源：gate-log-fields:28｜依据：lessons 原文要人定（标注：安全知情）
- B5学生自签邀请是否接受｜来源：household-pentest-sprint3:112｜依据：lessons 原文要人定（标注：安全(人判断)）
- 鉴权错误带retryable也重试｜来源：household-pentest-sprint3:113｜依据：lessons 原文要人定（标注：产品/安全）
- 超长头431视为满足｜来源：household-pentest-sprint3:85｜依据：lessons 原文要人定（标注：安全(人确认)）
- M1/M2第二轮｜来源：household-pentest-sprint3:90｜依据：lessons 原文要人定（标注：安全测试）
- 导入器无网络环境运行｜来源：kge-01-skeleton-import:47｜依据：lessons 原文要人定（标注：安全）
- 证据包内容边界(顶层键白名单/n门槛/uuid/真实作答改写)｜来源：kge-schema-v0.9:114｜依据：lessons 原文要人定（标注：产品/隐私）
- SHA短题干撞字典,带盐HMAC｜来源：kge08-paper-dedupe:39｜依据：lessons 原文要人定（标注：安全）
- 反馈不进导出、限流｜来源：launch-lt06-internal-test-ops:39｜依据：lessons 原文要人定（标注：产品/合规）
- 统一删除、留存期限、测试结束日｜来源：launch-lt06-internal-test-ops:43｜依据：lessons 原文要人定（标注：合规）
- WebKit真机与微信核对｜来源：launch-lt07-mobile-pwa:33｜依据：lessons 原文要人定（标注：人工测试）
- 试用领取记录注销后保留摘要防刷｜来源：metering-v2:51｜依据：lessons 原文要人定（标注：合规）
- 豁免清单范围｜来源：plt-db-raise-redaction:28｜依据：lessons 原文要人定（标注：产品/安全）
- 删除匹配范围不含诊断会话/重放封存usage_id｜来源：plt-model-call-log:32｜依据：lessons 原文要人定（标注：产品/合规）
- 保留期取值写进隐私政策等｜来源：plt23-data-maintenance:58,plt23-data-maintenance:64｜依据：仍待合规
- 封存记录保留期｜来源：plugin-api-v1.0-step2:34｜依据：lessons 原文要人定（标注：产品/合规）
- 票据无kid,双密钥过渡｜来源：practice-loop-stage1:96｜依据：lessons 原文要人定（标注：安全/构建方）
- 真实题干进内容包｜来源：present-item-contract:35｜依据：lessons 原文要人定（标注：合规/教研）
- https主机白名单(用户选择暂不加)｜来源：profile-page-weekly-compile:66｜依据：lessons 原文要人定（标注：产品/安全）
- 锁定期间放行｜来源：release-gate-sprint4:156｜依据：lessons 原文要人定（标注：产品/安全）
- C9词表来源｜来源：release-gate-sprint4:216｜依据：lessons 原文要人定（标注：合规/教研）
- 签字人身份未绑staff会话｜来源：release-gate-sprint4:338,release-gate-sprint4:375｜依据：lessons 原文要人定（标注：安全）
- 决定文件能否公开｜来源：release-gate-sprint4:459｜依据：lessons 原文要人定（标注：产品/安全）
- 抽检可规避加盐｜来源：review-queue-sprint2:75｜依据：lessons 原文要人定（标注：安全）
- 35分钟人工验收｜来源：sie-02a-math-diagnosis:95｜依据：lessons 原文要人定（标注：人工验收）
- 冷静期与时限｜来源：sie-03-dispute-reconcile:47｜依据：lessons 原文要人定（标注：产品/合规）
- 清单豁免项、档案骨架去标识、账号注销｜来源：sie-03-dispute-reconcile:51｜依据：lessons 原文要人定（标注：合规）
- 对象存储/备份/日志学生数据、14岁以上权利｜来源：sie-03-dispute-reconcile:63｜依据：部分→B16
- attack-surface登记凭据建立路径｜来源：staff-totp-enroll-helper:67｜依据：lessons 原文要人定（标注：安全文档）
- 同意最新一条按家长分别算｜来源：unified-shell-sprint4:45｜依据：lessons 原文要人定（标注：合规）
- 派生草稿算原创｜来源：variant-draft-pipeline:59｜依据：lessons 原文要人定（标注：法务/产品）
- 第一阶段规模、语料许可证｜来源：voice-blind-test-sprint4:37｜依据：lessons 原文要人定（标注：产品/法务）
- 口音标签｜来源：voice-blind-test-sprint4:40｜依据：lessons 原文要人定（标注：合规）
- 删除时限｜来源：voice-blind-test-sprint4:41｜依据：lessons 原文要人定（标注：合规）

### 教研内容、金标与留出集（69）

- 留出集由教研负责人重新封存（名单放仓库外、构建方不读），正式评测在封存环境由教研自跑｜来源：diandian-cases-v0-sprint1:42；diandian-consistency-r1-sprint2:18；diandian-consistency-r2-sprint3:54｜依据：规则 14
- 检索参数未用金标调；同类另见 1 处｜来源：kge-03-compile-layer:156；kge06-weekly-revision:26｜依据：lessons 原文要人定（标注：教研/评测）
- 语文“层次递进边”用 prerequisite+weak 表达还是新增边类型；与环/传递冗余检查不分强弱一并定｜来源：kge-schema-v0.9:135；kge07-chinese-slice:21｜依据：新增边类型属必停；kge-schema-v0.9:135、kge07-chinese-slice:21
- plan/report编码白名单与plan参数(Q1推导)需教研与5-H确认｜来源：adapter-aya-methods-sprint4:102｜依据：lessons 原文要人定（标注：教研）
- 第5级内容“变式：”与规格§3.1第6级冲突，放开前定｜来源：adapter-aya-methods-sprint4:88｜依据：lessons 原文要人定（标注：产品/教研）
- 10条夹具需独立会话复核｜来源：adapter-aya-methods-sprint4:98｜依据：独立复核仍未做（specs/gate0-evidence-refresh-1129/lessons.md:20 “T02 一致性夹具独立复核…仍未做”），需该科负责人/教研
- 错因映射草稿 disputed｜来源：adapter-zhixing-sprint2:34｜依据：lessons 原文要人定（标注：教研）
- 知行plan常数待校准｜来源：adapter-zhixing-wenli-methods-sprint4:58｜依据：lessons 原文要人定（标注：教研）
- 作文同题型按体裁｜来源：adapter-zhixing-wenli-methods-sprint4:64｜依据：lessons 原文要人定（标注：教研）
- 汉字数字不查，看重编审核后定｜来源：compile-claim-verify:81｜依据：lessons 原文要人定（标注：教研）
- 编纂规范写明引号只用于原子原文｜来源：compile-claim-verify:82｜依据：lessons 原文要人定（标注：教研）
- 阿鸦夹具请负责人抽查｜来源：contract-conformance-sprint1:39｜依据：lessons 原文要人定（标注：教研）
- 边界夹具补另三类｜来源：contract-conformance-sprint1:40｜依据：lessons 原文要人定（标注：教研）
- gold/不存在,评审模型阈值｜来源：diandian-cases-v0-sprint1:41｜依据：lessons 原文要人定（标注：金标）
- 考情权重全部按1,频率含义｜来源：family-goals-monthly-plan:66｜依据：lessons 原文要人定（标注：教研/考情）
- KGE V1.1第七章回填｜来源：kge-00-asset-inventory:73｜依据：lessons 原文要人定（标注：教研）
- P类映射｜来源：kge-01-skeleton-import:40 （另见正文 35)｜依据：lessons 原文要人定（标注：教研）
- 14孤点前置映射｜来源：kge-01-skeleton-import:41｜依据：lessons 原文要人定（标注：教研）
- 20节点工作单填写｜来源：kge-01-skeleton-import:42｜依据：lessons 原文要人定（标注：教研）
- 21旧编码id_migration｜来源：kge-01-skeleton-import:45｜依据：lessons 原文要人定（标注：教研）
- 退到主题节点｜来源：kge-02-atoms-tagging:57｜依据：lessons 原文要人定（标注：教研）
- 多个主测节点｜来源：kge-02-atoms-tagging:58｜依据：lessons 原文要人定（标注：教研）
- 压轴专项写item_tag｜来源：kge-02-atoms-tagging:59｜依据：lessons 原文要人定（标注：教研）
- 六段映射表｜来源：kge-02-atoms-tagging:60｜依据：lessons 原文要人定（标注：教研）
- 自然语言前置97处｜来源：kge-02-atoms-tagging:61｜依据：lessons 原文要人定（标注：教研）
- 小题节点上限｜来源：kge-02-atoms-tagging:62｜依据：lessons 原文要人定（标注：教研）
- 页面前置含弱前置边｜来源：kge-03-compile-layer:100｜依据：lessons 原文要人定（标注：教研）
- 一致性指标口径｜来源：kge-03-compile-layer:159｜依据：lessons 原文要人定（标注：评测）
- 同义词表/人工判定｜来源：kge-03-compile-layer:160｜依据：lessons 原文要人定（标注：教研）
- 采分点partial_credit写法｜来源：kge-03-compile-layer:268｜依据：lessons 原文要人定（标注：内容侧）
- 编纂规范 v1 签发（句长上限、群体统计门槛、引号用法等）｜来源：kge-03-compile-layer:40｜依据：教研签发
- 出版社对照表｜来源：kge-12-weknora-integration:40｜依据：lessons 原文要人定（标注：教研）
- 教研金标标注：道法 ≥50 题教师判分标注等｜来源：kge-daofa-slice-sprint4:（正文）94｜依据：evals 金标由教研标注
- 时政上限12月/提前30天｜来源：kge-daofa-slice-sprint4:77｜依据：lessons 原文要人定（标注：教研）
- 时政白名单来源表｜来源：kge-daofa-slice-sprint4:78｜依据：lessons 原文要人定（标注：教研/政策线）
- 道法核心节点页面｜来源：kge-m2-gate-sprint5:45｜依据：lessons 原文要人定（标注：产品/教研）
- weeks_required｜来源：kge-m2-gate-sprint5:50｜依据：lessons 原文要人定（标注：教研）
- 环与传递冗余不分强弱｜来源：kge07-chinese-slice:22｜依据：lessons 原文要人定（标注：教研）
- 素材卡字段语义｜来源：kge07-chinese-slice:25｜依据：lessons 原文要人定（标注：教研）
- 阈值(默认先用,教研定稿)｜来源：kge08-paper-dedupe:35 （另见正文 32)｜依据：lessons 原文要人定（标注：教研）
- answer键一律拒绝是否过严｜来源：kge08-paper-dedupe:38｜依据：lessons 原文要人定（标注：教研/产品）
- 超纲词表等由教研提供｜来源：kge11-semantic-lint:28｜依据：lessons 原文要人定（标注：教研）
- 必过项能否n_a｜来源：lesson-acceptance-checklist:31｜依据：lessons 原文要人定（标注：教研）
- 单科60分钟代表性｜来源：mock-exam-plt18:35｜依据：lessons 原文要人定（标注：教研）
- 遮蔽范围｜来源：one-question-stop:51｜依据：lessons 原文要人定（标注：教研）
- 金标准加评审类检查点结论栏｜来源：persona-dual-review:49｜依据：lessons 原文要人定（标注：金标/教研）
- 阿鸦latex作答｜来源：plugin-api-v1.0-step2:37｜依据：lessons 原文要人定（标注：教研）
- 错因编码zhixing:locate｜来源：practice-loop-stage1:48｜依据：lessons 原文要人定（标注：教研）
- 节点名口径学生可读｜来源：practice-retest-list-polish:29｜依据：lessons 原文要人定（标注：产品/教研）
- 撤下依据编码清单｜来源：release-gate-sprint4:104｜依据：lessons 原文要人定（标注：教研）
- 内容改回原样旧批准重新生效｜来源：release-gate-sprint4:379｜依据：lessons 原文要人定（标注：教研）
- 名称改动风险分类｜来源：release-gate-sprint4:68｜依据：lessons 原文要人定（标注：教研/产品）
- 地区投影权重风险等级｜来源：release-gate-sprint4:69｜依据：lessons 原文要人定（标注：教研）
- 自述验证道数｜来源：retest-delivery-kge05:33｜依据：lessons 原文要人定（标注：教研）
- V12/V13门槛｜来源：retrieval-rank-metrics:45｜依据：lessons 原文要人定（标注：评测）
- 页面优先路径排序口径｜来源：retrieval-rank-metrics:46｜依据：lessons 原文要人定（标注：评测）
- 判断默认有效期｜来源：sie-00-field-dictionary:89｜依据：lessons 原文要人定（标注：产品/教研）
- 选题参数｜来源：sie-02a-math-diagnosis:86｜依据：lessons 原文要人定（标注：教研）
- 4-D teach v0边界等｜来源：sprint4-v2-rewrite:12｜依据：lessons 原文要人定（标注：产品/教研）
- 先讲后做｜来源：stage-lesson-session:59｜依据：lessons 原文要人定（标注：教研）
- 板书最小行距｜来源：stage-point-to-ask:67｜依据：lessons 原文要人定（标注：教研/设计）
- 959颗星取哪类｜来源：star-map-sprint3:132（另见 star-map-sprint3:（正文）117)｜依据：lessons 原文要人定（标注：教研/产品）
- 非掌握节点中性底星｜来源：star-map-v1-h5:46｜依据：lessons 原文要人定（标注：教研/产品）
- 阿鸦unseen排诊断另起｜来源：today-diagnose-link:17｜依据：lessons 原文要人定（标注：产品/教研）
- 抽检比例、走查通过线｜来源：trust-ui-sprint5:155｜依据：lessons 原文要人定（标注：产品/教研）
- 答案依据写法随Prompt审｜来源：variant-draft-pipeline:62｜依据：lessons 原文要人定（标注：教研）
- 专家标注规范｜来源：voice-blind-test-sprint4:38｜依据：lessons 原文要人定（标注：教研）
- 比较方法配对区间｜来源：voice-blind-test-sprint4:39｜依据：lessons 原文要人定（标注：评测）
- 真实题库Rubric版本来源｜来源：zhixing-diagnosis-session:71｜依据：lessons 原文要人定（标注：教研/内容）

### ADR 无默认条目（7）

- ADR 12：页面仓库托管平台与开户人、高风险页面类别、合并窗口、CI 是否复用本仓、staff 用户名对应表、抽检比例｜来源：adr-11-15:19；kge-03-compile-layer:44；kge-03-compile-layer:270；release-gate-sprint4:290；release-gate-sprint4:417｜依据：decisions-2026-10-09 第四节 #32–#35 仍待人定
- ADR 13：洞察服务代码位置与部署形态、学科服务读判断不按学生过滤、“待验证”判断前端可见（虚线）｜来源：sie-00-field-dictionary:93；sie-00-field-dictionary:95；sie-00-field-dictionary:96；star-map-v1-h5:103｜依据：decisions-2026-10-09 第四节 #29–#31 ★
- WeKnora与中台规格、节点规格｜来源：launch-lt03-cloud-staging:139｜依据：lessons 原文要人定（标注：第三方/ADR）
- 可重试错误结果未知 ADR06确认｜来源：learning-ingest-sprint1:33｜依据：lessons 原文要人定（标注：ADR06）
- 诊断接口单独令牌｜来源：sie-02a-math-diagnosis:114｜依据：lessons 原文要人定（标注：安全/ADR06）
- 内网白名单IPv6/DNS｜来源：unified-shell-sprint4:148｜依据：lessons 原文要人定（标注：运维/ADR10）
- 客户端IP反代覆盖头｜来源：unified-shell-sprint4:47｜依据：lessons 原文要人定（标注：运维/ADR10）

### Gate 判定（1）

- 合成证据（e2e-cohort、Gate 1 合成队列、复测切片）能否作为 Gate 证据｜来源：e2e-integration-sprint5:108；gate1-evidence-sie04:35｜依据：Gate 判定由人

## 二、仍待人·产品/口径决定

需要产品负责人或人做选择，但不属必停类（多为默认值、口径、交互、流程约定；多数已按默认实现，等人认可或改）。

- 题型编码暂写,待考情库词表｜来源：adapter-aya-methods-sprint4:106｜依据：题型码词表仍是占位（specs/mock-exam-plt18/lessons.md:34、39）
- teach v0不做披露转介；平台人设层先做｜来源：adapter-aya-methods-sprint4:107｜依据：lessons 原文要人定（标注：产品）
- make contract-test 缺省改为 CONTRACT_STRICT=1（本地显式设 0 才跳过）｜来源：adapter-aya-sprint1:42；sie-02a-math-diagnosis:125｜依据：流程变更由人定：W13 2.8 列为须签字的流程项（docs/gates/w13-debt-and-decisions.md:291），tech-debt-batch1 T04 明确不改默认（specs/tech-debt-batch1/spec.md:6）；Makefile:8 仍是 CONTRACT_STRICT ?= 0。2026-12-21 复核由第三节移入
- unseen节点排diagnose与否口径统一｜来源：adapter-zhixing-wenli-methods-sprint4:61｜依据：lessons 原文要人定（标注：产品/编排）
- 改稿自动提交是否保留｜来源：b12-review-two-person:28｜依据：lessons 原文要人定（标注：产品）
- 编译页面是否走提交审核｜来源：b12-review-two-person:30｜依据：lessons 原文要人定（标注：产品）
- 提醒计时不得用作使用时长｜来源：b22-in-process-state:58｜依据：信息性,默认
- 上限数值2000/500｜来源：behavior-events-sprint2:46｜依据：lessons 原文要人定（标注：产品）
- D5学科分摊口径；同类另见 1 处｜来源：cost-dashboard-plt17:30；load-cost-baseline-sprint5:61｜依据：stray:39 按默认执行，D5待试点
- 候选知识点>200缩小办法｜来源：diandian-entry-intent:125｜依据：lessons 原文要人定（标注：产品/工程）
- 意图分布统计另起｜来源：diandian-entry-intent:129｜依据：lessons 原文要人定（标注：产品）
- 限流每分钟10次｜来源：diandian-entry-intent:175（另见 diandian-entry-intent:（正文）161)｜依据：lessons 原文要人定（标注：产品）
- 私有副本扫描范围是否扫适配器｜来源：e2e-integration-sprint5:110｜依据：lessons 原文要人定（标注：产品）
- 星图截图能否升格硬1证据｜来源：e2e-integration-sprint5:116｜依据：lessons 原文要人定（标注：产品(Gate)）
- 复测切片是否走BFF复测模块｜来源：e2e-retest-admitted-synthetic:60｜依据：lessons 原文要人定（标注：产品）
- 不可用回答含actor再核｜来源：family-goals-monthly-plan:102｜依据：lessons 原文要人定（标注：产品）
- 负缓存与限流默认值｜来源：family-goals-monthly-plan:106｜依据：lessons 原文要人定（标注：产品）
- 满分家长自填≤300｜来源：family-goals-monthly-plan:25｜依据：lessons 原文要人定（标注：产品）
- 写入上限/限流默认值｜来源：family-goals-monthly-plan:26｜依据：lessons 原文要人定（标注：产品）
- 单独撤回诉求｜来源：family-goals-monthly-plan:28｜依据：lessons 原文要人定（标注：产品）
- 快照不进导出,解绑后引用留存｜来源：family-goals-monthly-plan:70｜依据：lessons 原文要人定（标注：产品）
- 钉死文件人审流程｜来源：family-goals-monthly-plan:99｜依据：lessons 原文要人定（标注：流程）
- S1改满足是否认可｜来源：gate0-evidence-refresh-1129:20｜依据：gate-0-evidence.md 已改 S1 为“满足”，是否认可需人（Gate 判定）
- checks.json机器值改名｜来源：gate1-evidence-sie04:（正文）40｜依据：lessons 原文要人定（标注：产品）
- 任务包编号登记：SIE-04、PLT-11、PLT-15、PLT-16、KGE-06、KGE-07、KGE-08、KGE-09 为仓库排队号，开发计划 v2.0 未登记｜来源：gate1-evidence-sie04:25；kge06-weekly-revision:18；kge07-chinese-slice:30；kge08-paper-dedupe:42；subject-concurrency-plt16:32；today-plan-orchestration-plt11:25；today-plan-snapshot-plt15:36-38｜依据：开发计划由人修改（docs/plan HTML 未见这些编号）
- 适配器5xx是否同键重试｜来源：household-pentest-sprint3:115｜依据：lessons 原文要人定（标注：产品）
- 连接超时不重试｜来源：household-pentest-sprint3:117｜依据：lessons 原文要人定（标注：产品）
- db/tests/expected/是否写进必停项或CODEOWNERS｜来源：household-pentest-sprint3:93｜依据：仓库无 CODEOWNERS 文件，是否把 db/tests/expected/ 列入必停或 CODEOWNERS 需人定（改 CLAUDE.md 也需人）
- 补页面信号存放与保留期、摘要密钥｜来源：kge-03-compile-layer:158｜依据：lessons 原文要人定（标注：产品/数据）
- 旧版页面升版到重编合并间回404｜来源：kge-03-compile-layer:272｜依据：lessons 原文要人定（标注：产品）
- 中风险阶段0按高风险两人｜来源：kge-03-compile-layer:43｜依据：lessons 原文要人定（标注：产品）
- model_version只记路由调用记录｜来源：kge-03-compile-layer:45｜依据：lessons 原文要人定（标注：产品/审计）
- sync_mastery_from_db触发时机｜来源：kge-04-mastery-step2:209｜依据：lessons 原文要人定（标注：产品/编排）
- 会话开始由编排层调ensure(未实现),周报半已接｜来源：kge-04-mastery-step2:250-251｜依据：lessons 原文要人定（标注：产品/编排）
- profile_page原地重编不留历史｜来源：kge-04-mastery-step2:60｜依据：lessons 原文要人定（标注：产品）
- 陈述视图复制claim_front_read条件｜来源：kge-04-mastery-step2:86｜依据：lessons 原文要人定（标注：流程）
- 留出集执行人角色枚举｜来源：kge-m2-gate-sprint5:55｜依据：lessons 原文要人定（标注：产品）
- 体检不带快照时派生键伪装｜来源：kge-pii-derived-keys:19｜依据：lessons 原文要人定（标注：产品/构建方）
- 错因大类数6 vs 7｜来源：kge-schema-v0.9:134｜依据：lessons 原文要人定（标注：文档对齐）
- 语文只开批改无专门开关｜来源：launch-lt01-deploy-packaging:43｜依据：lessons 原文要人定（标注：产品）
- staging范围/思考模式/地址/命名/model-smoke/登记联动/回环/compare额度｜来源：launch-lt02-model-provider:32-39｜依据：lessons 原文要人定（标注：产品(小)）
- 退出时作废条目｜来源：launch-lt06-internal-test-ops:41｜依据：lessons 原文要人定（标注：产品）
- 退出无恢复路径｜来源：launch-lt06-internal-test-ops:42｜依据：lessons 原文要人定（标注：产品）
- 手册默认值｜来源：launch-lt06-internal-test-ops:44｜依据：lessons 原文要人定（标注：运营）
- 图标主题色占位｜来源：launch-lt07-mobile-pwa:31｜依据：lessons 原文要人定（标注：设计）
- 同一证据被不同请求引用｜来源：learning-ingest-sprint1:35｜依据：lessons 原文要人定（标注：产品）
- 多节讲评课取哪节｜来源：lesson-catalog:94｜依据：lessons 原文要人定（标注：产品）
- 使用分布三档｜来源：load-cost-baseline-sprint5:63｜依据：lessons 原文要人定（标注：产品）
- 1倍峰值取值｜来源：loadtest-2x-peak-plt20:30｜依据：lessons 原文要人定（标注：产品）
- 复测票据409前端处理｜来源：loadtest-mastery-path-plt22:35｜依据：lessons 原文要人定（标注：产品）
- 家长能否限制选科｜来源：metering-impl-sprint2:68｜依据：lessons 原文要人定（标注：产品）
- BFF超时与学习服务等待不匹配｜来源：metering-impl-sprint2:71｜依据：lessons 原文要人定（标注：产品/工程）
- 设备指纹不记录随PLT-01｜来源：metering-v2:（正文）20｜依据：lessons 原文要人定（标注：产品）
- 学科何时改live｜来源：metering-v2:47｜依据：lessons 原文要人定（标注：产品(人执行)）
- 多家长时间设置取最严｜来源：metering-v2:53｜依据：lessons 原文要人定（标注：产品）
- 深度报告家长发起｜来源：metering-v2:54｜依据：lessons 原文要人定（标注：产品）
- 考情服务接口随去向层spec｜来源：policy-schema-v0.9:73｜依据：lessons 原文要人定（标注：产品）
- 作答429未计次｜来源：practice-loop-stage1:134｜依据：lessons 原文要人定（标注：BFF负责人确认）
- 宵禁挡同票据重试｜来源：practice-loop-stage1:95｜依据：lessons 原文要人定（标注：产品）
- 限流60/分｜来源：practice-loop-stage1:97｜依据：lessons 原文要人定（标注：产品）
- LaTeX命令表维护人｜来源：present-item-contract:41｜依据：lessons 原文要人定（标注：产品）
- 预取重试4次｜来源：present-item-contract:42｜依据：lessons 原文要人定（标注：产品）
- 诊断选项键放开｜来源：present-item-contract:54｜依据：lessons 原文要人定（标注：产品）
- S6配错整轮失败vs只关编译｜来源：profile-page-weekly-compile:76｜依据：lessons 原文要人定（标注：产品）
- 逐条确认高风险差异｜来源：release-gate-sprint4:105｜依据：lessons 原文要人定（标注：产品）
- rejected/denied题运行时处理｜来源：release-gate-sprint4:222｜依据：lessons 原文要人定（标注：产品）
- 非严格模式带标记题；发布闸门拒flagged｜来源：release-gate-sprint4:225,release-gate-sprint4:462｜依据：lessons 原文要人定（标注：产品）
- 准入变化升content_version｜来源：release-gate-sprint4:233｜依据：lessons 原文要人定（标注：产品）
- 对账报告有效期24h｜来源：release-gate-sprint4:289｜依据：lessons 原文要人定（标注：产品）
- 人工处置审核记录｜来源：release-gate-sprint4:291｜依据：lessons 原文要人定（标注：产品）
- 与spec差异1-3口径｜来源：release-gate-sprint4:292｜依据：lessons 原文要人定（标注：产品）
- 差异2-7口径｜来源：release-gate-sprint4:335｜依据：lessons 原文要人定（标注：产品）
- 停用签字人批准仍计数｜来源：release-gate-sprint4:374｜依据：lessons 原文要人定（标注：产品）
- policy_version改名scheme_version｜来源：release-gate-sprint4:378｜依据：lessons 原文要人定（标注：产品）
- 已发布版本可新增题目族｜来源：release-gate-sprint4:39｜依据：lessons 原文要人定（标注：产品）
- 编译器机器人账号非staff作者名单｜来源：release-gate-sprint4:419｜依据：lessons 原文要人定（标注：产品）
- 已下架时政不可逆｜来源：release-gate-sprint4:420｜依据：lessons 原文要人定（标注：产品）
- 叙述段风险口径统一｜来源：release-gate-sprint4:421｜依据：合并 k11-3
- 缺执行记录整份拒绝｜来源：release-gate-sprint4:457｜依据：lessons 原文要人定（标注：产品）
- verify设发布门禁｜来源：release-gate-sprint4:460｜依据：lessons 原文要人定（标注：产品/CI）
- 复测与再练入口重叠｜来源：retest-delivery-kge05:32｜依据：lessons 原文要人定（标注：产品）
- 限流共用｜来源：retest-delivery-kge05:36｜依据：lessons 原文要人定（标注：产品）
- 新族要求导致复测不可用｜来源：retest-delivery-kge05:39｜依据：lessons 原文要人定（标注：产品）
- 周报周一生成上周｜来源：scheduler-plt13:31｜依据：lessons 原文要人定（标注：产品）
- 既有五主题原文并入建档｜来源：sie-01-onboarding:19｜依据：lessons 原文要人定（标注：产品/规则2）
- 可用性测试5分钟｜来源：sie-01-onboarding:22｜依据：lessons 原文要人定（标注：产品）
- 限量数值｜来源：sie-01-onboarding:27｜依据：lessons 原文要人定（标注：产品）
- 语音版讲给老师听｜来源：sie-02a-math-diagnosis:97｜依据：lessons 原文要人定（标注：产品）
- 探针关联2小时窗｜来源：sie-02a-math-diagnosis:98｜依据：lessons 原文要人定（标注：产品）
- 演示页新展示面｜来源：sie-02b-claims-first-report:159｜依据：lessons 原文要人定（标注：产品）
- 偏离1/2/6/7与契约差异7｜来源：sie-03-dispute-reconcile:182｜依据：lessons 原文要人定（标注：产品）
- confirm_data由谁调｜来源：sie-03-dispute-reconcile:184｜依据：lessons 原文要人定（标注：产品/构建方）
- 偏离1-4｜来源：sie-03-dispute-reconcile:246｜依据：lessons 原文要人定（标注：产品）
- 限流阈值｜来源：sie-03-dispute-reconcile:247｜依据：lessons 原文要人定（标注：产品）
- data-*编码属性保留;dispute-${kind};data-value version；同类另见 1 处｜来源：sie-03-dispute-reconcile:368-371；why-page-e2e:49｜依据：lessons 原文要人定（标注：产品/构建方）
- 事实更正通道谁主导；同类另见 1 处｜来源：sie-03-dispute-reconcile:48,sie-03-dispute-reconcile:252；sie-03-dispute-reconcile:252｜依据：lessons 原文要人定（标注：产品）
- 数值｜来源：sie-03-dispute-reconcile:69｜依据：lessons 原文要人定（标注：产品）
- presence路由算新增接口｜来源：sie05-silent-metrics:67｜依据：lessons 原文要人定（标注：产品）
- 超时心跳口径｜来源：sie05-silent-metrics:68｜依据：lessons 原文要人定（标注：产品）
- 关页面补记结束｜来源：sie05-silent-metrics:70｜依据：lessons 原文要人定（标注：产品）
- 限流60｜来源：stage-lesson-session:193｜依据：lessons 原文要人定（标注：产品）
- 16px半亮观感｜来源：star-map-sprint3:123｜依据：lessons 原文要人定（标注：设计）
- 对比度深色色值｜来源：star-map-sprint3:131｜依据：lessons 原文要人定（标注：设计）
- 学科显示名｜来源：star-map-sprint3:133｜依据：lessons 原文要人定（标注：产品）
- db/seeds/dev目录约定｜来源：star-map-sprint3:137｜依据：lessons 原文要人定（标注：流程）
- 学生端confidence_band｜来源：star-map-v1-h5:100｜依据：lessons 原文要人定（标注：产品）
- 120颗计法｜来源：star-map-v1-h5:137｜依据：lessons 原文要人定（标注：产品）
- 为什么入口每颗星｜来源：star-map-v1-h5:140｜依据：lessons 原文要人定（标注：设计）
- 下一次验证任务口径｜来源：star-map-v1-h5:98｜依据：lessons 原文要人定（标注：产品）
- withdrawn时验证中i_know｜来源：t28-dispute-followups:100｜依据：lessons 原文要人定（标注：产品）
- i_know撤回撤验证任务｜来源：t28-dispute-followups:98｜依据：lessons 原文要人定（标注：产品）
- 道法去做不可用是否先不显示｜来源：today-diagnose-link:18｜依据：lessons 原文要人定（标注：产品）
- 截断、去重、陈述计数、家长跨科｜来源：today-plan-orchestration-plt11:27-32｜依据：lessons 原文要人定（标注：产品）
- 跨周重复计｜来源：today-plan-snapshot-plt15:64｜依据：lessons 原文要人定（标注：产品）
- 抽检是否看客观栏｜来源：trust-ui-sprint5:（正文）164｜依据：lessons 原文要人定（标注：产品）
- 偏离1-10｜来源：trust-ui-sprint5:153｜依据：lessons 原文要人定（标注：产品）
- 偏离1、5｜来源：trust-ui-sprint5:71｜依据：lessons 原文要人定（标注：产品）
- 可用性走查｜来源：trust-ui-sprint5:76｜依据：lessons 原文要人定（标注：产品(可用性走查)）
- 推荐理由编码分类｜来源：unified-shell-sprint4:232｜依据：lessons 原文要人定（标注：产品）
- explain限频阈值｜来源：unified-shell-sprint4:237｜依据：lessons 原文要人定（标注：产品）
- 今日计划超时｜来源：unified-shell-sprint4:238｜依据：lessons 原文要人定（标注：产品）
- contact_support可区分｜来源：unified-shell-sprint4:46｜依据：lessons 原文要人定（标注：产品）
- 报告提交位置｜来源：voice-blind-test-sprint4:43｜依据：lessons 原文要人定（标注：产品）
- unknown映射与换key｜来源：voice-blind-test-sprint4:77｜依据：lessons 原文要人定（标注：产品）
- 道法第一批错题来源｜来源：zhixing-process-diagnose-trigger:59｜依据：lessons 原文要人定（标注：产品）
- BFF与前端入口｜来源：zhixing-process-diagnose:46｜依据：lessons 原文要人定（标注：产品(另起规格)）

## 三、构建方可自行处理

工程上能直接做、不需要人拍板（或决定已有、只差落实）。“触必停”一栏标出会不会碰到必停类文件；碰到的仍要按 `[NEEDS-HUMAN]` 走。

2026-12-21 复核：逐条对后续 spec、lessons、技术债批次（W13、tech-debt-batch1–3）与代码核对。17 条已由后续任务做完，移到第四节末“复核后改判（2026-12-21）”；“CONTRACT_STRICT 缺省”移到第二节（流程决定），“预测区间分数上限”移到第一节契约组（投票表 I-6 只登记、须改契约）。余下各条在“依据”末尾写了复核结论。

| 建议小任务 | 大小 | 触必停 | 来源 | 依据 |
|---|---|---|---|---|
| 知行核对请求 scoring_points 时也比对 node_ids 与 partial_credit | 小 | 判分输入校验，可能被视为判分逻辑 | adapter-zhixing-sprint2:68 | 只比对 point_id 与分值的核对可补 node_ids、partial_credit；2026-12-21 复核：未见后续处理（adapters/zhixing/src/adapter.ts:532-535 仍只比对 point_id 与分值；specs 里搜“scoring_points”“partial_credit”无后续） |
| 导出包接近 8 MB 时分批或按时间段导出（上线后视量再做） | 中 | 可能触迁移（导出函数在库里） | b16-export-raw-answers:45 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（搜了 specs 的“8 MB”“分批”“按时间段”，只有 b16-export-raw-answers/spec.md:79、:104 记另起；0081 单包 ≤ 8 MB 未变） |
| 学习服务作答写入后自动回填探针关联，BFF 显式关联改为兜底 | 中 | 可能触迁移/契约（洞察服务 BehaviorEvent） | behavior-events-sprint2:48 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（insight.link_probe_attempt 仍只由 BFF 调（services/bff/src/diagnosis/service.ts:446、src/events/query.ts:141），学习服务无回填） |
| 一致性测试按契约 schema 自动生成 body 内字段的反例 | 中 | 改 packages/contracts/conformance（必停：同 t03-conformance-other-methods 先例，PR 首行 [NEEDS-HUMAN]），不改契约文本 | contract-conformance-sprint1:51 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（packages/contracts/conformance/test_conformance.py:92-129 的 _negatives 仍只改 context 与顶层字段；specs 搜“反例”“坏请求”无后续） |
| 补“前端路由拿到整包后浏览器断开”的下载兜底（另起规格） | 中 | 不触 | export-download-voucher:49 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（export-download-voucher/lessons.md:49 仍写建议另起；specs 搜“断开”“兜底”无对应规格）；2026-12-22 已做（specs/export-browser-cut） |
| 月度计划读取时也核判断修订标记（与周报一致） | 小 | 不触 | family-goals-monthly-plan:103 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（只有周报记 claim_revision（services/insight/insight/weekly.py:256）；monthly.py、store_monthly.py 无修订标记核对） |
| 账号注销流程出现时给 family_goals 表定 ON DELETE 处理 | 中 | 触迁移 | family-goals-monthly-plan:23 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（账号注销流程仍未出现（b16-erasure-coverage-gaps/spec.md:133 记随 PLT 账号注销）；0053 的 guardian_account_id 仍无 ON DELETE（0053_insight__guardian_goal.up.sql:92）） |
| 洞察服务实现“预测中值 MAE”时复用 basis.predicted_median（落实时做） | 小 | 不触 | gate1-evidence-sie04:33 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/insight 与 specs 搜“MAE”“predicted_median”，洞察服务尚未实现该指标（落实时做）） |
| kge-import 支持一次构建多个专题、地图版本 ID 不撞（真实骨架待教研） | 中 | 不触 | kge-01-skeleton-import:48 | 工程可先做多专题构建；真实专题骨架要教研给（kge-02-atoms-tagging/spec.md:72）；2026-12-21 复核：未见后续处理（导入构建仍一次一个专题（tools/kge-inventory/src/import/build.ts:1、:150）；tools/kge-import/src/map-version.ts:3 只做了读多个种子；W13 T32 记未做） |
| apps/web 开关表加 profile（档案页展示） | 小 | 不触 | kge-04-mastery-step2:252 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/src/shell/features.ts:19 的开关表仍无 profile，前端没有档案页展示） |
| 周报对每生每科调 ensure 改为分批或并发（与调度器任务级超时一起） | 中 | 不触 | kge-04-mastery-step2:254；profile-page-weekly-compile:70 | kge-04 AD、profile-page-weekly-compile 4 同一件事；2026-12-21 复核：未见后续处理（profile-page-weekly-compile/lessons.md:70-71（待人确认 4）仍记串行调 ensure、随调度器 ADR 03 / 10 定） |
| 审核工作单处理成功后给页面级成功提示 | 小 | 不触 | kge06-weekly-revision:23 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/src/app/review/tag-candidates/page.tsx 仍无成功提示（searchParams 只有筛选与分页））；2026-12-22 已做（specs/review-done-notice） |
| 前端开关在非 dev/test 误设时改为记日志不生效，而不是抛错 | 小 | 不触 | kge06-weekly-revision:24 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/src/lib/review-features.ts:17-18 仍抛错）；2026-12-22 已处理（specs/web-flag-misset-log） |
| 热切换指针文件目录权限检查向上逐级核对 | 小 | 不触 | kge06-weekly-revision:25 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/knowledge/knowledge/service/hotswap.py:88-91 仍只查 path.parent）；2026-12-22 已处理（specs/pointer-parent-perms） |
| 编译层 relations() 区分“递进”与“前置”边（开始编语文能力点页前） | 中 | 不触 | kge07-chinese-slice:27 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/knowledge/knowledge/compiler/templates.py:64-68 仍不分强弱（注释记 KGE-07 未改）） |
| 取消验证任务与 admission_recompute 也过处理判据（keep_allowed） | 小 | 可能触迁移（若判据在库函数里） | launch-lt06-internal-test-ops:46 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（admission_recompute 调的 recompute_item（services/learning/learning/mastery/recompute.py:352-366）无 student_processing_allowed 过滤；只有 sweep_students 有（mastery/jobs.py:27-43）） |
| 为“旧注册经更新检查换成自毁版”补端到端或更强的单测 | 小 | 不触 | launch-lt07-mobile-pwa:34 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/e2e/pwa-off.spec.ts:3、:31 仍以“按旧注册路径重新注册”近似，更新检查那一步未覆盖） |
| 把模型路由熔断与学科并发闸门的进程内状态移到共享存储或按实例比例配置（部署形态定后做） | 中 | 依赖 ADR 10 部署形态；不触必停文件 | load-cost-baseline-sprint5:70；model-router-sprint1:31；subject-concurrency-plt16:30 | 工程可做，但依赖部署形态（ADR 10）；2026-12-21 复核：未见后续处理（W13 T37 复核记熔断状态共享“等部署形态”（docs/gates/w13-debt-and-decisions.md 2026-11-09 核对表 T37 行）；ADR 10 未签） |
| 掌握路径压测多轮重复取统计，给闸门阈值建议值 | 中 | 不触 | loadtest-mastery-path-plt22:32 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（tools/loadtest 与 specs 无多轮统计或阈值建议） |
| --no-mastery 对照档的复测 404 单设口径、不计 SLO 错误 | 小 | 不触 | loadtest-mastery-path-plt22:34 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（tools/loadtest/loadtest/driver.py:328 写路径接上后复测 404 照常按错误计，--no-mastery 无单独口径） |
| 核心包与对照文档第八节的描述对齐 | 小 | 不触 | metering-v2:56 | 文档对齐；2026-12-21 复核：未见后续处理（specs/plan-v2-alignment/spec.md:288-295 仍只记“英语搁置期间可拆、试点期不可拆”，未写实现口径（Plus 及以上开放全部已上线核心科）） |
| 迁移 lint 禁止 ALTER ROLE/DATABASE … SET log_* | 小 | 改迁移检查脚本，不改迁移本身 | plt-db-log-redaction:26 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（Makefile 与 tools/ 下没有迁移 lint 目标或脚本） |
| 约定并加检查：应用日志只记 SQLSTATE 与异常类名、不记数据库错误 detail | 小 | 不触 | plt-db-raise-redaction:31 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（日志白名单仍收 detail（services/learning/learning/obs.py:366、services/bff/src/observability/log.ts:15），未见“只记 SQLSTATE 与类名”的检查） |
| 审核台扩展调用守卫前，复核 store.py 透传 23514 主消息（加测试钉住） | 小 | 不触 | plt-db-raise-redaction:32 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/learning/tests/test_review_console.py:401-409 只钉了“只回传 RAISE 主消息”，没钉 DETAIL 不外传；审核台仍未调这些守卫（条件未触发））；2026-12-22 已处理（specs/review-console-rule-messages） |
| 数据权利页、今日计划“不在初中年级”两条前端用例补渲染级测试 | 小 | 不触 | policy-decisions-v0.9.1:69 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/tests/shell.test.ts:141-158 仍是源码与文案静态检查） |
| PLT-01 建审计表时为届别更正、考情发布撤下补审计触发器 | 中 | 触迁移 | policy-schema-v0.9:71 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（PLT-01 审计表未建（db/migrations 无审计表）；W13 T43 记未做） |
| 学科目录表建成后把 policy.subject_code 改外键 | 中 | 触迁移 | policy-schema-v0.9:72 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（学科目录表未建，policy.subject_code 仍无外键（0013）；W13 T43 记未做） |
| 调度器核对服务间令牌字符集（拒绝换行等），失败给出明确错误 | 小 | 触服务间鉴权（安全审阅） | profile-page-weekly-compile:74 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（profile-page-weekly-compile 本轮只修了 S1/S2/S3/S5/S7，S4 仍列待人（该目录 lessons.md:73-74）；services/insight/insight/service/config.py:112 仍只核对长度） |
| PLT-01/4-H 时把 platform.staff_session 并入 auth_session（origin=staff） | 大 | 触迁移、鉴权 | release-gate-sprint4:158 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（PLT-01 未立项，staff_session 仍独立（0020）） |
| 把 admission-recompute 接入调度器（时间表频率由人签字） | 小 | 改签字时间表骨架 | release-gate-sprint4:418 | 未见调度器 admission-recompute 任务（schedule.skeleton.yaml）；2026-12-21 复核：未见后续处理（调度器白名单有意不收 admission-recompute（services/scheduler/scheduler/config.py:11、:95；变异 scripts/mutations.py:93-94），等签字时间表与 ADR 03 / 10） |
| 统一时政过期判定与 0026 只读角色可见性的“当天”口径 | 小 | 可能触迁移（若改 0026 侧） | release-gate-sprint4:422 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/learning/review_console/__main__.py:19 仍按“valid_until 早于当天”下架，0026 侧未改） |
| 审核台内容版本页准入表单分页（阿鸦 721 题） | 小 | 不触 | release-gate-sprint4:423 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/src/app/review/content/[id]/page.tsx 仍无分页） |
| 发布前预览准入的导出选项 | 小 | 不触 | release-gate-sprint4:458 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/learning/review_console/admission_export.py:447-450 仍只有 --pack、--out、--report、--replace） |
| 加测试防 BFF runExpiry/runRenewal 与 insight _meter_loop 语义漂移 | 小 | 不触 | scheduler-plt13:39 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（只有洞察服务单侧 services/insight/tests/test_scheduled_cli.py:102（test_meter_loop_semantics），没有与 BFF services/bff/src/metering/jobs.ts 对照的测试）；2026-12-23 已处理：两边照同一份用例表跑（specs/meter-loop-parity） |
| 把审核台本机核对抽成纯标准库模块，调度器 venv 不再带洞察服务整套依赖 | 中 | 不触 | scheduler-plt13:40 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/scheduler/requirements.txt 仍 -r ../insight/requirements.txt；scheduler/runner.py:85 仍导入 review_console.__main__） |
| 词表定稿后补完整繁简转换 | 小 | 不触 | sie-00-field-dictionary:99 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（禁用推断词表仍是 v0 草稿未定稿，繁简仍只覆盖常用字） |
| 端到端改接真实洞察服务（需 0044 在一次性库执行） | 中 | 不触 | sie-02b-claims-first-report:164 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/scripts/e2e.sh:128-137、:199-211 仍接 scripts/fake-insight.ts） |
| triggers 评估 --limit 改为按游标续跑或按学生分片 | 中 | 不触 | sie-triggers-evaluate-job:27 | lessons 已写明可另起或建议另起；2026-12-22 已处理：缺省不限、一次处理全部，不做续跑或分片（specs/insight-jobs-no-starve） |
| services/learning/README.md 的 HISTFILE 写法改正（迁移 0020 注释另起 NEEDS-HUMAN） | 小 | README 不触；改 0020 注释触迁移 | staff-totp-enroll-helper:59 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/learning/README.md:253 仍是 HISTFILE=/dev/null 原句）；2026-12-23 README 已改正，迁移 0020 的注释未改（仍待人确认） |
| 讲评课重放支持任意一问（按问记幂等键的子表，不存文字） | 中 | 触迁移 | stage-lesson-session:101 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（0064 讲评课会话仍只记最近一问的键，无按问子表） |
| 学习服务下发前用 Python 复刻 packages/stage src/text.ts 文字安全规则并加一致性检查 | 中 | 不触 | stage-lesson-session:143 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（services/learning 无 packages/stage/src/text.ts 规则的 Python 版（T03 接入的 verify_output 是插件输出核对，不是 DSL 文字规则）） |
| 字体与浏览器版本固定后把 make web-visual 放进 CI | 中 | 不触 | star-map-sprint3:130 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（.github/workflows/check.yml 仍无 web-visual） |
| CI 改用固定版本的 Playwright 官方容器或内部镜像，替代 npx playwright install | 小 | 不触 | star-map-sprint3:141 | CI 仍用 npx playwright install 下载浏览器（check.yml:114、:176），未改固定容器；2026-12-21 复核：未见后续处理（.github/workflows/check.yml:114、:176 仍是 npx --no-install playwright install） |
| 给 packages/contracts 构建也加 build-requirements.lock + --no-build-isolation（同 jieba-hashed-build 做法） | 小 | 触 packages/contracts（新增构建锁文件；ci-supply-chain-pins 加 requirements-dev.lock 时按必停、待人审） | tech-debt-batch1:33 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（scripts/bootstrap-deps.sh:95-97 与 services/learning/Dockerfile:44 装契约共享库时构建依赖仍未锁） |
| 清理重复的 knowledge-mutation 修复分支 claude/festive-turing-m6rdvh（只留已合并的一个） | 小 | 远端分支操作需人许可 | test-time-robustness:74 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（远端分支 origin/claude/festive-turing-m6rdvh 仍在（git ls-remote，68a0fc6）） |
| 真实洞察服务接上后补“预测与对账卡考试编号归属”的跨对象契约测试 | 小 | 不触 | unified-shell-sprint4:405 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（端到端仍接假洞察服务（apps/web/scripts/e2e.sh:199-211）；tech-debt-batch2/lessons.md:51 记 T21 未覆盖考试与对账卡） |
| 补审核台页面（staff 会话）的 CSP 逐页爬取 | 小 | 不触 | unified-shell-sprint4:408 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（apps/web/e2e/crawl-pages.ts:79-83 仍把审核台页面排除在爬取外）；2026-12-23 已处理：16 个审核台页面都用合成教研账号逐页核对，没有发现违反 CSP 的页面（specs/review-csp-crawl） |
| 按计数情况加 process-diagnose-backfill 补跑命令 | 小 | 不触 | zhixing-process-diagnose-trigger:56 | lessons 已写明可另起或建议另起；2026-12-21 复核：未见后续处理（specs/zhixing-process-diagnose-staging/spec.md:57 仍记“看 staging 计数再说”；learning.jobs 无 process-diagnose-backfill） |

## 四、已处理（含仅登记）

**adapter-aya-methods-sprint4**

- 作答提交后放开4–5级提示需TeachRequest加attempt_submitted信号｜来源：adapter-aya-methods-sprint4:84｜依据：插件 API v1.1（2026-11-29 签字）加了 TeachRequest.answer_submitted，阿鸦 teach.ts 已读取
- Makefile改动、Gate0覆盖率取1.0.0｜来源：adapter-aya-methods-sprint4:90｜依据：Gate 0 证据包后续按 1.0.0/1.1.0 签字版重刷（docs/gates/gate-0-evidence.md S1、w13 B01 关闭）
- 一致性测试深度按默认｜来源：adapter-aya-methods-sprint4:91｜依据：specs/t03-conformance-other-methods 把平台侧核对扩到其余方法
- 内容包格式2与4-G合并顺序｜来源：adapter-aya-methods-sprint4:93｜依据：4-G 已合并，内容包格式升到 3（specs/present-item-contract/lessons.md:35、release-gate-sprint4）

**adapter-aya-sprint1**

- needs_review维度分表示｜来源：adapter-aya-sprint1:18｜依据：插件 API v1.0 61 项按默认采纳（docs/reviews/decisions-2026-10-09.md 第五节），dimension_unavailable 口径写进 v1.0
- UNAUTHENTICATED Problem码｜来源：adapter-aya-sprint1:21｜依据：plugin-api.v1.0.yaml:1675 已加 UNAUTHENTICATED（评审 N1）
- 幂等冲突检测进程内→学习服务1-C要求｜来源：adapter-aya-sprint1:28｜依据：学习服务 1-C 落了 platform.ingest_request 按 key 记指纹（specs/learning-ingest-sprint1）
- attempt_id由平台生成｜来源：adapter-aya-sprint1:33｜依据：学习服务/联调按平台生成 attempt_id 实现（learning-ingest-sprint1、e2e-integration-sprint5）
- needs_review后重判按verdict｜来源：adapter-aya-sprint1:36｜依据：specs/review-regrade 按 verdict=needs_review 结案改判
- 拍照/paper/process返回码422 vs DISCIPLINE_NOT_SUPPORTED｜来源：adapter-aya-sprint1:40｜依据：v1.0 新增 MODE_NOT_SUPPORTED（plugin-api-v1.0-step2/lessons.md:40）

**adapter-echo-sprint3**

- Gate0软条件 英语覆盖率｜来源：adapter-echo-sprint3:27｜依据：2026-10-01 用户决定 Gate 0 改三科、英语不计（specs/e2e-integration-sprint5/lessons.md:109）
- 冲刺4英语任务4-I/4-D/ADR08是否搁置｜来源：adapter-echo-sprint3:28｜依据：ADR 08 已采纳（2026-10-09）；4-I 盲测框架已做（specs/voice-blind-test-sprint4）
- Gate0硬条件四科→三科｜来源：adapter-echo-sprint3:32｜依据：同上，四科改三科已决定
- 3-D登记给v1.0评审事项(echo L3, transcript.v0...)｜来源：adapter-echo-sprint3:33｜依据：插件 API v1.0 评审 61 项已按默认签字（decisions-2026-10-09 第五节）

**adapter-wenli-sprint2**

- DiagnoseRequest AttemptInput 无evidence_level，拍照通道标记｜来源：adapter-wenli-sprint2:39（另见 :53)｜依据：证据等级与用途改由学习服务推导、不接受自报（learning-internal.v1.yaml:64、:806；specs/evidence-attributes-sprint1）

**adapter-zhixing-sprint2**

- model_mismatch加low_confidence（仅登记）｜来源：adapter-zhixing-sprint2:36｜依据：仅说明已加 low_confidence
- 路由不按幂等键去重｜来源：adapter-zhixing-sprint2:38｜依据：B06① 在路由接口前加计量核对与进程内去重（迁移 0086 草稿，specs/b06-route-meter-check）

**adr-11-15**

- ADR 11 待人确认（能力视图是否给家长看、星亮继承、挂接审核人、建设中学科）与 7 个能力子节点登记｜来源：adr-11-15:18；kge-01-skeleton-import:43｜依据：ADR 11 已采纳（2026-10-09）：能力坐标只作能力视图、学生家长侧栏显示、改名合并继承、挂接由数学教研随 KGE-01 审（decisions-2026-10-09:78-84），无“无默认”条目
- ADR14｜来源：adr-11-15:20｜依据：ADR 14 已采纳，无“无默认”条目（decisions-2026-10-09:161）

**anti-examples-eval**

- 偏好图像化讲解按学生自述｜来源：anti-examples-eval:127｜依据：条目本身写“按确认当作学生自述”
- 反馈引用证据规格起草否｜来源：anti-examples-eval:131｜依据：已起草并实现 specs/feedback-evidence-binding（2026-12-06）

**b16-erasure-coverage-gaps**

- 无新增｜来源：b16-erasure-coverage-gaps:26｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**b16-student-self-data-rights**

- 家长打开学生模式冒充本人, PLT-01后换PIN｜来源：b16-student-self-data-rights:128｜依据：后续依赖PLT-01

**b18-observation-evidence-level**

- 回滚到重启间写入失败｜来源：b18-observation-evidence-level:30｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 旧行为空不回填｜来源：b18-observation-evidence-level:32｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**behavior-events-sprint2**

- 演示页构建排除/e2e .next｜来源：behavior-events-sprint2:27｜依据：stray:38 已消解
- 写入上限｜来源：behavior-events-sprint2:28｜依据：stray:33 已加0025限额
- 403还是404与建档接口统一｜来源：behavior-events-sprint2:29,behavior-events-sprint2:45｜依据：specs/not-self-404 把不是本人/不存在统一为 404
- 不单独征得用途授权｜来源：behavior-events-sprint2:30,behavior-events-sprint2:44｜依据：purpose_grant 仍按默认未做

**ci-supply-chain-pins**

- Node24新大版本升级另起｜来源：ci-supply-chain-pins:35｜依据：specs/ci-actions-node24 已把 Actions 升到 Node 24 原生 v7（2026-11-20）

**contract-conformance-sprint1**

- Actions固定提交哈希｜来源：contract-conformance-sprint1:46｜依据：ci-supply-chain-pins
- CI首跑核验(2026-11-09)；变异组CI触发由人｜来源：contract-conformance-sprint1:47｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- learning requirements -e contracts｜来源：contract-conformance-sprint1:50｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- v1.0评审清单开会｜来源：contract-conformance-sprint1:52｜依据：contract-v1.0-signoff
- Python依赖锁文件+require-hashes｜来源：contract-conformance-sprint1:53｜依据：各服务 requirements*.lock + CI pip --require-hashes（.github/workflows/check.yml:106、:286）
- 学习服务部署方式 Dockerfile｜来源：contract-conformance-sprint1:57｜依据：specs/launch-lt01-deploy-packaging 出了各服务 Dockerfile（deploy/docker/）
- 平台侧核对其他四方法｜来源：contract-conformance-sprint1:63｜依据：specs/t03-conformance-other-methods 补了其余方法的平台侧核对

**contract-v1.0-signoff**

- LEARNING_INTERNAL_V1开关随learning-internal 1.1.0签字｜来源：contract-v1.0-signoff:31｜依据：learning-internal v1 于 2026-10-20 签为 1.1.0，开关 LEARNING_INTERNAL_V1 已删除（services/learning/learning/app.py:7）
- contracts/python/build/lib旧副本；同类另见 1 处｜来源：contract-v1.0-signoff:35；tech-debt-batch1:36｜依据：packages/contracts/python/build/ 已不存在
- gate-0-evidence/w13 B01候选版描述收口｜来源：contract-v1.0-signoff:36｜依据：w13 B01 已改为“已关闭（插件 API 部分）”（docs/gates/w13-debt-and-decisions.md:66）

**contract-v1.1-signoff**

- v1.1 review.md第九节表决｜来源：contract-v1.1-signoff:18｜依据：plugin-api.v1.1.yaml:13 已签字 1.1.0（2026-11-29）

**cost-dashboard-plt17**

- D7价格表;model_call_log落库另起｜来源：cost-dashboard-plt17:31｜依据：plt-model-call-log
- 按会员档分组｜来源：cost-dashboard-plt17:33｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 统计窗口续期前｜来源：cost-dashboard-plt17:35｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**db-call-timeouts**

- 审核台与知识服务补超时｜来源：db-call-timeouts:40｜依据：:42-49

**diagnosis-student-entry**

- 今日计划诊断跳转｜来源：diagnosis-student-entry:32｜依据：today-diagnose-link；阿鸦排诊断另起(产品)

**diandian-consistency-r1-sprint2**

- dev按非test（仅登记）｜来源：diandian-consistency-r1-sprint2:19｜依据：仅登记现状/按默认，未提出待决问题
- 开发环境境外对照不允许｜来源：diandian-consistency-r1-sprint2:20｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**diandian-entry-intent**

- 无档案student_ref不拦（仅登记）｜来源：diandian-entry-intent:128｜依据：仅登记现状/按默认，未提出待决问题
- 语文要提示去科目页（仅登记）｜来源：diandian-entry-intent:225｜依据：仅登记现状/按默认，未提出待决问题

**e2e-integration-sprint5**

- 四科改三科 2026-10-01决定｜来源：e2e-integration-sprint5:109｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 样例随内容变化需重生（仅登记）｜来源：e2e-integration-sprint5:114｜依据：仅登记现状/按默认，未提出待决问题

**e2e-retest-admitted-synthetic**

- H1判定词｜来源：e2e-retest-admitted-synthetic:53｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- R04反例口径｜来源：e2e-retest-admitted-synthetic:55｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 样例提交号重生｜来源：e2e-retest-admitted-synthetic:57｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**evidence-attributes-sprint1**

- BFF v1信封channel/purpose｜来源：evidence-attributes-sprint1:45｜依据：BFF 已切 /internal/v1；用途与等级由学习服务推导（learning-internal.v1.yaml:806）
- v0申诉不进模型 2026-11-09关闭｜来源：evidence-attributes-sprint1:48｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- purpose与等级只由编排层填,学习服务按调度表核验｜来源：evidence-attributes-sprint1:50｜依据：learning-internal v1.1 写明“证据等级与用途由学习服务推导，不接受调用方自报”（:64、:806）
- skill_observation等级 B18完成(0087待执行)｜来源：evidence-attributes-sprint1:52｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 地图版本两来源 PLT-25｜来源：evidence-attributes-sprint1:58｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**export-download-voucher**

- 残余风险两份包｜来源：export-download-voucher:45｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 前端注释已改｜来源：export-download-voucher:46｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**family-goals-monthly-plan**

- 指纹改64位（仅登记）｜来源：family-goals-monthly-plan:107｜依据：仅登记现状/按默认，未提出待决问题
- 诉求摘要不显示补充说明（仅登记）｜来源：family-goals-monthly-plan:108｜依据：仅登记现状/按默认，未提出待决问题
- 合成种子直写（仅登记）｜来源：family-goals-monthly-plan:109｜依据：仅登记现状/按默认，未提出待决问题
- 补充说明只回显作者（仅登记）｜来源：family-goals-monthly-plan:24｜依据：仅登记现状/按默认，未提出待决问题
- 补充说明未过名次/概率/承诺词表｜来源：family-goals-monthly-plan:27｜依据：B13 已加“名次/概率/承诺”词表草稿 docs/design/sie/no-promise.v0.draft.yaml；签字另见词表签字组
- 授权矩阵测试断言放宽（仅登记）｜来源：family-goals-monthly-plan:33｜依据：仅登记现状/按默认，未提出待决问题
- e2e种子绕过签字发布(仅dev)（仅登记）｜来源：family-goals-monthly-plan:34｜依据：仅登记现状/按默认，未提出待决问题
- 学生可间接看出关注学科（仅登记）｜来源：family-goals-monthly-plan:68｜依据：仅登记现状/按默认，未提出待决问题
- 渗透夹具超级用户直写（仅登记）｜来源：family-goals-monthly-plan:73｜依据：仅登记现状/按默认，未提出待决问题

**gate0-evidence-refresh-1129**

- knowledge mutations.sh对照超时120s｜来源：gate0-evidence-refresh-1129:21｜依据：services/knowledge/tests/mutations.sh:324 对照缺省改为 600 秒（specs/test-time-robustness）
- db-mutation Makefile注释/分片；同类另见 1 处｜来源：gate0-evidence-refresh-1129:22；plt-db-raise-redaction:35｜依据：Makefile:204-206 注释已改为“全量约 2 小时、CI 分 12 片”

**gate0-replay-via-bff**

- 五条已确认2026-12-20｜来源：gate0-replay-via-bff:28｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**gate1-evidence-sie04**

- config.unsigned.json签字｜来源：gate1-evidence-sie04:26｜依据：2026-10-14 用户代表三方签字整份配置（specs/gate1-evidence-sie04/lessons.md:36-37）
- 简化口径｜来源：gate1-evidence-sie04:27｜依据：随 2026-10-14 整份配置签字；签字记录列出的“仍待人”不含此条（lessons.md:40）
- G1-4按样本数加权｜来源：gate1-evidence-sie04:28｜依据：同上
- 幸存者口径｜来源：gate1-evidence-sie04:30｜依据：同上
- prior_strength预测偏低｜来源：gate1-evidence-sie04:32｜依据：同上（提请留意类，已签字）
- 范围外｜来源：gate1-evidence-sie04:34｜依据：只是范围说明

**household-pentest-sprint3**

- F5超大响应断言已补；adapter_client变异已补｜来源：household-pentest-sprint3:78-84｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 头部首尾空白（仅登记）｜来源：household-pentest-sprint3:86｜依据：仅登记现状/按默认，未提出待决问题
- 函数越权矩阵范围（仅登记）｜来源：household-pentest-sprint3:88｜依据：仅登记现状/按默认，未提出待决问题
- 学科schema可见性登记（仅登记）｜来源：household-pentest-sprint3:92｜依据：仅登记现状/按默认，未提出待决问题
- 流水分区只到2027-12, 2028起up.sh失败;夹具now()｜来源：household-pentest-sprint3:94｜依据：分区续建已由 0062（partition-ensure，specs/plt23-data-maintenance）做成草稿，执行归迁移执行组
- 严格模式解释器（仅登记）｜来源：household-pentest-sprint3:95｜依据：仅登记现状/按默认，未提出待决问题
- 安全审查后续前四项+ref/ss已补｜来源：household-pentest-sprint3:96-108｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge-02-atoms-tagging**

- Makefile接入｜来源：kge-02-atoms-tagging:63｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 库上验证｜来源：kge-02-atoms-tagging:64｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge-04-mastery-step2**

- 对账失败退出码接调度器｜来源：kge-04-mastery-step2:140｜依据：调度器 mastery-sweep 已接（deploy/signed-config/schedule.skeleton.yaml）
- 已准入合成题切片 e2e-retest-admitted-synthetic｜来源：kge-04-mastery-step2:205｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- PR3后干净工作树重生样例｜来源：kge-04-mastery-step2:206｜依据：样例此后多次在干净工作区重生
- explain weight反推（仅登记）｜来源：kge-04-mastery-step2:211｜依据：仅登记现状/按默认，未提出待决问题
- 1.1.0签字范围扩档案页；同类另见 4 处｜来源：kge-04-mastery-step2:247；present-item-contract:34；present-item-contract:40；stage-point-to-ask-answer:50；star-map-v1-h5:45｜依据：插件 API v1.1 已签字（2026-11-29）；凭据部分见服务间凭据组
- 六节编码PR4须同套｜来源：kge-04-mastery-step2:58｜依据：后续 PR 4 编译器沿用（kge-04 PR 4 已合并）
- 复测任务作答引用不设外键（仅登记）｜来源：kge-04-mastery-step2:59｜依据：仅登记现状/按默认，未提出待决问题
- Gate0样例重生记一笔(PR3)｜来源：kge-04-mastery-step2:61｜依据：PR 3 已重生并记录
- claim_unreadable无法核存在（仅登记）｜来源：kge-04-mastery-step2:84｜依据：仅登记现状/按默认，未提出待决问题
- 已删除学生仍可写入(erased_at守卫)；同类另见 1 处｜来源：kge-04-mastery-step2:85；sie-03-dispute-reconcile:53｜依据：specs/sie-deletion-generation 第 2 步按“统一拒绝”加写入围栏（迁移 0067 草稿）

**kge-12-weknora-integration**

- ID迁移表导出(c) 2026-11-07｜来源：kge-12-weknora-integration:34｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- v0.10草案取值 2026-11-07已定｜来源：kge-12-weknora-integration:41｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 题目引用清单文件 11-07｜来源：kge-12-weknora-integration:49-52｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 缺维度当不适用 11-07已定,教研联调过目｜来源：kge-12-weknora-integration:53-55｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 镜像白名单加weknora-probe｜来源：kge-12-weknora-integration:60-62｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- item.search/相似题/standard.search/允许清单/v0.9下线 11-07已定｜来源：kge-12-weknora-integration:63-79｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge-m2-gate-sprint5**

- C级不产生判断测试 sie-evidence-level-claims｜来源：kge-m2-gate-sprint5:48｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- M1快照摘要 kge06补上｜来源：kge-m2-gate-sprint5:52-54｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge-schema-v0.9**

- 审核人身份引用staff账号；同类另见 1 处｜来源：kge-schema-v0.9:113；policy-schema-v0.9:74｜依据：审核人改为 staff 账号 + staff 登录（0019、0020，release-gate-sprint4 PR 4）
- register-content.ts直写platform.*；同类另见 3 处｜来源：kge-schema-v0.9:137；plugin-api-v1.0-step2:44；plugin-api-v1.0:52；release-gate-sprint4:424｜依据：register-content.ts 已迁到 tools/content-register/（specs/tech-debt-batch3/lessons.md:73-80）

**kge08-paper-dedupe**

- 规范题方案甲并族｜来源：kge08-paper-dedupe:36（另见 kge08-paper-dedupe:（正文）31)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- fixture启发式局限（仅登记）｜来源：kge08-paper-dedupe:40｜依据：仅登记现状/按默认，未提出待决问题
- pHash/OCR不在本步（仅登记）｜来源：kge08-paper-dedupe:41｜依据：仅登记现状/按默认，未提出待决问题

**kge09-map-calibration**

- 地图校准口径、阈值占位等按默认执行｜来源：kge09-map-calibration:29-36 （另见正文 43)｜依据：阈值占位待教研
- 第二步待人确认1-9按默认执行｜来源：kge09-map-calibration:73-81（另见 kge09-map-calibration:（正文）88)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge10-irt-pilot**

- IRT占位按默认｜来源：kge10-irt-pilot:30-39 （另见正文 42)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**kge11-semantic-lint**

- 语义体检按默认｜来源：kge11-semantic-lint:27-33 （另见正文 36)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**knowledge-read-cache-plt19**

- 知识读缓存按默认｜来源：knowledge-read-cache-plt19:26-32 （另见正文 35)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**launch-lt01-deploy-packaging**

- 镜像环境标记（仅登记）｜来源：launch-lt01-deploy-packaging:41｜依据：仅登记现状/按默认，未提出待决问题
- staging前置LT-04；k8s网段｜来源：launch-lt01-deploy-packaging:44｜依据：LT-04 已签字启用；k8s 网段随 LT-03（见 staging 基础设施组）

**launch-lt03-cloud-staging**

- OpenTofu｜来源：launch-lt03-cloud-staging:33｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 签名:首次不加签,真实数据前补签｜来源：launch-lt03-cloud-staging:36,launch-lt03-cloud-staging:152｜依据：2026-12-04 用户决定首次 staging 不加签、真实家庭数据前补签（lessons:151-153）；补签另见部署组
- provider私钥进状态 skip_set_certificate_authority｜来源：launch-lt03-cloud-staging:47（另见 launch-lt03-cloud-staging:（正文）131)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 子账号残余风险接受｜来源：launch-lt03-cloud-staging:48,launch-lt03-cloud-staging:154｜依据：2026-12-04 用户接受（lessons:154）
- 备份保留期一致（仅登记）｜来源：launch-lt03-cloud-staging:62｜依据：仅登记现状/按默认，未提出待决问题

**launch-lt04-learning-internal-v1**

- LT-04 1-10按默认确认｜来源：launch-lt04-learning-internal-v1:33-42 （另见正文 45)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**launch-lt06-internal-test-ops**

- e2e-cohort样例未重生｜来源：launch-lt06-internal-test-ops:47｜依据：e2e-cohort 样例此后多次在干净工作区重生（#217、2026-12-20 的 2e24542）

**launch-lt07-mobile-pwa**

- 信任界面表格卡片式、星图小屏｜来源：launch-lt07-mobile-pwa:35｜依据：specs/trust-tables-mobile 已改卡片式

**learning-ingest-sprint1**

- 内部接口OpenAPI放contracts｜来源：learning-ingest-sprint1:17｜依据：learning-internal v1 已签为 1.1.0（2026-10-20），内部接口 OpenAPI 在 packages/contracts
- 幂等记录保留期30天清理任务｜来源：learning-ingest-sprint1:19｜依据：0063 保留期清理含“写入幂等 30 天”（specs/plt23-data-maintenance/lessons.md:64）
- 约束拦下返回502（仅登记）｜来源：learning-ingest-sprint1:21｜依据：仅登记现状/按默认，未提出待决问题
- 重放摘要键顺序（仅登记）｜来源：learning-ingest-sprint1:22｜依据：仅登记现状/按默认，未提出待决问题
- 租约接管调用两次（仅登记）｜来源：learning-ingest-sprint1:23｜依据：仅登记现状/按默认，未提出待决问题
- 令牌与地址校验（仅登记）｜来源：learning-ingest-sprint1:37｜依据：仅登记现状/按默认，未提出待决问题
- 学习服务不检查选课授权（仅登记）｜来源：learning-ingest-sprint1:40｜依据：仅登记现状/按默认，未提出待决问题

**lesson-acceptance-checklist**

- A节自动比对另起｜来源：lesson-acceptance-checklist:34｜依据：lesson-acceptance-auto-a

**lesson-catalog**

- 签字范围扩大接受｜来源：lesson-catalog:51｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**load-cost-baseline-sprint5**

- 讲解主备失效 阿鸦已更新｜来源：load-cost-baseline-sprint5:52-58｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 诊断不调模型（仅登记）｜来源：load-cost-baseline-sprint5:59｜依据：仅登记现状/按默认，未提出待决问题
- 转人工复核扣次维持现状 2026-11-24｜来源：load-cost-baseline-sprint5:66-69｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**loadtest-2x-peak-plt20**

- 补合成地图等让作答落库计次(已决定另起)｜来源：loadtest-2x-peak-plt20:31（另见 loadtest-2x-peak-plt20:（正文）37)｜依据：PLT-21 写路径、PLT-22 掌握路径压测已补（specs/loadtest-write-path-plt21、loadtest-mastery-path-plt22）
- 预期结果口径等｜来源：loadtest-2x-peak-plt20:32-34｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**loadtest-mastery-path-plt22**

- 样例不可比（仅登记）｜来源：loadtest-mastery-path-plt22:33｜依据：仅登记现状/按默认，未提出待决问题

**loadtest-write-path-plt21**

- 下一步给压测栈配合成掌握配置由重算生成复测任务(另起)｜来源：loadtest-write-path-plt21:（正文）39｜依据：PLT-22 已做掌握路径（specs/loadtest-mastery-path-plt22）
- 写路径压测按默认｜来源：loadtest-write-path-plt21:32-36 （另见正文 39)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**log-field-audit**

- 动态拼键扫不到（仅登记）｜来源：log-field-audit:30｜依据：仅登记现状/按默认，未提出待决问题

**mastery-estimate-sprint4**

- retest_task表(第二步建)｜来源：mastery-estimate-sprint4:51｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**metering-impl-sprint2**

- 过期后同 key 重试无预留执行（N17）需只查询的重放接口｜来源：metering-impl-sprint2:69；metering-schema-sprint1:86｜依据：重放接口与封存（0016）+ IDEMPOTENCY_KEY_SEALED 已进 learning-internal v1
- 无订阅不能选科（仅登记）｜来源：metering-impl-sprint2:78｜依据：仅登记现状/按默认，未提出待决问题
- 结算数量由BFF定（仅登记）｜来源：metering-impl-sprint2:79｜依据：仅登记现状/按默认，未提出待决问题
- pgcrypto trusted（仅登记）｜来源：metering-impl-sprint2:80｜依据：仅登记现状/按默认，未提出待决问题

**metering-schema-sprint1**

- 流水分区到2027-12续建调度｜来源：metering-schema-sprint1:89｜依据：同上，0062 + 调度器 partition-ensure
- actor system（仅登记）｜来源：metering-schema-sprint1:91｜依据：仅登记现状/按默认，未提出待决问题

**metering-v2**

- 核心包理解｜来源：metering-v2:46｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**mock-exam-plt18**

- 模考按默认｜来源：mock-exam-plt18:27-36 （另见正文 39)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**model-router-sprint1**

- sha256不加盐 2026-12-19定｜来源：model-router-sprint1:32-40｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- staging只用境内｜来源：model-router-sprint1:43（另见 model-router-sprint1:（正文）11)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 数据级别自报（仅登记）｜来源：model-router-sprint1:47｜依据：仅登记现状/按默认，未提出待决问题

**persona-governance-sprint3**

- #11/#12按默认｜来源：persona-governance-sprint3:108｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**plt-db-log-redaction**

- 另起迁移去掉主消息标识 → plt-db-raise-redaction 0061｜来源：plt-db-log-redaction:23｜依据：已另起并做成迁移 0061（specs/plt-db-raise-redaction）

**plt-db-raise-redaction**

- 扫描局限（仅登记）｜来源：plt-db-raise-redaction:34｜依据：仅登记现状/按默认，未提出待决问题

**plt24-auth-tightening**

- 未配会话令牌401｜来源：plt24-auth-tightening:65,:71｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**plugin-api-v1.0-step2**

- BFF切/internal/v1时点｜来源：plugin-api-v1.0-step2:33｜依据：BFF 已切 /internal/v1（LT-04）
- 版本切换参数（仅登记）｜来源：plugin-api-v1.0-step2:39｜依据：仅登记现状/按默认，未提出待决问题

**plugin-api-v1.0**

- v1.0评审签字｜来源：plugin-api-v1.0:48｜依据：contract-v1.0-signoff
- 迁移期5xx语义 BFF｜来源：plugin-api-v1.0:50｜依据：BFF 已切 v1、按结果未知处理 5xx
- 迁移期W6｜来源：plugin-api-v1.0:53｜依据：随 v1.0 签字采纳 W6；剩余的“0.9 终点”见 c10-4

**policy-decisions-v0.9.1**

- PR3关闭｜来源：policy-decisions-v0.9.1:104-116（另见 policy-decisions-v0.9.1:39)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 0048回滚删授予｜来源：policy-decisions-v0.9.1:108｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- retire_source_domain加lock_timeout;enroll_subject库里查年级｜来源：policy-decisions-v0.9.1:72-73｜依据：0052 policy__source_lock_timeout 已加；enroll_subject 库内查年级未核对

**policy-schema-v0.9**

- 审查提出7项按默认｜来源：policy-schema-v0.9:61-68 （另见正文 3)｜依据：部分被0049等取代

**practice-loop-stage1**

- 知识点编号显示→practice-retest-list-polish显示节点名｜来源：practice-loop-stage1:133｜依据：specs/practice-retest-list-polish 改显示节点名
- 轮次口径（仅登记）｜来源：practice-loop-stage1:49｜依据：仅登记现状/按默认，未提出待决问题
- 候选契约开关（仅登记）｜来源：practice-loop-stage1:50｜依据：仅登记现状/按默认，未提出待决问题
- 给PR3的计量问题｜来源：practice-loop-stage1:52｜依据：已记给并在 PR 3 处理

**present-item-contract**

- 开关时判分版本取合成登记（仅登记）｜来源：present-item-contract:37｜依据：仅登记现状/按默认，未提出待决问题

**profile-page-weekly-compile**

- 端到端配置合成（仅登记）｜来源：profile-page-weekly-compile:72｜依据：仅登记现状/按默认，未提出待决问题

**release-gate-sprint4**

- 开发登录GET链接随4-H删除｜来源：release-gate-sprint4:106｜依据：开发登录桩已随 4-H 删除
- 前端类型请求体已核,响应仍手写｜来源：release-gate-sprint4:108｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- BFF开发身份桩Host检查随4-H删除｜来源：release-gate-sprint4:110｜依据：同上
- 登录限流部署层｜来源：release-gate-sprint4:152｜依据：部署时由人配置 合并 staging-deploy
- admitted等级看平台（仅登记）｜来源：release-gate-sprint4:221｜依据：仅登记现状/按默认，未提出待决问题
- 决定文件进仓库｜来源：release-gate-sprint4:231｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 道法已上线副作用（仅登记）｜来源：release-gate-sprint4:334｜依据：仅登记现状/按默认，未提出待决问题
- 摘要只覆盖公共层（仅登记）｜来源：release-gate-sprint4:36｜依据：仅登记现状/按默认，未提出待决问题
- 签字身份强度依赖PR4 staff登录｜来源：release-gate-sprint4:37｜依据：PR 4 staff 登录已上（release-gate-sprint4）
- 考情行不分学科（仅登记）｜来源：release-gate-sprint4:380｜依据：仅登记现状/按默认，未提出待决问题
- release-walkthrough多1分钟（仅登记）｜来源：release-gate-sprint4:461｜依据：仅登记现状/按默认，未提出待决问题
- 版本记录粒度（仅登记）｜来源：release-gate-sprint4:71｜依据：仅登记现状/按默认，未提出待决问题
- 差异显示原句（仅登记）｜来源：release-gate-sprint4:72｜依据：仅登记现状/按默认，未提出待决问题
- 审核台部署｜来源：release-gate-sprint4:74｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**retest-delivery-kge05**

- 用途映射（仅登记）｜来源：retest-delivery-kge05:31｜依据：仅登记现状/按默认，未提出待决问题
- 列表显示编号→polish｜来源：retest-delivery-kge05:38｜依据：specs/practice-retest-list-polish 改显示节点名

**review-answer-view**

- 首次部署到0065｜来源：review-answer-view:47｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**review-queue-sprint2**

- 抽检调度频率｜来源：review-queue-sprint2:43｜依据：调度器 spot-check 已接（schedule.skeleton.yaml）；频率随时间表签字
- 审核台看作答原文→review-answer-view 0065｜来源：review-queue-sprint2:44｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- NEEDS-HUMAN（仅登记）｜来源：review-queue-sprint2:45｜依据：仅登记现状/按默认，未提出待决问题
- 三科闭环｜来源：review-queue-sprint2:79｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**review-regrade**

- 改判三条已结｜来源：review-regrade:96-103｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**review-upheld-replacement-grade**

- 验证器边界upheld跳过并计数｜来源：review-upheld-replacement-grade:66｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**scheduler-plt13**

- 周报触发档案页 方案A｜来源：scheduler-plt13:32-33｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 新环境变量名（仅登记）｜来源：scheduler-plt13:41｜依据：仅登记现状/按默认，未提出待决问题

**service-openapi-v0.9**

- mastery.get限定caller｜来源：service-openapi-v0.9:139｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- insight.context白名单放字典｜来源：service-openapi-v0.9:140｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 供应商不进契约｜来源：service-openapi-v0.9:147｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 其余审查#1-7｜来源：service-openapi-v0.9:153-160｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- anxiety/learning style词条随签字补｜来源：service-openapi-v0.9:155｜依据：B13 已补 anxiety 等英文词条（forbidden-inference.v0.yaml:8）；签字见词表签字组

**sie-00-field-dictionary**

- SIE第九章其余表由SIE-01/02/03建｜来源：sie-00-field-dictionary:94｜依据：SIE-01/02/03 已建表
- 模板登记前词表检查(SIE-02)｜来源：sie-00-field-dictionary:98｜依据：SIE-02 起模板登记前过词表检查

**sie-01-onboarding**

- 考试记录纠错删除路径｜来源：sie-01-onboarding:25｜依据：逐条删除已由 0072 insight__exam_record_delete 做；纠错按删后重录

**sie-02a-math-diagnosis**

- 家长库层可读诊断证据→0082收回｜来源：sie-02a-math-diagnosis:109-112｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- present_item契约→present-item-contract/v1.1｜来源：sie-02a-math-diagnosis:84｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 过程原文进审核台→review-answer-view 0065?｜来源：sie-02a-math-diagnosis:99｜依据：specs/review-answer-view 加 0065“查看作答原文”

**sie-02b-claims-first-report**

- 合成种子直写（仅登记）｜来源：sie-02b-claims-first-report:160｜依据：仅登记现状/按默认，未提出待决问题
- BFF不能逐字核对（仅登记）｜来源：sie-02b-claims-first-report:162｜依据：仅登记现状/按默认，未提出待决问题
- 洞察服务授权再核对→B15? ｜来源：sie-02b-claims-first-report:61｜依据：洞察服务授权核对已做成迁移 0044 草稿（docs/gates/human-checklist.md:5）

**sie-03-dispute-reconcile**

- 调度器入口由谁跑｜来源：sie-03-dispute-reconcile:183｜依据：调度器 freeze、erasures 已接
- 验证任务接口桩替换｜来源：sie-03-dispute-reconcile:186｜依据：KGE-04 第二步 /verification 已落地（kge-04-mastery-step2 PR 3）
- 异议幂等 0070｜来源：sie-03-dispute-reconcile:248｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 学生本人导出删除入口→B16｜来源：sie-03-dispute-reconcile:250｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 异议撤回｜来源：sie-03-dispute-reconcile:251｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- staff四表守卫→0083｜来源：sie-03-dispute-reconcile:335-340｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- trial_claim置空→0083｜来源：sie-03-dispute-reconcile:341-343｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- auth_otp_challenge进清单 0083｜来源：sie-03-dispute-reconcile:344-348｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 词表漏拦粗心/马虎｜来源：sie-03-dispute-reconcile:349-351｜依据：B13：forbidden-inference.v0.yaml:31-32 “粗心|马虎”单独命中；签字见词表签字组
- 库外存储暂存→0081｜来源：sie-03-dispute-reconcile:352-355｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 档案页建表登记清单｜来源：sie-03-dispute-reconcile:357｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 新增个人层表维护约定（仅登记）｜来源：sie-03-dispute-reconcile:358｜依据：维护约定说明
- 契约审查补记｜来源：sie-03-dispute-reconcile:361｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 推翻撤回判断随删除删｜来源：sie-03-dispute-reconcile:50｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 导出不含项；学生本人导出→B16 self-data-rights｜来源：sie-03-dispute-reconcile:54｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 异议可见范围（仅登记）｜来源：sie-03-dispute-reconcile:64｜依据：仅登记现状/按默认，未提出待决问题
- 我其实会卡待验证(验证任务KGE-04第二步)｜来源：sie-03-dispute-reconcile:65｜依据：同上，验证任务已实现
- 80 raiser模式（仅登记）｜来源：sie-03-dispute-reconcile:66｜依据：仅登记现状/按默认，未提出待决问题

**sie-deletion-generation**

- 删除后迟到调用记录 12-09｜来源：sie-deletion-generation:288｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 2b三处口径｜来源：sie-deletion-generation:289｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- middle.g6改false｜来源：sie-deletion-generation:293-297｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 3b幂等契约改写｜来源：sie-deletion-generation:300｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 3c副作用/服务层核对/限流桶/工具编号｜来源：sie-deletion-generation:302-306｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**sie-dispute-sweep-job**

- 2026-12-20按默认确认｜来源：sie-dispute-sweep-job:19-25｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**sie-guardian-item-deletion**

- 二次确认/撤回时效/disputes｜来源：sie-guardian-item-deletion:142-144｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**sie05-silent-metrics**

- Gate1计入原4项;新4项结局签字｜来源：sie05-silent-metrics:30 （另见正文 24)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 重算频率｜来源：sie05-silent-metrics:32（另见 sie05-silent-metrics:（正文）26,84)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**sprint4-v2-rewrite**

- 4-G权限缺口→release-gate实现｜来源：sprint4-v2-rewrite:13｜依据：release-gate-sprint4 按 spec 实现签字函数与权限
- 4-H meter_guard_status(0030)、短信供应商第三方｜来源：sprint4-v2-rewrite:14｜依据：短信供应商 合并 vendor-sms

**staff-totp-enroll-helper**

- 安全审查｜来源：staff-totp-enroll-helper:69｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**stage-lesson-session**

- packages/stage进生产构建｜来源：stage-lesson-session:236-237｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 合成调整（仅登记）｜来源：stage-lesson-session:238｜依据：仅登记现状/按默认，未提出待决问题
- 讲评课内容包构建脚本与禁语扫描；同类另见 1 处｜来源：stage-lesson-session:60,(+point-to-ask-answer Q6)；stage-point-to-ask-answer:123｜依据：讲评课构建 adapters/aya/scripts/build-lesson-pack.ts + specs/lesson-persona-regression、lesson-authoring-check 已过禁语与人设检查

**stage-lesson-staging**

- 11-28按建议｜来源：stage-lesson-staging:73-79｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**stage-point-to-ask-answer**

- 422当不答（仅登记）｜来源：stage-point-to-ask-answer:124｜依据：仅登记现状/按默认，未提出待决问题
- cursor上限（仅登记）｜来源：stage-point-to-ask-answer:51｜依据：仅登记现状/按默认，未提出待决问题

**stage-whiteboard-step1**

- next.config做法｜来源：stage-whiteboard-step1:22-23｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 占位框（仅登记）｜来源：stage-whiteboard-step1:25｜依据：仅登记现状/按默认，未提出待决问题
- 文字安全规则保守（仅登记）｜来源：stage-whiteboard-step1:26｜依据：仅登记现状/按默认，未提出待决问题
- latexToText原型链｜来源：stage-whiteboard-step1:29-30｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**staging-first-deploy-checklist**

- 模板登记SQL不进仓库按D5推及｜来源：staging-first-deploy-checklist:（正文）86｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 12-03/04已定｜来源：staging-first-deploy-checklist:14-19｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**star-map-sprint3**

- 三态映射｜来源：star-map-sprint3:122｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 星图读取不计量｜来源：star-map-sprint3:138｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 开发身份桩删除｜来源：star-map-sprint3:139｜依据：apps/web/src/lib/dev-auth.ts 与 BFF x-dev-account-id 已删除（4-H）
- CSP nonce｜来源：star-map-sprint3:140｜依据：apps/web/src/proxy.ts 已用 nonce
- 只用npm（仅登记）｜来源：star-map-sprint3:143｜依据：仅登记现状/按默认，未提出待决问题

**star-map-v1-h5**

- 种子绕过发布守卫（仅登记）｜来源：star-map-v1-h5:138｜依据：仅登记现状/按默认，未提出待决问题
- 合成模板列白名单（仅登记）｜来源：star-map-v1-h5:139｜依据：仅登记现状/按默认，未提出待决问题
- E2E借合成配置（仅登记）｜来源：star-map-v1-h5:142-144｜依据：仅登记现状/按默认，未提出待决问题
- 409/no_map呈现 PR2｜来源：star-map-v1-h5:48｜依据：star-map-v1-h5 PR 2 已定

**subject-concurrency-plt16**

- 闸门数值等｜来源：subject-concurrency-plt16:28-30 （另见正文 39)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- DB连接超时看门狗、stats出口、探针被拒、retry-after退避｜来源：subject-concurrency-plt16:31｜依据：库调用超时（specs/db-call-timeouts）、前端 retry-after 退避（specs/retry-after-cooldown）已做；探针被拒见 rac-1

**t28-dispute-followups**

- 计数口径等｜来源：t28-dispute-followups:80-93｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- sweep接入 12-20｜来源：t28-dispute-followups:94-97｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**tech-debt-batch1**

- Dockerfile基础镜像固定sha256｜来源：tech-debt-batch1:34｜依据：Dockerfile 以 build-arg 传带 @sha256 的基础镜像（deploy/docker/*.Dockerfile 头注）
- CI装知识/洞察venv及npm ci｜来源：tech-debt-batch1:35｜依据：CI 分组已含 knowledge、insight（check.yml:82）

**tech-debt-batch2**

- 11-09按建议｜来源：tech-debt-batch2:49-62｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**tech-debt-batch3**

- T22首跑通过｜来源：tech-debt-batch3:66,:70｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- register-content迁到tools/｜来源：tech-debt-batch3:73-82｜依据：ks-12等 → 已处理

**test-time-robustness**

- 拨钟测试不进CI｜来源：test-time-robustness:76｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**today-plan-snapshot-plt15**

- 旧快照标学生自己标记（仅登记）｜来源：today-plan-snapshot-plt15:100｜依据：仅登记现状/按默认，未提出待决问题
- 不能用objective过滤（仅登记）｜来源：today-plan-snapshot-plt15:102｜依据：仅登记现状/按默认，未提出待决问题
- 快照不进导出（仅登记）｜来源：today-plan-snapshot-plt15:33｜依据：仅登记现状/按默认，未提出待决问题
- 理由编码改迁移CHECK（仅登记）｜来源：today-plan-snapshot-plt15:35｜依据：维护约定说明
- 计入全部来源｜来源：today-plan-snapshot-plt15:61（另见 today-plan-snapshot-plt15:（正文）76)｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 旧周报并存（仅登记）｜来源：today-plan-snapshot-plt15:65｜依据：仅登记现状/按默认，未提出待决问题
- 豁免适用｜来源：today-plan-snapshot-plt15:67（另见 today-plan-snapshot-plt15:（正文）77)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**trust-ui-sprint5**

- 79q补周报行｜来源：trust-ui-sprint5:152｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 无请求口径（仅登记）｜来源：trust-ui-sprint5:79｜依据：仅登记现状/按默认，未提出待决问题
- WebKit/Firefox data-rights CI跑过(td3 T22)｜来源：trust-ui-sprint5:84｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**unified-shell-sprint4**

- H4 /internal/v1/plan形状｜来源：unified-shell-sprint4:231｜依据：/internal/v1/plan 已在 learning-internal 1.1.0 签字版（learning-internal.v1.yaml:175）
- 只认本人路由403改404｜来源：unified-shell-sprint4:355｜依据：specs/not-self-404 已统一为 404
- 会话/验证码/限流计数清理函数｜来源：unified-shell-sprint4:42｜依据：0063 保留期清理覆盖会话、验证码、限流计数（specs/plt23-data-maintenance/lessons.md:64-65）
- 请求体注入口径(H6定)｜来源：unified-shell-sprint4:44（另见 unified-shell-sprint4:（正文）339)｜依据：H6 定口径：未知键 422 或忽略都算无效（unified-shell-sprint4/lessons.md:339）
- 学生会话时长｜来源：unified-shell-sprint4:49｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**voice-blind-test-sprint4**

- 释放抛异常（仅登记）｜来源：voice-blind-test-sprint4:78｜依据：仅登记现状/按默认，未提出待决问题

**web-bff-enum-drift**

- exam_type编排层映射｜来源：web-bff-enum-drift:57｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**zhixing-diagnosis-session**

- 道法错题进再练a｜来源：zhixing-diagnosis-session:69｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 道法再练复测题面与文本作答｜来源：zhixing-diagnosis-session:70｜依据：specs/zhixing-practice-subjective 已做道法再练简答
- 道法探针问｜来源：zhixing-diagnosis-session:73（另见 zhixing-diagnosis-session:（正文）123)｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**zhixing-practice-subjective**

- 简答每次预留1分钟用户已定｜来源：zhixing-practice-subjective:156｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 过程诊断认预留→另起规格｜来源：zhixing-practice-subjective:159-164｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 复核前无入口（仅登记）｜来源：zhixing-practice-subjective:191｜依据：仅登记现状/按默认，未提出待决问题
- 沿用默认｜来源：zhixing-practice-subjective:77｜依据：条目自身标已处理/已定/按默认确认（见来源行）
- 简答预留量｜来源：zhixing-practice-subjective:78-80｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**zhixing-process-diagnose-trigger**

- 判分计次放行过程诊断｜来源：zhixing-process-diagnose-trigger:51｜依据：该 PR 已合并，后续 zhixing-process-diagnose-subjective-meter 在其上按默认确认

**zhixing-process-diagnose**

- Gate0证据包正文附注 12-20｜来源：zhixing-process-diagnose:51-52｜依据：条目自身标已处理/已定/按默认确认（见来源行）

**复核后改判（2026-12-21）**

原列第三节（构建方可自行处理），复核发现已由后续任务处理：

- 知行 idempotency.test.ts 时序用例改为等桩收到调用再发请求｜来源：adapter-zhixing-wenli-methods-sprint4:65｜依据：W13 T09 已做（specs/tech-debt-batch1/lessons.md:11）；adapters/zhixing/tests/idempotency.test.ts:165-176 两次调用都到达桩后才发第三个请求，:118-158 同法
- check_event_lexicon.py 并入 make sie-dictionary-check；删掉 web-visual 前多余的生产构建｜来源：behavior-events-sprint2:49｜依据：W13 T26（specs/tech-debt-batch3/lessons.md:42-43）；Makefile:150-154、:583
- BFF 两条漏检变异（周报收已撤回的判断、报告不核对受众）补断言｜来源：family-goals-monthly-plan:35｜依据：specs/bff-mutation-lexicon-fix（2026-10-12）：services/bff/tests/mutations.sh:906-909 所有副本一律链 docs/；周报补待验证判断的断言、报告补受众不一致的断言，全量 319 个变异全部发现（该目录 lessons.md 交付节）
- 重生旧版 M1 报告，使 M2 能取到快照摘要｜来源：kge06-weekly-revision:22｜依据：M1 已写 map.snapshot_digest（services/knowledge/knowledge/m1.py:169；specs/kge06-weekly-revision/lessons.md:9）；仓库里没有真实 M1 报告可重生（docs/gates/gate-0-evidence.md:82），执行人跑 M1 即得新格式，仓库内无待做对象
- 加强跨服务测试“周报无档案页调用”（调度器测试配学习服务）｜来源：launch-lt06-internal-test-ops:48｜依据：specs/profile-page-weekly-compile（6618b16，#225）：services/scheduler/tests/test_db_e2e.py:79-152 起进程内真实学习服务加记录器，配与不配两种都断言（该目录 lessons.md:14-16）
- metering-schema spec 与实现的文字差异（settled_at/finished_at、adjust）对齐｜来源：metering-schema-sprint1:92｜依据：设计文档已按实现写（docs/design/metering-schema.md:77、:81 用 finished_at，:267 升级追加 adjust 流水）；spec 作历史规格不改，差异留在该 lessons 第 11 条
- CI 核对路由表里的供应商都在 vendors.md 且状态一致｜来源：model-router-sprint1:44｜依据：LT-02 已做（specs/launch-lt02-model-provider/spec.md:18）：services/learning/learning/model_router/registry.py；services/learning/tests/test_model_router_staging.py:241 核对登记表与路由表，随 learning-test 跑
- 模型调用记录模板白名单与提示词登记表同步核对｜来源：plt-model-call-log:35｜依据：已有自动核对 services/learning/tests/test_model_call_log.py:191（登记表新增 Prompt 而白名单没同步即失败），随 learning-test 跑，不需另做
- 用 make gate0-evidence 重生证据包样例，替换手工改的哈希｜来源：plt-model-call-log:38｜依据：2026-12-20 在干净工作区重生（提交 38c15c8）；tools/e2e-cohort/sample/run_metadata.json:25 提交 2e24542、:47 worktree_dirty false
- 排查其他服务日志是否记录幂等键或 usage_id 原文｜来源：plt-model-call-log:39｜依据：specs/plt-db-log-redaction（2026-10-27，来源即本条）lessons.md:6：应用日志字段白名单与 UUID 遮盖已覆盖，未发现原文；缺口在 RDS 服务端日志，由该任务处理
- Gate 0 统计工具识别 read_only_methods（present_item 不计入分母）｜来源：present-item-contract:39｜依据：覆盖率报告本身已把只读方法排除出 of / implemented / passed（packages/contracts/conformance/support.py:47、:112-135）；仓库内没有另算分母的统计工具（tools/ 下无读取方）。仅登记
- 跟进 test_mastery_profile_db degree_escalation 偶发超时｜来源：release-gate-sprint4:463｜依据：同一用例 test_blocked_compile_falls_back_and_records（services/learning/tests/test_mastery_profile_db.py:235）；测试侧已去计时（#184，specs/kge-04-mastery-step2/lessons.md AF 第 260 行），库侧 JIT 根因由 specs/kge-profile-check-jit 的迁移 0084 草稿处理（执行归“迁移执行”）
- 补并发领取复核任务的双会话测试（SELECT … FOR UPDATE）｜来源：review-queue-sprint2:77｜依据：W13 T19（specs/tech-debt-batch1/lessons.md:11）；db/tests/run.sh:156-163 场景 3b，变异“复核队列：领取不加行锁”
- 修 79p：清单谓词被改坏（AND false）时也能发现｜来源：sie-03-dispute-reconcile:356｜依据：W13 T20（specs/tech-debt-batch1/lessons.md:12；specs/b16-erasure-coverage-gaps/spec.md:35）；db/tests/79p_erasure.sql:259-261、:317-318 两名学生各写探针并直查，变异 db/tests/mutations.sh:829-830
- 函数越权矩阵从 platform 扩到 insight schema（onboarding_view 特例）｜来源：sie-03-dispute-reconcile:67｜依据：W13 T17（specs/tech-debt-batch3/lessons.md:8-16）；db/tests/80_attack_surface.sql:7、:118 按 t.app_schemas()，:340-397 的 t.function_matrix_null_ok 含 insight.onboarding_view
- CSP img-src 收紧为 self｜来源：unified-shell-sprint4:152｜依据：W13 T46（specs/tech-debt-batch2）；apps/web/src/lib/csp.ts:15 为 img-src 'self'
- 接上假洞察服务后做陈述—判断一致性的全站爬取｜来源：unified-shell-sprint4:239｜依据：W13 T21（specs/tech-debt-batch2/lessons.md:7-20）：apps/web/e2e/claim-binding.ts 接入四套端到端；没覆盖的“为什么”页与考试对账卡见该 lessons 第 51 行（对账卡一项仍在第三节“真实洞察服务接上后……”）

原列第七节（不确定），复核后确认已处理：

- make conformance 按学科拆｜来源：contract-conformance-sprint1:62｜依据：按 lessons 的第二种做法“各加一段”：Makefile:462-505 参考适配器、阿鸦、知行、文砺各一段，缺依赖时只跳过本科，各出覆盖率报告
- 选择卡无科目去处 PR3 规格确认｜来源：diandian-entry-intent:95｜依据：2026-12-07 用户经菜单确认引到科目选择（diandian-entry-intent/lessons.md:101），实现为 /learn（同文件 :195）
- 判断状态变化后档案页旧引用读取时重核｜来源：kge-04-mastery-step2:83｜依据：PR 4（2026-10-02）学习服务 read 读取时按判断现状重核，Agent 版同（specs/kge-04-mastery-step2/lessons.md:217）；BFF 读视图后再按身份重核（同文件 :223；services/bff/src/http/trust-routes.ts:8）
- 撤下只经函数；已发布内容版本只引用已发布地图｜来源：kge-schema-v0.9:119｜依据：设计已落进迁移草稿：0019 发布与撤下只经函数（db/migrations/0019_kge__review_signoff.up.sql:6、:172-192）；0039 发布内容版本时地图版本必须已发布并加共享锁（0039_platform__content_release.up.sql:321-330）；执行归“迁移执行”
- build:lessons 按契约核对标题｜来源：lesson-catalog:51｜依据：adapters/aya/src/lessons.ts:13-14、:46-48、:107：构建时按插件契约 1.1.0 口径核对标题与台词，不合格整包失败
- erase / export 契约差异｜来源：sie-03-dispute-reconcile:56-62｜依据：确认码、撤回、同步与异步三处按 B15 定为 BFF 直接调库函数、两个工具移出洞察契约草稿（docs/reviews/contract-v1.0-ballot.md:188 I-9；specs/b15-export-erase-wiring/spec.md:28-34）；exam_type 由洞察服务映射；剩下的分数上限 150 与 scope_node_ids 400 / 64 见第一节契约组“预测区间分数上限”一条；uploads 回执随上传管道

## 五、被取代

- 准入降级不同步,走发布流程｜来源：adapter-aya-sprint1:38｜依据：准入由 4-G 发布闸门与审核台准入流程接管（release-gate-sprint4）
- 重放接口是否受新开关约束｜来源：contract-v1.0-signoff:32｜依据：开关 LEARNING_INTERNAL_V1 已随 LT-04 删除，问题不再存在
- 新开关变异用例｜来源：contract-v1.0-signoff:33｜依据：开关已随 LT-04 删除，无对象
- 发布前须有已批准content_review｜来源：kge-schema-v0.9:112｜依据：4-G 审核台落地签字函数与两人规则（release-gate-sprint4，0018/0019/0038/0039）
- v0补IDEMPOTENCY_KEY_SEALED｜来源：plugin-api-v1.0-step2:41｜依据：v0 写入已在 LT-04 一律 410，v0 契约不再改
- 发布人与签字人同一staff｜来源：release-gate-sprint4:35｜依据：条目自身标被取代

## 六、无新增待人确认的文件（不计入条目）

bff-mutation-anchors、boundary-check、ci-actions-node24、diagnosis-e2e-flake、diagnosis-probe-retry、jieba-hashed-build、lesson-authoring-check、lesson-persona-regression、lesson-preview-dev、npm-audit-fixes、py-audit-fixes、review-confirmed-mastery、review-console-error-codes、review-console-responses、review-console-types-t35、review-replace-mastery、sie-evidence-level-claims、stage-dsl-versioning、stage-lesson-session、stage-lesson-staging、stage-production-build、zhixing-practice-subjective-staging、zhixing-process-diagnose-subjective-meter。其中少数“无新增”附带了以后由人做的事（如签字时间表频率、签字配置填写、staging 部署），已在对应合并组里列出。

## 七、不确定

2026-12-21 复核：原 10 条中 6 条确认已处理，移到第四节末“复核后改判（2026-12-21）”；3 条确认未处理且要改迁移或等 ADR，移到第一节“迁移/RLS/权限”（孤儿任务对账、item_tag 地图版本一致、skill_local_id 去向）。剩 1 条。

- 变异组CI在PLT-23/24合并前跑｜来源：tech-debt-batch3:67,tech-debt-batch3:71｜理由：变异组是否已在 PLT-23/24 合并前手动跑过，仓库里无记录；2026-12-21 复核：W13 记变异组 2026-11-11、11-16 在 CI 跑过（docs/gates/w13-debt-and-decisions.md:363），但本仓历史已压平（最早 d2e81fc），对不上 PLT-23/24 合并时刻，仍不确定；事过境迁，建议人确认后关闭
