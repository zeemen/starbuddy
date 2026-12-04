# lessons（staging 首次部署核对表与签字配置骨架）

## 交付（2026-12-03）
- 核对表 `deploy/runbooks/staging-first-deploy-checklist.md`：决定 8 项、第 0–6 节逐项、签字配置 10 份、pending 8 项、发现的缺口 4 条。
- 骨架 `deploy/signed-config/`：practice、retest、today、claims、report-check、sie03、weekly、weekly-check、schedule；掌握配置沿用已有草案。
- `check.py` 按文件名前缀选服务 `.venv` 与加载器，按 staging 环境加载，报告“通过（已签字）/ 拒绝 / 能加载但未签字”。

## 验证
- 9 份骨架与掌握草案：加载器全部拒绝（取值为空），退出码 1。
- 按合成值填满并加测试签名的 10 份临时文件：全部通过，退出码 0；与合成配置逐键比较一致（键由配置给出的对象除外：
  `degree_words`、`template_degrees`、`template_conclusions`、`exam.scales`）。

## 待人确认
1. ~~首次迁移范围~~：用户 12-03 定为一次到 0064（见下节）。
2. ~~首次部署是否包含知识服务~~：用户 12-03 定为不包含（见下节）。补部署前要定 D8（页面快照写入方式）与 WeKnora 分工（LT-03 lessons 待人确认 20）。
3. ~~签字版配置存放位置（D5）~~：用户 12-04 定为只存 OOS、仓库不留（见下节）。
4. ~~周报接线~~：用户 12-03 指示修掉，已修（见下节）。
5. ~~判断模板在 staging 的登记方式~~：用户 12-03 指示写进手册，已写（见下节）。仍待人：首批模板文案、可见范围上限与有效期上限（SIE-02b lessons 待人确认 #3），以及 BFF `shell.json` 白名单是否在内测前放开（核对表 3-15）。
6. ~~时间表里的 `metrics` 是否在 staging 启用~~：用户 12-04 定为不启用（见下节）。以后启用时再定频率与是否 `--skip persistence`。

## 补记（2026-12-03）：周报接线
- 原因：调度器子进程只继承任务声明过且有值的附加变量；k8s 与 compose 的调度器都没设 `INSIGHT_WEEKLY_POLICY`、`INSIGHT_WEEKLY_CHECK`，
  周报子命令退回 `config/weekly*.synthetic.json`，staging 拒绝合成配置，周报任务每周失败。
- 修改：`deploy/k8s/staging.yaml`、`deploy/compose/staging.yaml` 的调度器加两个变量；手册 4.0 调度器一行、4.1 `starbuddy-signed-config` 文件清单加两份；
  `deploy/config/README.md` 第 1 节表格补“周报配置”。不改服务代码、开关矩阵与 `kms.tf`（它只列 Secret 名）。
- 测试：`test_scheduler_sets_job_env`——合成时间表与签字骨架里每个任务声明的附加变量，在 k8s 与 compose 的调度器里都要指向 `/run/config/` 且两边一致；
  反例：去掉周报两个变量要被报出。撤掉 k8s 的修改时该测试失败，恢复后 `deploy/tests` 336 条通过。
- 教训：给子进程按白名单传变量的设计，清单侧也要有“声明 ⊆ 已设”的核对，否则缺一个变量只会在任务运行时（周一凌晨）才暴露。

## 补记（2026-12-03）：首次迁移一次到 0064（用户决定，核对表 D2）
- 手册：总顺序、3.2（演练范围 0001–0064、草稿段 0010–0064）、3.3 第 2 条（不带 `--to`、最后版本 0064）与第 5 节 0059 / 0060 / 0064 三行同步；
  核对表 D2、3-7、3-11、第八节三行与第九节第 2、4 条同步。开关矩阵的 pending 不动：迁移真正执行之后再按手册第 5 节另起 PR 解除。
- 执行 0059 的连带影响（已写进手册 3.3）：`platform.student_processing_allowed` 在迁移执行后立即生效、不挂开关，学习服务的写入与模型处理入口、
  掌握对账、判分抽检只处理档案存在、未删除、未退出、有有效同意的学生。走查用的合成账号要先签同意书，而同意书版本要合规顾问的真实版本（4.2）——
  所以 staging 走查实际依赖同意书定稿登记。
- 0062 的续建函数属主是执行迁移的高权限账号，同一账号一次执行到 0064 正好满足；0062、0063、0064 都要求单事务执行，迁移执行器每个迁移本就单独一个事务。

## 补记（2026-12-03）：首次部署不含知识服务（用户决定，核对表 D3）
- 依赖核对（只读代码与清单）：
  - 学习服务只在再练、复测的出题（`next`）和诊断的知识服务题源里用知识服务。staging 不设题面来源（诊断与再练的合成题面只允许 test），
    这三处出题本来就回 501；没有知识服务时再练、复测出题仍回 501（原因换成“知识服务未配置”），对外表现不变。
  - 学习服务的配置校验：设了再练配置且设了 `LEARNING_KNOWLEDGE_URL`，才要求令牌 ≥ 32 字符；两行都删掉就不校验，照常启动。
    不删的话，`LEARNING_KNOWLEDGE_TOKEN` 引用的 Secret `starbuddy-knowledge` 不存在，Pod 停在建容器阶段。
  - BFF、前端、洞察服务、审核台的代码不引用知识服务；调度器的 `expire-affairs` 以 kge 身份直连库。
  - 采集按 Pod 标签发现，没有知识服务 Pod 就没有它的采集目标，`up == 0` 告警不会因它响；PVC `knowledge-snapshot` 是 `WaitForFirstConsumer`，
    没有使用者不建云盘，显示 Pending。
- 做法：仓库清单与 compose **不改**——它们描述目标拓扑，部署测试按它核对（7 个 Deployment、readyz 覆盖所有 Service）。首次部署的差异都写进手册、
  在部署副本里做：4.3 删学习服务两行、不拆 `20-knowledge.yaml`；4.1 不建 `starbuddy-knowledge`；3.3 不建 `starbuddy_kge_read`；4.4 第 3 步只部署洞察服务，
  另给补部署命令；第 7 步 readyz 循环去掉知识服务的地址，注明补部署后加回；第 6 节第 8 项采集目标五个。核对表 D3、D4、D8、3-13、4-1、4-8、4-10、4-12、
  4-16 同步，新增 4-20“补部署知识服务”（⏸）。
- 没有改：IaC 的 `app_secrets`（只是 RAM 策略里允许读的参数名，参数不存在不影响）、开关矩阵（`knowledge_read_cache`、`knowledge_weknora_backend` 本来就保持关）。
- 留意：现在学习服务的题面开关只允许 test。以后 staging 接通题面（真实题干进内容包、题面开关放开），再练、复测的出题就真正依赖知识服务，接通前要先补部署（4-20）。

## 补记（2026-12-03）：判断模板登记写进手册（用户指示，核对表 3-14）
- 登记途径只有一条：`insight.claim_template` 只授了 SELECT（洞察、学习、BFF、authz），表开了 FORCE RLS 且没有写入策略。本地临时库实测：
  FORCE RLS 下表的属主没有 BYPASSRLS 时插入报 `new row violates row-level security policy`，有 BYPASSRLS 时成功。所以只能由执行迁移的高权限账号
  （手册 3.2 已要求它有 BYPASSRLS）用 psql 登记；没有服务接口，也不该新增（判断模板属必停）。
- 要登记的五个与各列要求，都按代码核对：
  - 对象类型：节点两类为 `node`、中圈指标为 `metric`（`insight/store.py` 的 `_templates`）；考前预测与对账为 `exam`（`store_sie03.py`）。类型不符按“缺模板”处理。
  - 可见范围：节点判断要 `agent`，科目在 `visible_subjects` 里再要 `student`、`guardian`，取与模板上限的交集（`claims.py` 的 `_visibility`）。
  - 有效期：取配置天数与模板 `max_ttl` 的较小值（`claims.py` 的 `_expiry`、`metrics.py`、`store_sie03.py`）。
  - 结论文本：变量只收 `{node_id}` / `{target_id}` 与数值里的编码，渲染后过禁用推断词表（`learning/mastery/render.py`）；可对学生或家长展示的模板必须有文本（0010 的 CHECK）。
  - 键名：两个节点模板的键最后一段必须是 `node_mastery` / `node_transfer`，因为 BFF 按最后一段分节（`bff/src/trust/report.ts` 的 `templateSection`）。
- 缺模板时：服务照常启动，判断不生成，定时任务日志列 `missing_templates`。所以它不会在部署时暴露，只会在走查时表现为“没有内容”，手册第 6 节第 6 项据此写成“记为失败”。
- 另一处白名单：BFF `config/shell.json` 的对外模板白名单与星图两张表随镜像发布、staging 不能用环境变量换（`BFF_SHELL_CONFIG` 只在 local），
  现在为空。手册写成预期行为，放开要另起 PR（核对表 3-15）。
- 测试：`deploy/tests/test_runbooks.py::test_first_deploy_claim_template_step`——手册登记语句的列名都在 0010 的建表语句里、必填列都写到了、
  `status` 写 `approved`、词表检查脚本存在、步骤在第 4 节部署之前。

## 补记（2026-12-04）：staging 不启用 `metrics` 任务（用户决定）
- 改动：时间表骨架里 `metrics` 整段改成注释（与 `model-call-purge` 同样写法），注释写明启用时要补的频率与 `--skip persistence` 决定；
  签字配置 README、手册 3.3（第 2 步时间表要求、第 4 步 `metric` 模板一行）、核对表 3-14 与第七节时间表一行同步。
- 影响（按代码核对）：中圈指标只由这个任务写（`insight.jobs_cli` 的 `metrics` → `store.recompute_metrics`），不跑就没有 `metric` 判断：
  - 首份报告、周报、月度计划不读指标判断，不受影响（`report.py` 明写指标永远不进报告）；
  - SIE-03 的降负建议（`reduce_load.break`、`reduce_load.exit_after_errors`）要引用指标判断，不会触发（`triggers.py`）；
  - 洞察服务的指标类工具查询返回空。
- `claims` 签字配置的 `metrics.*` 与 `templates.metric` 仍是加载器必填项，照填照签，只是不生效；`metric` 模板首次可以先不登记。
- 没有改：调度器代码与合成时间表（测试与开发环境照旧跑 `metrics`）、k8s 清单（调度器的 `INSIGHT_POLICY` 还给 `sweep` 用）。

## 补记（2026-12-04）：签字配置只存 OOS，仓库不留签字版（用户决定，核对表 D5）
- 防误提交：`.gitignore` 忽略 `*.signed.json`、`*.signed.yaml`、`*.signed.yml`（骨架是 `*.skeleton.*`，不受影响）；
  `deploy/tests/test_static.py::test_no_signed_config_in_repo` 核对仓库里没有被跟踪的签字版文件，且忽略规则还在。
- 做法写进 `deploy/signed-config/README.md`：在有仓库与各服务 `.venv` 的机器上填写核对（`check.py` 要用），文件放仓库目录之外，放进 OOS 后删除本地文件；
  改数值就从 OOS 取出、改版本号、重新签字核对后放回；变更记录只记文件名、版本号、签字人、签字时间与 SHA-256。
- 掌握配置草案的“改数值只能新增版本文件”：在 staging 解释为“出一份新签字的版本放进 OOS”，不改草案文件本身（掌握配置属必停，注释也不动）。
- 判断模板登记用的 SQL 按同一原则不进仓库（手册 3.3 第 4 步原写“与签字配置一起定”）；登记后以 `insight.claim_template` 表为准。这一条是按 D5 推及的，待人确认。
- 连带：签字配置全部要放进 OOS 加密参数，D6（取值长度上限，超限另定办法）因此更要在部署前查清。

## 补记（2026-12-04）：用户逐项拍板
用户要求待确认事项一律以选项形式给出，本日定了八项（核对表同步）：
- 模板登记 SQL 不进仓库（确认 D5 的推及）。
- D6：先查上限，超了拆分。同步组件只会把每个参数同步成 Secret 的一个键，拼回要在清单里加 init 容器按顺序拼接并核对 SHA-256——查出超限才另起 PR，没超限不改清单（手册 4.1）。
- D7：首次 staging 不加签。`deploy/ci/pipeline.sh` 新增 `SIGN_MODE=none`（必须显式设置，缺省仍是 cosign；SBOM、扫描照常；
  不要求 `COSIGN_*` 与 cosign；日志警告、产物 `dist/UNSIGNED`）。`deploy/tests/test_ci.py` 用假工具在临时目录跑完整流水线，核对 none 模式不调 cosign、
  cosign 模式依次 sign / attest / verify / verify-attestation；反例（none 模式仍签名）失败。真实家庭数据进入前必须补签，与 `kms_instance` 同时解除。
- 3-15：首次部署白名单保持为空。
- 3-14：由 Claude 起草、交产品与教研审（下节草稿；未登记、未批准）。
- 1-1：接受 provider 只靠哈希；1-14 残余风险接受，按建议收尾；3-9 副本演练通过后批准在主实例迁移。

## 3-14 判断模板文案草稿（**草稿，未审、未批、未登记**；判断模板属必停项）
起草依据：手册 3.3 第 4 步的表格、`services/learning/learning/mastery/render.py` 的渲染规则、ADR 13 #5（掌握与迁移默认有效期 30 天）、
SIE-03 lessons 第 6 条（预测只给 agent）。四条结论文本都过了 `docs/design/sie/sie_lexicon.py`（退出码 0），并用合成值实际渲染核对过。

| 模板键（建议） | 对象类型 | 可见范围上限 | 有效期上限 | 结论文本 |
|---|---|---|---|---|
| `math.node_mastery` @1 | `node` | `{agent,student,guardian}`（用户 12-04 改定，见本节末） | 30 days | 「{node_name}」：根据最近的练习记录，掌握情况已更新，之后会安排复测再确认。 |
| `math.node_transfer` @1 | `node` | `{agent,student,guardian}`（同上） | 30 days | 「{node_name}」：在换了情境的题目里也做对了，之后会安排复测再确认。 |
| `math.exam_prediction` @1 | `exam` | `{agent}` | 90 days | 按目前的练习记录估计，这次考试的得分大约在 {low}–{high} 分之间（满分 {full_score} 分），只供参考。 |
| `math.exam_reconcile` @1 | `exam` | `{agent,guardian}`（用户 12-04 定） | 90 days | 这次考试的结果和考前估计有出入的地方已经记下，接下来的练习会按这些地方调整。 |
| `metric` 模板 | — | — | — | staging 不启用 `metrics`，首次不登记 |

起草中发现、需要人定的：
1. **`{node_id}` 渲染出来是节点编码**（合成值渲染为「syn.math.node_a」），首份报告与周报原样显示句子，前端不换成节点名。不处理的话学生、家长看到的是编码。
2. **掌握类判断每个“节点 × 层次”都有一条，门槛高低不一**；一个类别只有一个模板，文本不能说“已经掌握”，所以草稿只写“掌握情况已更新”。
   要按门槛说不同的话，需要把 `{gate}` 编码换成文字的机制（同第 1 条，属渲染改动）。
3. 对账判断的 `value` 里方向与偏差节点是列表，渲染规则不收列表（整句不渲染），所以对账文本不用变量。
4. 对账判断对学生、家长可见是 SIE-03 lessons 第 6 条的待人确认项，草稿先按默认写。
5. 有效期上限 30 / 90 天是建议值；实际有效期取签字配置 `ttl_days` 与它的较小值，预测另受 `exam.ttl_days_after_exam` 限制。

### 用户对草稿中两个问题的决定（2026-12-04）
- 第 1 条（节点编码）：**首次两个节点模板只给 agent**。后果（已核对 `services/insight/insight/report.py`）：首份报告只收对学生或家长可见的节点判断，
  一条都没有时整份不生成（`no_visible_claims`），周报的节点句同理没有；签字配置 `claims` 的 `visible_subjects` 不影响这一点。走查记为预期。
  渲染时把节点编码换成节点名的工程改动另起任务（`specs/sie-node-name-render`：模板新增 `{node_name}` 变量），做完后新增模板版本放开可见范围（必停）。
- 第 4 条（对账可见范围）：**agent + 家长**，不直接给学生。签字配置 `sie03` 的 `exam.reconcile_visibility` 与 `card_audience` 相应只写 agent / guardian
  （可见范围是配置与模板上限的交集，两边都要对上）。

### 节点模板改用 `{node_name}`（2026-12-04；**仍是草稿，未审、未批、未登记**）
`{node_name}` 已随 `specs/sie-node-name-render` 合并（PR #97）。用户本日定了两项，上表两行已按此改写（原写法是 `{node_id}`、只给 agent）：
- **版本**：节点模板还没在任何环境登记过，所以**首次直接登记 @1，文字用 `{node_name}`**；不再登记显示编码、只给 agent 的那一版，也不用以后退役它。
  `math.exam_prediction`、`math.exam_reconcile` 不变（对象是考试，不用节点名）。
- **可见范围上限**：两个节点模板恢复为 `{agent,student,guardian}`。实际可见范围仍是模板上限与签字配置 `claims` 的 `visible_subjects` 的交集。

核对（合成值，`render_text` + 禁用推断词表）：
- 两条文本过 `docs/design/sie/sie_lexicon.py`，退出码都是 0。
- 合成节点名“（合成）一元一次方程”：渲染为 42、38 字；名字取上限 64 字时 96、92 字，都在 300 字以内；模板本身 43、39 字（0010 限 500 字）。
- 取不到名字、名字 65 字：整句不渲染（返回 None）。首份报告与周报只去掉这一句（spec 第七节第 4 条），学情档案页同样只去掉这一句。

随之变化（都在登记、批准之后才生效）：
- 首份报告：有对学生或家长可见的节点判断时照常生成，**不再记为预期不可用**；周报出现节点句。手册第 6 节第 6 项、核对表 3-14 已同步。
- 名字来自已发布地图里 active 的节点（`NODE_NAMES_SQL`，与 BFF 星图节点名同一口径）。判断的节点不在已发布地图里，节点句全部不出、首份报告按
  `no_visible_claims` 不生成。手册与核对表原先都没写 staging 怎样得到已发布的地图（公共层只经审核台由教研签字发布，手册第 6 节开头）。
  **用户 12-04 定：部署前发布一份**——核对表新增 4-21（教研经审核台发布数学 `aya` 地图，依赖审核台后端 4-12），走查第 6 项按正常项核对。
- 签字配置 `claims` 的 `templates.node_mastery` / `node_transfer` 引用 `math.node_mastery@1` / `math.node_transfer@1`，`visible_subjects` 含 `math` 才对学生、家长展示。

仍待人：产品定稿文案、教研核对、用户批准，运维与复核人按手册 3.3 第 4 步登记（必停）。
