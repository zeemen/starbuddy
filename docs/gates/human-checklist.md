# 产品负责人行动清单：从现在到 Gate 0

- 截至 2026-10-08，仓库 HEAD 之后会随进展更新。
- 细节与出处见 `docs/gates/w13-debt-and-decisions.md`（截至 2026-10-01，下文用 B01–B24 引用其“阻断级”编号）和各 `specs/*/lessons.md` 的“待人确认”。
- 10-01 之后已推进的：KGE-04 第二步代码（B04 只剩数值签字）、洞察服务授权核对（B15，迁移 0044 草稿）、考情库 PR1–PR3（迁移 0045–0050 草稿）。
- 用法：按步骤顺序做，前一步是后一步的前提。每一步做完回到对话里说“第 N 步完成”，Claude 会核对、更新本清单，并准备下一步的材料。

## 2026-12-15 更新：当前待人办（按对内测的影响排序）
截至 2026-12-15 的 main（PR 170 合并后）。工程侧不需要人确认、能独立做的任务已基本做完，剩下的都要人来定或由人执行。
下面第 0–10 步是 10-08 写的路线，没有逐条重新核对；哪些已经完成，以各 `specs/*/lessons.md` 与部署记录为准。

### P0 · 内测前必须
- [ ] **迁移演练与执行**：`db/migrations` 各迁移文件头都标为草稿（最新到 0094），先在副本演练 up / down，再执行。
  - 按 `deploy/runbooks/staging-first-deploy.md` 与核对表 `deploy/runbooks/staging-first-deploy-checklist.md`。
  - 执行后，再提 PR 解除开关矩阵里待迁移的 pending 项（核对表第 5 节）。
- [ ] **文案定稿**：`specs/launch-test-2026/copy-placeholders.csv` 共 535 条，“定稿文字”列全部为空。
  - 按优先级：P0 内测必需 448 条，P1 可后置 87 条。
  - 按建议定稿人：产品 / 文案 274 条；产品 + 教研 201 条（判断相关话术，必停）；合规 / 法务 + 产品 60 条。
- [ ] **签字时间表填频率**：`deploy/signed-config/schedule.skeleton.yaml` 里 `predict`（合成默认每日 23:20）、`reconcile`（每小时 :31）、
  `triggers`（每日 04:50）三项。不填就不跑：不生成考试预测、对账卡、触发建议。
- [ ] **画像可见范围**：`deploy/signed-config/sie03.skeleton.json` 的 `exam.prediction_visibility`、`reconcile_visibility`、`card_audience`，
  由 SIE 负责人签字时确认（现为空；`prediction_visibility` 至少要含 `agent`，否则预测任务退出码 2）。

### P1 · 可以稍后
- [ ] **学生、家长读预测与对账卡的通道**（第⑤环）：没接上之前只有 Agent 能读。
  - 涉及契约或迁移，需另立任务包；
  - 见 `specs/sie-exam-predict-trigger/lessons.md`、`specs/sie-exam-reconcile-trigger/lessons.md`。
- [ ] **讲评课验收**（`evals/lesson-acceptance/`）：
  - 清单由教研负责人签字；
  - 首次真实比对需要持有只读库身份的人在 staging 跑 `sql/export-a.readonly.sql`；
  - A3、A4（看完讲评课后作答记成独立）、A5（写不出迁移）的证据情境推导口径，由教研与掌握口径负责人定（`specs/lesson-acceptance-auto-a/spec.md` 第五节第 5 条）。
- [ ] **契约里的真实数据扫描**：`packages/contracts/scripts/check_contract.py` 的邮箱模式补起点断言，与 `evals/lesson-acceptance/check.py` 同口径（契约变更，`[NEEDS-HUMAN]`）。
- [ ] **触发规则评估**：
  - 学生多了以后 `--limit` 改成分批；
  - `intervention_log` 是否加保留期（现在只随整档删除）。
  - 见 `specs/sie-triggers-evaluate-job/lessons.md`。
- [ ] **B22、B17、B16、B15 是否开始写草稿**（`specs/launch-test-2026/plan-from-1203.md` 第五节第 3–6 项、第七节第 7 条），都要改迁移或 RLS：
  - B22：进程内状态落库；
  - B17：家长在库层能读到的证据范围；
  - B16：删除覆盖缺口；
  - B15：导出与删除走哪条路。
- [ ] **staging 基础设施**：`.terraform.lock.hcl` 由人另起 PR 提交（`specs/launch-lt03-cloud-staging/lessons.md` 待人确认 13）。
- [ ] **KGE-09 地图校准**：两个 SECURITY DEFINER 导出函数草案另起 `[NEEDS-HUMAN]` PR（权限变更，`specs/kge09-map-calibration/lessons.md`）。
- [ ] **压测**：SLO 各组通过线签字、“1 倍峰值”取值（`specs/loadtest-2x-peak-plt20/lessons.md`）。

## 第 0 步 · 定人（1–2 天，最先做）
没有这一步，后面所有签字都没有签字人。
- [ ] 确认团队模式：标准还是精简（开发计划 v2.0“人审不足时的精简方案”：寒假只做数学）。
- [ ] 指定技术负责人 1 名、工程监督 2 名（TypeScript 审家庭授权、计量、壳；Python 审证据掌握、审核台、编译器、洞察服务、迁移）。
- [ ] 确认教研到位：数学 2、道法 1（W3 前），语文 1–2（W9 前）；指定教研负责人（负责留出集封存）。
- [ ] 约定外部合规顾问（约 0.2 人）。
- 产出：一页名单（角色 → 人 → 联系方式），放进仓库外的团队文档即可，不进仓库。

## 第 1 步 · 安全卫生（本周，1 小时，B19）
- [ ] 在 `.claude/hooks/guard.py` 第 14 行填入真实的生产标识（现在是占位符，只拦 `--prod`）。可让 Claude 改，但标识值由您提供。
- [ ] 核查文砺仓库根目录 `starbuddy-secrets-backup`：若是真实密钥，移出仓库并轮换。
- [ ] 确认 Supabase 连接器只指向开发项目。
- [ ] GitHub 主干开启分支保护与 PR 审查。
- [ ] 删除临时目录：`/tmp/release-walkthrough.4shnrf3q`、`/tmp/starbuddy-dev.2Ljynu`、`/tmp/starbuddy-cost-report`、`/tmp/starbuddy-weekly-dbcopy`、`/tmp/starbuddy-bffmut.*`、`/tmp/starbuddy-pg.*`（容器重启后可能已不在）。

## 第 2 步 · 签 ADR（一次评审会，按顺序，B20）
评审顺序（`docs/adr/README.md`）：09 数据驻留 → 04 模型路由与供应商、10 境内托管 → 01 → 02 → 03 → 05 → 06 → 07 → 08，再签 11–15。
- [ ] 产品负责人 + 技术负责人 + 合规顾问会签 ADR 09（选项 C/A）。
- [ ] 签 ADR 04、10：定云厂商、ICP 备案主体、等保级别、模型供应商（登记进 `docs/compliance/vendors.md`）。
- [ ] 签其余 ADR（01–08、11–15），各 ADR 第 5 节的待人确认逐条给结论。
- 产出：签字人与日期。签完告诉 Claude，由 Claude 另开 PR 把状态改为“已采纳”，并做 ADR 签字后约定的四件事（`specs/adr-11-15/lessons.md`）。
- Claude 可先做：为评审会生成一页议程与每份 ADR 的“需要拍板的问题 + 默认建议”。

## 第 3 步 · 签契约（一次评审会，B01）
- [ ] 插件 API v1.0：61 项评审意见逐项签字；签完才能关掉候选开关 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT`。
- [ ] 学习服务内部契约 learning-internal 1.1.0、洞察服务 v0.9（10 个工具）签字。
- [ ] `make contract-test` 默认是否改为严格模式（建议改）。
- Claude 可先做：把 61 项整理成表决表（每项一行：问题、默认建议、选项）。

## 第 4 步 · 迁移演练与执行（技术负责人主导，B24）
迁移 0010–0052 全部是草稿。
- [ ] 在数据库副本上按顺序演练 up 与 down（顺序见 W13 文档第 4.1 节，0037 之后按编号）。
- [ ] 每个环境先执行 `db/bootstrap/roles.sql`，再由人创建登录角色（每个登录角色只继承一个应用角色）。
- [ ] 硬约束：
  - 0031 执行前，手机号枚举与免验证码注册仍对 BFF 开放；
  - 0045–0050 与考情库 PR2、PR3 代码同一窗口上线：迁移执行前不得部署这些代码；
  - 0016 先于学习服务，0030 与 BFF 同时上线。
- [ ] 配置密钥与服务间令牌（W13 文档第 4.3 节，11 项），不进仓库。
- 产出：演练记录（每个迁移 up/down 是否通过、耗时）。

## 第 5 步 · 合规（合规顾问，B21、B23、B16）
- [ ] 监管分类书面意见（W13 前无书面意见时，试点保持免费封闭、不开放支付）。
- [ ] 监护人同意书模板与版本号（替换 `synthetic-0`）、是否按年龄区分、用途分项授权方案。
- [ ] 短信供应商（新增第三方，必停）。
- [ ] 删除权与只追加计量流水的处理口径；两张认证表是否进删除清单；14 周岁以上学生本人的导出、删除入口。
- [ ] 道法教材原句能否入库（B10，与教研一起）。

## 第 6 步 · 教研产出（教研负责人，B08、B04、B09、B11）
- [ ] 编纂规范 v1 第 10 节签发；建页面仓库（ADR 12）。
- [ ] 金标集：知识打标、道法判分（≥50 题）、编译层、SIE 影子评审；≥100 题双人试标注（kappa）。
- [ ] 留出集由教研负责人重新封存（构建方不接触，规则 14）。
- [ ] 掌握数值（`aya.draft.json`）填写并签字；核心节点清单与星亮门槛签字。
- [ ] 阿鸦 P 类映射、14 个孤点、20 个节点边界；道法观点节点怎么挂页面（三选一）。
- Claude 可先做：按 KGE-03 与 4-K 的“真实内容交接清单”拆成教研任务表。

## 第 7 步 · 人设、判断与文案（产品 + 教研，B07、B13、B14）
- [ ] 点点与各科老师的人设 Prompt v0、禁语表、替代句审定。
- [ ] 禁用推断词表签字，同时补三类漏拦（“粗心/马虎”单独出现、名次与录取概率、英文 anxiety / learning style）。
- [ ] 判断模板登记、阈值与置信度分档、有效期签字；`config/shell.json` 对外模板白名单（默认值已随 T3b 写入，合并即批准）。
- [ ] 所有 `{{TODO_COPY}}` 占位文案人写人审：首份报告、周报、对账卡、信任界面、错题再练、数据权利页导出说明、诊断“重新开始”。
- [ ] 视觉基线签字（错题再练两张等）。
- 然后：由执行人在有凭据的环境跑点点跨模型一致性真实运行（硬3）。

## 第 8 步 · 渗透测试（技术负责人 + 合规，B05）
- [ ] 指定执行方、时间窗、授权人；执行第一轮与第二轮（第二轮 spec 仍是草稿）。
- [ ] 回填 `docs/security/pentest/coverage.md`。

## 第 9 步 · 剩余产品决定（随时可做，不依赖上面各步）
逐份 lessons 的“待人确认”共约 350 条，多数会随第 2–7 步一并关闭。下面是近期新增、只需您一句话的：
- [ ] 前端两条新用例要不要补渲染级测试（考情库 PR3）。
- [ ] 适配器 401/403 带“可重试”时是否不再重试；适配器 5xx 学习服务内是否重试一次；连接超时是否重试（`specs/household-pentest-sprint3/lessons.md` 第 15–17 条）。
- [ ] 错题再练：列表“来源”列与标题是否算关于学生的陈述；“练完”与 KGE-04 复测关闭口径二选一；扣次口径。
- [ ] 三个导出函数是否要求 staff；余额视图是否改用计量时钟。
- [ ] 判断生成、准入重算、时政下架三项调度的执行身份与频率。

## 第 10 步 · Gate 0 评审
- [ ] 第 2–8 步完成后，由 Claude 在真实环境重生 Gate 0 证据包（`docs/gates/gate-0-evidence.md`）。
- [ ] 召开 Gate 0 评审会，按五条硬条件、五条软条件逐条判定（Gate 结论只由人下）。
