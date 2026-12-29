# 数学开题：老师核完题以后，到学生能做题（staging）

什么时候用：老师交回核题表导出的文件之后，以及以后每次改准入、换地图。做法的由来见 `specs/math-content-opening/spec.md`。
连库、发布、部署都**由人执行**，一人操作、一人复核；Claude 不连 staging 的库，只处理带出来的文件。共同前提见 [README.md](README.md)。
这里全是公共内容，没有学生数据。题库含答案，带来带去的文件不发公开的地方。

| 步 | 谁 | 做什么 |
|---|---|---|
| 1 | Claude | 由老师的文件生成四份 SQL |
| 2 | 数据库负责人 + 复核人 | 登记题目，导入地图草稿和标签 |
| 3 | 三个有审核台账号的人 | 发布地图 |
| 4 | 数据库负责人 + 两个有账号的人 | 填地图，发布内容版本 |
| 5 | 数学老师 | 签准入，执行 |
| 6 | 数据库负责人 | 取准入快照，交给 Claude |
| 7 | Claude | 导出准入、重建题库、核对，开 PR |
| 8 | 你 + 运维 + 数据库负责人 | 合并，构建镜像；上线前再取一次快照核对，然后上线 |

## 0. 前提
- 迁移 0085（两人审核）、0093（题型）已执行，审核台已上线（[staging-first-deploy.md](staging-first-deploy.md) 第 4 节）。
- 审核台至少有三个在职账号：发布地图要一人提交、另外两人批准，提交的人不能批自己的。
- 题目来源类型已经问清（`specs/math-content-opening/spec.md` 第六节第 1 条）。没定不要签准入。
- 跳板上的仓库停在与生成 SQL 相同的提交。连库前核对执行账号能切到要用的两个角色，两个值都应为 t，否则停下：
  ```
  export PRIMARY_DSN='postgresql://<高权限账号>@<主实例内网主机名>:5432/<库名>?sslmode=verify-full&sslrootcert=<CA 路径>'
  psql "$PRIMARY_DSN" -X -c "SELECT pg_has_role(current_user, 'starbuddy_kge', 'SET'), pg_has_role(current_user, 'starbuddy_learning', 'SET')"
  psql "$PRIMARY_DSN" -X -c "SELECT label FROM deploy_meta.target"
  ```
  标签应为 `staging`。

## 1. 生成 SQL（Claude，仓库里）
```
cd tools/kge-import && node --no-warnings src/teacher/main.ts --result <老师导出的文件.json> --out <输出目录>
cd adapters/aya && npm run -s register:sql > <输出目录>/aya-register.sql
```
- 先看 `summary.md`：有老师意见就逐条处理。对不上时工具整份不生成，并写明哪里不对。
- **老师标“要改”的题，等地图生成以后再改。** 改题会换题库版本，老师以前导出的文件就读不了了。
- 四份 SQL 拷到跳板的计划目录，不进仓库。

## 2. 登记题目，导入地图草稿（跳板）
```
psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -f <计划目录>/aya-register.sql
psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -f <计划目录>/import.sql
psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -f <计划目录>/tags.sql
psql "$PRIMARY_DSN" -X -c "SELECT admission, count(*), count(*) FILTER (WHERE item_type IS NULL) AS no_type FROM platform.item WHERE subject = 'aya' GROUP BY 1"
psql "$PRIMARY_DSN" -X -c "SELECT v.version, v.status, (SELECT count(*) FROM kge.item_tag t WHERE t.map_version_id = v.id) AS tags FROM kge.map_version v WHERE v.subject = 'aya'"
```
核对：721 道题全部 `pending_review`，`no_type` 为 0；地图是草稿，标签数与 `summary.md` 的题目数一致。
每份 SQL 自带事务，报错就整份不生效。登记可以重复执行，已有的题不会改；地图导入过一次再执行会报重复。

## 3. 发布地图（审核台）
第一人在地图草稿页点“提交审核”；第二、第三人各自看完整张地图再批准；然后点“发布”。标签从这时起才生效。

## 4. 填地图，发布内容版本
```
psql "$PRIMARY_DSN" -X -v ON_ERROR_STOP=1 -f <计划目录>/bind-content.sql
```
然后在审核台的内容版本页提交、由另一人批准、发布。**内容版本发布以后不能再换地图**，执行前复核人核对地图版本号。

## 5. 签准入（审核台，数学老师）
内容版本页“题目准入”：照 `summary.md` 里“可以签准入的题”勾选，来源、授权、等级填一次，批准，再点“执行”。
- 按编号筛选 `Q-FUN`、`Q-SPR-DP`、`Q-SPR-QF`，分三次签完。只勾清单上的题，不要全选了事。
- 只执行了一部分也没关系，没执行的题在后面几步里保持未准入。

## 6. 取准入快照（跳板）
```
psql "$PRIMARY_DSN" -X -q -At -v ON_ERROR_STOP=1 -f services/learning/review_console/admission_snapshot.sql > <计划目录>/aya-admission-snapshot.json
```
只读，不改库。文件里只有题号、准入状态、来源编号和审核记录编号，没有题干、答案和签字人。**24 小时内有效**，过期重新取。

## 7. 导出准入，重建题库（Claude，仓库里）
快照文件交给 Claude，在 `services/learning` 下：
```
.venv/bin/python -m review_console.admission_export export --snapshot <快照文件> --target-label staging --pack ../../adapters/aya/content/pack.json --out ../../adapters/aya/content/admission-decisions.json --report <仓库外的报告文件> --replace
cd ../../adapters/aya && npm run rebuild:pack && npm run build:trial-pack && cd ../../services/learning
.venv/bin/python -m review_console.admission_export verify --snapshot <快照文件> --target-label staging --pack ../../adapters/aya/content/pack.json
```
- 报告里 `exported` 的已准入题数，应当等于老师在审核台执行的题数。“待学科审核按缺省处理”有几百道是正常的。
- `verify` 退出码不是 0 就不能提交。
- 联调样例里记着题库版本，一起重新生成：`make gate0-evidence GATE0_OUT=tools/e2e-cohort/sample`（仓库根目录）。
- `content/admission-decisions.json` 与 `content/pack.json` 在同一个 PR 里提交；`make check` 会核对两者对得上。

## 8. 上线
1. PR 合并后，按 [staging-first-deploy.md](staging-first-deploy.md) 第 2 节构建镜像，部署副本里只换阿鸦适配器那一行的摘要。
2. **部署之前重新取一次快照**（第 6 步），由 Claude 在合并后的提交上再跑一次 `verify`。合并期间可能有题被改为已拒绝；
   不通过就回到第 7 步，不上线。
3. 部署并核对：
   ```
   kubectl apply -f <部署目录>/10-learning.yaml
   kubectl -n starbuddy-staging rollout status deployment/learning --timeout=300s
   kubectl -n starbuddy-staging logs deployment/learning -c adapter-aya --since=10m
   ```
4. 用合成账号做一道已准入的题：判分直接出结果，不再转老师复核；换一道没准入的，仍然转复核。

学生要能选到题，还差三件不在本手册里的事，见 `docs/gates/real-household-checklist.md` 第 14、15、15a 条：
签过字的再练与诊断配置、诊断用的地图版本和目标知识点、**知识服务**（随首次部署装好；没有它，诊断、再练和复测一律回 501）。

## 9. 出了问题
- **某道题要马上停用**：老师在审核台把它改为已拒绝并执行。再练立刻不再选它，不用等重建题库。之后再走第 6 到第 8 步，让题库跟上。
- **新镜像有问题**：换回上一版阿鸦适配器的摘要。旧题库里没有准入，判分会全部转老师复核，不会给出错误的正式结论。
- **地图或内容版本发布错了**：不改已发布的内容，另做新版本。
