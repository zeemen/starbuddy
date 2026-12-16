# B16 · 删除覆盖的已知缺口 · 规格

- 状态：**已确认（2026-12-16，用户“六条按默认，推 spec PR”）**：第五节六条都按默认；规格 PR 合并后做实现 PR（迁移 0083 草稿），首行 `[NEEDS-HUMAN]`。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` B16（硬 5“删除覆盖全表”；负责人：合规、技术负责人）；
  - `specs/sie-03-dispute-reconcile/lessons.md` “发现的覆盖缺口与待人确认”第 1、2、3、5、6、7 条；
  - `specs/metering-schema-sprint1/lessons.md:90`（计量流水只追加）；
  - `specs/b17-guardian-evidence-scope/spec.md` 第五节第 4 条（导出不含原始作答，记进 B16）；
  - 用户 2026-12-16 选“B16 删除覆盖缺口”。
- **依据**：
  - 迁移 0015（试用领取）、0018 / 0020 / 0024 / 0039 / 0040 / 0048（staff 表）、0029（认证）、0035（个人层表清单与删除执行）、
    0055（删除执行函数的最新定义）、0063（留存清理）、0081（导出包暂存）；
  - 库测试 `db/tests/79p_erasure.sql`、`db/tests/79q_erasure_coverage.sql`；
  - CLAUDE.md 规则 2（个人层单一真相源）、规则 5（RLS 变更必须附测试）、规则 8（只用合成数据）。
- **必停项判断**：
  - 改删除执行函数、个人层表清单、表权限与 RLS，要一份迁移草稿；
  - 实现 PR 首行 `[NEEDS-HUMAN]`；
  - 迁移由人先在副本演练，再执行。

## 一、现状（2026-12-16 核对 main `4ae2b9e`）

B16 登记时列了 7 项。逐项核对如下：

| # | 缺口 | 现状 | 本任务 |
|---|---|---|---|
| 1 | 档案页无表 | **已关**：0037 建表并登记清单 | 不动 |
| 2 | staff 表只靠函数保证不含学生账号 | 仍在，实际是 **7 张**（原登记写“四表”，后来又加了 3 张） | **做**（第二节 1） |
| 3 | `trial_claim` 豁免理由与实际不符 | 仍在；79q 单列一条“现状”断言 | **做**（第二节 2） |
| 4 | 认证两表的手机号摘要不在清单 | 有留存清理（0063），没进清单 | **做一半**（第二节 3） |
| 5 | 库外存储不在覆盖范围 | 导出包暂存已落库并进清单（0081）；对象存储、备份、日志仍不在 | 不做，只登记 |
| 6 | 计量流水只追加，与未成年人删除权冲突 | 未定 | 不做，合规决定 |
| 7 | 14 周岁以上学生本人的导出与删除入口 | 未做 | 不做，另起任务 |

另外两条相关记录：
- sie-03 lessons 第 6 条“79p 漏检谓词改坏”：已由 W13 技术债 T20 补上（79p 给两名学生各写探针行，见 `79p_erasure.sql:253`）。本任务不动。
- B17 第五节第 4 条“导出不含原始作答”：属于缺口 7 一类的权利范围问题，本任务只登记。

### 1. staff 表

清单里有 9 张“只含教研账号”的豁免表。其中只有 2 张有库层守卫（`BEFORE INSERT OR UPDATE` 触发器核对 `account.kind = 'staff'`）：
- `staff_credential`（0020）；
- `staff_permission`（0048）。

另外 7 张只靠属主 authz 的函数核对 staff 账号。应用角色都没有 INSERT（79q 已断言），但库里没有东西拦住“属主或 DBA 误写一行学生账号”：

| 表 | 账号列 | 迁移 | 只追加（拒绝 UPDATE / DELETE） |
|---|---|---|---|
| `staff_session` | `account_id` | 0020 | 否 |
| `content_signoff` | `account_id` | 0018 | 是 |
| `map_change_signoff` | `account_id` | 0018 | 是 |
| `tag_candidate_signoff` | `account_id` | 0024 | 是 |
| `release_record` | `signer` | 0039 | 是 |
| `policy_signoff` | `account_id` | 0040 | 是 |
| `policy_source_domain_change` | `actor_account_id` | 0048 | 是 |

后果：误写入的学生账号行，删除执行时会按“豁免”留下来。

### 2. `trial_claim`

- 表结构（0015）：每个家庭一行，`student_id REFERENCES student_profile ON DELETE SET NULL`。
- 清单里的豁免理由写“档案删除时学生键置空（0015）”。但删除执行（0055 `execute_due_erasures`）**不删档案行**，只标 `erased_at`、停用账号。所以外键的 SET NULL 从不触发，执行后这一行仍带被删学生的 ID。
- 79q 第 500 行把这一点写成“现状（待人确认）”断言。
- 没有任何代码读 `trial_claim.student_id`。领取时查重只看 `household_id` 与 `trial_claim_phone`（0015 第 703–707 行），写入只在 0015 第 722 行。

### 3. 认证两表

| 表 | 摘要列 | 怎么算的 | 留存清理（0063） |
|---|---|---|---|
| `auth_otp_challenge` | `phone_digest` | 库里 `sha256(手机号)`，不加盐（0029 `auth_otp_issue`） | 过期后 1 天 |
| `auth_rate_counter` | `key_digest` | BFF 用密钥算 HMAC（`rateKey`），库里算不出来 | 窗口开始后 2 天 |

- 两张表都没有学生键，79p 的“带学生键的表都已登记”查不到它们。
- 学生账号可以有手机号（`account_contact`，清单里是 delete），但学生没有验证码登录入口，所以 `auth_otp_challenge` 里实际很少有学生号码的行。
- 不加盐的 11 位手机号摘要可以被枚举还原。

## 二、默认做法

一份迁移 0083 草稿，做三件事。都不改 BFF、学习服务、洞察服务的代码。

### 1. 给 7 张 staff 表加守卫触发器

- 新建一个共用函数 `platform.guard_staff_account()`，触发器参数传账号列名。账号不是 `kind = 'staff'` 就抛 `check_violation`（23514），与 0020 的写法一致。
- 7 张表各挂一个触发器：
  - `staff_session`：`BEFORE INSERT OR UPDATE OF account_id`；
  - 6 张只追加的表：`BEFORE INSERT`。它们已经拒绝 UPDATE，再挂 UPDATE 没有意义。
- 迁移开头先核对存量：7 张表里只要有一行指向非 staff 账号，迁移就中止并报出表名，由人处理后再执行。
- 不改清单策略，仍是 exempt，理由不变。

### 2. 删除执行时把 `trial_claim.student_id` 置空

- 在 `execute_due_erasures` 里、停用账号之前，加一句 `UPDATE platform.trial_claim SET student_id = NULL WHERE student_id = <被删学生>`。
  - 以 0055 的最新定义为底本 `CREATE OR REPLACE`，其他逻辑一字不改。
  - 行按家庭保留，`claimed_at` 不动。家庭不能因为删了孩子就再领一次试用。
- 删除执行身份 eraser 补授 `trial_claim` 的 `SELECT (student_id)`、`UPDATE (student_id)`，再加一条只给 eraser 的 RLS 策略。
- 清单里的豁免理由改成：“试用领取记录按家庭防重复领取，只含时间；删除执行时学生键置空（0083）”。
- 清单策略仍是 exempt：行要留着，只是去掉学生键。

### 3. `auth_otp_challenge` 进清单（delete）；`auth_rate_counter` 只登记留存

- `auth_otp_challenge` 登记为 delete：
  - 谓词：`phone_digest` 等于被删学生账号在 `account_contact` 里的手机号的 `sha256`；
  - `delete_order` 排在 `account_contact`（71）之前，否则手机号先删了就算不出摘要；
  - 回执范围 `facts`；eraser 补授所需的 SELECT、DELETE 与 RLS 策略。
- `auth_rate_counter` 不进清单：
  - 键是 BFF 用密钥算的 HMAC，库里没法按学生找到；
  - 靠 0063 的留存清理兜底，最长留 2 天。
  - 在 sie-03 lessons 与 w13 B16 里写明这个上限。
- 学生手机号与家长手机号相同（家里共用一个号）时，删学生会顺带删掉家长那个号码正在用的验证码。验证码最长 15 分钟有效，家长重发一次即可，可以接受。

### 测试与文档

- 79q：
  - 第 500 行的“现状”断言翻过来：执行后 `trial_claim` 行还在，`student_id` 为空，`household_id` 与 `claimed_at` 不变。
  - `t.q_seed` 给两名学生各写一条验证码记录（超级用户身份，号码用学生的合成手机号）。全库扫描自动把摘要 hex 算进内容标记，执行后应为零处。
  - 7 张 staff 表各加一条“学生账号写不进去”（23514）。
- 79p：清单条数与 eraser 权限断言随之更新。
- 库变异（`db/tests/mutations.sh`）新增一组“删除覆盖：”，至少包括：
  - 去掉任一张 staff 表的守卫；
  - 删除执行不再置空 `trial_claim`；
  - `auth_otp_challenge` 的谓词改坏；
  - `delete_order` 排到 `account_contact` 之后。
- 授权快照、策略快照更新。
- 渗透测试夹具（`db/pentest/fixtures.sql`）给每名学生补一条验证码记录，否则夹具自检会报“缺学生”。
- 部署手册、核对清单、`test_runbooks` 加 0083。
- 更新 w13 B16、sie-03 lessons 第 1–3 条的状态。

## 三、不做

- **库外存储**（对象存储、备份、日志）：等对象存储真正接入时，在接入任务里登记删除路径。备份的保留期与删除方式由运维和合规定。
- **计量流水**（`usage_ledger`、`usage_reservation`、`entitlement`、`practice_log`、`subscription`）：只追加的账务记录与未成年人删除权怎么平衡，是合规决定，也是计量必停项。本任务不改策略，也不改理由。
- **14 周岁以上学生本人的导出与删除入口**：涉及前端、BFF 路由与同意流程，另起任务。
- **导出包加入原始作答**：可携带权的范围另议。
- **档案行与账号行的注销、去标识**：随 PLT 账号注销流程。
- `trial_claim_phone`（家长手机号摘要）：属于家长与家庭，不是学生个人层，维持豁免。

## 四、验收

1. 迁移 0083 草稿 up / down / up 通过 `make db-test`（`CONTRACT_STRICT=1`）。
2. 7 张 staff 表：用学生账号或家长账号写入都得 23514；用 staff 账号走原有函数路径照常成功（现有 79b、79c、79t、79u、79v 等照常通过）。
3. 删除执行后：
   - `trial_claim` 行在、学生键为空；
   - 该学生手机号的验证码记录零行；
   - 79q 全库扫描里，该学生的 ID 只出现在理由已确认的豁免表里（这次起不再含 `trial_claim`）。
4. 兄弟姐妹与其他家庭的 `trial_claim`、验证码记录不受影响。
5. 新增库变异全部被发现；授权快照与策略快照更新。
6. `make check` 通过；`pentest-env-test`、攻击面检查、`deploy/tests` 通过。

## 五、待人确认（括号里是默认；2026-12-16 全部按默认确认）

1. **staff 表的处理方式**：（**加守卫触发器**）。另一种是把 7 张表改成 delete 策略，但 5 张签字表是只追加的审计记录，删不得，所以不选。
2. **`trial_claim` 的处理方式**：（**删除执行时置空学生键**）。另一种是只改豁免理由、承认学生 ID 留在表里。不选的原因：留着的学生 ID 没人读，却让删除后全库仍能按 ID 找到这个学生。
3. **`auth_otp_challenge` 进清单**：（**进，delete**）。另一种是不进清单、只靠 0063 的 1 天留存兜底。默认选进清单，因为谓词在库里算得出、成本低，而且能让 79q 的全库扫描覆盖它。
4. **`auth_rate_counter`**：（**不进清单，靠 2 天留存兜底**）。库里算不出 HMAC 键，要进清单就得让 BFF 在删除时配合清理，不值得。
5. **共用号码时顺带删掉家长的验证码**：（**接受**）。
6. **0083 的执行时机**：（**随下一批迁移一起执行**）。三件事都不改应用代码，执行前后应用行为不变；守卫触发器的存量核对若不通过，迁移会中止，不会写坏数据。
