# B16 · 删除覆盖的已知缺口 · 实现记录

## 实现（迁移 0083 草稿）
- staff 七表共用一个触发器函数 `platform.guard_staff_account()`，触发器参数传账号列名。
  - BEFORE 触发器先于非空与外键约束执行，所以 79q 只填账号列就能证明学生账号被拦（23514），不用为七张表各凑一行合法数据。
  - 只追加的六张只挂 INSERT；`staff_session` 挂 INSERT 与 `UPDATE OF account_id`。
- 删除执行函数以 0055 为底本，只在停用账号前加一句置空 `trial_claim.student_id`；回滚恢复 0055 原文。
- `auth_otp_challenge` 的清单谓词用 `account_contact` 里学生账号手机号的 sha256；`delete_order` 69，排在 `account_contact`（71）之前。
  eraser 补授 `account_contact.phone_e164` 的列级 SELECT（只为算摘要；这张表本来就在删除清单里）。
- eraser 是 BYPASSRLS，新增授权不需要 RLS 策略。

## 与规格的出入
1. 规格第二节写“渗透测试夹具给每名学生补一条验证码记录”。核对后不需要：夹具自检只覆盖带 `student_id` 列的表，验证码表没有这一列。
2. 规格没提到的连带改动：
   - 79p“除保留期清理外没有应用角色能 DELETE 清单表”：验证码表的保留期清理（0063，属主 authz）加进例外；
   - 80 号攻击面“除删除执行函数外没有函数删清单表”：`retention_purge_auth_otp` 加进例外；
   - `db/tests/run.sh` 的角色断言测试库跳过 0083（它依赖 0018、0024、0039、0040、0048 的表，这几个在那个库里本来就跳过）。
3. 79q 多加一条不经清单谓词、直接按合成手机号查验证码的断言。没有它，“验证码不在清单”这条变异发现不了（清单外的表只比对整表不变）。

## 验证
- `make db-test`（`CONTRACT_STRICT=1`）：4004 项断言通过（加了 8 条：七表守卫各一条、验证码直接查一条）。
- `DBMUT_FILTER=删除覆盖 make db-mutation`：13 个变异全部被发现。
- `make pentest-env-test` 通过。

## 待人确认
- 无新增。规格第五节六条已按默认确认（2026-12-16）。
