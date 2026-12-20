# 异议定时清理接入命令行与调度器（`sweep_disputes`）· 规格草稿

- 状态：**第七节五条已确认**（2026-12-20 用户经菜单确认，全部按默认）。规格随实现同一个 PR，实现 PR 不标 `[NEEDS-HUMAN]`。
- 来源：`specs/t28-dispute-followups/lessons.md` 待人确认 6；`docs/gates/w13-debt-and-decisions.md` 4.6“调度任务”里的
  洞察服务 `sweep_disputes`。做法沿用 #158（预测）、#160（对账）、#163（触发规则）：把已有的函数接进 `insight.jobs` 和调度器。
- 依据：
  - `specs/sie-03-dispute-reconcile`（异议的三类与收尾规则）；
  - `specs/t28-dispute-followups` PR 2（失误练习跟着异议收尾）、PR 3（迁移 0091“验证低于判断所述”结案）；
  - CLAUDE.md 规则 9（不接触生产）、规则 11（判断只由洞察服务写）。
- **必停项判断**：不改迁移、契约、判断模板、可见范围、禁用词表，也不改结案规则（`Sie03Store.sweep_disputes` 原样调用）。
  实现 PR 默认**不标** `[NEEDS-HUMAN]`（第七节第 5 条）。

## 一、现状（2026-12-20 只读核对，以 origin/main `f4f338a` 为准）

- **函数已有，没有调用方**：`Sie03Store.sweep_disputes(params, limit=1000, scheduler=None)`（`services/insight/insight/store_sie03.py`）
  与包装 `jobs.sweep_disputes(ops, sie03, scheduler=None)` 只在测试里调用；`insight.jobs` 命令行和调度器时间表里都没有。
- **它做什么**（一个事务，`FOR UPDATE OF d SKIP LOCKED`，按提出时间取最早的 `limit` 条未结束异议）：
  - “那次只是失误”：判断已终结、过期或不再对学生可见 → `rejected`（`claim_no_longer_visible`）；
    观察期满（合成配置 `one_off_slip_observe_days = 14`）→ `resolved_unsupported`（`self_statement_recorded`，判断不变）。
    两种结案都在提交后撤销还开着的练习（T28 PR 2）；**不给 scheduler 时只结案、不撤**。
  - “数据有误”：判断已终结且事实没有更正 → `rejected`。
  - “我其实会”：判断已推翻而异议仍在验证中 → `resolved_unsupported`（`verification_below_claim`，需迁移 0091；
    库里没有 0091 时退回只计 `i_know_stuck`）；判断以其他方式终结（撤回）→ 只计 `i_know_stuck`。
  - 返回计数 `slip_rejected`、`slip_recorded`、`data_error_rejected`、`i_know_below_claim`、`i_know_stuck`；
    练习的撤销计在 `ops.stats`（`slip_practice_cancelled` / `slip_practice_cancel_failed`）。
- **没有清理的后果**：
  - 这三类异议永远停在 open / verifying，学生在异议列表里一直看到“处理中”；
  - 同一人对同一判断的未结束异议会原样返回，所以**学生没法对同一条判断再提一次**；
  - 0091 的冲突结案执行了也不会发生。
- **撤练习要调学习服务**：`LearningVerificationScheduler` 需要 `INSIGHT_LEARNING_URL` 与 `INSIGHT_LEARNING_TOKEN`。
  - 洞察服务进程里有（`service/config.py`）；`insight.jobs` 命令行目前不读这两个变量。
  - 调度器按身份白名单传附加变量，**名字含 TOKEN 或以 _URL 结尾的一律不收**（`services/scheduler/scheduler/config.py` 的
    `FORBIDDEN_ENV_WORDS`、`URL_SUFFIXES`）。所以调度器起的子进程拿不到学习服务的令牌，只能“只结案、不撤”。
  - 学习服务的任务没有过期时间（0037 `retest_task` 只有 open / passed / failed / cancelled），不撤的练习会一直留在复测列表里，直到做完。
  - staging 签字 learning-internal 1.2.0 之前，“那次只是失误”根本建不出练习（学习服务回 400，T28 待人确认 5），所以眼下不撤也没有练习可撤。
- **权限**：`starbuddy_insight` 已能读写 `insight.dispute`、读判断与考试记录、做事实更正核对（0032–0035）。**不需要迁移。**

## 二、目标

每天把该结的异议结掉：观察期满的“那次只是失误”、判断已终结的异议、验证低于判断所述的“我其实会”。
学生的异议列表不再一直显示“处理中”，也能对同一判断再提异议。

## 三、方案（默认）

1. **新子命令** `python -m insight.jobs disputes [--limit N]`：
   - 调 `jobs.sweep_disputes`，不改结案规则、观察天数、结论码；`--limit` 为 1–100000，缺省 1000，直接传给 `sweep_disputes`。
   - 配置读 `INSIGHT_SIE03`（观察天数在 `dispute` 段）：test 以外必须设，合成占位只允许 test（与 predict / reconcile / triggers 同一守卫 `_sie03_config`）。
   - 不按学生：没有 `--student` / `--all`（`sweep_disputes` 本身就是全表按时间取），也不过 `processing.keep_allowed`
     （见第七节第 3 条）。
   - **练习撤销**（第七节第 1 条）：
     - test 环境用接口桩（与服务的 `default_scheduler` 同一口径）；
     - dev 环境同时设了 `INSIGHT_LEARNING_URL` 与 `INSIGHT_LEARNING_TOKEN` 就用真实学习服务，核对规则沿用服务配置
       （两个同时设或同时不设、令牌至少 32 字符），另加规则 9：地址只收本机回环；
     - 都没设时不撤，照常结案。
   - 输出一行 JSON，只有计数：上面五项，加 `slip_practice_cancelled`、`slip_practice_cancel_failed`，
     以及 `practice_cancel`（`on` / `off`，表示这一轮有没有撤练习的能力）。不含学生 ID、异议 ID、判断 ID。
   - 退出码：0 正常；2 参数、环境、配置或库拒绝；`i_know_stuck` 和撤销失败只计数、不改退出码（第七节第 4 条）。
2. **调度**：
   - 调度器给 `insight` 身份放行 `disputes`，附加变量沿用 `INSIGHT_SIE03`；不放行任何学习服务变量（白名单规则不改）。
   - 合成时间表默认每天一次（`daily 02:40`），排在到期扫描 `sweep`（02:30）之后，让判断的到期流转先做完；签字骨架里频率留空，由人填。
   - 调度器起的这一轮 `practice_cancel = off`：只结案、不撤练习（第七节第 1 条）。
3. **测试**（合成数据）：
   - 命令行测试：只输出计数；test 以外必须设 `INSIGHT_SIE03`；`--limit` 越界退出码 2；学习服务变量只设一个、令牌过短、地址不是本机时退出码 2；
     test 用接口桩（`practice_cancel = on`），dev 没设学习服务时 `practice_cancel = off`；
   - 库上测试：合成库里各放一条到期的“那次只是失误”、判断已推翻的“我其实会”，`--limit 1` 只结最早的一条，再跑结另一条，
     计数对得上；再跑一次不重复结案（“数据有误”的规则不变，已有库上测试）；
   - 调度器配置测试：`disputes` 放行给 insight 身份；声明学习服务变量被拒；
   - 变异测试：不传 scheduler、`--limit` 不传下去、输出带 ID、退出码口径、调度器漏放行。
4. **文档**：命令行头注释、洞察服务 README、调度器 README 与时间表注释；w13 4.6 的 `sweep_disputes` 一条注明“已接命令行与调度器，
   频率待签；调度器这一轮不撤练习”；`specs/t28-dispute-followups/lessons.md` 待人确认 6 注明已做。
   部署手册：staging 首次部署的调度器一节若逐项列任务，加一行。

## 四、不做

- 不改 `sweep_disputes` 的结案规则、观察天数、结论码，也不改 0091 的口径。
- 不给调度器放行学习服务的地址与令牌（要改密钥传递方式，属安全评审，另立任务，第七节第 1 条）。
- 不处理“判断撤回时验证中的‘我其实会’”（T28 待人确认 8），也不在撤回“我其实会”时撤验证任务（T28 待人确认 7）。
- 不改 `sweep_disputes` 按提出时间取前 `limit` 条的做法（第七节第 2 条）。

## 五、验收

- [ ] 合成库：到期的“那次只是失误”、判断已推翻的“我其实会”各一条，跑 `disputes` 后分别是
  `resolved_unsupported`（`self_statement_recorded`）、`resolved_unsupported`（`verification_below_claim`），再跑不重复；
  `--limit 1` 只结最早的一条。“数据有误”的结案规则不变，已由 `test_sie03_db.py` 覆盖，命令行测试不重复造事实更正数据。
- [ ] test 环境撤掉接口桩建的练习，计数 `slip_practice_cancelled = 1`；dev 没设学习服务时只结案，`practice_cancel = off`。
- [ ] 输出不含任何 UUID；参数、环境、配置不合规时退出码 2。
- [ ] 调度器时间表有 `disputes`，排在 `sweep` 之后；声明学习服务变量的配置被拒。
- [ ] `make check` 通过；新增变异全部被拦下。

## 六、PR 拆分

只开一个 PR：本规格、子命令、调度器放行、时间表与签字骨架、测试、文档，并在本目录写 `lessons.md`。

## 七、待人确认（括号里是默认；2026-12-20 已全部按默认确认）

1. **调度器跑的这一轮不撤练习**（默认：接受）。调度器拿不到学习服务令牌，观察期满或被拒的“那次只是失误”结案后，
   那道练习留在复测列表里，直到学生做完（任务不会过期）。眼下 staging 建不出练习（签字前学习服务回 400），影响要等签字后才出现。
   备选：
   - a. 让洞察服务进程自己定时清理（进程里已有令牌），调度器不跑这一项；要在服务里加后台循环，改动更大。
   - b. 给调度器加一种密钥传递方式（例如挂载文件），需安全评审。
   - c. 签字前先不接调度器，只加命令行。
2. **按提出时间取前 `limit` 条**（默认：不改）。还没到观察期的“那次只是失误”、计 stuck 的“我其实会”每轮都会被取到，
   排在前面的这类异议超过 `limit` 条时，后面的永远轮不到。试点规模（每天几十条）离 1000 条很远。
   备选：只取可能结案的行，或分页循环，要改 `sweep_disputes` 的查询。
3. **不过处理判据 `processing.keep_allowed`**（默认：不过）。已退出内部测试、没有有效同意的学生，异议照样结案：结案只改异议状态，
   不生成判断，也不出新文本；已删除的学生，其异议随整档删除（0035）一起删掉。
   备选：跳过判据为假的学生（要改 `sweep_disputes` 的查询）。
4. **`i_know_stuck` 和撤销失败不改退出码**（默认：不改）。stuck 是已知的、没有结案方式的状态（T28 待人确认 8），每轮都会计；
   让它改退出码会每天告警。备选：撤销失败时退出码 1（像触发规则评估的 `failed`），提醒人去看学习服务。
5. **实现 PR 是否标 `[NEEDS-HUMAN]`**（默认：不标）。理由：不改迁移、契约、模板、可见范围与结案规则，只是给已有函数接上调用方。
   如果你认为“学生可见的异议状态开始按定时任务改变”本身就该请人确认，就标上。
