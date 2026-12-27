# staging 首次部署与走查手册（LT-01 至 LT-05 串联）

适用：阿里云华北 2（北京）境内 staging 的**第一次**全量部署与上线前走查（specs/launch-test-2026；LT-01 部署打包、LT-02 模型供应商、
LT-03 云与镜像、LT-04 learning-internal v1 与迁移 0058、LT-05 可观测性）。以后的日常发布、演练与回滚仍按本目录其他手册。

**谁来做**（LT-03 决定记录第 7 条，2026-10-24）：
- Claude 会话只做 Terraform：用户在云环境设置里放行域名、以环境变量配置专用 RAM 子账号凭据（Claude 不读取、不打印其值）。
  **每一次 apply 之前，Claude 贴出 plan 摘要（资源增删改数量、计费类资源与预估费用口径），经用户逐次确认后才执行**；不执行 destroy
  （须另行确认）；状态只在 OSS 远程后端（私有、版本控制、OSS 完全托管加密）并加锁，不落仓库、不落会话临时目录。
- 其余步骤（VPC 内的数据库、集群、凭据、控制台开通与计费）**由人执行**：一人操作、一人复核关键输出，变更记录留痕（时间、操作人、复核人、结果），
  记录里不写学生数据、不写凭据。
- 全部 `<…>` 是由人填写的占位；本手册与仓库里**没有任何真实值**（账号 ID、地址、实例名、凭据、证书、手机号）。

**必停项**（CLAUDE.md）：执行迁移（第 3 节）、RLS 与权限、计量、契约、新增第三方服务、模型供应商开通——每一项都须人批准后再做，Claude 不代为执行。

**总顺序**：第 0 节准备 → 第 1 节 Terraform 分四阶段 apply → 第 2 节镜像 → 第 3 节数据库（副本演练 → 主实例迁移，首次到 0074，0058 先于学习服务）→
第 4 节 k8s 按依赖部署 → 第 5 节开关与内容逐项解除 pending → 第 6 节走查 → 第 7 节回滚口径（任一步失败时）。

---

## 0. 前置：用户侧准备

### 0.1 两类身份（RAM）
| 身份 | 用途 | 凭据形态 |
|---|---|---|
| Terraform 子账号 `<Terraform RAM 用户>` | Claude 会话执行 init / plan / apply；读写状态桶与锁表 | 环境变量（见 0.5），由用户在云环境设置里配置；建议改为扮演 `<Terraform RAM 角色>` 取 STS 临时凭据 |
| 运维人员 `<运维 RAM 用户>` | 跳板上的 psql、kubectl、控制台操作 | 扮演运维角色取临时凭据，不落盘、不进命令历史（`HISTCONTROL=ignorespace`） |

**Terraform 子账号的最小权限策略清单**（由人在 RAM 控制台写成自定义策略，第二人审阅后挂载；动作逐个列出，只读的查询类动作可按产品前缀放行，
资源尽量限定到 `cn-beijing` 与占位资源名；写类动作不用通配符 `*`——与 `deploy/iac/check_iac.py` 规则 R19 口径不同：R19 管 IaC 里建的策略（动作与资源都不用 `*`），本节的子账号策略里，不支持资源级授权的动作只能写 `Resource: "*"`）。
策略草案已写成 JSON（占位名替换后粘贴进 RAM 控制台，三条分别建自定义策略，挂给子账号（走 STS 时挂给 `<Terraform RAM 角色>`，见本节末）；动作名以控制台校验为准，报“无效操作”的逐个核实后改草案；`deploy/tests/test_ram_policies.py` 静态核对）：`ram/terraform-allow-infra.json`（网络、ECS、ACK、负载均衡、服务角色 PassRole）、`ram/terraform-allow-data.json`（RDS、OSS 业务桶与状态桶、锁表、日志、ACR、云防火墙；KMS 与 RAM 只读）、`ram/terraform-deny.json`（删除 / 释放、全部 RAM 写动作、读日志正文 / 镜像仓库登录凭据 / kubeconfig / 实例自定义数据 / 数据库日志与备份下载、公网连接、桶策略与 CORS、账号级阻止公共访问的修改）。状态桶用 OSS 完全托管加密（AES256，LT-03 决定记录第 12 条），子账号不需要也不授任何 KMS 解密动作（Decrypt、GenerateDataKey 显式拒绝）。下表是各产品的动作类别：

| 产品（RAM 动作前缀） | 允许的动作类别 | 对应 IaC 文件 |
|---|---|---|
| 专有网络 `vpc:` | VPC、交换机、NAT 网关、SNAT 条目、EIP 申请与绑定、网关终端节点与路由表挂载的创建 / 查询 / 修改 / 打标签 | `network.tf`、`oss.tf` |
| 云服务器 `ecs:` | 安全组与安全组规则的创建 / 查询 / 修改；密钥对查询（只读）；节点所需的实例与云盘查询 | `network.tf`、`ack.tf` |
| 容器服务 `cs:` | 托管集群与节点池的创建 / 查询 / 修改、组件安装与查询 | `ack.tf` |
| 云数据库 `rds:` | 实例创建 / 查询 / 修改、SSL 与 pg_hba 设置、白名单、备份策略 | `rds.tf` |
| 对象存储 `oss:` | 账号级 `ListBuckets`（provider 建桶前查重名，只返回桶名；单独一条 Statement）；业务桶的创建与 ACL、阻止公共访问、版本控制、加密、生命周期；**状态桶**的对象读写（GetObject、PutObject、ListObjects，只限状态桶与 `<状态前缀>`） | `oss.tf`、0.2 |
| 表格存储 `ots:` | 锁表的行读写（GetRow、PutRow、UpdateRow、DeleteRow——锁释放需要删行，只限锁表）与表查询 | 0.2 |
| 容器镜像服务 `cr:` | 企业版实例、命名空间、仓库、VPC 访问端点的创建 / 查询 | `acr.tf` |
| 云防火墙 `yundun-cloudfirewall:` 或 `cloudfw:`（以控制台为准） | NAT 边界访问控制策略的创建 / 查询 / 修改 | `egress.tf` |
| 日志服务 `log:` | Project、日志库、索引的创建 / 查询 / 修改 | `sls.tf` |
| 密钥管理 `kms:` | **不授任何动作**（IaC 已没有 KMS 资源与数据源，安全审查 S4）；现阶段不买 KMS 实例、IaC 不含自建密钥（LT-03 决定记录第 14、15 条），不授任何写动作；Decrypt、GenerateDataKey、GetSecretValue 显式拒绝 | — |
| 访问控制 `ram:` | **只读**（Get / List 类，plan 刷新状态用）与容器服务、RDS 加密服务角色的 PassRole；**不给任何写动作**（安全审查 B1：能建策略与角色就能给自己提权）——`kms.tf` 的 `secret_reader` 策略、角色与挂载由人用管理员身份在阶段 R apply | `ack.tf`；`kms.tf` 见阶段 R |
| 安全令牌 `sts:` | 不授：GetCallerIdentity（`data.alicloud_account.current` 取账号 ID）不需要 RAM 授权。扮演 `<Terraform RAM 角色>` 时，AssumeRole 只授给该角色的精确 ARN（不挂系统策略 AliyunSTSAssumeRoleAccess） | `providers.tf` |
| 计费 `bss:` / `bssapi:` | **不授**：下单接口能买任何产品；ACR 企业版实例（包年包月）在阶段 B' 由人用管理员身份 apply，云防火墙由人在控制台购买 | `acr.tf` |

另加一条**显式拒绝**（防止误删，与“不执行 destroy”一致）：各产品的删除 / 释放类动作（例如释放 RDS 实例、删除集群、删除桶、计划删除 KMS 密钥、
删除日志 Project、删除 ACR 实例），以及 `ram:` 的创建用户、创建 AccessKey、给用户挂策略（防止提权）。若某次 plan 里的“修改”需要先删后建，
apply 会被这条拒绝挡下——这正是要停下来由人决定的情形。
一次性授权与账号级设置（由主账号在控制台完成；首次阶段 B apply 时实际撞到的：RDS 的服务关联角色（`ServiceLinkedRole.NotExist`）、日志服务未开通（`AccountNotExist`）；草案拒绝了 `ram:CreateServiceLinkedRole` 与账号级阻止公共访问的修改）：容器服务的服务角色；RDS 云盘加密（AliyunRDSInstanceEncryptionDefaultRole）与 ECS 云盘加密的服务角色；NAT 网关、ACR VPC 端点、云防火墙首次使用时的服务关联角色；**OSS 账号级阻止公共访问开启**（安全审查 B3：即使桶级设置被改，桶也不能公开）。
集群建好后（阶段 C 验收后）由人在 ACK 授权管理里收回 Terraform 身份自动获得的集群 RBAC（建集群的身份默认是 cluster-admin），并核实草案已拒绝取 kubeconfig。
走 STS 时：三条策略挂给 `<Terraform RAM 角色>`，子账号只有扮演该角色的权限；状态桶不配桶策略，不需改动。

### 0.2 状态桶与锁表（Terraform 远程后端的引导，由人在控制台创建；不在本目录的 Terraform 里）
状态桶必须先于第一次 `terraform init` 存在（鸡生蛋问题），所以由人手工创建，**不**交给本目录的 Terraform 管理：
1. OSS 状态桶 `<状态桶名>`：地域 cn-beijing、私有 ACL、阻止公共访问、**版本控制开启**、服务端加密选 **OSS 完全托管**（AES256；不用 KMS，免买 KMS 实例，LT-03 决定记录第 12 条）、
   不配公共读与 CORS、不配会删除当前版本的生命周期规则（历史版本可设保留期）；不配 Bucket 授权策略（子账号的访问已由 RAM 策略限定到本桶与 `<状态前缀>/`，桶策略只会多一处要维护的授权；子账号也被拒绝改桶策略）；开访问日志。
2. 表格存储实例 `<OTS 实例名>`（cn-beijing）与锁表 `<锁表名>`：主键只有一列 `LockID`（字符串）；实例的网络访问须允许 Claude 会话所在出口
   （公网访问），并用 RAM 策略只放行 `<Terraform RAM 用户>`。
3. 第二人核对：桶为私有且版本控制已开、加密为 OSS 完全托管、锁表主键正确；把桶名、前缀、锁表名写进变更记录（不进仓库）。

### 0.3 需放行的域名（由用户在 Claude 会话的云环境设置里配置；以 provider 实际访问为准，首次 plan 被拦时按报错补）
- OpenTofu（LT-03 决定记录第 10 条）：`registry.opentofu.org`；`tofu` 二进制与 aliyun/alicloud provider 的下载跳转地址（`github.com` 发布地址与
  `objects.githubusercontent.com`，可能还有 `release-assets.githubusercontent.com`，以下载时的跳转为准）。初始化脚本直接下载锁定版本的发布包并核对校验和，不用 `get.opentofu.org` 安装脚本。不放行 `registry.terraform.io`、`releases.hashicorp.com`。版本检查关闭（`CHECKPOINT_DISABLE=1`）。
- 阿里云 OpenAPI（华北 2）：VPC、ECS、ACK（cs）、RDS、KMS、RAM、STS、OSS（含状态桶与业务桶的 `cn-beijing` 端点）、表格存储（`<OTS 实例名>`
  的 `cn-beijing` 端点）、ACR（cr）、云防火墙、日志服务（`cn-beijing` 端点与 `<日志 Project>` 子域）、负载均衡（slb）、计费（bss）、端点发现（location）。
- 不放行其他公网目的地；模型供应商主机名属于学习服务 Pod 的出网（第 5 节），与 Claude 会话无关。

### 0.4 计费类资源清单（apply 前由人确认计费；**包年包月**须先在控制台确认时长与续费方式）
| 资源 | 计费方式 | 何时产生 | 提醒 |
|---|---|---|---|
| ACR 企业版（控制台下单，不进 IaC） | **包年包月**（1 个月、手动续费） | 第 1 节阶段 B | apply 即下单、不可按量退订；规格缺省 Advanced（待人核实） |
| 云防火墙（含 NAT 边界防火墙） | **包年包月**（不在 Terraform 里，由人在控制台购买并为 NAT 网关开启） | 第 1 节阶段 D 之前 | 没开时 SNAT 不建（`nat_firewall_confirmed`） |
| RDS PostgreSQL 16 高可用（`alicloud_db_instance.main`） | 按量（Postpaid） | 阶段 B | 副本演练每次另起一个按量实例，用完即释放 |
| ACK Pro 集群管理费 + 节点 ECS + 系统盘 | 按量 | 阶段 C | `node_count` 缺省 2 |
| 内网负载均衡（web Service 由 ACK 创建，`slb.s1.small`） | 按量 | 第 4 节 | |
| NAT 网关（Enhanced，PayAsYouGo）+ EIP（PayByTraffic，10 Mbps） | 按量 | 阶段 D | |
| 云盘（ESSD，PVC 2 × 20Gi） | 按量 | 第 4 节 | 存储类回收策略 Retain：删 PVC 不删盘，盘仍计费 |
| OSS（业务桶、状态桶）、SLS、OOS 加密参数（应用凭据，是否收费待人核实）、表格存储、ARMS 托管 Prometheus | 按量 | 第 0 节起 | ARMS 与 SLS 为新增云服务（必停，LT-05 决定记录第 1 条） |

预估费用由执行者按阿里云价格计算器或各产品询价结果写进 plan 摘要，注明口径（规格、时长、日期）；金额以控制台下单页为准。

### 0.5 需配置的环境变量（**只写名字，不写值**；值只在运行环境与 OOS 加密参数里）
| 在哪里 | 变量名 | 说明 |
|---|---|---|
| Claude 会话（Terraform） | `ALICLOUD_ACCESS_KEY`、`ALICLOUD_SECRET_KEY`、`ALICLOUD_SECURITY_TOKEN`（STS 时） | provider 与 OSS 后端都认这组名字；新名字 `ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`、`ALIBABA_CLOUD_SECURITY_TOKEN` 后端是否认以所用 OpenTofu 版本文档为准，**两组不混用** |
| Claude 会话（Terraform） | `TF_DATA_DIR`、`TF_IN_AUTOMATION`、`TF_INPUT`、`CHECKPOINT_DISABLE` | `TF_DATA_DIR` 指向 `<计划目录>/.terraform`，让后端缓存与 provider 不落仓库 |
| 有工具的校验机 | `IAC_PLUGIN_DIR`、`CONTRACT_STRICT` | `make iac-validate` 的 provider 离线目录与严格模式 |
| 云效 Flow（镜像） | `ACR_REGISTRY`、`PYTHON_IMAGE`、`NODE_IMAGE`、`IMAGE_TAG`、`TRIVY_DB_REPOSITORY`、`TRIVY_JAVA_DB_REPOSITORY`、`SIGN_MODE`、`COSIGN_KEY_REF`、`COSIGN_PUB_REF`、`COSIGN_PASSWORD` | 前九个见 `deploy/ci/pipeline.sh`；`COSIGN_PASSWORD` 是 cosign 约定的私钥口令变量（只由 CI 注入，不打印） |
| 运维跳板（数据库） | `PRIMARY_DSN`、`REPLICA_DSN`、`PGPASSFILE`、`HISTCONTROL` | 主 / 副分开放，同一会话不同时设两个；连接串不带口令，口令只在 `PGPASSFILE`（0600） |
| 有凭据的 staging 执行环境（模型冒烟） | `SMOKE_ENV`、`MAX_CALLS` | `make model-smoke` 的参数（第 5 节） |
| 集群里各服务 | 见 `deploy/config/env-inventory.yaml` | 密钥类只经 `secretKeyRef`（第 4.1 节的 Secret 表），开关类取值见 `deploy/flags/staging.yaml` |

### 0.6 开工前的阻断项（不解决不进入第 1 节阶段 A）
1. **`nat_firewall_confirmed`（已解决，LT-03 决定记录第 8 条，2026-10-24）**：变量是 bool、没有缺省值（必须显式给出），不再有变量级 `== true`
   校验（`check_iac.py` 规则 R11 核对）；每条 SNAT 仍以 `var.nat_firewall_confirmed` 为前置条件。阶段 A–C 与 D1 一律传
   `-var nat_firewall_confirmed=false`（SNAT 不在 `-target` 里，出网保持不通）；D2 之前由人在控制台为 NAT 网关开启 NAT 边界防火墙、
   第二人核实后才传 `true`。
2. 许可证（已解决，LT-03 决定记录第 10 条，2026-10-27）：用 OpenTofu（MPL-2.0），不用 Terraform（BSL 1.1）。本手册命令里的 `terraform` 一律换成 `tofu`，
   子命令与参数相同；`make iac-validate` 自动识别 `tofu`。必填变量可用 `TF_VAR_<变量名>` 环境变量给出（列表写 JSON），此时 plan 不带 `-var-file`。
3. 包年包月与新增云服务（ACR 企业版、云防火墙、ARMS、SLS）已由人确认计费并开通。
4. `terraform.tfvars` 必填项已由人准备好（放 `<计划目录>`，不进仓库）：`k8s_version`、`node_key_pair_name`、`oss_bucket_name`、`office_vpn_cidrs`、
   `cloud_service_endpoint_cidrs`（只在 100.64.0.0/10 里、不宽于 /24）、`model_egress_fqdns`（供应商未开通时为空列表）、`nat_firewall_confirmed`、`rds_disk_encryption`（建 RDS 实例那一次传 deferred，之后一律传 ServiceKey，见阶段 B-enc）、`acr_instance_id`（B' 由人下单后填写）、`arms_prometheus_enabled`（阶段 D 之前 false）。
5. **OSS 账号级阻止公共访问已由主账号开启、第二人核实**（安全审查 B3：子账号能改桶级阻止公共访问与 ACL，桶不被公开全靠这一层）；0.1 节末的一次性授权已完成；`deploy/runbooks/ram/` 三条策略已替换占位名、在 RAM 控制台校验动作名后挂载。

---

## 1. Terraform（Claude 会话执行；每次 apply 前逐次确认）

### 1.1 版本锁定与工作目录
- 版本：用 OpenTofu 1.x（锁定到具体小版本，由初始化脚本安装）；`versions.tf` 要求 `>= 1.6.0, < 2.0.0`、provider `aliyun/alicloud ~> 1.230`；首次 init 生成的 `.terraform.lock.hcl`（只含 provider 摘要）
  由人另起 PR 提交到 `deploy/iac/alicloud/`，之后每次 init 都带 `-lockfile=readonly`。
- `<计划目录>`：仓库与会话临时目录**之外**的专用目录（0700），放 `backend.hcl`、`staging.tfvars`、`.terraform/`（经 `TF_DATA_DIR`）与计划文件；
  计划文件含状态快照，apply 后即删，不提交、不上传。命令里的 `<计划目录>` 一律写绝对路径（`-chdir` 会改变相对路径的基准）。

### 1.2 init（远程后端，`-backend-config` 参数清单）
`backend "oss" {}` 是部分配置，参数在 init 时给出（写在 `<计划目录>/backend.hcl`，不提交）：

| 参数 | 取值 |
|---|---|
| `bucket` | `<状态桶名>` |
| `prefix` | `<状态前缀>`（例如按环境区分的目录名） |
| `key` | `<状态文件名>` |
| `region` | `cn-beijing` |
| `tablestore_endpoint` | `https://<OTS 实例名>.cn-beijing.ots.aliyuncs.com` |
| `tablestore_table` | `<锁表名>` |
| `encrypt` | `true`（后端自身的服务端加密；另有状态桶的缺省加密 OSS 完全托管，见 0.2） |
| `acl` | `private` |

```
export TF_DATA_DIR=<计划目录>/.terraform TF_IN_AUTOMATION=1 TF_INPUT=0 CHECKPOINT_DISABLE=1
terraform -chdir=deploy/iac/alicloud init -input=false -backend-config=<计划目录>/backend.hcl
# 锁文件提交后：terraform -chdir=deploy/iac/alicloud init -input=false -lockfile=readonly -backend-config=<计划目录>/backend.hcl
terraform -chdir=deploy/iac/alicloud state list
# 首次应为空；不用会打印属性值的 state show / state pull
```

### 1.3 validate 与静态检查（全部通过才能 plan）
```
terraform -chdir=deploy/iac/alicloud fmt -check -recursive
terraform -chdir=deploy/iac/alicloud validate -no-color
python3 -I deploy/iac/check_iac.py deploy/iac/alicloud
make iac-validate IAC_PLUGIN_DIR=<provider 离线目录> CONTRACT_STRICT=1
make deploy-check
```
- `make iac-validate`（`deploy/scripts/iac-validate.sh`）在临时副本里 `init -backend=false` + `validate`，再跑 tflint、checkov（`--skip-download`）、tfsec；
  provider 离线目录用 `terraform -chdir=deploy/iac/alicloud providers mirror <provider 离线目录>` 准备一次。严格模式下缺工具即失败。
- validate 报的属性名问题（provider 版本差异：云防火墙 NAT 边界策略、节点池加密参数、`tags`、RDS 的 `pg_hba_conf` 等）改 IaC 属于另一次变更，
  改完重跑本节，**不在 plan 阶段临时绕过**。

### 1.4 plan（总是 `-out`）与审阅清单
```
terraform -chdir=deploy/iac/alicloud plan -input=false -lock=true -var-file=<计划目录>/staging.tfvars -out=<计划目录>/<阶段>.tfplan <本阶段的 -target 列表>
terraform -chdir=deploy/iac/alicloud show -no-color <计划目录>/<阶段>.tfplan
terraform -chdir=deploy/iac/alicloud show -json <计划目录>/<阶段>.tfplan | python3 -I -c 'import json,sys,collections; p=json.load(sys.stdin); rc=[r for r in p.get("resource_changes",[]) if r["change"]["actions"]!=["no-op"]]; [print("/".join(r["change"]["actions"]), r["address"]) for r in rc]; print(dict(collections.Counter("/".join(r["change"]["actions"]) for r in rc)))'
# 最后一条只打印动作与资源地址、按动作计数，不打印任何属性值
```
**plan 摘要（Claude 每次 apply 前贴给用户，用户逐次确认）必须列出**：
1. **新增 / 修改 / 删除数量**（`Plan: <n> to add, <n> to change, <n> to destroy` 与上面的按动作计数一致）；**删除数必须为 0**，出现 `delete`、
   `delete/create`、`create/delete`（替换）一律停下，不 apply（RDS、OSS、ACK 都开了删除保护，见 `rollback.md` 第 4 节）。
2. **包年包月或按量计费资源**：逐个列出本次新增的计费类资源（对照 0.4 表）与预估费用口径；包年包月资源不在子账号的计划里（ACR 企业版由人在控制台下单）。
3. **安全组与出网规则**：`alicloud_security_group_rule.*` 的方向、协议、端口、网段与优先级——入方向只收 VPC；出方向只有 VPC、内网 DNS 53、元数据 80、
   `cloud_service_endpoint_cidrs` 的 443、公网 443；100.64.0.0/10 与 169.254.0.0/16 的拒绝排在公网 443 之前，全拒绝在最后；
   云防火墙访问控制只放行 `model_egress_fqdns` 的 TCP 443、最后一条拒绝其余；SNAT 只在访问控制之后。
4. **公网暴露检查**：没有 `alicloud_forward_entry`（DNAT）、没有 RDS 外网连接、没有公网负载均衡、ACK `slb_internet_enabled = false`、节点无公网带宽、
   EIP 只绑 NAT、OSS 私有且阻止公共访问、ACR 没有公网访问入口。
5. **会造成破坏或暴露的“修改”**（草案没有拒绝、靠这里核对）：OSS 生命周期规则（不得有删除当前版本的过期规则）与版本控制（不得暂停）、日志库留存（不低于 180 天）、RDS 备份保留期、任何删除保护被关闭、EIP 只绑 NAT 网关、ACK 不开公网 API Server。
6. **加密与 RAM 变更**：RDS `encryption_key`（阶段 B 建实例时为空，B-enc 改为 `ServiceKey`，之后不得变回）、OSS `sse_algorithm = AES256`、节点系统盘 `system_disk_encrypted = true`、ACK `disable_encryption = true`（LT-03 决定记录第 15 条）；计划里出现 `alicloud_kms_*` 一律停下；`alicloud_ram_policy.secret_reader` 的动作与资源逐个列出（只有 `oos:GetSecretParameter`、11 个加密参数名）、
   `alicloud_ram_role.secret_reader` 的信任主体只是 `kube-system:ack-secret-manager`（RAM 资源只在阶段 R 由人 apply；Claude 的计划里出现 RAM 写变更一律停下）。
7. 其他：地域与可用区全部 cn-beijing；标签齐全（R08）；本阶段之外的资源没有出现在计划里。

### 1.5 apply（只用已审阅的计划文件）
```
terraform -chdir=deploy/iac/alicloud apply -input=false <计划目录>/<阶段>.tfplan
```
- 只 apply 用户刚确认过的那个计划文件；不用不带计划文件的 apply、不加自动批准参数；计划过期（状态已变）报错时重新 plan、重新确认。
- apply 后删除该计划文件；`terraform output` 的标识与内网地址只给人填部署配置，不进仓库、不贴进 PR。

### 1.6 分阶段 apply 与每阶段验收（阶段之间都要过 1.4 的审阅与确认）
`-target` 只用于首次分阶段创建；全部阶段完成后必须做一次**不带 `-target`** 的 plan，结果应为 `No changes`。

**阶段 A：网络**（现阶段不买 KMS 实例，IaC 不含自建密钥，LT-03 决定记录第 14、15 条）
```
-target=alicloud_vpc.main -target=alicloud_vswitch.node -target=alicloud_vswitch.pod -target=alicloud_vswitch.db
-target=alicloud_security_group.nodes -target=alicloud_security_group_rule.ingress_vpc -target=alicloud_security_group_rule.egress_vpc
-target=alicloud_security_group_rule.egress_dns_udp_136 -target=alicloud_security_group_rule.egress_dns_tcp_136
-target=alicloud_security_group_rule.egress_dns_udp_138 -target=alicloud_security_group_rule.egress_dns_tcp_138
-target=alicloud_security_group_rule.egress_metadata -target=alicloud_security_group_rule.egress_cloud_endpoints
-target=alicloud_security_group_rule.egress_deny_cloud_internal -target=alicloud_security_group_rule.egress_deny_link_local
-target=alicloud_security_group_rule.egress_https -target=alicloud_security_group_rule.egress_deny_rest
-target=alicloud_slb_acl.office_vpn -target=alicloud_slb_acl_entry_attachment.office_vpn
```
验收（控制台或只读查询，第二人复核）：VPC 网段 10.20.0.0/16，六个交换机分在两个可用区；安全组为普通安全组、组内互通 Drop，规则与优先级同 1.4 第 3 条；
访问控制列表只含 `office_vpn_cidrs`；计划里没有任何 `alicloud_kms_*` 资源。

**KMS（暂缓；LT-03 决定记录第 14、15 条）**：现阶段不买 KMS 实例，IaC 已不含自建密钥；RDS 云盘、节点盘与云盘存储类用各产品的服务密钥，OSS 用 AES256，
ACK Secret 不做信封加密，应用凭据放 OOS 加密参数（`specs/launch-lt03-cloud-staging/kms-alternatives.md`）。买实例后另起变更：加回自建密钥、
子账号临时挂回 KMS 写动作（apply 后撤掉）、在已有集群上开启 Secret 落盘加密、RDS 换自建密钥，再评估凭据切回凭据管家。

**阶段 B：RDS / OSS / ACR / SLS**
```
-target=alicloud_db_instance.main -target=alicloud_db_backup_policy.main
# B-enc：RDS 建好后紧接着单独一次 plan / apply（目标同上一行的 RDS 实例），只把 rds_disk_encryption 由 deferred 改为 ServiceKey
# （PostgreSQL 创建时不收服务密钥，LT-03 决定记录第 15 条）；计划里只应有 alicloud_db_instance.main 一处修改（encryption_key → ServiceKey），
# 此时库里没有数据。之后每次 plan 都传 ServiceKey（ACK 集群以此为前置条件，传 deferred 时阶段 C 起的 plan 直接失败）。
# B-enc 调用 rds:ModifyDBInstanceConfig（ConfigName=encryptionKey；provider 1.294.0 源码核实，已在数据策略里）；其他权限不足按报错逐个补、过测试，不放宽成 rds:Modify*；
# 若计划显示 RDS 要替换（delete/create），按 1.4 第 1 条停下
# 前置（主账号一次性）：RDS 访问 KMS 的授权角色 AliyunRDSInstanceEncryptionDefaultRole（缺了报 KmsServiceLinkedRoleNotGranted）。
# 首次部署时 ModifyDBInstanceConfig 报 500 InternalError，改由人在控制台“数据安全性 → 云盘加密”选服务密钥开启，之后 plan 为 No changes（provider 对已加密实例的 ServiceKey 不报差异）
-target=alicloud_oss_bucket.main -target=alicloud_oss_bucket_acl.main -target=alicloud_oss_bucket_public_access_block.main
-target=alicloud_vpc_gateway_endpoint.oss -target=alicloud_vpc_gateway_endpoint_route_table_attachment.oss
-target=alicloud_log_project.main -target=alicloud_log_store.app -target=alicloud_log_store_index.app -target=alicloud_log_store.audit
# B'：ACR 企业版实例（包年包月、下单即扣费）由人用管理员身份在控制台下单，不进 IaC（LT-03 决定记录第 16 条：provider 读实例要调计费查询，
# 子账号不碰计费接口）：华北 2、高级版、1 个月、手动续费、实例名 <名前缀>-staging；把实例 ID（cri-…）填进 tfvars 的 acr_instance_id
# B2：ACR 命名空间、仓库、VPC 端点（Claude 会话，B' 之后）
# 前置（主账号一次性）：ACR 访问云解析 PrivateZone 的服务关联角色（VPC 端点自动建内网解析要用；缺了报“不允许创建访问客户 PrivateZone 的服务关联角色”）
-target=alicloud_cr_ee_namespace.main -target=alicloud_cr_ee_repo.images -target=alicloud_cr_vpc_endpoint_linked_vpc.main
```
验收：RDS 只有内网地址、白名单只 VPC 网段、SSL 开启、pg_hba 只有 hostssl、每日备份 + 日志备份（PITR）、删除保护、云盘加密已开启（服务密钥，B-enc 之后）；OSS 私有、阻止公共访问、
版本控制、服务端加密 AES256、三条生命周期、网关终端节点策略只放本桶；ACR 实例运行中（控制台核对规格与手动续费）、命名空间私有、12 个私有仓库、VPC 端点已关联；SLS 的 `app` 与 `audit`
日志库留存 180 天、服务端加密、`app` 只建白名单字段索引、没有全文索引。
另核：OSS 账号级阻止公共访问仍开启；子账号策略里没有任何计费下单权限（`bss:` / `bssapi:`）。

**阶段 C：ACK**（`arms_prometheus_enabled = false`：没有 NAT 时连不上 ARMS 公网端点，组件先不装，LT-03 决定记录第 17 条；集群以 `rds_disk_encryption = ServiceKey` 为前置条件）
```
-target=alicloud_cs_managed_kubernetes.main -target=alicloud_cs_kubernetes_node_pool.default
```
前置：容器服务的云资源访问授权（主账号）；子账号有 `cs:CheckControlPlaneLogEnable`（provider 读集群时调用，provider 1.294.0 源码核实）。
验收：API Server 只有内网地址；Terway 且 NetworkPolicy 生效；组件含 `logtail-ds`、`ack-secret-manager`（`arms-prometheus` 到阶段 D 之后再装），nginx-ingress 禁用；
状态里 `certificate_authority` 为空（`skip_set_certificate_authority = true`）；Secret 落盘
未做 KMS 信封加密（`disable_encryption`，决定记录第 15 条）；RRSA 开启；节点池节点 Ready、无公网地址、系统盘加密（ECS 服务密钥）。**此时还没有 SNAT**：节点初始化与组件镜像拉取若需要公网而失败，
停下由人决定（不临时放开出网）。

**阶段 R：RAM（由人用管理员身份执行，不在 Claude 会话里；阶段 C 之后，因为角色信任集群的 OIDC）**
运维管理员在跳板上用自己的临时凭据、同一个状态后端执行（Terraform 子账号没有 RAM 写权限）：
```
tofu -chdir=deploy/iac/alicloud plan -input=false -lock=true -out=<计划目录>/R.tfplan -target=alicloud_ram_policy.secret_reader -target=alicloud_ram_role.secret_reader -target=alicloud_ram_role_policy_attachment.secret_reader
```
第二人审阅策略文档（只有 `oos:GetSecretParameter`、只列 11 个加密参数名、没有 KMS 动作）与信任策略（只信任本集群 OIDC 的 `kube-system:ack-secret-manager`）后再 apply；之后这三个资源的任何变更都走同一流程。
首次同步若报还需要 KMS 等动作：只能改 `kms.tf` 后按本阶段由人 apply（补的动作逐个列资源，不用 `Resource: "*"`），不在 RAM 控制台手工加。
验收：RAM 策略只列 11 个加密参数名；角色信任主体正确；ack-secret-manager 能同步 Secret。

**阶段 D：防火墙与 NAT**（分两步；供应商主机名未定时可推迟到第 5 节 `model_provider` 解除时再做——staging 其余部分不依赖公网出网）
```
# D1：NAT 网关与 EIP（Claude 会话）
-target=alicloud_nat_gateway.main -target=alicloud_eip_address.nat
# D1'：EIP 绑定（由人用管理员身份执行，同阶段 R 的做法；子账号没有 AssociateEipAddress，防止把 EIP 绑到节点上暴露公网）
-target=alicloud_eip_association.nat
# 由人：在云防火墙控制台为这台 NAT 网关开启 NAT 边界防火墙，第二人核实后才把 nat_firewall_confirmed 设为 true（见 0.6 第 1 条）
# D2：访问控制与 SNAT（之后另起一次 plan 把 arms_prometheus_enabled 改 true，装 ARMS 采集组件）
-target=alicloud_cloud_firewall_nat_firewall_control_policy.model_vendor -target=alicloud_cloud_firewall_nat_firewall_control_policy.deny_rest
-target=alicloud_snat_entry.node -target=alicloud_snat_entry.pod
```
验收：没有 DNAT 条目；EIP 只绑 NAT；NAT 边界防火墙开启；访问控制顺序为各供应商主机名（1…n）后接“拒绝其余”；四条 SNAT。出网核对放到第 6 节。

**收尾**：全部阶段验收后，由人从子账号上撤掉两条允许策略里的写类语句（只留查询类与状态桶、锁表的读写，供以后 plan 核对漂移；以后的变更再按需临时挂回、用完即撤；LT-03 决定记录第 11 条）。不带 `-target` 的 plan 必须是 `No changes`；`terraform -chdir=deploy/iac/alicloud state list` 的资源与 `*.tf` 一致；状态桶里出现新版本、锁表无残留锁。

---

## 2. 镜像（云效 Flow 私有构建机，由人触发；`deploy/ci/README.md`）
1. 由人把上游基础镜像同步到 ACR 的 `starbuddy-base-python` / `starbuddy-base-node` 并记下摘要；把 trivy 漏洞库同步到 ACR。
2. **首次部署不加签（核对表 D7，2026-12-04 用户定）**：触发时由人把 `SIGN_MODE` 设为 `none`，`COSIGN_KEY_REF`、`COSIGN_PUB_REF`、`COSIGN_PASSWORD` 不填，
   不生成密钥对；ACK 容器安全策略只限定“staging 命名空间只运行本 ACR 实例的镜像”，**不配验签**（否则未签名镜像起不来）。
   **真实家庭数据进入前必须补上**（与 `kms_instance` 同时解除）：由人生成 cosign 密钥对，定私钥存放（不买 KMS 实例期间凭据管家不可用；构建时挂载为 `COSIGN_KEY_REF`，
   口令经 `COSIGN_PASSWORD` 注入），公钥文件为 `COSIGN_PUB_REF`，同一把公钥配进 ACK 容器安全策略（只运行本 ACR 实例、带有效签名的镜像），
   以 `SIGN_MODE=cosign` 重新构建并按新摘要重新部署。
3. 在云效导入 `deploy/ci/flow.yaml`（字段以云效文档为准），填变量（0.5 表），**只手动触发**；流水线执行 `bash deploy/ci/pipeline.sh`：
   构建 → 运行用户 10001 与健康检查核对 → SBOM（syft）→ 扫描（trivy，高危 / 严重或密钥即失败）→ 推送 → cosign 签名与 SBOM 证明 → 本地公钥验签
   （`SIGN_MODE=none` 时跳过最后两步，日志有警告，制品多一个 `dist/UNSIGNED`）。
4. 验收：流水线通过；制品 `dist/image-digests.txt` 恰好 10 行（`deploy/ci/images.txt` 的 10 个短名），`dist/sbom/`、`dist/scan/` 齐全；
   首次部署（不加签）另核对 `dist/UNSIGNED` 存在，第二人核对摘要与流水线日志一致即可；改回加签后由第二人在跳板上对每个摘要复验：
   ```
   cosign verify --insecure-ignore-tlog=true --key <验签公钥文件> <ACR_REGISTRY>/starbuddy-<短名>@sha256:<摘要>
   cosign verify-attestation --insecure-ignore-tlog=true --key <验签公钥文件> --type spdxjson <ACR_REGISTRY>/starbuddy-<短名>@sha256:<摘要>
   ```
5. 按摘要填部署副本（第 4.3 节）：`deploy/k8s/staging.yaml` 里的 `ACR_REGISTRY/starbuddy/starbuddy-<服务>@sha256:DIGEST` 换成 `dist/image-digests.txt` 的对应行，
   只按摘要部署、不用标签。

---

## 3. 数据库（RDS；由人在 VPC 内跳板执行，**执行迁移须人批准**）
首次部署的特殊之处：主实例是新建的空库，还没有 `deploy_meta`，因此从它恢复出的副本也**没有标签**——执行器的 mark-replica 子命令只接受库里标签为
`staging` 的副本，在这里会按设计拒绝，属预期；首次演练直接用 `--target-label staging-replica` 演练（执行器在空库上写入 `staging-replica` 标签）。
主实例迁移完成后，以后每次演练都按 `rds-restore-and-migrate-rehearsal.md` 的标准流程（含 mark-replica）。

### 3.1 准备
1. **先核对云盘加密已开启**（阶段 B-enc；RDS 控制台“数据安全性”里云盘加密为服务密钥），没开不往下做。
   **再核对 RDS 不开放修改的两个日志参数**（`specs/plt-db-log-redaction` 决定记录：IaC 里不写，只能人工核对）：
   `psql "$PRIMARY_DSN" -X -At -c "SHOW log_statement" -c "SHOW log_error_verbosity" -c "SHOW log_parameter_max_length" -c "SHOW log_parameter_max_length_on_error"`；
   `log_statement` 只能是 `none` 或 `ddl`（`mod` / `all` 会把写入语句连同数据记进日志），后两项必须是 `0`；不符合就停下，由人向阿里云提工单改为
   `none` / `terse`，改好前不执行迁移、不部署服务。`log_error_verbosity` 记下实际取值（不是 `terse` 时报错日志会带 DETAIL，可能含字段值），写进变更记录。
   RDS 控制台建高权限账号（口令只在 OOS 加密参数与跳板的 `PGPASSFILE`）与业务库 `<库名>`；下载 RDS CA 证书：放进集群 ConfigMap `starbuddy-rds-ca`
   （键 `ca.pem`），跳板上另存 `<CA 路径>`。
2. 在主实例上发起一次手动数据备份，按 `rds-restore-and-migrate-rehearsal.md` 第 1 节**恢复到新实例**（同一 VPC、数据库交换机、不申请外网地址、
   只允许 SSL、云盘加密同主实例），记下 `<副本内网主机名>`。

### 3.2 副本上的核对与演练（`REPLICA_DSN`）
```
export REPLICA_DSN='postgresql://<高权限账号>@<副本内网主机名>:5432/<库名>?sslmode=verify-full&sslrootcert=<CA 路径>'
psql "$REPLICA_DSN" -X -c "SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid()"
psql "$REPLICA_DSN" -X -c "SELECT rolname, rolsuper, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user"
psql "$REPLICA_DSN" -X -c "SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name = 'pgcrypto'"
```
- `ssl` 必须为 t；另用 `sslmode=disable` 从 VPC 内连接副本必须失败（pg_hba 只有 hostssl）。
- **BYPASSRLS 与 pgcrypto 核对**（LT-03 待人确认 3）：`db/bootstrap/roles.sql` 要建两个 `BYPASSRLS` 的 NOLOGIN 角色（`starbuddy_authz`、`starbuddy_eraser`），
  PostgreSQL 16 要求创建者自己有 BYPASSRLS（或为超级用户）；迁移 0009 要在 `starbuddy_ext` 里装 pgcrypto。上面两条查询只是预判，
  下面的 `--with-bootstrap` 演练才是实测：任一不能做，**停下**（必停项，另议属主设计），不在主实例上尝试。

```
python3 deploy/migrate/migrate.py plan --dsn-env REPLICA_DSN --target-label staging-replica
# 首次应列出全部迁移（0001–0098；副本演练覆盖到 0098，主实例首次到 0074、0075–0084 在第 4 节前端上线后执行、0085 在审核台新镜像上线且至少两名在职教研后另行执行、0086、0087、0088、0089、0090、0091、0092、0093、0094、0095、0096、0097、0098 依次在 0085 之后执行，见 3.3 第 2 步），复制打印出的“副本演练确认串”
python3 deploy/migrate/migrate.py rehearse --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --with-bootstrap --confirm staging-replica:rehearse:<个数>:<最后版本>
```
- 演练：bootstrap 角色 → 全部迁移 up → 校验 → 逐个 down 回到空基线 → 校验 → 再 up → 校验（覆盖草稿迁移 0010–0098 的 up / down / up）；
- 再单独演练只回滚草稿段（0010–0098）再分十六批升回（与主实例的顺序一致：先 `--to 0074`，再 `--to 0084`，再 `--to 0085`，再 `--to 0086`，再 `--to 0087`，再 `--to 0088`，再 `--to 0089`，再 `--to 0090`，再 `--to 0091`，再 `--to 0092`，再 `--to 0093`，再 `--to 0094`，再 `--to 0095`，再 `--to 0096`，再 `--to 0097`，最后 0098）：
  ```
  python3 deploy/migrate/migrate.py down --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0009 --confirm staging-replica:down:<个数>:0009
  python3 deploy/migrate/migrate.py plan --dsn-env REPLICA_DSN --target-label staging-replica --to 0074
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0074 --confirm staging-replica:up:<个数>:0074
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0084 --confirm staging-replica:up:<个数>:0084
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0085 --confirm staging-replica:up:<个数>:0085
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0086 --confirm staging-replica:up:<个数>:0086
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0087 --confirm staging-replica:up:<个数>:0087
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0088 --confirm staging-replica:up:<个数>:0088
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0089 --confirm staging-replica:up:<个数>:0089
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0090 --confirm staging-replica:up:<个数>:0090
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0091 --confirm staging-replica:up:<个数>:0091
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0092 --confirm staging-replica:up:<个数>:0092
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0093 --confirm staging-replica:up:<个数>:0093
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0094 --confirm staging-replica:up:<个数>:0094
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0095 --confirm staging-replica:up:<个数>:0095
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0096 --confirm staging-replica:up:<个数>:0096
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --to 0097 --confirm staging-replica:up:<个数>:0097
  python3 deploy/migrate/migrate.py up --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名> --confirm staging-replica:up:<个数>:0098
  ```
- 演练后核对：
  ```
  psql "$REPLICA_DSN" -X -c "SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname IN ('starbuddy_authz', 'starbuddy_eraser')"
  psql "$REPLICA_DSN" -X -c "SELECT extname, extnamespace::regnamespace FROM pg_extension WHERE extname = 'pgcrypto'"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_learning', 'platform.learning_meter_check(uuid, text, uuid, text)', 'EXECUTE')"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_learning', 'platform.route_meter_check(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.route_meter_check(uuid)', 'EXECUTE')"
  psql "$REPLICA_DSN" -X -c "SELECT has_column_privilege('starbuddy_insight', 'platform.skill_observation', 'evidence_level', 'SELECT'), has_column_privilege('starbuddy_insight', 'platform.error_attribution', 'evidence_level', 'SELECT'), has_column_privilege('starbuddy_bff', 'platform.skill_observation', 'evidence_level', 'SELECT')"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'platform.export_own_data()', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.export_build(uuid, text)', 'EXECUTE'), has_column_privilege('starbuddy_bff', 'platform.erasure_request', 'requested_by_kind', 'SELECT')"
  psql "$REPLICA_DSN" -X -c "SELECT pg_get_constraintdef(oid) LIKE '%slip_followup%' FROM pg_constraint WHERE conrelid = 'platform.retest_task'::regclass AND conname = 'retest_task_reason_check'"
  psql "$REPLICA_DSN" -X -c "SELECT insight.dispute_step_allowed('i_know', 'verifying', 'resolved_unsupported', 'verification_below_claim'), insight.dispute_step_allowed('i_know', 'open', 'resolved_unsupported', 'verification_below_claim')"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_authz', 'insight.monthly_live_node(uuid, jsonb, text[])', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'insight.monthly_live_node(uuid, jsonb, text[])', 'EXECUTE')"
  psql "$REPLICA_DSN" -X -c "SELECT has_column_privilege('starbuddy_learning', 'platform.item', 'item_type', 'INSERT'), has_column_privilege('starbuddy_learning', 'platform.item', 'item_type', 'UPDATE')"
  psql "$REPLICA_DSN" -X -c "SELECT has_table_privilege('starbuddy_learning', 'platform.practice_hint', 'SELECT'), has_column_privilege('starbuddy_learning', 'platform.practice_hint', 'hint_level', 'INSERT'), has_table_privilege('starbuddy_learning', 'platform.practice_hint', 'UPDATE'), has_table_privilege('starbuddy_bff', 'platform.practice_hint', 'SELECT')"
  psql "$REPLICA_DSN" -X -c "SELECT has_table_privilege('starbuddy_learning', 'platform.referral_notice', 'SELECT'), has_function_privilege('starbuddy_learning', 'platform.record_referral(uuid, text)', 'EXECUTE'), has_function_privilege('starbuddy_review', 'platform.take_referral(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.referral_overview()', 'EXECUTE')"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_review', 'platform.referral_contact(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.referral_contact(uuid)', 'EXECUTE'), has_table_privilege('starbuddy_review', 'platform.account_contact', 'SELECT')"
  psql "$REPLICA_DSN" -X -c "SELECT has_function_privilege('starbuddy_scheduler', 'platform.retention_purge_referral_notice(timestamptz, integer)', 'EXECUTE'), has_function_privilege('starbuddy_review', 'platform.retention_purge_referral_notice(timestamptz, integer)', 'EXECUTE')"
  psql "$REPLICA_DSN" -X -c "SELECT pg_get_functiondef('platform.retention_purge_referral_notice(timestamptz, integer)'::regprocedure) LIKE '%90 days%'"
  ```
  两个角色 `rolbypassrls = t`、`rolcanlogin = f`；pgcrypto 在 `starbuddy_ext`（或已有的 schema）；0058 的执行权为 t；0087 的等级列洞察服务两张表都为 t、BFF 为 f；0088 BFF 对本人导出为 t、对内部导出构建为 f、对发起人类型列为 t；0089 authz 对证据的学科、题目两列为 t、对幂等键为 f；0090 复测任务的原因枚举含 `slip_followup`（t）；0091 异议流转表放行验证中的“验证低于判断所述”结案（t），从 open 不放行（f）；0092 月度计划门槛复核函数 authz 为 t、BFF 为 f；0093 学习服务对题型列能写入（t）、不能修改（f）；0094 学习服务对再练提示记录能读、能写入（t、t）、不能修改（f），BFF 不能读（f）；0095 学习服务不能读转介记录（f）、能记一条（t），审核台能领取（t），BFF 看不到汇总（f）；0096 审核台能经函数查看监护人手机号（t），BFF 不能（f），审核台不能直接读联系方式表（f）；0097 定时任务能清理转介记录（t），审核台不能（f）；0098 清理函数已含 90 天这一条（t）。
- 任一步失败：记录失败的版本与报错首行，**不在主实例上执行**，回到开发修迁移（迁移内容变更属必停项）。
- 收尾：释放副本实例，删除跳板上副本那一行 `PGPASSFILE`，`unset REPLICA_DSN`。

### 3.3 主实例（`PRIMARY_DSN`；须人批准、复核人在场）
**真实数据门槛（LT-03 决定记录第 15 条）**：不买 KMS 实例期间，staging 只放合成数据；导入内部家庭的真实数据之前，须先买 KMS 实例并切回自建密钥
（RDS 换自建密钥、开启 ACK Secret 落盘加密、评估凭据切回凭据管家），另行确认。
1. 集群级角色（每个环境由人执行一次，不属于迁移；迁移 0001 会断言它们存在）：
   ```
   export PRIMARY_DSN='postgresql://<高权限账号>@<主实例内网主机名>:5432/<库名>?sslmode=verify-full&sslrootcert=<CA 路径>'
   psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -1 -f db/bootstrap/roles.sql
   ```
2. 迁移（**首次执行到 0074**，带 `--to 0074`（2026-12-03 定为一次到 0064，12-04、12-05 随 0065、0066 顺延，12-12 改为到 0074、0075 留到前端上线后，0076–0084 随 0075 一起，见第 4 节第 7 步）；0058 在这一批里，**必须在第 4 节部署学习服务之前完成**；缺 0058 或学习服务角色没有执行权时学习服务拒绝启动；清单已接线讲评课票据密钥，缺 0064 时学习服务同样拒绝启动）：
   ```
   python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0074
   python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0074 --confirm staging:up:<个数>:0074
   psql "$PRIMARY_DSN" -X -c "SELECT label FROM deploy_meta.target; SELECT max(version), count(*) FROM deploy_meta.schema_migrations"
   psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_learning', 'platform.learning_meter_check(uuid, text, uuid, text)', 'EXECUTE')"
   ```
   标签为 `staging`、最后版本 0074、条数 74、执行权为 t（`plan --to 0074` 打印的确认串最后一段是 0074；不带 `--to` 会列到最新，确认串对不上即拒绝，不要改用不带 `--to` 的确认串）。
   当前镜像依赖 0067–0074，缺任何一个对应接口出错，所以这一批必须在第 4 节部署服务之前完成：0067 删除封口（档案执行删除后个人层表拒绝新写入）；0068 学生自述与家长观察的代号与过期版本拒绝（BFF 建档提交带代号）；
   0069 建档答案逐条删除；0070 洞察服务写入工具的持久幂等表；0071 异议撤回的幂等记录；0072 考试记录逐条删除；0073 建档视图列出可删的考试记录；
   0074 孩子 5 项自述的家长读与逐条删（库对象建好，但 `insight.guardian_visible_self_field.visible_since` 为空，**还不生效**：家长端“孩子填的”一栏为空）。
   0075 只做一件事——把这 5 项的生效时间设为执行时刻，之后孩子新填或改过的回答家长才看得到、删得掉；它必须等学生端提示“这一题的答案家长能看到”上线之后执行（2026-12-12 用户确认的上线顺序），见第 4 节第 7 步。
   0076（家长观察 `outer.g8` 五项改落 `insight.guardian_report`，旧表 `platform.guardian_report` 收回 BFF 写入，specs/sie-guardian-observation）不依赖前端，旧前端不受影响；因为迁移按顺序执行，它排在 0075 之后，随第 4 节第 7 步一起执行。
   0077（考试安排的范围节点必须在该学科当前已发布的知识地图里、未撤下、是知识点层，specs/sie-exam-scope）只对以后新录的考试安排生效，已有的安排与成绩录入不受影响；不依赖前端，旧前端照常可用（填了地图里没有的编号会被拒，提示“填写的内容不符合要求”）；该学科没有已发布地图时录不了考试安排（规格第七节第 3 条，已确认）。同样随第 4 节第 7 步一起执行。
   0078（读一场考试安排的范围节点 `insight.exam_plan_scope`，只授 BFF；学生只看得到自己录的安排，家长看得到全部，specs/sie-exam-scope PR 3b）只加一个读函数，不改数据、不改已有函数；新前端的考试详情页靠它按名称列出范围，执行之前这一栏显示“暂时无法获取”，其余照常；旧前端不受影响。同样随第 4 节第 7 步一起执行。
   0079（删除二次确认要求的近期登录改为查会话签发时间 `platform.auth_session_recent_login`，只授 BFF，specs/b22-in-process-state PR 1）只加一个读函数，不改数据、不改已有函数；当前 BFF 镜像的删除确认靠它判断“本会话 10 分钟内经验证码登录过”，**执行之前删除的二次确认一律出错（500）**，发起删除、导出等其余接口照常。迁移按顺序执行，它只能排在 0078 之后，所以同样随第 4 节第 7 步一起执行；第 7 步之前不要走查删除确认（第 6 节的走查在第 7 步之后，不受影响）。
   0080（连续使用提醒的计时落到会话表：`platform.auth_session` 加 `rest_since`、`rest_last` 两列，`platform.auth_session_rest_touch`、`platform.auth_session_rest_ack` 两个函数只授 BFF，specs/b22-in-process-state PR 2）不改已有函数、不动已有数据；当前 BFF 镜像的学生壳提醒接口靠它，**执行之前提醒接口一律出错（500）**，前端学生壳照常、只是不显示休息提醒条。原来的 `rest_reminder.single_instance` 开关与 `rest_reminder_disabled` 启动告警已删除，执行后所有环境都启用提醒，多副本也连续计时。同样随第 4 节第 7 步一起执行。
   0081（导出包暂存落库：新表 `platform.export_package`，`platform.export_package_put` / `_claim` / `_finish` 三个函数只授 BFF，保留期清理 `platform.retention_purge_export_package` 只授调度器，删除确认与解除绑定时由触发器清掉暂存，specs/b22-in-process-state PR 3）不改已有函数、不动已有数据；当前 BFF 镜像的家长导出靠它暂存整包，**执行之前导出一律出错（500）**（库里的导出任务照样建好留作审计），其余接口照常。执行后多副本之间都能兑换下载凭据，重启不再作废。调度器镜像的 `retention-purge` 同时清理这张表，**执行之前该任务报函数不存在、退出码非 0**；首次部署时调度器排在第 7 步之后（核对清单 4-15），不受影响，以后单独换调度器镜像时同样要先有 0081。同样随第 4 节第 7 步一起执行。
   0082（收回 BFF 对证据、作答、能力观测、错因、判分、判分维度 6 张表的读权限，删掉对应的 6 条读策略，specs/b17-guardian-evidence-scope）只收权限、不动数据；当前 BFF 镜像本来就不读这几张表，执行前后行为不变，**不受部署先后约束**。同样随第 4 节第 7 步一起执行。
   0083（删除覆盖的已知缺口，specs/b16-erasure-coverage-gaps）：staff 七张表（审核台会话、五张签字与发布记录、来源清单操作记录）加库层守卫，只收 staff 账号；删除执行函数在停用账号前把 `platform.trial_claim` 的学生键置空（行按家庭保留）；验证码表 `platform.auth_otp_challenge` 进个人层表清单，删除执行时按被删学生账号的手机号摘要删掉。不改应用代码，**不受部署先后约束**。迁移开头核对七张表里没有非 staff 账号的行，有就中止并报出表名，由人处理后再执行。同样随第 4 节第 7 步一起执行。
   0084（档案页阻断记录守卫关 JIT，specs/kge-profile-check-jit）：只给 0037 的 `platform.profile_page_check_guard` 加函数级设置 `jit = off`（守卫查询估算成本超过 `jit_above_cost`，原来每写一条阻断记录都要 JIT 编译，约 25–30 ms，新后端第一次还要加载 libLLVM，会占掉档案页编译的时间预算）；不改函数体、授权与数据，不改应用代码，**不受部署先后约束**。同样随第 4 节第 7 步一起执行。
   0085（审核台两人审核，specs/b12-review-two-person）**不随这一批**：草稿要先有人“提交审核”，提交人不能签自己提交的内容；非结构性变更需要一名不是提交人的 staff 批准，结构性需要两名（都不是提交人）。执行之前审核台照旧（不显示提交按钮、改稿人可以签）；执行之后旧审核台镜像没有提交按钮，草稿就签不了、发不了，所以**必须先上线带提交按钮的审核台镜像**，且在职 staff 至少两名（结构性变更要三名）才执行，见第 4 节第 7a 步。v0 走查只有一名教研期间不执行（执行时间就是开关，2026-12-17 用户确认）。
   0086（模型路由接口核对计量，specs/b06-route-meter-check）**也不随这一批**：迁移按版本顺序执行，0086 排在 0085 之后，所以在 0085 执行之后单独执行，见第 4 节第 7b 步。它只新增一个只读函数 `platform.route_meter_check`（只授学习服务），不改已有函数、不动数据。学习服务镜像对它没有先后依赖：执行之前路由接口照旧放行（启动日志一条 `route_meter_check_unavailable`，指标 `starbuddy_model_route_meter_check_total{outcome="unavailable"}` 增加）；执行之后不用重启即开始核对，没有有效计量记录的模型调用回 400 `ROUTE_REJECTED`（`detail` 为 `ROUTE_METER_NOT_LIVE`）。路由接口按 (学科, usage_id, 幂等键) 去重不依赖迁移，随学习服务镜像生效。
   0087（能力观测与错因带证据等级，specs/b18-observation-evidence-level）**同样不随这一批**：排在 0086 之后，在 0086 执行之后单独执行，见第 4 节第 7c 步。它给 `platform.skill_observation`、`platform.error_attribution` 各加一列可空的 `evidence_level`（只能是 A、B 或空，C 级写不进），只把这一列的读权限授给洞察服务；不改已有函数、不回填已有数据（已有行为空，读作未知、按 B 看待）。学习服务镜像对它没有先后依赖：启动时核对一次两列在不在，不在就照旧写、不带等级（启动日志一条 `inference_level_unavailable`）；**执行之后要重启学习服务**，新写入才带等级。
   0088（14 周岁以上学生本人的导出与删除，specs/b16-student-self-data-rights）**同样不随这一批**：排在 0087 之后，在 0087 执行之后单独执行，见第 4 节第 7d 步。它给个人层表清单加导出受众列 `export_audience`（家长目标、家长观察、家长留言三个主题只给家长），给删除请求加发起人类型 `requested_by_kind`（guardian / student，写入后不可改）；新增本人导出 `platform.export_own_data`、本人发起 / 确认 / 撤回删除 `platform.request_own_erasure` / `confirm_own_erasure` / `cancel_own_erasure`、近期学生模式 `platform.auth_session_recent_handoff`，只授 BFF；家长导出、家长发起 / 确认 / 撤回删除、到期执行、导出包兑换按新口径替换，签名不变、家长一侧行为不变（家长导出的主题与行同执行前）。当前 BFF 镜像不调用本人函数，**不受部署先后约束**；本人入口的 BFF 路由（PR 2）挂开关 `self_data_rights`，默认关，staging 也关（规格第六节第 5 条）。
   0089（导出包加入原始作答，specs/b16-export-raw-answers）**同样不随这一批**：排在 0088 之后，在 0088 执行之后单独执行，见第 4 节第 7e 步。它只改个人层表清单两行：`platform.attempt` 登记导出主题 `attempts`（题目、时间、用时、提示级别、自评、作答证据 ID），`platform.evidence_event` 登记导出主题 `responses`（证据 ID、时间、题目、kind、原文，只取学生写的、选的与转写四类 kind）；另给导出构建的属主 `starbuddy_authz` 补授证据表 `subject`、`item_id` 两列的读权限。导出构建函数不变，家长导出与本人导出（0088）都多出这两个主题；不改应用代码，BFF 原样转交，**不受部署先后约束**。导出包单包上限 8 MB（0081）不变，超了导出失败（BFF 回 503）。
   0090（复测任务加原因 `slip_followup`，specs/t28-dispute-followups PR 1）**同样不随这一批**：排在 0089 之后，在 0089 执行之后单独执行，见第 4 节第 7f 步。它只把 `platform.retest_task.reason` 的 CHECK 换成多一个值 `slip_followup`（“那次只是失误”的 1 道同节点练习），不改权限、RLS、守卫与已有数据。学习服务只在 learning-internal 1.2.0 签字前的候选开关打开时才建这类任务，而 staging 带这个开关拒绝启动，所以执行前后 staging 的行为不变，**不受部署先后约束**。
   0091（异议流转表加“验证低于判断所述”结案，specs/t28-dispute-followups PR 3）**同样不随这一批**：排在 0090 之后，在 0090 执行之后单独执行，见第 4 节第 7g 步。它给 `insight.dispute_step_allowed` 加一行 `i_know: verifying → resolved_unsupported`（结论码 `verification_below_claim`），并让异议守卫按结论码核对判断状态（这条要求判断已推翻）；不改表、权限与已有数据。洞察服务带 PR 3 的镜像遇到库里还没有这一行时，定时清理退回只计数、不报错，所以**不受部署先后约束**。
   0092（月度计划读时复核门槛，specs/monthly-plan-gate-recheck）**同样不随这一批**：排在 0091 之后，在 0091 执行之后单独执行，见第 4 节第 7h 步。它新增 `insight.monthly_live_node`（只授 authz），并重定义 `insight.monthly_live_student_plan` 与家长视图 `insight.monthly_plan_guardian_view`：判断的门槛已到“迁移”的优先知识点不再当“待点亮”给，门槛退回“迁移”以下的上月点亮不再给；签名、属主与授权不变，不改表与已有数据。月度计划在 staging 不开，镜像都不用换，**不受部署先后约束**。
   0093（题目登记加题型，specs/t3b-formal-mode-gaps）**同样不随这一批**：排在 0092 之后，在 0092 执行之后单独执行，见第 4 节第 7i 步。它给 `platform.item` 加一列可空的 `item_type`（契约里的四种编码），学习服务登记时写入、之后不能改；不改权限与已有数据。学习服务遇到还没有这一列的库时按“没有题型”处理，所以镜像**不受部署先后约束**；但**内容登记（`tools/content-register`）必须排在 0093 之后**：登记 SQL 写这一列，早了会报列不存在、一行都写不进。
   0094（再练提示记录，specs/t5-tutoring 第二节）**同样不随这一批**：排在 0093 之后，在 0093 执行之后单独执行，见第 4 节第 7j 步。它新增个人层表 `platform.practice_hint`（学生、题目、看到第几级、有没有给出原文），学习服务只能读和追加，删除档案时一并删除，家长与本人导出多一个主题 `practice_hints`；不改已有的表与数据。带这项功能的学习服务**只在启动时查一次表在不在**：没有这张表时要提示一律回 501、作答照旧，所以镜像不受部署先后约束，但**执行之后要重启学习服务**才生效。
   0095（转介记录，specs/t6-referral-record）**同样不随这一批**：排在 0094 之后，在 0094 执行之后单独执行，见第 4 节第 7k 步。它新增个人层表 `platform.referral_notice`（学生、入口、首末时间、次数、跟进情况，没有学生说的话）与五个库函数，staff 权限加一种 `referral_followup`；表不许任何应用角色直接读写，删除档案时一并删除，导出只给学生本人；不改已有的表与数据。学习服务每次给出转介话术都直接调库函数，没有它时学生照样看到那句话、日志记一条 `referral_record_failed`，所以镜像**不受部署先后约束**，执行之后也不用重启。
   0096（转介跟进人查看监护人手机号，specs/referral-contact）**同样不随这一批**：排在 0095 之后，在 0095 执行之后单独执行，见第 4 节第 7l 步。它给 `platform.referral_notice` 加一列查看记录，新增一个库函数 `platform.referral_contact`，只给转介的当前领取人、只在没跟进完时返回有效绑定监护人的登录手机号，每看一次记一条；不改已有数据与别的权限。没有它时审核台点“显示监护人手机号”会提示还没有开通，领取与标记照旧，所以镜像**不受部署先后约束**，执行之后也不用重启。**导入真实家庭数据之前**，隐私政策要写明手机号有这一处用途。
   0097（转介记录保留期清理，specs/referral-retention）**同样不随这一批**：排在 0096 之后，在 0096 执行之后单独执行，见第 4 节第 7m 步。它只新增一个只授调度器的清理函数，删除跟进完超过 180 天的转介记录，没跟进完的不删；执行时不删任何数据，之后由每日的 `retention-purge` 任务删。带这张表清理的调度器镜像**要先有 0097**，否则该任务报函数不存在、退出码非 0（前面几张表照常清理）；其余镜像不受影响，不用重启。
   0098（只触发 1 次的转介记录 90 天后删除，specs/referral-retention）**同样不随这一批**：排在 0097 之后，在 0097 执行之后单独执行，见第 4 节第 7n 步。它只替换 0097 的清理函数，多删一类：同一学生总共只触发 1 次、没人领取、超过 90 天的；权限不变，执行时不删任何数据。镜像**不受部署先后约束**，不用重启。
   0059 执行后立即生效、不挂开关：学习服务的写入与模型处理入口、掌握对账、判分抽检只处理**档案存在、未删除、未退出测试、有有效同意**的学生（`platform.student_processing_allowed`），其余一律按“学生不存在”处理。第 6 节走查用的合成账号须先经家长端签好隐私政策（不满 14 周岁另签监护人同意书，版本即 4.2 登记的版本），否则学习服务接口回 404（与“学生不存在”同一个问题码）。0059、0060、0064、0065、0066 的数据库对象随这一批建好（0065 建好后审核台的“查看作答原文”即可用，0066 建好后改判即可用，都不挂开关）；内部测试入口（`STARBUDDY_INTERNAL_TEST`）与模型调用记录（`LEARNING_MODEL_CALL_LOG`）仍是第 5 节由人决定的开关。
   分区水位（0062，PLT-23）：四张按月分区表都要建到“当月 + 6 个月”以后，否则先以调度器身份跑一次 `python -m insight.scheduled partition-ensure`
   （或签字时间表里的 `partition-ensure` 任务）再核对；0062 的续建函数属主是本次执行迁移的高权限账号，迁移只能由同一个账号执行；
   签字时间表 `schedule.signed.yaml` 须含 `partition-ensure`（每日 03:10）与 `retention-purge`（每日 03:40，`--batch 1000`）两个任务（PLT-23，2026-11-09 签字），
  不含中圈指标静默重算 `metrics`（staging 不启用，2026-12-04 决定；骨架里是注释）：
   ```
   psql "$PRIMARY_DSN" -X -c "SELECT parent, last_month FROM platform.partition_horizon()"
   ```
3. 登录角色（由人建，口令用 psql 的 `\password` 交互设置，不进命令历史）：每个登录角色**只继承一个**组角色——学习服务 `starbuddy_learning`、洞察服务
   `starbuddy_insight`、知识服务 `starbuddy_kge_read`（首次部署不含知识服务，可以先不建，D3）、审核台两个（`starbuddy_kge`、`starbuddy_review`）、BFF `starbuddy_bff`、调度器 `starbuddy_scheduler`；
   各服务连接串按 `deploy/config/README.md` 第 8 节写成 `postgresql://<登录角色>@<RDS 内网主机名>:5432/<库名>?sslmode=verify-full&sslrootcert=/run/rds-ca/ca.pem`，
   只存 OOS 加密参数（4.1）。
4. **判断模板登记**（必停项：模板文案、可见范围上限与有效期上限由 SIE 负责人与产品定稿、教研核对、用户批准；高权限账号执行，复核人在场）：
   - **为什么要单独登记**：判断只能引用 `insight.claim_template` 里状态为 `approved` 的模板（0010 的写入守卫）。各服务角色对这张表只有读权限，
     表开了 FORCE RLS 且没有写入策略，所以只有带 BYPASSRLS 的高权限账号（3.2 已核对）能写；没有别的登记途径，开发种子是合成占位、不能用。
   - **不登记会怎样**：服务照常启动，但引用缺失模板的判断写不进账本——首份报告与周报没有知识节点判断，考前预测与对账卡生成不了；
     洞察服务的定时任务在日志里用 `missing_templates` 列出缺的类别。
   - **要登记哪些**：签字配置引用的每个“模板键@版本”各一行（`claims` 三个、`sie03` 两个），对象类型要对上：

     | 签字配置里的引用 | 对象类型 `target_type` | 可见范围上限 `max_visibility` | 结论文本 `text_template` | 有效期上限 `max_ttl` |
     |---|---|---|---|---|
     | `claims` 的 `templates.node_mastery` | `node` | 含 `agent`；要对学生、家长展示（`visible_subjects` 里的科目）还要含 `student`、`guardian` | 对学生或家长可见时必填 | 实际有效期取 `ttl_days.node_mastery` 与它的较小值 |
     | `claims` 的 `templates.node_transfer` | `node` | 同上 | 同上 | 同上（`ttl_days.node_transfer`） |
     | `claims` 的 `templates.metric` | `metric` | 中圈指标只写给 `agent`，`{agent}` 即可 | 只给 `agent` 时可以空 | 同上（`ttl_days.metric`）。staging 不启用 `metrics` 任务（2026-12-04），没有指标判断要写，首次可以先不登记，启用前补上 |
     | `sie03` 的 `exam.templates.prediction` | `exam` | 覆盖 `exam.prediction_visibility` | 同上 | 实际有效期另受 `exam.ttl_days_after_exam` 限制 |
     | `sie03` 的 `exam.templates.reconcile` | `exam` | 覆盖 `exam.reconcile_visibility` | 同上 | 同上 |

     模板键是小写点分键（如 `math.node_mastery`）；两个节点模板的键**最后一段必须就是 `node_mastery` / `node_transfer`**——BFF 按最后一段把句子分进首份报告的节，
     对不上整份报告不出。`max_ttl` 在 1–365 天之间；可见范围只能缩小判断，不会扩大。
   - **结论文本的写法**：变量只有 `{node_id}`（或 `{target_id}`，渲染为节点编码，只适合只给 agent 的文本）、`{node_name}`（节点名，取自已发布地图里 active 的节点；
     取不到、为空或超过 64 字时这一句不显示）与判断数值里的编码；缺变量、出现别的花括号都不渲染；模板不超过 500 字，渲染后不超过 300 字。
     对学生、家长可见的节点模板用 `{node_name}`，不要用 `{node_id}`（会显示编码）。
     渲染结果过禁用推断词表，命中就不显示，所以登记前先逐条检查（命中时退出码为 1）：
     ```
     python3 docs/design/sie/sie_lexicon.py "<结论文本>"
     ```
   - **默认文本**：`deploy/signed-config/defaults/claim-templates.default.json`；`deploy/signed-config/prepare.py` 会由它生成下面用的 `claim-templates.sql`，不用手写。
   - **登记**（文件放跳板的计划目录、不进仓库，与签字配置同样处理（核对表 D5）；登记后以 `insight.claim_template` 表本身为准；文件里只有模板，不含任何学生数据）：
     ```
     INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
     VALUES ('<模板键>', <版本>, '<对象类型>', '{<可见范围>}', '<天数> days', '<结论文本>', 'approved', '<审核人工号或角色名>', now());
     ```
     ```
     psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -1 -f <计划目录>/claim-templates.sql
     psql "$PRIMARY_DSN" -X -c "SELECT template_key, version, target_type, max_visibility, max_ttl, status, reviewed_by FROM insight.claim_template ORDER BY 1, 2"
     ```
     `reviewed_by` 写审核人工号或角色名，不写账号 ID。插入报 `new row violates row-level security policy`，说明执行账号没有 BYPASSRLS——那时 3.2 的核对本该已经停下。
   - **核对**：签字配置引用的每个“模板键@版本”在上面的查询里都是 `approved`、对象类型对上；`report-check` 与 `weekly-check` 的 `template_degrees`、
     `template_conclusions` 用的键与 `claims` 引用的键一致。
   - **以后改模板**：已登记的版本不改文案和可见范围——新增一个版本、签字配置改引用新版本；旧版本等使用它的判断过期或撤下后再改为 `retired`
     （同样由高权限账号执行）。模板一旦退役，引用它的判断前端立即看不到（0010 的 RLS）。
   - **壳与星图另有白名单**：BFF 的 `services/bff/config/shell.json`（`external_claim_templates`、`rationale_templates`、`star_map` 两张表）决定哪些模板的判断能在
     统一壳的推荐理由与星图上显示。这份文件随镜像发布，staging 不能换；现值是默认模板里学生或家长可见的三个（`math.node_mastery@1`、`math.node_transfer@1`、`exam.reconcile@1`，specs/t3b-formal-mode-gaps）。
     登记的模板换了键或版本，就另起 PR 改这份文件（画像可见范围，必停）并重建 BFF 镜像。首份报告、周报、对账卡不经这份白名单。
5. 收尾：`unset PRIMARY_DSN`，删除跳板上的 `PGPASSFILE` 行；变更记录写版本核对与执行结果。

---

## 4. k8s（由人在跳板上执行；kubeconfig 用 ACK 内网地址，经 VPN，文件 0600、不进仓库）

### 4.0 各服务的启动前置（不满足时按设计拒绝启动或模块回 501；部署前逐项确认）
| 服务 | 启动前置 | 未满足时 |
|---|---|---|
| 学习服务（含三科适配器） | 0058 已执行且有执行权；连库 verify-full + `/run/rds-ca/ca.pem`；`LEARNING_MASTERY_CONFIG_AYA` 指向**签字**配置（未签字或合成配置只允许 test） | 拒绝启动；再练 / 复测 / 今日配置未签字时只是对应模块回 501 |
| 知识服务 | **首次部署不部署（D3，见本表下方）**。部署时：页面快照卷（`knowledge-snapshot`）、只读角色与时区 | 快照为空时以启动日志为准；快照写入方式待人确认（LT-03 待人确认 7） |
| 洞察服务 | `INSIGHT_POLICY`、`INSIGHT_REPORT_CHECK`、`INSIGHT_SIE03` 不收合成占位；首份报告一致性词表未签字只允许 test；签字配置引用的判断模板已登记（3.3 第 4 步） | 拒绝启动；模板未登记时照常启动，但对应判断不生成 |
| 调度器 | 签字时间表 `schedule.signed.yaml`；周报任务另需 `weekly.signed.json`、`weekly-check.signed.json`（`INSIGHT_WEEKLY_POLICY`、`INSIGHT_WEEKLY_CHECK`）；考试预测任务 `predict` 读 `sie03.signed.json`（`INSIGHT_SIE03`），其中 `exam.prediction_visibility` 至少含 `agent`（specs/sie-exam-predict-trigger）；考后对账任务 `reconcile` 读同一份配置，其中 `exam.card_audience` 要与对账可见范围有交集（specs/sie-exam-reconcile-trigger）；触发规则评估任务 `triggers` 读同一份配置的 `triggers` 段，只写建议、不下发（specs/sie-triggers-evaluate-job）；判断生成任务 `claims-sync` 读 `claims.signed.json`（`INSIGHT_POLICY`），按掌握行写判断（specs/t3b-formal-mode-gaps）；异议定时清理任务 `disputes` 读同一份 `sie03.signed.json` 的 `dispute` 段，按已有规则结案、不撤练习（specs/sie-dispute-sweep-job）；学习服务地址与令牌（`INSIGHT_LEARNING_URL` / `INSIGHT_LEARNING_TOKEN`）在合成时间表的 `weekly`、`disputes` 已声明（specs/profile-page-weekly-compile），签字时间表与调度器容器是否配上（令牌经密钥注入）待人确认，未配时周报不编译学情档案页、异议清理不撤练习 | 时间表未签字拒绝启动；周报配置未签字时周报不生成，一致性词表未签字时周报任务失败（退出码记 alert）；`predict` 不填就不生成预测、对账卡无从生成，预测模板未登记或可见范围与模板上限没有交集时任务退出码 2（记 alert）；`reconcile` 不填就不生成对账卡，对账模板未登记或卡片读者与可见范围没有交集时任务退出码 2（记 alert）；`triggers` 不填就不写建议，有学生被核对拒收时退出码 1（记 alert）；`claims-sync` 不填就没有判断，首份报告、周报与星图都没有内容，有学生被核对拒收时退出码 1（记 alert）；`disputes` 不填时异议一直停在“处理中” |
| BFF | 同意书版本（真实登记）、白名单 OTP 条目与审计文件、`BFF_SHELL_ORIGIN` 为 https | 拒绝启动 |
| 前端 | 两份同意书版本与 BFF 一致、`WEB_HOST` 为 Pod IP | 拒绝启动 |
| 审核台后端 | 两个登录角色 | 拒绝启动 |

**教研签字前的部署范围（LT-03 决定记录第 9 条，2026-10-24）**：先部署基础设施、镜像、迁移演练，以及不依赖签字的知识服务、BFF、前端、审核台后端；
学习服务（含三科适配器）、洞察服务、调度器等签字后再部署，**不放松任何启动校验、不设合成配置**。签字前 BFF 调用学习 / 洞察服务的接口回 503 属预期
（第 5 节 `signed_content`）。

**首次部署不含知识服务（D3，2026-12-03 用户决定；WeKnora 分工未定，LT-03 lessons 待人确认 20）**：
- 不部署知识服务的 Deployment（4.3 不拆 `20-knowledge.yaml`），不建 `starbuddy-knowledge` 凭据，不建登录角色 `starbuddy_kge_read`，不写页面快照（D8 暂不需要）。
- **部署副本里删掉学习服务的 `LEARNING_KNOWLEDGE_URL`、`LEARNING_KNOWLEDGE_TOKEN` 两行**（4.3 第 1 步）。不删的话学习服务引用了不存在的 Secret，Pod 起不来；
  删掉后学习服务照常启动，只是再练、复测的出题回 501（“知识服务未配置”）。staging 本来就不设题面来源，这两处出题已经回 501，第 6 节第 4 项也已记为预期不可用，
  所以对外表现不变。诊断同理（staging 不设题面，照旧 501）。今日计划、星图、判分、家长端、审核台都不经知识服务。
- `00-base.yaml` 照常 apply：知识服务的 Service（clusterIP `10.96.100.12`，没有后端，地址先留着）与 NetworkPolicy 没有影响；
  PVC `knowledge-snapshot` 的存储类是 `WaitForFirstConsumer`，没有 Pod 使用就不建云盘，`get pvc` 显示 Pending 属预期。
- 调度器的 `expire-affairs`（时政过期下架）以 kge 身份直连库，不经知识服务，不受影响。采集按 Pod 标签发现，没有知识服务 Pod 就没有它的采集目标，
  `StarbuddyServiceDown` 不会因它告警。
- 以后补部署知识服务：先定 D8（快照写入方式）与 WeKnora 分工，建凭据与登录角色，部署副本加回学习服务那两行，按 4.4 第 3 步的补部署命令部署，
  再 `kubectl -n starbuddy-staging rollout restart deployment/learning`，最后把知识服务加回第 7 步的 readyz 核对。

### 4.1 应用凭据同步（OOS 加密参数 → ack-secret-manager；LT-03 决定记录第 15 条）
- 在 OOS 控制台（cn-beijing）建加密参数，名字 `starbuddy-staging/<Secret 名>`（`kms.tf` 的 `app_secrets` 名单；取值只在控制台输入，不进仓库与命令历史）；
  签字配置**只存在 OOS 加密参数里，仓库不留签字版**（核对表 D5；填写、核对与改版本的做法见 `deploy/signed-config/README.md`）；
  文件类条目（签字配置、`otp.json`）先核对加密参数的取值长度上限；超限时把一份文件拆成多个加密参数（核对表 D6，2026-12-04 用户定）——同步组件只会把每个参数同步成 Secret 的一个键，拼回原文件要在清单里加 init 容器按顺序拼接并核对 SHA-256，**查出超限才另起 PR 做**，没超限就不改清单；在 ACK 里建
  ack-secret-manager 的同步规则（`SecretStore` 用 `OOS.OOSAuth` 经 RRSA 扮演阶段 R 的角色，`ExternalSecret` 的 provider 写 `oos`）；应用的 ServiceAccount 不挂令牌（清单里 7 个 Deployment 都是 `automountServiceAccountToken: false`）。
- **集群权限（补偿控制：ACK Secret 落盘不做信封加密，LT-03 决定记录第 15 条 6a；由人在 ACK 授权管理配置）**：
  - 只有 `<部署者 RAM 身份>` 有集群“管理员”预置角色；其他身份（运维、开发、值守）不授“管理员 / 运维人员 / 开发人员”预置角色（都能读 Secret 或建 Pod），
    需要时用自定义 ClusterRole：只读 Pod、日志与事件，**不含** `secrets`、`pods` 的创建、`pods/exec`、`deployments` 的修改；
  - 同步规则的限制覆盖**整个集群**（不只 `starbuddy-staging`）：ack-secret-manager 的角色信任的是控制器自己的 ServiceAccount，任何命名空间里能建
    同步规则的人都能借它把 11 个参数同步到自己的命名空间——`externalsecrets`、`secretstores`、`clusterexternalsecrets`、`clustersecretstores` 的创建 / 修改只给部署者；
  - 由人核对系统组件（`arms-prometheus`、`logtail-ds` 等）有没有集群范围读 Secret 的 ClusterRoleBinding，结果写进变更记录；
  - 核对（对每个非部署者身份 `<身份>` 逐条执行，全部应为 `no`；第 6 节需要 `exec` 的走查项只由部署者执行）：
    ```
    kubectl auth can-i get secrets -n starbuddy-staging --as=<身份>
    kubectl auth can-i list secrets --all-namespaces --as=<身份>
    kubectl auth can-i create pods -n starbuddy-staging --as=<身份>
    kubectl auth can-i create pods/exec -n starbuddy-staging --as=<身份>
    kubectl auth can-i patch deployments -n starbuddy-staging --as=<身份>
    kubectl auth can-i create externalsecrets.alibabacloud.com --all-namespaces --as=<身份>
    kubectl auth can-i create secretstores.alibabacloud.com --all-namespaces --as=<身份>
    ```
- 同步后的 k8s Secret 名与键（必须与清单的 `secretKeyRef` / `secretName` 一致，与 `kms.tf` 的 `app_secrets` 名单一致）：

| Secret | 键 |
|---|---|
| `starbuddy-learning` | `database-url`、`service-token`、`session-token`（PLT-24：BFF → 学习服务会话令牌，学习服务与 BFF 共用这一项）、`insight-client-token`、`practice-ticket-secret`、`lesson-ticket-secret`（讲评课票据密钥，≥ 32 字符、与其他令牌都不同；specs/stage-lesson-staging PR 2）（模型供应商开通后另加 `route-client-zhixing`、`route-client-wenli`；讲题对话的 Prompt 启用后再加 `route-client-aya`） |
| `starbuddy-adapters` | `aya-token`、`zhixing-token`、`wenli-token` |
| `starbuddy-knowledge` | `database-url`、`learning-token`（首次部署不建，D3） |
| `starbuddy-insight` | `database-url`、`bff-token` |
| `starbuddy-review-console` | `kge-database-url`、`review-database-url` |
| `starbuddy-bff` | `database-url`、`log-hmac-key`、`auth-secret`、`trust-secret` |
| `starbuddy-web` | `presence-hmac-key` |
| `starbuddy-scheduler` | `database-url` |
| `starbuddy-signed-config` | 文件：`mastery-aya.signed.json`、`practice.signed.json`、`retest.signed.json`、`today.signed.json`、`claims.signed.json`、`report-check.signed.json`、`sie03.signed.json`、`weekly.signed.json`、`weekly-check.signed.json`（周报策略与一致性词表，调度器的周报任务用）、`schedule.signed.yaml` |
| `starbuddy-staging-otp` | 文件：`otp.json`（白名单固定码条目，属密钥） |
| `starbuddy-model-vendors` | `bailian-url`、`bailian-api-key`、`ark-url`、`ark-api-key`（`model_provider` 解除前不建、不接线） |

- 核对（只看名字与字节数，**不看取值**；不用 `get secret -o yaml` / `-o json`）：
  ```
  kubectl -n starbuddy-staging get secret
  kubectl -n starbuddy-staging describe secret starbuddy-bff
  ```
  逐个 Secret 核对键名齐全；令牌各不相同、长度达标（≥ 32 字符）由建凭据的人核对。

### 4.2 ConfigMap 注入核对（非密钥，可直接查看）
| ConfigMap | 键 | 说明 |
|---|---|---|
| `starbuddy-staging` | `shell-origin` | `https://<内网访问地址>`（staging 必须 https） |
| `starbuddy-staging` | `consent-versions` | `privacy_policy=privacy-policy@<版本>,guardian_consent_under14=guardian-consent@<版本>`（合规顾问提供的真实版本，不收 `synthetic-*`） |
| `starbuddy-staging` | `consent-version-privacy`、`consent-version-guardian` | 与上一行登记的两份版本一致 |
| `starbuddy-rds-ca` | `ca.pem` | RDS CA 证书（3.1） |
```
kubectl -n starbuddy-staging get configmap starbuddy-staging -o yaml
kubectl -n starbuddy-staging get configmap starbuddy-rds-ca
```

### 4.3 部署副本（填占位，不提交）
1. 把 `deploy/k8s/staging.yaml`、`deploy/k8s/observability.yaml` 复制到跳板的 `<部署目录>`（仓库之外），按 IaC 输出、流水线摘要与 ARMS 控制台填写全部
   `<由人填写…>`：web Service 的交换机、证书 ID 与 `slb_acl_id`、镜像摘要、NetworkPolicy `metrics-from-collector` 的
   采集组件命名空间与 Pod 标签、AliyunLogConfig 的 `project`（`log_project`）。学习服务 Pod 的出网注解与模型接线行在 `model_provider` 解除前保持原样。
   首次部署不含知识服务（D3）：删掉学习服务容器里 `LEARNING_KNOWLEDGE_URL`、`LEARNING_KNOWLEDGE_TOKEN` 两行（4.0 表下方）。
2. 再把副本按资源拆成几份：`00-base.yaml`（Namespace、StorageClass、PVC、全部 Service、全部 NetworkPolicy）与 `10-learning.yaml`、`20-knowledge.yaml`（首次部署不拆、不部署，D3）、
   `21-insight.yaml`、`30-scheduler.yaml`、`40-bff.yaml`、`50-web.yaml`、`51-review-console.yaml`（各一个 Deployment）。
3. 核对：
   ```
   grep -rn "由人填写\|ACR_REGISTRY/\|DIGEST" <部署目录>
   kubectl apply --dry-run=server -f <部署目录>/00-base.yaml
   kubectl diff -f <部署目录>/00-base.yaml
   ```
   第一条的输出只允许是注释行，以及学习服务 Pod 的出网注解 `starbuddy/model-egress-hosts`（`model_provider` 解除前保持占位）；
   开发开关（`deploy/flags/staging.yaml` 的 `dev_only`）一个都不出现；`BFF_TRUST_CLIENT_IP` 为 `"0"`。每个拆分文件都先 dry-run 与 diff 再 apply。

### 4.4 按依赖顺序部署（每步 readyz 与日志核对通过才进入下一步）
就绪探针就是 `GET /readyz`（适配器为 exec TCP），所以 `kubectl wait` 的 Ready 即 readyz 通过；日志是一行一个 JSON，核对没有启动拒绝、没有反复重启。
```
kubectl apply -f <部署目录>/00-base.yaml
kubectl -n starbuddy-staging get svc,networkpolicy,pvc
```
1. **库连接核对**（跳板，每个登录角色各一次；连接串不带口令）：
   ```
   psql "postgresql://<登录角色>@<RDS 内网主机名>:5432/<库名>?sslmode=verify-full&sslrootcert=<CA 路径>" -X -c "SELECT current_user, ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()"
   ```
   `ssl = t`；同一角色用 `sslmode=disable` 必须失败。
2. **学习服务**（含三科适配器；前提：3.3 已完成、4.0 学习服务前置满足）：
   ```
   kubectl apply -f <部署目录>/10-learning.yaml
   kubectl -n starbuddy-staging rollout status deployment/learning --timeout=300s
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=learning --timeout=300s
   kubectl -n starbuddy-staging logs deployment/learning -c learning --since=10m
   kubectl -n starbuddy-staging logs deployment/learning -c adapter-aya --since=10m
   ```
   Pod 为 4/4；同样看 `adapter-zhixing`、`adapter-wenli` 的日志。
3. **洞察服务**（知识服务首次部署不部署，D3）：
   ```
   kubectl apply -f <部署目录>/21-insight.yaml
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=insight --timeout=300s
   kubectl -n starbuddy-staging logs deployment/insight -c insight --since=10m
   ```
   以后补部署知识服务时（4.0 表下方的前提都满足后）：
   ```
   kubectl apply -f <部署目录>/20-knowledge.yaml
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=knowledge --timeout=300s
   kubectl -n starbuddy-staging logs deployment/knowledge -c knowledge --since=10m
   kubectl -n starbuddy-staging rollout restart deployment/learning
   ```
4. **调度器**（单实例、Recreate）：
   ```
   kubectl apply -f <部署目录>/30-scheduler.yaml
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=scheduler --timeout=300s
   kubectl -n starbuddy-staging logs deployment/scheduler -c scheduler --since=10m
   ```
5. **BFF**（单实例、Recreate）：首次部署先让 `starbuddy-staging-otp` 的 `otp.json` 为 `{"entries":[]}`（没有生效条目时 BFF 自动新建审计文件；
   条目文件已有生效条目而审计文件不存在会拒绝启动，`deploy/config/README.md` 第 3 节），起来后再由管理员按人下发条目：
   ```
   kubectl apply -f <部署目录>/40-bff.yaml
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=bff --timeout=300s
   kubectl -n starbuddy-staging logs deployment/bff -c bff --since=10m
   ```
6. **前端、审核台后端**：
   ```
   kubectl apply -f <部署目录>/50-web.yaml -f <部署目录>/51-review-console.yaml
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=web --timeout=300s
   kubectl -n starbuddy-staging wait --for=condition=Ready pod -l app=review-console --timeout=300s
   kubectl -n starbuddy-staging logs deployment/web -c web --since=10m
   kubectl -n starbuddy-staging logs deployment/review-console -c review-console --since=10m
   kubectl -n starbuddy-staging get svc web
   ```
   web Service 的地址必须是 VPC 内网地址（没有公网地址）。
7. **迁移 0075–0084：孩子 5 项回答对家长生效；家长观察五项可写；考试范围核对知识地图；考试详情页读范围；删除确认查会话签发时间；休息提醒计时落库；导出包暂存落库；收回 BFF 对证据的读权限；删除覆盖补缺口；阻断记录守卫关 JIT**（须人批准、复核人在场；第 6 步前端上线并核对页面提示之后才执行，2026-12-12 用户确认）：
   - 先核对页面提示（合成学生账号登录，打开建档页）：建档首页写明“你填的‘最想先提高哪一科’‘最近的目标’‘每周学习时间’这几题，从现在起新填或改过的答案家长能看到，也能删掉……”；
     第 1–3 步这几题下面有“这一题的答案家长能看到，也能删掉。”。提示不在（旧镜像或缓存），**停下**，不执行 0075–0084。
   - 执行（副本演练已覆盖到 0085；带 `--to 0084`，`plan` 只应列出 0075、0076、0077、0078、0079、0080、0081、0082、0083、0084 十个；0085 在第 7a 步单独执行）：
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0084
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0084 --confirm staging:up:<个数>:0084
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT count(*) FILTER (WHERE visible_since IS NULL) AS not_enabled, count(*) AS total FROM insight.guardian_visible_self_field"
     psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM insight.report_field WHERE respondent = 'guardian' AND field_id LIKE 'outer.g8.%'; SELECT has_table_privilege('starbuddy_bff', 'platform.guardian_report', 'INSERT')"
     psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'insight.exam_scope_on_map(platform.subject, text[])', 'EXECUTE'); SELECT subject, version FROM kge.map_version WHERE status = 'published' ORDER BY subject"
     psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE'), has_function_privilege('starbuddy_insight', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE')"
     psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE'), has_function_privilege('starbuddy_learning', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE')"
     psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'platform.auth_session_rest_touch(text, interval)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.auth_session_rest_ack(text)', 'EXECUTE'), has_column_privilege('starbuddy_bff', 'platform.auth_session', 'rest_since', 'UPDATE')"
     psql "$PRIMARY_DSN" -X -c "SELECT has_function_privilege('starbuddy_bff', 'platform.export_package_claim(text, uuid, uuid)', 'EXECUTE'), has_table_privilege('starbuddy_bff', 'platform.export_package', 'SELECT'), has_function_privilege('starbuddy_bff', 'platform.export_package_purge(uuid, uuid)', 'EXECUTE'), has_function_privilege('starbuddy_scheduler', 'platform.retention_purge_export_package(timestamptz, integer)', 'EXECUTE')"
     psql "$PRIMARY_DSN" -X -c "SELECT has_table_privilege('starbuddy_bff', 'platform.evidence_event', 'SELECT'), has_any_column_privilege('starbuddy_bff', 'platform.evidence_event', 'SELECT'), has_table_privilege('starbuddy_bff', 'platform.grade_result', 'SELECT'), has_table_privilege('starbuddy_learning', 'platform.evidence_event', 'SELECT')"
     psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'guard_staff_account' AND NOT tgisinternal; SELECT strategy, delete_order FROM platform.personal_table_registry WHERE relname = 'auth_otp_challenge'; SELECT exempt_reason FROM platform.personal_table_registry WHERE relname = 'trial_claim'"
     psql "$PRIMARY_DSN" -X -c "SELECT proconfig FROM pg_proc WHERE oid = 'platform.profile_page_check_guard()'::regprocedure"
     ```
     `plan` 打印的个数应为 10；最后版本 0084、条数 84；`not_enabled = 0`、`total = 5`；`outer.g8` 家长一侧 6 项（可配合程度 + 0076 的五项）；BFF 对旧表的 INSERT 为 f；BFF 对 `insight.exam_scope_on_map` 的执行权为 f（只经 `insight.submit_exam_plan` 调用）；已发布地图列出的学科才录得了考试安排；`insight.exam_plan_scope` 的执行权 BFF 为 t、洞察服务为 f；`platform.auth_session_recent_login` 的执行权 BFF 为 t、学习服务为 f；提醒计时两个函数的执行权 BFF 为 t，BFF 对 `rest_since` 列的 UPDATE 为 f（只经函数写）；导出包占用函数的执行权 BFF 为 t、BFF 读导出包表为 f、BFF 调按学生清理为 f，保留期清理的执行权调度器为 t；BFF 读证据表、证据表任一列、读判分表都为 f，学习服务读证据表为 t；staff 守卫触发器 7 个，验证码表在清单里是 `delete`、顺序 69，试用领取的豁免理由写“删除执行时学生键置空（0083）”；阻断记录守卫的 `proconfig` 含 `jit=off` 与 `search_path=pg_catalog, platform, pg_temp`。
   - 执行后核对：合成学生改填其中一题，合成家长打开建档页，“孩子填的”一栏出现这一条并可删；删后孩子还能重填。执行之前孩子填的回答不会出现（只认生效时间之后的回答）。
     合成学生在考试页录一场数学考试：范围填已发布数学地图里的一个知识点编号能保存；填主题编号或地图里没有的编号，提示“填写的内容不符合要求”，不保存。
     保存后进这场考试的页面，“考试范围”一栏按名称列出刚勾的知识点，不出现编号；合成家长打开同一场考试看到同样的名称。
     合成家长刚经验证码登录，发起删除并在 10 分钟内确认：确认成功（进入冷静期后立即撤回，不让合成档案真的被删）；BFF 有多个副本时，重复几次确认都不应出现“需要重新登录”。
     合成学生账号在学生壳里连续操作：`GET /bff/v0/students/<id>/rest-reminder` 返回 `enabled: true`，`continuous_minutes` 随时间累计（BFF 有多个副本时也不回到 0）；点“知道了”后回到 0。
     合成家长导出一次并下载：成功（BFF 有多个副本时重复导出、下载几次都不应出现“找不到”）；同一凭据再下载 404；之后以调度器身份跑一次 `retention-purge`，输出里有 `export_package`、退出码 0。
     合成学生做一次诊断、一题再练并打开星图，合成家长打开星图与周报：都照常（BFF 本来就不读证据与判分表，0082 不应影响任何页面）。审核台 staff 账号登录、领取一条复核任务、签一次字：照常（0083 的守卫只拦非 staff 账号）。
   - 回滚（只在执行后发现问题时，须人批准）：迁移按倒序回滚，回滚 0075 要先回滚 0084、0083、0082、0081、0080、0079、0078、0077、0076（回滚 0084 只去掉守卫的 jit 设置，功能不变，阻断记录又要 JIT 编译；回滚 0083 删掉七张表的守卫、删除执行不再置空试用领取、验证码表移出清单，不动数据；回滚 0082 只恢复 BFF 对 6 张表的读权限与读策略，功能不变，但 B17 的问题回来；回滚 0081 删掉导出包表与函数，未兑换的导出包作废，之后导出出错、调度器的 `retention-purge` 报函数不存在，要先把 BFF 退回进程内暂存的镜像、调度器退回不清这张表的镜像；回滚 0080 删掉两个函数与两列，之后提醒接口出错（前端不显示提醒条），要先把 BFF 退回进程内计时的镜像；回滚 0079 只删读函数，之后删除的二次确认一律出错，要先把 BFF 退回进程内记录近期登录的镜像；回滚 0078 只删读函数，详情页范围一栏回到“暂时无法获取”；回滚 0077 只把考试安排的核对恢复到只查格式，不动数据）。0076 回滚在已有家长填写的五项观察或新步骤进度时中止（不替家长删数据），这时停下另议，不手工删数据。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0074 --confirm staging:down:<个数>:0074
     ```
     回滚 0075 把生效时间清空，家长端“孩子填的”一栏回到空，已删的回答不恢复。已执行 0085 时，`down --to 0074` 会先回滚 0085（见第 7a 步）。
7a. **迁移 0085：审核台两人审核**（specs/b12-review-two-person；须人批准、复核人在场；第 7 步之后，且同时满足下面两条前提才执行，2026-12-17 用户确认“迁移由人执行时生效”；规格里写作 0084，0084 已被 #185 占用，改为 0085）：
   - 前提 1：第 6 步上线的审核台镜像带“提交审核”（地图版本与内容版本草稿页有“提交审核”按钮；签字区显示“提交人”一行）。旧镜像没有这个按钮，执行 0085 后草稿签不了、也发不了。审核台对 0085 是否已执行自己判断：没执行时提交接口回 503（“提交审核还没有开通”），签字与发布照旧。
   - 前提 2：在职（active）staff 至少两名；要发结构性变更（新增或删除节点、前置 / 从属边，或含须两人的变更单）时至少三名（一名提交、两名批准，都不能是提交人）。只有一名教研时**不执行**。
     ```
     psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM platform.account WHERE kind = 'staff' AND status = 'active'"
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0085
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0085 --confirm staging:up:<个数>:0085
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_review', 'kge.submit_map_version(uuid, text)', 'EXECUTE'), has_function_privilege('starbuddy_review', 'platform.submit_content_version(uuid, text)', 'EXECUTE'), has_function_privilege('starbuddy_kge', 'kge.submit_map_version(uuid, text)', 'EXECUTE'), has_table_privilege('starbuddy_review', 'platform.draft_submission', 'SELECT')"
     psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'guard_staff_account' AND NOT tgisinternal; SELECT strategy FROM platform.personal_table_registry WHERE relname = 'draft_submission'"
     ```
     `plan` 只列 0085 一个；最后版本 0085、条数 85；审核台签字角色对两个提交函数的执行权为 t，知识服务写入角色为 f，审核台签字角色直接读提交记录表为 f（只经函数）；staff 守卫触发器 8 个（0083 的 7 个加提交记录表）；提交记录表在清单里是 `exempt`（staff 操作记录，不是学生数据）。
   - 执行后核对（合成草稿，两名或三名 staff 账号）：教研甲打开一份合成地图版本草稿，点“提交审核”；教研甲的“批准”按钮置灰，提示“你已提交当前内容（共 1 人提交）：提交人不能签，请另一名教研签字”；教研乙批准后（非结构性）即可发布。教研甲改一处“不包含”后，页面提示“已保存，并以你的名义提交了改后的内容（你不能再签这份内容）”，乙此前的批准不再计数，要乙重新批准。已发布过的版本照常可看，审核记录照常导出。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0084`（已执行 0086、0087 时先依次回滚，见第 7b、7c 步）。回滚恢复“一名批准即可发布（结构性两名）”的旧规则，删掉提交记录表（提交记录随之删除，签字与发布记录不动）；审核台不用换镜像，回到不显示提交、签字照旧。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0084 --confirm staging:down:<个数>:0084
     ```
7b. **迁移 0086：模型路由接口核对计量**（specs/b06-route-meter-check；须人批准、复核人在场；第 7a 步之后，0085 未执行时不执行）：
   - 前提：0085 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0085）。学习服务镜像不用换：执行前后都能跑，执行后不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0086
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0086 --confirm staging:up:<个数>:0086
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_learning', 'platform.route_meter_check(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.route_meter_check(uuid)', 'EXECUTE'), has_table_privilege('starbuddy_learning', 'platform.usage_reservation', 'SELECT')"
     ```
     `plan` 只列 0086 一个；最后版本 0086、条数 86；学习服务对核对函数的执行权为 t，BFF 为 f，学习服务直接读预留表为 f（只经函数）。
   - 执行后核对：走一道知行简答或文砺作文的判分（经 BFF，有预留），判分照常出结果，学习服务指标 `starbuddy_model_route_meter_check_total{outcome="allowed"}` 增加、`unavailable` 不再增加；告警不响。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0085`（已执行 0087 时先回滚 0087，见第 7c 步）。回滚只删这个函数，学习服务不用重启，路由接口回到照旧放行（记 `unavailable`），去重不受影响。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0085 --confirm staging:down:<个数>:0085
     ```
7c. **迁移 0087：能力观测与错因带证据等级**（specs/b18-observation-evidence-level；须人批准、复核人在场；第 7b 步之后，0086 未执行时不执行）：
   - 前提：0086 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0086）。学习服务镜像不用换；执行后要重启学习服务（启动时才核对列在不在）。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0087
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0087 --confirm staging:up:<个数>:0087
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_column_privilege('starbuddy_insight', 'platform.skill_observation', 'evidence_level', 'SELECT'), has_column_privilege('starbuddy_insight', 'platform.error_attribution', 'evidence_level', 'SELECT'), has_column_privilege('starbuddy_bff', 'platform.skill_observation', 'evidence_level', 'SELECT'), has_column_privilege('starbuddy_learning', 'platform.skill_observation', 'evidence_level', 'UPDATE')"
     kubectl -n starbuddy-staging rollout restart deployment/learning
     kubectl -n starbuddy-staging rollout status deployment/learning --timeout=180s
     ```
     `plan` 只列 0087 一个；最后版本 0087、条数 87；洞察服务对两张表的等级列读权限为 t，BFF 为 f，学习服务改等级为 f。
   - 执行后核对：重启后学习服务日志里不再出现 `inference_level_unavailable`；走一道阿鸦键盘作答的判分（经 BFF），`SELECT evidence_level, count(*) FROM platform.error_attribution WHERE created_at > now() - interval '10 minutes' GROUP BY 1` 只有 A；执行前写的行仍为空（不回填）。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0086`（已执行 0088 时先回滚 0088，见第 7d 步）。回滚删掉两列及其中已写的等级，其余数据不动；正在运行的学习服务认为列在，回滚后写观测与错因会报错（请求回错、可重试），所以**回滚后立即重启学习服务**（启动时核对到缺列，照旧写、不带等级）。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0086 --confirm staging:down:<个数>:0086
     kubectl -n starbuddy-staging rollout restart deployment/learning
     ```
7d. **迁移 0088：14 周岁以上学生本人的导出与删除**（specs/b16-student-self-data-rights；须人批准、复核人在场；第 7c 步之后，0087 未执行时不执行）：
   - 前提：0087 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0087）。BFF、学习服务、调度器镜像都不用换，也不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0088
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0088 --confirm staging:up:<个数>:0088
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_bff', 'platform.export_own_data()', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.request_own_erasure()', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.export_build(uuid, text)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.own_student_id()', 'EXECUTE'), has_column_privilege('starbuddy_bff', 'platform.erasure_request', 'requested_by_kind', 'SELECT')"
     psql "$PRIMARY_DSN" -X -c "SELECT export_audience, count(*) FROM platform.personal_table_registry WHERE export_topic IS NOT NULL GROUP BY 1 ORDER BY 1"
     ```
     `plan` 只列 0088 一个；最后版本 0088、条数 88；BFF 对本人导出、本人发起删除为 t，对内部导出构建、当前学生两个内部函数为 f，对发起人类型列为 t；清单里 `guardian` 3 个，其余都是 `both`。
   - 执行后核对：用合成家庭在家长端导出一次（经 BFF），包里仍有家长目标、家长观察、家长留言三个主题，孩子自述仍只有已对家长生效的项；家长端发起并撤回一次删除照常。开关 `self_data_rights` 保持关。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0087`（已执行 0089 时先回滚 0089，见第 7e 步）。回滚前先关 `self_data_rights`（BFF 本人入口上线之后）；down 脚本发现有学生本人发起的删除请求就中止（这类请求在回滚后的规则里不成立，由人决定怎么处理后再回滚）。回滚恢复家长导出、家长删除、到期执行与导出包兑换的旧版本，删掉两列与新函数；不用重启服务。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0087 --confirm staging:down:<个数>:0087
     ```
7e. **迁移 0089：导出包加入原始作答**（specs/b16-export-raw-answers；须人批准、复核人在场；第 7d 步之后，0088 未执行时不执行；上线前以专业法律意见为准，规格第六节 #1）：
   - 前提：0088 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0088）。BFF、学习服务、调度器镜像都不用换，也不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0089
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0089 --confirm staging:up:<个数>:0089
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'subject', 'SELECT'), has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'item_id', 'SELECT'), has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'request_idempotency_key', 'SELECT'), has_column_privilege('starbuddy_bff', 'platform.evidence_event', 'subject', 'SELECT')"
     psql "$PRIMARY_DSN" -X -c "SELECT relname, export_topic, export_audience, cardinality(export_columns), export_filter FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname IN ('attempt', 'evidence_event') ORDER BY 1"
     ```
     `plan` 只列 0089 一个；最后版本 0089、条数 89；authz 对学科、题目两列为 t，对幂等键为 f，BFF 对证据表仍为 f；清单两行分别是 `attempts`（7 列）、`responses`（6 列，行过滤只有四类 kind），受众都是 `both`。
   - 执行后核对：用合成家庭（有合成作答）在家长端导出一次（经 BFF），包里有 `attempts`、`responses`，`responses` 里只有 `response_text`、`response_choice`（及转写）四类，没有验证器轨迹、判分点片段、交互信号，也没有幂等键；其余主题与执行前相同。开关 `self_data_rights` 保持关。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0088`（已执行 0090、0091、0092 时先回滚它们，见第 7f、7g、7h 步）。回滚把两行清单的导出主题、列与行过滤置空，收回 authz 的两列读权限；不动数据、不用重启服务。回滚之前已下载的导出包不受影响。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0088 --confirm staging:down:<个数>:0088
     ```
7f. **迁移 0090：复测任务加原因 `slip_followup`**（specs/t28-dispute-followups PR 1；须人批准、复核人在场；第 7e 步之后，0089 未执行时不执行）：
   - 前提：0089 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0089）。BFF、学习服务、洞察服务、调度器镜像都不用换，也不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0090
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0090 --confirm staging:up:<个数>:0090
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'platform.retest_task'::regclass AND conname = 'retest_task_reason_check'"
     psql "$PRIMARY_DSN" -X -c "SELECT reason, status, count(*) FROM platform.retest_task GROUP BY 1, 2 ORDER BY 1, 2"
     ```
     `plan` 只列 0090 一个；最后版本 0090、条数 90；原因枚举是 0037 的六个值加 `slip_followup`；已有任务的原因与状态分布与执行前相同（执行前先记一份），没有 `slip_followup` 行。
   - 执行后核对：复测列表照常（用合成学生打开一次复测页）。staging 不开候选开关，学习服务不会建 `slip_followup` 任务；learning-internal 1.2.0 签字、去掉候选门槛之后才会有。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0089`（已执行 0091、0092 时先回滚它们，见第 7g、7h 步）。down 脚本发现表里有 `slip_followup` 行（不论开着还是已关闭）就中止并报出条数，由人决定怎么处理后再回滚（这些行只是练习任务，作答与证据不在这张表）；没有就把 CHECK 换回六个值。不用重启服务。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0089 --confirm staging:down:<个数>:0089
     ```
7g. **迁移 0091：异议流转表加“验证低于判断所述”结案**（specs/t28-dispute-followups PR 3；须人批准、复核人在场；第 7f 步之后，0090 未执行时不执行）：
   - 前提：0090 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0090）。BFF、学习服务、洞察服务、调度器镜像都不用换，也不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0091
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0091 --confirm staging:up:<个数>:0091
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT insight.dispute_step_allowed('i_know', 'verifying', 'resolved_unsupported', 'verification_below_claim'), insight.dispute_step_allowed('i_know', 'verifying', 'resolved_unsupported', 'verification_not_supported'), insight.dispute_step_allowed('i_know', 'open', 'resolved_unsupported', 'verification_below_claim')"
     psql "$PRIMARY_DSN" -X -c "SELECT kind, status, result_note_code, count(*) FROM insight.dispute GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"
     ```
     `plan` 只列 0091 一个；最后版本 0091、条数 91；三个流转依次为 t、t、f；异议的类型、状态与结论码分布与执行前相同（执行前先记一份），没有 `verification_below_claim` 行。
   - 执行后核对：合成学生对一条判断提“我其实会”照常（经 BFF）；异议列表照常。洞察服务的异议定时清理（`sweep_disputes`）目前没有接进定时命令行，执行后不会自动出现这类结案。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0090`（已执行 0092、0093、0094、0095、0096、0097、0098 时先回滚它们，见第 7h、7i、7j 步）。down 脚本发现有按 `verification_below_claim` 结案的异议就中止并报出条数，由人决定怎么处理后再回滚；没有就把流转表与异议守卫换回 0032 / 0072 的版本。不用重启服务。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0090 --confirm staging:down:<个数>:0090
     ```
7h. **迁移 0092：月度计划读时复核门槛**（specs/monthly-plan-gate-recheck；须人批准、复核人在场；第 7g 步之后，0091 未执行时不执行）：
   - 前提：0091 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0091）。BFF、学习服务、洞察服务、调度器镜像都不用换，也不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0092
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0092 --confirm staging:up:<个数>:0092
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_authz', 'insight.monthly_live_node(uuid, jsonb, text[])', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'insight.monthly_live_node(uuid, jsonb, text[])', 'EXECUTE')"
     psql "$PRIMARY_DSN" -X -c "SELECT p.proname, p.prosecdef, p.proowner::regrole, has_function_privilege('starbuddy_bff', p.oid, 'EXECUTE') FROM pg_proc p WHERE p.oid = 'insight.monthly_plan_guardian_view(uuid, date)'::regprocedure"
     ```
     `plan` 只列 0092 一个；最后版本 0092、条数 92；门槛复核函数 authz 为 t、BFF 为 f；家长视图仍是 SECURITY DEFINER（t）、属主 `starbuddy_authz`、BFF 可执行（t）。
   - 执行后核对：staging 不开月度计划，没有页面可看；函数口径由库测试（79zc）把关。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0091`（已执行 0093、0094、0095、0096、0097、0098 时先回滚它们，见第 7i、7j 步）。两个函数换回 0054 的版本（读时不核门槛），删除门槛复核函数；不动数据，不用重启服务。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0091 --confirm staging:down:<个数>:0091
     ```
7i. **迁移 0093：题目登记加题型**（specs/t3b-formal-mode-gaps；须人批准、复核人在场；第 7h 步之后，0092 未执行时不执行）：
   - 前提：0092 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0092），且**还没有登记过正式内容**（下面第一条查询为 0）。镜像都不用换，也不用重启。
     ```
     psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM platform.item"
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0093
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0093 --confirm staging:up:<个数>:0093
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_column_privilege('starbuddy_learning', 'platform.item', 'item_type', 'INSERT'), has_column_privilege('starbuddy_learning', 'platform.item', 'item_type', 'UPDATE')"
     ```
     `plan` 只列 0093 一个；最后版本 0093、条数 93；学习服务对题型列能写入（t）、不能修改（f）。
   - 之后才做内容登记（`tools/content-register` 三科的 SQL，由人执行），登记后核对 `SELECT subject, item_type, count(*) FROM platform.item GROUP BY 1, 2`：数学、道法没有空值，语文只有作文为空。
   - 已经登记过题目时：先停下。旧题没有题型，学生做这些题最多到“执行”，星不会亮；要登记一个新的内容版本，不能改旧行。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0092`（已执行 0094、0095、0096、0097、0098 时先按倒序回滚，见第 7j 步）。删除题型列，列里的数据随之删除；不用重启服务，掌握计算退回“没有题型”。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0092 --confirm staging:down:<个数>:0092
     ```
7j. **迁移 0094：再练提示记录**（specs/t5-tutoring 第二节；须人批准、复核人在场；第 7i 步之后，0093 未执行时不执行）：
   - 前提：0093 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0093）。学习服务镜像可以先换也可以后换。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0094
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0094 --confirm staging:up:<个数>:0094
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_table_privilege('starbuddy_learning', 'platform.practice_hint', 'SELECT'), has_column_privilege('starbuddy_learning', 'platform.practice_hint', 'hint_level', 'INSERT'), has_table_privilege('starbuddy_learning', 'platform.practice_hint', 'UPDATE'), has_table_privilege('starbuddy_bff', 'platform.practice_hint', 'SELECT')"
     ```
     `plan` 只列 0094 一个；最后版本 0094、条数 94；四个值依次为 t、t、f、f。
   - 重启学习服务（它只在启动时查一次表在不在），重启后日志里不再有 `practice_hints_unavailable`：
     ```
     kubectl -n starbuddy-staging rollout restart deployment/learning
     kubectl -n starbuddy-staging rollout status deployment/learning
     ```
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0093`（已执行 0095、0096、0097、0098 时先按倒序回滚，见第 7k、7l、7m、7n 步），**提示记录随表删除**：已经提交的作答里的提示等级不受影响，看过提示还没作答的题会按没看过记。
     回滚后马上重启学习服务，否则再练作答会因为读不到表而报错：
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0093 --confirm staging:down:<个数>:0093
     kubectl -n starbuddy-staging rollout restart deployment/learning
     ```
7k. **迁移 0095：转介记录**（specs/t6-referral-record；须人批准、复核人在场；第 7j 步之后，0094 未执行时不执行）：
   - 前提：0094 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0094）。学习服务与审核台都不用重启：每次都直接调库函数，执行后马上生效。审核台要先换成带“转介跟进”页面的镜像，跟进人才有地方处理；没换时记录照样写。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0095
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0095 --confirm staging:up:<个数>:0095
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_table_privilege('starbuddy_learning', 'platform.referral_notice', 'SELECT'), has_function_privilege('starbuddy_learning', 'platform.record_referral(uuid, text)', 'EXECUTE'), has_function_privilege('starbuddy_review', 'platform.take_referral(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.referral_overview()', 'EXECUTE')"
     ```
     `plan` 只列 0095 一个；最后版本 0095、条数 95；四个值依次为 f、t、t、f。
   - 指定跟进人（由 DBA 执行，应用改不了；没有指定时记录照样写，但没有人能看到是谁，审核台首页会提示“还没有指定跟进人”）：
     ```
     psql "$PRIMARY_DSN" -X -c "INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES ('<跟进人的 staff 账号 ID>', 'referral_followup', '<授予人>')"
     ```
     授权后请跟进人登录审核台，打开“转介跟进”，应能看到列表（没有记录时显示“没有待跟进的记录”）；没有权限的教研只看到一句汇总。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0094`（已执行 0096、0097、0098 时先按倒序回滚，见第 7l、7m、7n 步）。**没跟进完的转介记录随表删除**，跟进人的权限也一起收回，所以先由跟进人处理完再回滚；不用重启服务，学生照样看到转介话术，只是不再留记录（日志里会有 `referral_record_failed`，告警会响）。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0094 --confirm staging:down:<个数>:0094
     ```
7l. **迁移 0096：转介跟进人查看监护人手机号**（specs/referral-contact；须人批准、复核人在场；第 7k 步之后，0095 未执行时不执行）：
   - 前提：0095 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0095）。审核台不用重启；要先换成带“显示监护人手机号”按钮的镜像，跟进人才看得到入口。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0096
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0096 --confirm staging:up:<个数>:0096
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_review', 'platform.referral_contact(uuid)', 'EXECUTE'), has_function_privilege('starbuddy_bff', 'platform.referral_contact(uuid)', 'EXECUTE'), has_table_privilege('starbuddy_review', 'platform.account_contact', 'SELECT')"
     ```
     `plan` 只列 0096 一个；最后版本 0096、条数 96；三个值依次为 t、f、f。
   - 查谁看过（由 DBA 执行，只在需要核查时）：`SELECT id, contact_views FROM platform.referral_notice WHERE contact_views <> '[]'`，里面只有教研账号与时间，没有手机号。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0095`（已执行 0097、0098 时先按倒序回滚，见第 7m、7n 步），**谁看过手机号的记录随列删除**，需要留底时先抄出；转介记录不受影响，不用重启。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0095 --confirm staging:down:<个数>:0095
     ```
7m. **迁移 0097：转介记录保留期清理**（specs/referral-retention；须人批准、复核人在场；第 7l 步之后，0096 未执行时不执行）：
   - 前提：0096 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0096）。**先执行它，再换带这张表清理的调度器镜像**；180 天这个期限要与隐私政策一致。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging --to 0097
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --to 0097 --confirm staging:up:<个数>:0097
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT has_function_privilege('starbuddy_scheduler', 'platform.retention_purge_referral_notice(timestamptz, integer)', 'EXECUTE'), has_function_privilege('starbuddy_review', 'platform.retention_purge_referral_notice(timestamptz, integer)', 'EXECUTE')"
     ```
     `plan` 只列 0097 一个；最后版本 0097、条数 97；两个值依次为 t、f。执行本身不删数据。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0096`（已执行 0098 时先回滚 0098，见第 7n 步），先换回不清理这张表的调度器镜像；**已经删掉的记录不会恢复**。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0096 --confirm staging:down:<个数>:0096
     ```
7n. **迁移 0098：只触发 1 次的转介记录 90 天后删除**（specs/referral-retention；须人批准、复核人在场；第 7m 步之后，0097 未执行时不执行）：
   - 前提：0097 已执行（`SELECT max(version) FROM deploy_meta.schema_migrations` 为 0097）。90 天这个期限要与隐私政策一致。不用换镜像、不用重启。
     ```
     python3 deploy/migrate/migrate.py plan --dsn-env PRIMARY_DSN --target-label staging
     python3 deploy/migrate/migrate.py up --dsn-env PRIMARY_DSN --target-label staging --confirm staging:up:<个数>:0098
     psql "$PRIMARY_DSN" -X -c "SELECT max(version), count(*) FROM deploy_meta.schema_migrations; SELECT pg_get_functiondef('platform.retention_purge_referral_notice(timestamptz, integer)'::regprocedure) LIKE '%90 days%'"
     ```
     `plan` 只列 0098 一个；最后版本 0098、条数 98；最后一个值为 t。执行本身不删数据，之后由每日的 `retention-purge` 删。
   - 回滚（只在执行后发现问题时，须人批准）：`down --to 0097`，清理函数恢复成 0097 的版本；**已经删掉的记录不会恢复**。
     ```
     python3 deploy/migrate/migrate.py down --dsn-env PRIMARY_DSN --target-label staging --to 0097 --confirm staging:down:<个数>:0097
     ```
7. **服务间 readyz 一并核对**（从前端容器经 Service 的 clusterIP 访问，同时验证 `*_EXTRA_HOST` 的 Host 放行；每条应打印 200）。
   首次部署不含知识服务（D3），循环里没有它；补部署后把 `http://10.96.100.12:8790/readyz` 加回循环：
   ```
   for u in http://10.96.100.10:8788/readyz http://10.96.100.14:8791/readyz http://10.96.100.13:8792/readyz http://10.96.100.30:8787/readyz; do
     kubectl -n starbuddy-staging exec deployment/web -c web -- node -e "fetch(process.argv[1]).then(r=>{console.log(process.argv[1], r.status);process.exit(r.status===200?0:1)}).catch(()=>process.exit(1))" "$u"
   done
   ```
8. **采集**（ARMS 与 SLS 组件就绪后）：
   ```
   kubectl apply -f <部署目录>/observability.yaml
   ```
9. **按旧时长签发的学生会话**（PLT-24 把学生会话改为最长 12 小时、空闲 1 小时，`services/bff/config/auth.json`；时长在签发时写进每一行会话，
   改配置只影响新会话，`specs/launch-test-2026/pr28-review-notes.md` S3）。**首次部署的库是新建的，这一步应查到 0 行、直接跳过**；
   只有这个环境在 PLT-24 之前跑过旧版本 BFF、签发过学生会话时才需要处理。先只读核对（跳板，`PRIMARY_DSN`，同第 3 节）：
   ```
   psql "$PRIMARY_DSN" -X -c "SELECT count(*) FROM platform.auth_session WHERE origin = 'guardian_handoff' AND revoked_at IS NULL AND expires_at > now() AND (idle_timeout > interval '1 hour' OR expires_at - created_at > interval '12 hours')"
   ```
   不为 0 时，**须人批准、复核人在场**，让这些会话失效（学生回到家长那里重新打开学生模式即可；没有专门的失效原因，用 `logout_all`，
   加新原因要改迁移）：
   ```
   psql "$PRIMARY_DSN" -X -1 -c "UPDATE platform.auth_session SET revoked_at = now(), revoked_reason = 'logout_all' WHERE origin = 'guardian_handoff' AND revoked_at IS NULL AND expires_at > now() AND (idle_timeout > interval '1 hour' OR expires_at - created_at > interval '12 hours')"
   ```
   以后再改 `auth.json` 的会话时长时，同样按这一步处理。

---

## 5. 开关与内容（`deploy/flags/staging.yaml` 的 pending 项逐个解除）
开关取值已按矩阵写在清单里；pending 只说明“开关开、但还不可用”。每解除一项，另起 PR 改矩阵（去掉该 pending），涉及配置、契约或人设的照必停项走 `[NEEDS-HUMAN]`。
**解除之前，相关接口返回 501 / 503 属预期**，走查时按预期记录，不算故障。

| pending | 涉及（矩阵 id） | 解除前提 | 解除前的预期 |
|---|---|---|---|
| `migration_0058` | `math`、`daofa`、`chinese_grading`、`today_plan`、`diagnosis`、`practice`、`retest`、`today_snapshot`、`lesson`、`process_diagnose_after_grade`、`practice_subjective` | 第 3 节主实例执行 0058，学习服务就绪且执行权核对为 t | 学习服务拒绝启动；BFF 调学习服务的接口不可用（本手册的顺序保证 0058 先于学习服务） |
| `signed_content` | `today_plan`、`diagnosis`、`practice`、`retest`、`star_map`、`today_snapshot`、`lesson`、`process_diagnose_after_grade`、`practice_subjective` | **教研签字**：掌握配置（`mastery-aya`）、再练、复测、今日编排配置与题面来源放进 `starbuddy-signed-config` 后（`practice_subjective` 另要道法教研在再练配置里填 `subjective_subjects: ["zhixing"]`） `kubectl -n starbuddy-staging rollout restart deployment/learning` | 再练 501 `PRACTICE_UNAVAILABLE`、复测 501 `RETEST_UNAVAILABLE`、今日编排 501 `TODAY_UNAVAILABLE`、诊断题面 501；星图不展示未经签字的结论（规则 11） |
| `model_provider` | `daofa`、`chinese_grading`、`process_diagnose_after_grade`、`practice_subjective` | **模型供应商开通**：按 `deploy/config/README.md` 第 7 节由人完成开通、协议与登记、填写快照名与 `allowed_hosts`、批准后改 `approved`；建 `starbuddy-model-vendors` 并解开清单里的接线行；IaC 填 `model_egress_fqdns` 并完成第 1 节阶段 D；学习服务 Pod 加 443 出网策略（写法见清单注释） | 模型路由接口 503 `ROUTE_UNAVAILABLE`，道法判分推理与作文批改不可用；超限时 503 且 `detail` 为 `ROUTE_BUDGET_EXCEEDED` |
| `human` | `chinese_grading`、`lesson`、`practice_subjective` | 语文：由人确认“只开批改”的口径（没有专门开关，靠选科与内容范围约束）；讲评课：页面与入口文案由人写人审（L9；staging 可带占位，pilot 之前须换掉）；道法简答：简答输入框、等复核状态与 AI 资源 402 原因的文案由人写人审（staging 可带占位，pilot 之前须换掉） | 文砺的 diagnose / plan 照常可用；讲评课页面显示占位文案；道法简答的输入框与等复核状态显示占位文案，AI 资源的 402 一律显示通用的“暂时无法完成” |
| `migration_0064` | `lesson` | 首次部署随第 3 节一起执行（首次到 0074）；副本演练后在主实例执行 0064（讲评课会话表 `platform.lesson_session` 与提问计数函数，specs/stage-lesson-session ③b-4）；`starbuddy-learning` 里放好 `lesson-ticket-secret` | 学习服务拒绝启动（设了 `LEARNING_LESSON_TICKET_SECRET` 而 0064 不在）；签字的讲评课到位之前，0064 执行后讲评课目录也为空、按地址打开回“这节课打不开”（`signed_content`） |
| `migration_0065` | `review_console` | 首次部署随第 3 节一起执行（首次到 0074）；副本演练后在主实例执行 0065（复核人查看作答原文的审计表 `platform.review_answer_view` 与库函数 `platform.review_task_answer`，specs/review-answer-view）；没有开关 | 审核台其余功能照常；复核任务详情页的“查看作答原文”回 503（`ANSWER_VIEW_UNAVAILABLE`），复核人只能看判分结论与分数 |
| `migration_0066` | `review_console` | 首次部署随第 3 节一起执行（首次到 0074）；副本演练后在主实例执行 0066（复核改判：改判记录表 `platform.review_regrade`、原因码白名单、改判结案函数、普通结案不再收“需要改判”、判分取代按复核结案绑定，specs/review-regrade）；没有开关。注意 0066 起维持原判写出的替代判分也由库核对一致（学习服务 `review-replace` 已按此写）。替代判分由调度器按签字时间表里的 `review-replace` 任务定时写出（specs/review-replace-schedule）；时间表没填这一项时由运维手动 `--once review-replace`。设了签字掌握配置（`LEARNING_MASTERY_CONFIG_*`，与 `mastery-sweep` 同一组）的学科，写出后同一轮立即重算那次作答的掌握（specs/review-replace-mastery），输出里 `mastery_failed_units` 非 0 时退出码 1、记 alert，次日对账补上 | 审核台其余功能与维持原判照常；改判与改判原因码回 503（`REGRADE_UNAVAILABLE`），详情不显示改判记录，复核人无法把判错的结论改过来 |
| `migration_0059` | `internal_test_ops` | 首次部署随第 3 节一起执行（首次到 0074）；副本演练后在主实例执行 0059（LT-06 问题反馈表、退出记录表与库函数）；之后由人决定是否把 BFF、前端的 `STARBUDDY_INTERNAL_TEST` 与审核台后端的 `REVIEW_CONSOLE_INTERNAL_TEST` 一起设为 `internal_test`（步骤见 `docs/ops/internal-test-runbook.md`） | 三处都不设：没有问题反馈、退出测试入口与审核台的反馈、退出状态页（路由不注册，404）；BFF 不做退出判断 |
| `kms_instance` | `internal_test_ops` | **真实数据门槛**（LT-03 决定记录第 15 条，见 3.3）：买 KMS 实例、IaC 加回自建密钥，RDS 换自建密钥、ACK 开启 Secret 落盘加密（去掉 `disable_encryption`），评估凭据切回凭据管家，并经用户另行确认 | 内部成员测试不开放；staging 只放合成数据 |
| `migration_0060` | `model_call_log` | 首次部署随第 3 节一起执行（首次到 0074）；副本演练后在主实例执行 0060（模型调用记录表 `platform.model_call_log`、聚合函数 `platform.model_call_stats` 与留存删除函数，specs/plt-model-call-log）；之后由人决定是否把学习服务的 `LEARNING_MODEL_CALL_LOG` 设为 `1`（启动时核对 0060 与 INSERT 权限，不过拒绝启动），并把留存删除任务 `model-call-purge` 写进签字时间表 `schedule.signed.yaml`；打开后看 `starbuddy_model_call_log_written_total` 增长，告警 `StarbuddyModelCallLogWriteFailed`、`StarbuddyModelCallLogDropped` 不响 | 不设：调用记录只写结构化日志与指标（与之前一致），没有可对账的库内记录；运营与成本导出读不到 `platform.model_call_stats` 的数据 |

- `model_provider` 解除后的验证（由人在有凭据的 staging 执行环境，限次）：`make model-smoke SMOKE_ENV=staging MAX_CALLS=5`（只打印状态、耗时、token 与快照名是否一致）；
  点点人设回归按 `evals/persona/README.md` 的 staging 步骤（`compare.py` 必须显式给 `--max-calls`），并跑 `make eval-persona`。
- 保持关、不解除：`english`、`mock_exam`、`monthly_plan`、`stage_whiteboard`、`knowledge_read_cache`、`knowledge_weknora_backend`（WeKnora 未部署、技术验证未做）、`family_goals`、`subject_gate`；`dev_only` 一律不设。
- 公共知识层内容（地图、题库、页面快照）只经审核台由教研签字发布；个人层数据永不进入公共层（规则 13）。

---

## 6. 走查（内部成员测试开放前；两人一组，按项记录通过 / 预期不可用 / 失败；不买 KMS 实例期间只用合成数据，见 3.3 真实数据门槛）
测试账号用内部成员（成年员工）的白名单号码；走查记录不写手机号、验证码与任何学生信息。
1. **内部访问（VPN）**：经 VPN 打开 `https://<内网访问地址>`，证书由私有 CA 签发且受信；不在 `office_vpn_cidrs` 的来源访问失败；公网无入口
   （`kubectl -n starbuddy-staging get svc web` 只有内网地址；IaC 无 DNAT、无公网负载均衡）。
2. **OTP 白名单登录**：管理员在 OOS 加密参数里更新 `starbuddy-staging/starbuddy-staging-otp`（条目窗口 ≤ 24 小时、id 不复用），同步后用白名单号码登录成功；同一条目再次使用失败
   （成功即作废）；非白名单号码的表现与现状一致（不投递）；BFF 应用日志与 SLS 里没有验证码与手机号原文；审计文件行数增加：
   `kubectl -n starbuddy-staging exec deployment/bff -c bff -- wc -l /var/lib/starbuddy/audit/otp-audit.jsonl`。
3. **同意书版本**：前端展示的两份文书版本与 `starbuddy-staging` ConfigMap 登记一致；家长签署后记录的是登记版本；监护人同意书未签时的行为按产品设计核对，结果以实际为准记录。
4. **三科判分链路**：
   - 数学（阿鸦）：一次判分返回带 `evidence_ids`、`confidence`、`source_version`、`model_version`、`human_review_required`；计量经 BFF 预留、结算（指标
     `starbuddy_meter_reserve_total`、`starbuddy_meter_settle_total` 增加；学习服务写入前核对 `starbuddy_learning_meter_check_total` 有放行）；
   - 道法（知行）、语文批改（文砺）：模型供应商未开通时为 503 `ROUTE_UNAVAILABLE`（适配器按不可用处理，界面给可读提示），预留应回滚（`starbuddy_meter_release_total` 增加、不扣次）
     ——属预期；开通后重走一遍。
   - 道法过程诊断（`process_diagnose_after_grade`，specs/zhixing-process-diagnose-staging）：再练（或复测）做一道道法题，判分成功后
     `starbuddy_learning_process_diagnose_total{subject="zhixing", outcome="ok"}` 加一，同一张票据重试时 `outcome="dedup"` 加一；作答页面与开关关时没有区别，
     不多扣次（这道作答的计次只有一次，学习服务的 `starbuddy_learning_meter_check_total` 多一次放行）；告警 `StarbuddyProcessDiagnoseFailing` 不响。三个 pending 未解除时没有道法再练可做，记为预期不可用。
   - 道法简答（`practice_subjective`，specs/zhixing-practice-subjective-staging）：
     - 作答：再练里做一道道法简答（多行输入框、显示已写字数与上限），作答返回“待复核”，条目显示等复核、不再出新题；BFF 的 AI 预留与结算各加一
       （`starbuddy_meter_reserve_total`、`starbuddy_meter_settle_total`，资源 `ai_active_time`、1 分钟），学习服务计量核对放行；
       过程诊断 `starbuddy_learning_process_diagnose_total{subject="zhixing", outcome="ok"}` 加一（预留中放行，PR 98）；
     - 复核：审核台能看到这条复核任务，以 upheld 结案后条目进入下一轮（或闭环）；`starbuddy_review_queue_backlog` 随之减一；
     - 复测同样走一遍；输入框与状态是占位文案，记为预期（pending `human`）；四个 pending 未解除时记为预期不可用。
5. **星图**：只展示已在判断账本里“成立 / 假设”的陈述（规则 11）；掌握配置未签字时按第 5 节记录为预期不可用。BFF 的 `shell.json` 星图两张表为空时（3.3 第 4 步最后一条），星全部是中性底星、不显示星数说明，也记为预期。
6. **家长端**：首份报告、周报、对账卡（需要 3.3 第 4 步登记的模板；没登记时没有判断，记为失败。两个节点模板用 `{node_name}`、对学生与家长可见（核对表 3-14，用户 12-04 定）：节点句显示节点名，不应出现节点编码；节点名与星图节点名同一来源（经审核台发布的地图里 active 的节点），判断的节点不在已发布地图里时这一句不出，全部不出时首份报告不生成——首次部署前由教研经审核台发布一份数学地图（核对表 4-21，用户 12-04 定），所以这里按正常项核对，节点句缺失记为失败；对账卡只给 agent 与家长，学生端看不到也属预期）、为什么 / 我不同意、授权与删除——删除请求提交后按设计生效（上线测试通过条件：100% 生效）；家长只看到按档案授权的孩子（规则 5）。
7. **审核台**：教研账号能登录、看到复核队列；`starbuddy_review_queue_backlog` 与界面一致。
8. **指标与日志**：ARMS 里六个后端（首次部署不含知识服务时为五个，D3）的采集目标都在、`starbuddy_ready` 为 1；`starbuddy_http_requests_total` 有数；SLS `app` 日志库能按 `service`、`route`、
   `request_id` 查到，抽查若干行没有手机号、令牌、作答原文；适配器与前端日志不进 SLS（按设计）。
9. **告警测试**：ARMS 控制台导入 `deploy/observability/alerts.yaml` 与 `deploy/observability/dashboards/*.json`，由人配置接收人与通知渠道；先用控制台的通知测试，
   再临时加一条只在控制台存在的测试规则（表达式恒为 1、持续 0 分钟），确认值守收到后删除。之后核对 `StarbuddyServiceDown`、`StarbuddyNotReady` 等规则状态为正常。
   阈值仍是占位缺省，待人签字（SLO 通过线）。
10. **恢复演练**：按 `weekly-restore-verify.md` 做第一次（没有上周报告时不给 `--baseline`，报告作为下周基线）；同时按 `rds-restore-and-migrate-rehearsal.md`
    第 6 节核对探针、NetworkPolicy（不带 `starbuddy/db-client` 标签的 Pod 连 RDS 失败）、服务端强制 TLS、服务间 Host 与出网（阶段 D 完成后：学习服务 Pod
    访问白名单主机名 443 成功、其他公网与其他 Pod 出网失败）。

---

## 7. 回滚（不含 destroy；任何销毁须另行确认）
| 阶段 | 回滚方式 |
|---|---|
| 第 0 节准备 | 撤销 RAM 策略挂载、停用子账号凭据；状态桶与锁表保留（不删） |
| 第 1 节 Terraform | 某阶段 apply 失败：状态已在远程后端，修正后重新 plan、逐次确认、再 apply（失败的资源会在下一次 plan 里出现）；变更有误：回到上一版 IaC 提交再 plan / apply（`rollback.md` 第 4 节），plan 里出现删除或替换就停下；**不执行 destroy**——要撤掉某个资源，另行写明理由、范围与计费影响，经用户单独确认（包年包月资源下单后不可按量退订）；锁表残留锁只在确认没有进行中的 apply 后由人处理 |
| 第 2 节镜像 | 不部署未验签的摘要（首次部署按 D7 不加签，只部署本次流水线记录的摘要）；有问题的版本不填进部署副本，重新从上一版提交触发流水线；已部署的按 `rollback.md` 第 1 节换回上一版摘要 |
| 第 3 节数据库 | 副本演练失败：主实例不动，释放副本，回到开发修迁移；主实例 up 中途失败：每个迁移单独一个事务，已执行的是前缀，先前向修复，必须回退时先在副本演练 `down --to <版本>`，再按 `rollback.md` 第 2 节在主实例执行（不要 down 0058，学习服务会拒绝启动）；数据被错误改写：`rollback.md` 第 3 节按时间点恢复 |
| 第 4 节 k8s | 停服务用缩容（`kubectl -n starbuddy-staging scale deployment/<服务> --replicas=0`），不删命名空间与 PVC（存储类 Retain，盘与审计文件要保留）；换回上一版镜像或上一版部署副本按 `rollback.md` 第 1 节；凭据错误在 OOS 加密参数里改回上一个取值，等同步后 `rollout restart` |
| 第 5 节开关与内容 | 用上一版部署副本把开关取值改回关（或撤回接线行、撤下供应商密钥），`kubectl apply` 后 `rollout status`；矩阵 PR 同步回退 |
| 第 5 节：道法过程诊断 | 只把学习服务的 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 设为 `0`（或删掉这一行），`kubectl apply` 后 `rollout restart deployment/learning`；不涉及迁移与数据，已写入的观察保留；矩阵同步改回关 |
| 第 5 节：道法简答 | 从签字再练配置的 `subjective_subjects` 去掉 `zhixing`（重新签字、核对、放回 OOS，同步后）`rollout restart deployment/learning`；道法条目回到“没有客观题可出”，已发出的简答票据作答回 501、预留释放不扣次；已写入的判分、复核任务与观察保留；矩阵同步改回关 |
| 第 6 节走查 | 走查中发现个人信息泄漏风险：先停对外入口（web 缩容到 0），再按事故流程处理；OTP 条目由管理员撤下 |
