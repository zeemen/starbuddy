# staging 首次部署核对表（2026-12-03 整理）

本表把 [staging-first-deploy.md](staging-first-deploy.md)（下称“手册”）里**要人填写、要人批准、要人拍板**的地方逐条列出，方便部署前一次看全、按周推进。
步骤与命令以手册为准，本表只是索引和状态；如果两者不一致，以手册为准，并把不一致记到本表第九节。

- 状态：✅ 已完成（附日期与出处）· ⬜ 待办 · ⏸ 暂缓（附决定）· ❓ 待人拍板
- “谁”一列是建议的负责人，由人调整：**运维**（云控制台与跳板）、**复核人**（第二人）、**教研**、**产品**、**SIE 负责人**、**合规**、**安全**、**用户**（项目负责人）。
- 本表与仓库里都不写真实值（账号、地址、实例 ID、凭据、证书、手机号）；取值写在变更记录、OOS 加密参数与跳板的计划目录里。
- 签字配置的骨架、字段说明与核对脚本见 [`deploy/signed-config/`](../signed-config/README.md)。

## 一、开工前要拍板的决定（不定下来，后面会卡住）

| # | 决定 | 为什么要先定 | 谁 | 状态 |
|---|---|---|---|---|
| D1 | 是否恢复阶段 C（建 ACK 集群） | 第 4 节所有部署都在集群上；11-24 重新 plan 为新增 2 / 删除 0，计划文件已删，恢复时重新 plan | 用户 | ⏸ 决定记录第 18 条（11-01 起暂缓） |
| D2 | 首次在主实例上迁移到哪一版 | **首次到 0074**（带 `--to 0074`，与当前镜像一致；0075 = 孩子 5 项回答对家长生效，在前端上线、核对学生端页面提示之后执行，0076–0084 随它一起，见 4-12a；12-12 用户确认）。此前：一次到 0066（不带 `--to`；12-03 定为 0064，12-04 用户确认随 0065 顺延，0065 = 复核人查看作答原文；12-05 用户确认随 0066 顺延（specs/review-regrade 第九节 #10），0066 = 复核改判）；12-12 新增 0067–0075（当前 BFF、洞察服务镜像依赖 0067–0074）。讲评课票据密钥（需 0064）、时间表的 `partition-ensure` 与 `retention-purge`（需 0062、0063）都照原样保留；手册 3.2、3.3 与第 5 节已同步。注意 0059 执行后立即生效：学习服务只处理有有效同意的档案（见 3-11） | 用户 | ✅ 12-03 已定，12-12 改为首次到 0074 |
| D3 | 首次部署是否包含知识服务 | **不包含**。手册 4.0 表下方写明做法：部署副本删掉学习服务的 `LEARNING_KNOWLEDGE_URL`、`LEARNING_KNOWLEDGE_TOKEN` 两行，不拆 `20-knowledge.yaml`，不建 `starbuddy-knowledge` 凭据与 `starbuddy_kge_read` 登录角色；4.4 第 3 步只部署洞察服务，第 7 步 readyz 少一个地址。对外表现不变：staging 不设题面来源，再练、复测、诊断的出题本来就回 501；今日计划、星图、判分、家长端、审核台都不经知识服务。补部署见 4-20 | 用户 | ✅ 12-03 已定（11-01 的“暂缓”延续到首次部署） |
| D4 | 签字前先部署哪些服务 | 手册 4.0（LT-03 决定记录第 9 条）：签字前只部署知识服务、BFF、前端、审核台后端；学习服务、洞察服务、调度器等签字后再部署。D3 定下后，签字前实际只部署 BFF、前端、审核台后端。本表按这个顺序排 | 用户 | ✅ 10-24 已定 |
| D5 | 填好的签字配置存在哪里 | **只存 OOS 加密参数，仓库不留签字版**。`.gitignore` 忽略 `*.signed.*`，部署测试核对仓库里没有签字版；填写、核对、改版本与变更记录（只记 SHA-256 摘要）见 `deploy/signed-config/README.md`。判断模板登记用的 SQL 同样不进仓库（手册 3.3 第 4 步）。所有签字配置都要放进 OOS，D6（加密参数的长度上限）因此更要先查清 | 用户 + 教研 | ✅ 12-04 已定 |
| D6 | OOS 加密参数放不下文件类条目时怎么办 | **先查上限，超了拆分**：部署前由运维查清加密参数的取值长度上限，与各份签字配置、`otp.json` 的实际大小比对并记录；超限的拆成多个加密参数，清单加 init 容器按顺序拼回并核对 SHA-256——查出超限才另起 PR 做（手册 4.1） | 运维 | ✅ 12-04 已定（上限待查，4-1 之前） |
| D7 | cosign 私钥存哪里 | **首次 staging 不加签**：流水线以 `SIGN_MODE=none` 运行（必须显式设置，缺省仍是 cosign；SBOM 与扫描照常，产物有 `dist/UNSIGNED`），不生成密钥对，ACK 不配验签策略。**真实家庭数据进入前必须补签**（与 `kms_instance` 同时解除：定私钥存放、生成密钥对、`SIGN_MODE=cosign` 重新构建、配验签策略、按新摘要重新部署）。手册第 2 节、`deploy/ci/README.md` 第 4 节 | 用户 + 安全 | ✅ 12-04 已定（首次不加签；私钥存放随补签再定） |
| D8 | 知识服务页面快照（`knowledge-snapshot`）怎么写入 | LT-03 lessons 待人确认 7；只有部署知识服务时才需要 | 运维 + 教研 | ⏸ D3 定为首次部署不含知识服务，补部署前再定（4-20） |

## 二、第 0 节 前置

| # | 事项 | 手册 | 谁 | 状态 |
|---|---|---|---|---|
| 0-1 | Terraform 子账号的三条 RAM 策略：替换占位名，在 RAM 控制台校验动作名，第二人审阅后挂载 | 0.1、0.6 第 5 条 | 运维 + 复核人 | ✅ 阶段 A 前已挂载（LT-03 lessons 10-29） |
| 0-2 | 集群建好后收回 Terraform 身份的集群 RBAC，核实拒绝取 kubeconfig | 0.1 末 | 运维 | ⬜ 阶段 C 之后 |
| 0-3 | 状态桶（私有、版本控制、AES256）与 OTS 锁表；第二人核对 | 0.2 | 运维 + 复核人 | ✅ 11-24 只读核对通过；**状态桶访问日志是否开启须人在控制台确认**（子账号无权查看） |
| 0-4 | Claude 会话云环境放行的域名 | 0.3 | 用户 | ✅ 11-24 网络核对通过 |
| 0-5 | 计费确认：ACR 企业版（已下单）、云防火墙（阶段 D 之前买）、ARMS、SLS | 0.4、0.6 第 3 条 | 用户 | ACR ✅；云防火墙 ⬜；ARMS ⬜（阶段 D 后）；SLS ✅（阶段 B 已建日志库） |
| 0-6 | `terraform.tfvars` 必填项（放计划目录，不进仓库） | 0.6 第 4 条 | 运维 | 见下表 |
| 0-7 | OSS 账号级阻止公共访问已开启、第二人核实 | 0.6 第 5 条 | 用户 + 复核人 | ✅ 阶段 B 验收 |

tfvars 必填项（取值不写在这里）：

| 变量 | 状态 | 备注 |
|---|---|---|
| `k8s_version` | ✅ 已填 | 11-24 plan 用的版本；恢复阶段 C 时若 ACK 已下架该版本，重新选并重新 plan |
| `node_key_pair_name` | ✅ 已填 | 密钥对须在控制台存在 |
| `oss_bucket_name` | ✅ 已填 | |
| `office_vpn_cidrs` | ⬜ | 阶段 A 时为空列表；第 6 节第 1 项“内部访问”之前必须填上 VPN 网段并重新 plan / apply 阶段 A 的访问控制列表 |
| `cloud_service_endpoint_cidrs` | ✅ 已填 | 只在 100.64.0.0/10、不宽于 /24 |
| `model_egress_fqdns` | ⬜ | 供应商开通前保持空列表（第 5 节 `model_provider`） |
| `nat_firewall_confirmed` | ⬜ | 阶段 A–C、D1 传 false；云防火墙为 NAT 开启、第二人核实后才传 true |
| `rds_disk_encryption` | ✅ ServiceKey | B-enc 之后一律传 ServiceKey |
| `acr_instance_id` | ✅ 已填 | B' 下单后填写 |
| `arms_prometheus_enabled` | ✅ false | 阶段 D2 之后另起一次 plan 改 true |

## 三、第 1 节 Terraform 分阶段

| # | 阶段 | 谁执行 | 人要做的 | 状态 |
|---|---|---|---|---|
| 1-1 | `.terraform.lock.hcl` 另起 PR 提交 | 运维 | provider 无 GPG 签名、只靠锁文件哈希：**接受**（用户 12-04；只用于 staging，锁文件只含 linux_amd64 的哈希） | ⬜ 待提交 |
| 1-2 | A 网络 | Claude 会话 | 每次 apply 前确认 | ✅ 10-29 |
| 1-3 | B 数据服务（RDS、OSS、SLS） | Claude 会话 | 同上 | ✅ 10-30 |
| 1-4 | B-enc RDS 云盘加密 | 控制台（provider 报 500 后由人开启） | — | ✅ 10-31 |
| 1-5 | B' ACR 企业版 | 用户（管理员身份、控制台下单） | — | ✅ 10-31 |
| 1-6 | B2 ACR 命名空间、仓库、VPC 端点 | Claude 会话 | — | ✅ 10-31（状态共 51 个资源） |
| 1-7 | C ACK 集群与节点池 | Claude 会话 | D1 决定；apply 前确认计费（ACK Pro 管理费 + 2 台节点 ECS） | ⏸ |
| 1-8 | C 验收：API Server 只有内网地址、Terway 与 NetworkPolicy、组件、RRSA、节点无公网、系统盘加密；状态里 `certificate_authority` 为空 | 运维 + 复核人 | 若节点初始化需要公网而失败，停下由人决定（不临时放开出网） | ⬜ |
| 1-9 | R RAM（`secret_reader` 策略、角色、挂载） | 运维（管理员身份，不在 Claude 会话） | 第二人审阅：只有 `oos:GetSecretParameter`、只列 11 个参数名、只信任 `kube-system:ack-secret-manager` | ⬜ 阶段 C 之后 |
| 1-10 | D1 NAT 网关与 EIP | Claude 会话 | 可推迟到 `model_provider` 解除时（staging 其余部分不依赖公网出网） | ⬜ |
| 1-11 | D1' EIP 绑定 | 运维（管理员身份） | — | ⬜ |
| 1-12 | 购买云防火墙并为 NAT 开启 NAT 边界防火墙 | 用户 + 复核人 | 核实后才把 `nat_firewall_confirmed` 设为 true | ⬜ |
| 1-13 | D2 访问控制与 SNAT；之后 `arms_prometheus_enabled = true` | Claude 会话 | — | ⬜ |
| 1-14 | 收尾：撤掉子账号写类语句；不带 `-target` 的 plan 为 `No changes` | 运维 | 残余风险**接受，按建议收尾**（用户 12-04）：D1 的 EIP 绑定由人执行，全部阶段完成后撤掉写类策略只留只读 | ⬜ |

## 四、第 2 节 镜像

| # | 事项 | 谁 | 状态 |
|---|---|---|---|
| 2-1 | 上游基础镜像同步到 ACR，记下摘要；trivy 漏洞库同步到 ACR | 运维 | ⬜ |
| 2-2 | 首次不加签（D7）：不生成密钥对；ACK 容器安全策略只限定本 ACR 实例的镜像、不配验签。补签时再做密钥对与验签策略 | 安全 + 运维 | ⬜ |
| 2-3 | 云效导入 `deploy/ci/flow.yaml`，填变量（手册 0.5 表，只填名字对应的值），只手动触发；首次触发时 `SIGN_MODE` 设为 `none`，`COSIGN_*` 不填（D7） | 运维 | ⬜ |
| 2-4 | 验收：`dist/image-digests.txt` 恰好 10 行；首次（不加签）核对 `dist/UNSIGNED` 存在、摘要与流水线日志一致；补签后第二人对每个摘要复验签名与 SBOM 证明 | 复核人 | ⬜ |

## 五、第 3 节 数据库（执行迁移须人批准、复核人在场）

| # | 事项 | 手册 | 谁 | 状态 |
|---|---|---|---|---|
| 3-1 | 核对云盘加密为服务密钥 | 3.1 第 1 条 | 运维 | ✅ 10-31 B-enc |
| 3-2 | 核对日志参数：`log_statement` 只能 `none` / `ddl`，两个 `log_parameter_max_length*` 必须为 0；`log_error_verbosity` 记下实际值。不符合就提工单，改好前不迁移 | 3.1 第 1 条 | 运维 | ⬜ |
| 3-3 | 控制台建高权限账号（口令只在 OOS 与跳板 `PGPASSFILE`）与业务库；下载 RDS CA 证书 | 3.1 第 1 条 | 运维 | ⬜ |
| 3-4 | 主实例手动备份，恢复到新实例作副本 | 3.1 第 2 条 | 运维 | ⬜ |
| 3-5 | 副本：`ssl = t`、`sslmode=disable` 必须失败 | 3.2 | 运维 | ⬜ |
| 3-6 | 副本：BYPASSRLS 与 pgcrypto 实测（`--with-bootstrap` 演练）；任一不能做就停下，属必停 | 3.2 | 运维 + 用户 | ⬜ |
| 3-7 | 副本：`plan` → `rehearse`（全部 up / down / up）→ 草稿段 `down --to 0009` 再 `up`；演练后核对两个 BYPASSRLS 角色、pgcrypto、0058 与 0086 执行权、0087 等级列的读权限、0088 本人导出执行权与发起人类型列读权限、0089 authz 证据两列读权限、0090 复测任务原因枚举含 `slip_followup`、0091 异议流转表放行“验证低于判断所述”结案、0092 月度计划门槛复核函数只授 authz、0093 学习服务对题型列只能写入不能修改、0094 学习服务对再练提示记录只能读和追加、0095 学习服务对转介记录只能记不能读。范围 0001–0095（副本演练覆盖到 0095；草稿段升回分十三批：先 `--to 0074`、再 `--to 0084`、再 `--to 0085`、再 `--to 0086`、再 `--to 0087`、再 `--to 0088`、再 `--to 0089`、再 `--to 0090`、再 `--to 0091`、再 `--to 0092`、再 `--to 0093`、再 `--to 0094`、最后 0095，与主实例顺序一致，D2） | 3.2 | 运维 + 复核人 | ⬜ |
| 3-8 | 释放副本、清 `PGPASSFILE` 行 | 3.2 收尾 | 运维 | ⬜ |
| 3-9 | **批准在主实例执行迁移**（`[NEEDS-HUMAN]` 级） | 3.3 | 用户 | ✅ 12-04 有条件批准：3-8 副本演练通过、结果记入后，按 3.3 在主实例执行，复核人在场 |
| 3-10 | 主实例：`db/bootstrap/roles.sql` | 3.3 第 1 条 | 运维 + 复核人 | ⬜ |
| 3-11 | 主实例：`migrate.py plan --to 0074` / `up --to 0074 --confirm …`（首次到 0074，D2）；核对标签、最后版本 0074、条数 74、0058 执行权为 t。0074 执行后孩子 5 项回答对家长还不生效（0075 在 4-12a）。0059 执行后学习服务只处理有有效同意的档案：走查用的合成账号要先经家长端签好隐私政策（不满 14 周岁另签监护人同意书） | 3.3 第 2 条 | 运维 + 复核人 | ⬜ |
| 3-12 | 分区水位：`platform.partition_horizon()` 都到“当月 + 6 个月”以后（需 0062） | 3.3 第 2 条 | 运维 | ⬜ |
| 3-13 | 建登录角色（每个只继承一个组角色，口令用 `\password`），各服务连接串只存 OOS。共 7 个，首次部署建 6 个：知识服务的 `starbuddy_kge_read` 先不建（D3） | 3.3 第 3 条 | 运维 | ⬜ |
| 3-14 | **判断模板登记**：`claims` 三个、`sie03` 两个模板引用，各登记一行 `approved`（`claims` 的 `metric` 模板首次可以先不登记：staging 不启用 `metrics` 任务）（对象类型、可见范围上限、结论文本、有效期上限按手册表格）；结论文本先过禁用推断词表；高权限账号用 psql 执行，复核人在场。不登记时服务照常启动但判断不生成，首份报告、周报、对账卡没有内容。**首批模板文案未定**（SIE-02b lessons 待人确认 #3；判断模板属必停） | 3.3 第 4 步 | SIE 负责人 + 产品（文案）、教研（核对）、用户（批准）、运维 + 复核人（执行） | ⬜ 草稿已起（12-04，`specs/staging-first-deploy-checklist/lessons.md`），待产品教研审。用户已定：节点模板首次直接登记 @1、用 `{node_name}`、可见范围 `{agent,student,guardian}`（12-04 改定，原“只给 agent”作废），对账 agent + 家长 |
| 3-15 | 统一壳推荐理由与星图的模板白名单：BFF `shell.json` 的 `external_claim_templates`、`rationale_templates`、`star_map` 两张表随镜像发布，现值是默认模板里学生或家长可见的三个（specs/t3b-formal-mode-gaps）；登记的模板换了键或版本时，另起 PR（`[NEEDS-HUMAN]`）改表并重建 BFF 镜像 | 3.3 第 4 步最后一条 | 产品 + SIE 负责人、用户（批准） | ✅ 12-04 定首次部署保持为空；模板默认文案随 T3 定稿后，12-25 由 T3b 的 PR 放开（合并即批准） |

## 六、第 4 节 k8s

### 6.1 凭据（OOS 加密参数 → ack-secret-manager）

| # | 事项 | 谁 | 状态 |
|---|---|---|---|
| 4-1 | 在 OOS 建加密参数 `starbuddy-staging/<Secret 名>`，取值只在控制台输入。名单共 11 个，首次建 9 个：`starbuddy-model-vendors` 在 `model_provider` 解除前不建，`starbuddy-knowledge` 首次部署不建（D3） | 运维 | ⬜ |
| 4-2 | 在 ACK 建 ack-secret-manager 同步规则（`SecretStore` 经 RRSA 扮演阶段 R 的角色） | 运维 | ⬜ |
| 4-3 | 集群权限：只有部署者有管理员角色；同步规则相关资源的创建只给部署者；核对系统组件有没有集群范围读 Secret；对每个非部署者身份跑 7 条 `kubectl auth can-i`，全部为 `no` | 运维 + 复核人 | ⬜ |
| 4-4 | 逐个 Secret 核对键名齐全（只看名字与字节数）；令牌各不相同、长度 ≥ 32 由建凭据的人核对 | 运维 | ⬜ |

各 Secret 要准备的键（名字来自手册 4.1，取值由人生成）：

| Secret | 键 | 何时 |
|---|---|---|
| `starbuddy-learning` | `database-url`、`service-token`、`session-token`、`insight-client-token`、`practice-ticket-secret`、`lesson-ticket-secret` | 学习服务部署前 |
| `starbuddy-adapters` | `aya-token`、`zhixing-token`、`wenli-token` | 同上 |
| `starbuddy-knowledge` | `database-url`、`learning-token` | 首次部署**不建**（D3）；补部署知识服务前（4-20） |
| `starbuddy-insight` | `database-url`、`bff-token` | 洞察服务部署前 |
| `starbuddy-review-console` | `kge-database-url`、`review-database-url` | 审核台部署前 |
| `starbuddy-bff` | `database-url`、`log-hmac-key`、`auth-secret`、`trust-secret` | BFF 部署前 |
| `starbuddy-web` | `presence-hmac-key` | 前端部署前 |
| `starbuddy-scheduler` | `database-url` | 调度器部署前 |
| `starbuddy-signed-config` | 10 个文件（见第七节） | 学习服务、洞察服务、调度器部署前 |
| `starbuddy-staging-otp` | `otp.json`：首次部署先放 `{"entries":[]}` | BFF 部署前 |
| `starbuddy-model-vendors` | `bailian-url`、`bailian-api-key`、`ark-url`、`ark-api-key` | `model_provider` 解除前**不建** |

### 6.2 ConfigMap 与部署副本

| # | 事项 | 谁 | 状态 |
|---|---|---|---|
| 4-5 | `shell-origin`：`https://<内网访问地址>` | 运维 | ⬜ |
| 4-6 | `consent-versions`、`consent-version-privacy`、`consent-version-guardian`：**合规顾问提供的真实版本**（不收 `synthetic-*`），隐私政策与监护人同意书须先定稿登记 | 合规 + 产品 | ⬜ 文本未定稿 |
| 4-7 | `starbuddy-rds-ca`：RDS CA 证书（3-3） | 运维 | ⬜ |
| 4-8 | 部署副本（仓库外）：填 web Service 的交换机、证书 ID 与 `slb_acl_id`、镜像摘要（10 个里用到 9 个，知识服务的不用，D3）、采集组件命名空间与 Pod 标签、日志 `project`；`grep` 只剩注释与模型出网注解；**删掉学习服务的 `LEARNING_KNOWLEDGE_URL`、`LEARNING_KNOWLEDGE_TOKEN` 两行**（D3，不删 Pod 起不来） | 运维 | ⬜ |
| 4-9 | 内网访问地址的私有 CA 证书（第 6 节第 1 项要求“由私有 CA 签发且受信”） | 运维 + 安全 | ⬜ |
| 4-10 | 按资源拆分，每份先 `--dry-run=server` 与 `diff` 再 apply。手册列 8 份，首次部署不拆 `20-knowledge.yaml`，共 7 份（D3） | 运维 | ⬜ |

### 6.3 部署顺序（每步 readyz 与日志通过才进下一步）

| # | 步骤 | 前提（人） | 状态 |
|---|---|---|---|
| 4-11 | `00-base`；每个登录角色连库核对（`ssl = t`，`sslmode=disable` 失败） | 3-13 | ⬜ |
| 4-12 | BFF、前端、审核台后端（签字前可部署的部分，D4；知识服务首次部署不含，D3） | 4-5 至 4-7；OTP 空条目 | ⬜ |
| 4-12a | **迁移 0075–0084**（孩子 5 项回答对家长生效；家长观察五项可写；考试范围核对知识地图；考试详情页读范围；删除确认查会话签发时间；休息提醒计时落库；导出包暂存落库；收回 BFF 对证据的读权限；删除覆盖补缺口；阻断记录守卫关 JIT，手册 4.4 第 7 步）：先用合成学生账号核对建档页提示“这一题的答案家长能看到，也能删掉。”已上线，提示不在就停下；`plan --to 0084`（只列 0075、0076、0077、0078、0079、0080、0081、0082、0083、0084）→ `up --to 0084 --confirm staging:up:<个数>:0084`；核对 `insight.guardian_visible_self_field` 5 项都有生效时间、`outer.g8` 家长一侧 6 项、BFF 对旧表无 INSERT；合成学生改填一题后家长端“孩子填的”出现并可删；BFF 对 `insight.exam_scope_on_map` 无执行权；合成学生录数学考试，范围填已发布地图里的知识点能保存、填主题或地图外编号被拒；BFF 对 `insight.exam_plan_scope` 有执行权、洞察服务没有；保存后的考试页按名称列出范围、不出现编号；BFF 对 `platform.auth_session_recent_login` 有执行权、学习服务没有；合成家长刚登录后删除确认成功（确认后立即撤回）；BFF 对提醒计时两个函数有执行权、对 `rest_since` 列无 UPDATE；合成学生的提醒接口 `enabled: true` 且计时累计、点“知道了”归零；BFF 对导出包表无读权、对按学生清理无执行权；合成家长导出并下载成功、同一凭据再下载 404；调度器 `retention-purge` 输出含 `export_package`；BFF 读证据表、证据表任一列、判分表都为 f，学习服务读证据表为 t；合成学生诊断、再练、星图与合成家长星图、周报照常；staff 守卫触发器 7 个、验证码表在清单里是 `delete`，审核台领取与签字照常；阻断记录守卫的 `proconfig` 含 `jit=off` | 4-12；3-9 的批准；复核人在场 | ⬜ |
| 4-12b | **迁移 0085：审核台两人审核**（specs/b12-review-two-person，手册 4.4 第 7a 步）：前提是审核台镜像带“提交审核”按钮、在职 staff 至少两名（结构性变更三名），只有一名教研时不执行；`plan --to 0085`（只列 0085）→ `up --to 0085 --confirm staging:up:<个数>:0085`；核对审核台签字角色对两个提交函数有执行权、知识服务写入角色没有、签字角色直接读提交记录表为 f，staff 守卫触发器 8 个，提交记录表在清单里是 `exempt`；合成草稿：甲提交后甲的批准按钮置灰、乙批准后可发布；甲改稿后乙的批准不再计数 | 4-12a；第 6 步审核台新镜像；3-9 的批准；复核人在场 | ⬜ |
| 4-12c | **迁移 0086：模型路由接口核对计量**（specs/b06-route-meter-check，手册 4.4 第 7b 步）：前提是 0085 已执行（0086 排在它后面，0085 不执行时 0086 也不执行）；学习服务镜像不用换、执行后不用重启；`plan --to 0086`（只列 0086）→ `up --to 0086 --confirm staging:up:<个数>:0086`；核对学习服务对 `platform.route_meter_check` 有执行权、BFF 没有、学习服务直接读预留表为 f；走一道知行简答或文砺作文的判分照常出结果，`starbuddy_model_route_meter_check_total{outcome="allowed"}` 增加、`unavailable` 不再增加 | 4-12b；3-9 的批准；复核人在场 | ⬜ |
| 4-12d | **迁移 0087：能力观测与错因带证据等级**（specs/b18-observation-evidence-level，手册 4.4 第 7c 步）：前提是 0086 已执行（0087 排在它后面）；学习服务镜像不用换，**执行后重启学习服务**；`plan --to 0087`（只列 0087）→ `up --to 0087 --confirm staging:up:<个数>:0087`；核对洞察服务对两张表的 `evidence_level` 列读权限为 t、BFF 为 f、学习服务改等级为 f；重启后日志不再有 `inference_level_unavailable`；走一道阿鸦键盘作答的判分，新写的错因等级为 A，执行前的行仍为空 | 4-12c；3-9 的批准；复核人在场 | ⬜ |
| 4-12e | **迁移 0088：14 周岁以上学生本人的导出与删除**（specs/b16-student-self-data-rights，手册 4.4 第 7d 步）：前提是 0087 已执行（0088 排在它后面）；镜像都不用换、不用重启；`plan --to 0088`（只列 0088）→ `up --to 0088 --confirm staging:up:<个数>:0088`；核对 BFF 对本人导出、本人发起删除为 t，对 `export_build`、`own_student_id` 为 f，对 `erasure_request.requested_by_kind` 读权限为 t；清单导出受众 `guardian` 3 个、其余 `both`；家长端导出一次，三个家长主题仍在、孩子自述仍只有已对家长生效的项；家长端发起并撤回一次删除照常；开关 `self_data_rights` 保持关 | 4-12d；3-9 的批准；复核人在场 | ⬜ |
| 4-12f | **迁移 0089：导出包加入原始作答**（specs/b16-export-raw-answers，手册 4.4 第 7e 步）：前提是 0088 已执行（0089 排在它后面）；上线前以专业法律意见为准（规格第六节 #1）；镜像都不用换、不用重启；`plan --to 0089`（只列 0089）→ `up --to 0089 --confirm staging:up:<个数>:0089`；核对 authz 对证据 `subject`、`item_id` 为 t、对幂等键为 f，BFF 对证据表仍为 f；清单 `attempt` → `attempts`（7 列）、`evidence_event` → `responses`（6 列，只取四类学生作答 kind），受众都是 `both`；家长端导出一次，包里有两个新主题，没有验证器轨迹、判分点片段、交互信号与幂等键；开关 `self_data_rights` 保持关 | 4-12e；3-9 的批准；复核人在场 | ⬜ |
| 4-12g | **迁移 0090：复测任务加原因 `slip_followup`**（specs/t28-dispute-followups PR 1，手册 4.4 第 7f 步）：前提是 0089 已执行（0090 排在它后面）；镜像都不用换、不用重启，不受部署先后约束（staging 不开候选开关，学习服务不会建这类任务）；执行前记一份任务的原因与状态分布；`plan --to 0090`（只列 0090）→ `up --to 0090 --confirm staging:up:<个数>:0090`；核对原因枚举是六个旧值加 `slip_followup`，分布与执行前相同；回滚 `down --to 0089`（表里有 `slip_followup` 行时中止，由人处理） | 4-12f；3-9 的批准；复核人在场 | ⬜ |
| 4-12h | **迁移 0091：异议流转表加“验证低于判断所述”结案**（specs/t28-dispute-followups PR 3，手册 4.4 第 7g 步）：前提是 0090 已执行（0091 排在它后面）；镜像都不用换、不用重启，不受部署先后约束（洞察服务遇到没有这一行的库只计数）；执行前记一份异议的类型、状态与结论码分布；`plan --to 0091`（只列 0091）→ `up --to 0091 --confirm staging:up:<个数>:0091`；核对验证中 → `resolved_unsupported`（`verification_below_claim`）为 t、`verification_not_supported` 仍为 t、从 open 为 f，分布与执行前相同；回滚 `down --to 0090`（有按 `verification_below_claim` 结案的异议时中止，由人处理） | 4-12g；3-9 的批准；复核人在场 | ⬜ |
| 4-12i | **迁移 0092：月度计划读时复核门槛**（specs/monthly-plan-gate-recheck，手册 4.4 第 7h 步）：前提是 0091 已执行（0092 排在它后面）；镜像都不用换、不用重启，不受部署先后约束（staging 不开月度计划）；`plan --to 0092`（只列 0092）→ `up --to 0092 --confirm staging:up:<个数>:0092`；核对 `insight.monthly_live_node` 只授 authz（authz 为 t、BFF 为 f），家长视图的属主、SECURITY DEFINER 与 BFF 执行权不变；回滚 `down --to 0091` | 4-12h；3-9 的批准；复核人在场 | ⬜ |
| 4-12j | **迁移 0093：题目登记加题型**（specs/t3b-formal-mode-gaps，手册 4.4 第 7i 步）：前提是 0092 已执行（0093 排在它后面）且 `platform.item` 还没有行；镜像都不用换、不用重启；`plan --to 0093`（只列 0093）→ `up --to 0093 --confirm staging:up:<个数>:0093`；核对学习服务对 `platform.item.item_type` 能写入（t）、不能修改（f）；**内容登记排在它之后**，登记后核对题型分布；回滚 `down --to 0092` | 4-12i；3-9 的批准；复核人在场 | ⬜ |
| 4-12k | **迁移 0094：再练提示记录**（specs/t5-tutoring，手册 4.4 第 7j 步）：前提是 0093 已执行（0094 排在它后面）；`plan --to 0094`（只列 0094）→ `up --to 0094 --confirm staging:up:<个数>:0094`；核对学习服务对 `platform.practice_hint` 能读、能写入、不能修改，BFF 不能读；**执行后重启学习服务**（它只在启动时查一次表在不在）；回滚 `down --to 0093` 后也要重启，提示记录随表删除 | 4-12j；3-9 的批准；复核人在场 | ⬜ |
| 4-12l | **迁移 0095：转介记录**（specs/t6-referral-record，手册 4.4 第 7k 步）：前提是 0094 已执行（0095 排在它后面）；`plan`（只列 0095）→ `up --confirm staging:up:<个数>:0095`；核对学习服务只能记、不能读，审核台能领取，BFF 看不到；镜像不用换、不用重启；**由 DBA 指定跟进人**（staff 权限 `referral_followup`）；回滚 `down --to 0094`，没跟进完的记录随表删除 | 4-12k；3-9 的批准；复核人在场；跟进人名单 | ⬜ |
| 4-13 | 学习服务（Pod 4/4） | 迁移完成；`mastery-aya.signed.json` 已签字（未签字拒绝启动） | ⬜ |
| 4-14 | 洞察服务 | `claims`、`report-check`、`sie03` 签字配置（合成拒绝；词表未签字拒绝启动） | ⬜ |
| 4-15 | 调度器 | `schedule.signed.yaml` 已签字（未签字拒绝启动）；周报另需 `weekly`、`weekly-check` 两份签字配置 | ⬜ |
| 4-16 | 服务间 readyz 循环（首次部署 4 个地址都为 200；知识服务的地址补部署后加回，D3） | — | ⬜ |
| 4-17 | 采集 `observability.yaml`（ARMS、SLS 组件就绪后） | 1-13 | ⬜ |
| 4-18 | 学生会话核对（新库应为 0 行，直接跳过） | — | ⬜ |
| 4-19 | OTP 白名单条目由管理员按人下发（条目窗口 ≤ 24 小时） | 内部成员名单 | ⬜ |
| 4-21 | **发布一份数学（`aya`）知识地图**：教研经审核台签字发布（公共层只走这条路，规则 13；不用开发种子或手写 SQL）。判断陈述的 `{node_name}` 与星图节点名都只取已发布地图里 active 的节点，没有已发布地图时节点句全部不出、首份报告不生成（用户 12-04 定：部署前发布一份）。发布后核对 `kge.map_version` 有一行 `aya` 的 `published` | 4-12（审核台后端）；教研账号；地图内容经教研审定 | ⬜ |
| 4-20 | 补部署知识服务：建 `starbuddy-knowledge` 与 `starbuddy_kge_read`，部署副本加回学习服务那两行，按手册 4.4 第 3 步的补部署命令部署并重启学习服务，readyz 加回知识服务的地址 | D8；WeKnora 分工（LT-03 lessons 待人确认 20） | ⏸ D3 |

## 七、签字配置（`starbuddy-signed-config`）

骨架、逐字段说明与核对脚本：[`deploy/signed-config/README.md`](../signed-config/README.md)。默认取值已填好（`deploy/signed-config/defaults/`），
批准后用 `prepare.py` 一次生成全部签字版。填好后先跑
`python3 deploy/signed-config/check.py <文件>`，每份都是“通过（已签字）”才放进 OOS。

| 文件 | 骨架 | 签字人（建议） | 未签字时 | 状态 |
|---|---|---|---|---|
| `mastery-aya.signed.json` | `services/learning/config/mastery/aya.draft.json` | 数学教研 | 学习服务拒绝启动 | ⬜ |
| `practice.signed.json` | `practice.skeleton.json` | 数学、道法教研（`subjective_subjects` 由道法教研决定：staging 打开道法简答时填 `["zhixing"]`，矩阵 `practice_subjective`） | 再练 501 | ⬜ |
| `retest.signed.json` | `retest.skeleton.json` | 数学、道法教研 | 复测 501 | ⬜ |
| `today.signed.json` | `today.skeleton.json` | 产品 + 教研 | 今日编排 501 | ⬜ |
| `claims.signed.json` | `claims.skeleton.json` | SIE 负责人 + 教研（阈值）、产品（文案） | 合成拒绝启动；未签字能启动但判断最高到“假设”、异议核实挂起 | ⬜ |
| `report-check.signed.json` | `report-check.skeleton.json` | SIE 负责人 + 数学教研 + 产品 | 洞察服务拒绝启动 | ⬜ |
| `sie03.signed.json` | `sie03.skeleton.json` | SIE 负责人 + 产品 + 教研 | 合成拒绝启动；未签字能启动但干预建议不下发 | ⬜ |
| `schedule.signed.yaml` | `schedule.skeleton.yaml`（不含 `metrics`：staging 不启用，2026-12-04 决定；含复核结案后写出判分 `review-replace`、考试预测 `predict`（要排在考试当天零点之前，specs/sie-exam-predict-trigger）、考后对账 `reconcile`（specs/sie-exam-reconcile-trigger，对账判断对学生、家长可见属必停）、触发规则评估 `triggers`（specs/sie-triggers-evaluate-job，只写建议）、异议定时清理 `disputes`（specs/sie-dispute-sweep-job，不撤练习），判断生成 `claims-sync`（specs/t3b-formal-mode-gaps，写对学生、家长可见的判断，属必停；要排在 `mastery-sweep` 之后、`weekly` 之前），频率由人填） | 用户 + 各任务的负责人（计量、删除、掌握对账属必停） | 调度器拒绝启动 | ⬜ |
| `weekly.signed.json` | `weekly.skeleton.json` | SIE 负责人 + 产品 | 周报不生成 | ⬜ |
| `weekly-check.signed.json` | `weekly-check.skeleton.json` | SIE 负责人 + 数学教研 + 产品 | 周报任务失败 | ⬜ |

另外，`signed_content` 解除还需要**诊断题面来源**由教研签字（手册第 5 节），不属于上面任何一份配置。

## 八、第 5、6 节 开关解除与走查

| pending | 人要做的 | 谁 | 状态 |
|---|---|---|---|
| `migration_0058` | 3-9 至 3-11 | 运维 | ⬜ |
| `signed_content` | 第七节前四份 + 诊断题面来源；放好后 `rollout restart deployment/learning` | 教研 | ⬜ |
| `model_provider` | 百炼 / 方舟开通、协议与登记、快照名与 `allowed_hosts`、批准；建 `starbuddy-model-vendors`；填 `model_egress_fqdns`、完成阶段 D；学习服务 Pod 加 443 出网策略；之后限次 `make model-smoke` 与人设回归 | 用户 + 合规 + 运维 | ⬜ |
| `human` | 语文“只开批改”的口径；讲评课页面与入口文案人写人审（staging 可带占位） | 产品 + 教研 | ⬜ |
| `migration_0064` | 随首次迁移执行（首次到 0074，D2）；执行后核对讲评课目录（签字课程到位前为空属预期） | 运维 | ⬜ |
| `migration_0065` | 随首次迁移执行（首次到 0074，D2）；执行后教研领取一条判分复核任务，“查看作答原文”能看到原文、页面写明“本次查看已记录” | 运维 + 教研 | ⬜ |
| `migration_0066` | 随首次迁移执行（首次到 0074，D2）；执行后教研领取一条合成判分复核任务，看过原文后用改判表单改判结案，详情显示改判记录；等调度器的 `review-replace` 任务下一轮（签字频率内；急用时 `--once review-replace`）后，改判记录显示“改判后的判分已写出”；设了数学签字掌握配置时，该轮输出 `mastery.aya` 有计数、`mastery_failed_units` 为 0 | 运维 + 教研 | ⬜ |
| `migration_0059` | 随首次迁移执行（首次到 0074，D2）；三处 `internal_test` 开关是否一起打开另由人决定（`docs/ops/internal-test-runbook.md`），并受 `kms_instance` 约束 | 用户 | ⬜ |
| `kms_instance` | **真实家庭数据进入前必须解除**：买 KMS 实例、加回自建密钥、RDS 换密钥、ACK 开 Secret 落盘加密，经用户另行确认；镜像同时补签（D7：`SIGN_MODE=cosign` 重新构建、配 ACK 验签策略、按新摘要重新部署） | 用户 | ⏸ 未买 |
| `migration_0060` | 随首次迁移执行（首次到 0074，D2）；是否设 `LEARNING_MODEL_CALL_LOG=1`、时间表是否加 `model-call-purge` 另由人决定 | 用户 | ⬜ |

走查（手册第 6 节，两人一组，记录通过 / 预期不可用 / 失败）：人要准备的是内部成员（成年员工）白名单号码、VPN 网段（`office_vpn_cidrs`）、
私有 CA 证书、教研与审核台账号、ARMS 告警接收人与通知渠道、SLO 阈值签字（告警阈值现为占位缺省）、第一次恢复演练的执行人；合成学生档案要先由家长账号签好同意书（0059 的处理判据，见 3-11）。

## 九、发现的缺口（工程侧，待人确认后另起 PR 修）

1. ~~周报在 staging 生成不了~~ **已修（2026-12-03）**：调度器的 k8s 清单与 compose 设了 `INSIGHT_WEEKLY_POLICY`、`INSIGHT_WEEKLY_CHECK`
   （指向 `/run/config/weekly.signed.json`、`/run/config/weekly-check.signed.json`），手册 4.0、4.1 同步；`deploy/tests/test_static.py::test_scheduler_sets_job_env`
   核对时间表里每个任务声明的附加变量都在调度器容器里设好。周报文案签字前，任务照旧不生成。
2. ~~手册 3.2 的迁移范围过时~~ **已改（2026-12-03）**：按 D2 改为一次到 0064，手册 3.2、3.3、第 5 节同步。
   **再改（2026-12-04）**：新增 0065（specs/review-answer-view），用户确认 D2 随之顺延为一次到 0065，手册 3.2、3.3、第 5 节与本清单同步。
   **再改（2026-12-05）**：新增 0066（specs/review-regrade，复核改判），用户按规格第九节 #10 的默认确认 D2 随之顺延为一次到 0066，手册 3.2、3.3、第 5 节与本清单同步。
   **再改（2026-12-12）**：新增 0067–0075（删除代与逐条删除、洞察服务幂等、孩子 5 项回答的家长读删），当前镜像依赖 0067–0074；用户确认 D2 改为首次到 0074（迁移执行器的 `plan` / `up` / `rehearse` 新增 `--to`），0075 在前端上线、核对页面提示之后单独执行（手册 4.4 第 7 步、本清单 4-12a），手册 3.2、3.3、第 4、5 节与本清单同步。
   **再改（2026-12-12，0076）**：新增 0076（家长观察 `outer.g8` 五项，specs/sie-guardian-observation），不依赖前端；迁移按顺序执行，随 0075 一起在 4-12a 执行，手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-13，0077）**：新增 0077（考试安排的范围节点核对当前已发布知识地图，specs/sie-exam-scope），只影响以后新录的安排，不依赖前端；随 0075、0076 一起在 4-12a 执行，手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-13，0078）**：新增 0078（读一场考试安排的范围节点，只授 BFF，specs/sie-exam-scope PR 3b），只加读函数、不依赖前端；随 0075–0077 一起在 4-12a 执行，手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-15，0079）**：新增 0079（删除二次确认的近期登录改查会话签发时间，只授 BFF，specs/b22-in-process-state PR 1），只加读函数；当前 BFF 镜像依赖它，执行之前删除确认一律出错（500）。迁移按顺序执行，只能随 0075–0078 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-16，0080）**：新增 0080（休息提醒计时落到会话表，两个函数只授 BFF，specs/b22-in-process-state PR 2），加两列、两个函数，不动已有数据；当前 BFF 镜像依赖它，执行之前提醒接口出错（前端不显示提醒条，其余照常）。只能随 0075–0079 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-16，0081）**：新增 0081（导出包暂存落到库表 `platform.export_package`，三个函数只授 BFF、保留期清理只授调度器，specs/b22-in-process-state PR 3），不动已有数据；当前 BFF 镜像的导出依赖它，执行之前导出出错；调度器的 `retention-purge` 也依赖它，执行之前该任务失败。只能随 0075–0080 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-16，0082）**：新增 0082（收回 BFF 对证据、作答、能力观测、错因、判分、判分维度 6 张表的读权限，specs/b17-guardian-evidence-scope），只收权限、不动数据；当前 BFF 镜像本来不读这几张表，执行前后行为不变，不受部署先后约束。随 0075–0081 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-16，0083）**：新增 0083（删除覆盖的已知缺口，specs/b16-erasure-coverage-gaps）：staff 七表加守卫、删除执行置空试用领取的学生键、验证码表进删除清单；不改应用代码，不受部署先后约束。迁移开头核对七张表没有非 staff 账号的行，有就中止。随 0075–0082 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-17，0084）**：新增 0084（档案页阻断记录守卫函数级关 JIT，specs/kge-profile-check-jit），只加函数级设置、不改函数体、授权与数据；不改应用代码，不受部署先后约束。随 0075–0083 一起在 4-12a 执行；手册 3.2、3.3、4.4 第 7 步与本清单同步。
   **再改（2026-12-17，0085）**：新增 0085（审核台两人审核，specs/b12-review-two-person；规格里写作 0084，0084 已被档案页守卫 JIT 占用）：草稿先提交审核，提交人不能签；非结构性一名、结构性两名不是提交人的 staff 批准。**不随 0075–0084 一起**：要等审核台新镜像上线、在职 staff 至少两名后单独执行（4-12b）；4-12a 改为带 `--to 0084`。手册 3.2、3.3、4.4 第 7、7a 步与本清单同步。
   **再改（2026-12-17，0086）**：新增 0086（模型路由接口核对计量，specs/b06-route-meter-check）：只新增一个只读函数，只授学习服务；学习服务镜像执行前照旧放行、执行后不用重启即核对。迁移按顺序执行，0086 排在 0085 之后，所以在 0085 之后单独执行（4-12c）；4-12b 与副本演练第三批改为带 `--to 0085`，副本演练改为四批。手册 3.2、3.3、4.4 第 7a、7b 步与本清单同步。
   **再改（2026-12-17，0087）**：新增 0087（能力观测与错因带证据等级，specs/b18-observation-evidence-level）：两张表各加一列可空的 `evidence_level`（只能 A、B 或空），列读权限只授洞察服务，不回填已有数据；学习服务镜像执行前照旧写（不带等级、启动告警一次），执行后要重启才写等级。排在 0086 之后单独执行（4-12d）；4-12c 与副本演练第四批改为带 `--to 0086`，副本演练改为五批。手册 3.2、3.3、4.4 第 7a、7b、7c 步与本清单同步。
   **再改（2026-12-18，0088）**：新增 0088（14 周岁以上学生本人的导出与删除，specs/b16-student-self-data-rights）：清单加导出受众列（三个家长主题只给家长），删除请求加发起人类型；本人导出、本人发起 / 确认 / 撤回删除、近期学生模式五个函数只授 BFF；家长一侧函数按新口径替换、签名与行为不变。当前 BFF 镜像不调用本人函数，不受部署先后约束；本人入口的 BFF 路由挂开关 `self_data_rights`，默认关。排在 0087 之后单独执行（4-12e）；4-12d 与副本演练第五批改为带 `--to 0087`，副本演练改为六批。手册 3.2、3.3、4.4 第 7c、7d 步与本清单同步。
   **再改（2026-12-18，0089）**：新增 0089（导出包加入原始作答，specs/b16-export-raw-answers）：清单两行登记导出主题 `attempts`、`responses`（作答记录与学生写的、选的、转写的原文，不含判分、系统处理记录与内部键），给导出构建的属主 authz 补授证据表学科、题目两列；导出构建函数不变，不改应用代码，不受部署先后约束。排在 0088 之后单独执行（4-12f）；4-12e 与副本演练第六批改为带 `--to 0088`，副本演练改为七批。手册 3.2、3.3、4.4 第 7d、7e 步与本清单同步。
   **再改（2026-12-19，0090）**：新增 0090（复测任务加原因 `slip_followup`，specs/t28-dispute-followups PR 1）：只换 `platform.retest_task.reason` 的 CHECK，不改权限与数据；学习服务只在 learning-internal 1.2.0 候选开关打开时建这类任务，staging 不开，不受部署先后约束。排在 0089 之后单独执行（4-12g）；4-12f 与副本演练第七批改为带 `--to 0089`，副本演练改为八批。手册 3.2、3.3、4.4 第 7e、7f 步与本清单同步。
   **再改（2026-12-20，0091）**：新增 0091（异议流转表加“验证低于判断所述”结案，specs/t28-dispute-followups PR 3）：`insight.dispute_step_allowed` 加一行、异议守卫按结论码核对判断状态，不改表、权限与数据；洞察服务遇到没有这一行的库只计数，不受部署先后约束。排在 0090 之后单独执行（4-12h）；4-12g 与副本演练第八批改为带 `--to 0090`，副本演练改为九批。手册 3.2、3.3、4.4 第 7f、7g 步与本清单同步。
   **再改（2026-12-22，0092）**：新增 0092（月度计划读时复核门槛，specs/monthly-plan-gate-recheck）：新增 `insight.monthly_live_node`（只授 authz），重定义学习计划过滤与家长视图，不改表与数据；staging 不开月度计划，不受部署先后约束。排在 0091 之后单独执行（4-12i）；4-12h 与副本演练第九批改为带 `--to 0091`，副本演练改为十批。手册 3.2、3.3、4.4 第 7g、7h 步与本清单同步。
   **再改（2026-12-25，0093）**：新增 0093（题目登记加题型，specs/t3b-formal-mode-gaps）：`platform.item` 加可空列 `item_type`，不改权限与已有数据。排在 0092 之后单独执行（4-12j），内容登记排在它之后；4-12i 与副本演练第十批改为带 `--to 0092`，副本演练改为十一批。手册 3.2、3.3、4.4 第 7h、7i 步与本清单同步。
   **再改（2026-12-25，0094）**：新增 0094（再练提示记录，specs/t5-tutoring 第二节）：新增个人层表 `platform.practice_hint`，不改已有的表与数据。排在 0093 之后单独执行（4-12k），执行后重启学习服务；4-12j 与副本演练第十一批改为带 `--to 0093`，副本演练改为十二批。手册 3.2、3.3、4.4 第 7i、7j 步与本清单同步。
   **再改（2026-12-26，0095）**：新增 0095（转介记录，specs/t6-referral-record）：新增个人层表 `platform.referral_notice` 与 staff 权限 `referral_followup`，不改已有的表与数据。排在 0094 之后单独执行（4-12l），不用重启；4-12k 与副本演练第十二批改为带 `--to 0094`，副本演练改为十三批。手册 3.2、3.3、4.4 第 7j、7k 步与本清单同步。
3. ~~判断模板登记没有写进手册~~ **已补（2026-12-03）**：手册 3.3 第 4 步写明为什么只能由高权限账号登记、要登记哪五个、各列怎么填、结论文本检查、登记与核对命令、
   以后怎么改版本，以及 BFF `shell.json` 白名单（3-15）。还缺的是人：首批模板文案与可见范围上限（3-14）。
4. ~~讲评课票据密钥与 0064 的顺序~~ **已消解**：D2 定为一次到 0064，清单里的讲评课票据密钥照原样保留。
5. ~~不部署知识服务时学习服务起不来~~ **已在手册处理（2026-12-03，D3）**：仓库清单照旧保留知识服务（目标拓扑，部署测试按它核对）；
   首次部署的差异都在部署副本里做（删学习服务的两行、不拆 `20-knowledge.yaml`），手册 4.0、4.1、4.3、4.4 与第 6 节第 8 项同步。
