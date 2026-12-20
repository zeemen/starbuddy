# tools/e2e-cohort · 跨科联调与 Gate 0 证据包

冲刺 5-C+D（`specs/e2e-integration-sprint5/spec.md`）。20 名**合成**学生在同一个学习服务上走三科（数学 aya、语文 wenli、道法 zhixing）
诊断、批改、复测，断言“写入同一学生模型”，并生成 Gate 0 证据包。**合成联调，不是内测结论。**

## 用法

```bash
make e2e-cohort                                   # 联调 + 断言 + 反例 + 证据包与样例一致（约 1 分钟；同一测试也随 make learning-test 运行）
make gate0-evidence GATE0_OUT=<目录>              # 在新的一次性 Postgres 上跑一轮并把证据包写到 <目录>（约 30 秒）
make gate0-evidence GATE0_OUT=<目录> GATE0_STARMAP=1   # 同上并在同一一次性库上截星图（约 1 分钟；失败即 starmap.status = failed、非零退出）
make gate0-evidence GATE0_OUT=tools/e2e-cohort/sample  # 代码或内容变更后重生仓库里的合成样例（保留已有截图，标“截图沿用”）
make gate0-evidence GATE0_OUT=tools/e2e-cohort/sample GATE0_STARMAP=1  # 星图页面改版（如 H5）时重截样例
```

依赖：`services/learning/.venv`（同 `learning-test`）、本机 Postgres 16 服务端、`node`，以及三个适配器与 `services/bff` 的 `npm ci`。
缺依赖时 `e2e-cohort` 跳过（`CONTRACT_STRICT=1` 时失败）；只缺 `services/bff` 依赖时联调照跑、经 BFF 的计量切片跳过（`metering_via_bff` 标 skipped，
`bff_slice.csv` 只有表头，样例比对跳过；`CONTRACT_STRICT=1` 时失败）。复测切片的口径相同：缺 node 或阿鸦依赖、或切片题没登记上
（例如同一会话库里阿鸦内容版本已被别的测试发布）时 `retest_via_admitted_slice` 标 skipped、`retest_slice.csv` 只有表头（`CONTRACT_STRICT=1` 时失败）。
星图截图另需 `apps/web` 与 `services/bff` 的 `npm ci`、本机 Playwright Chromium（`PLAYWRIGHT_BROWSERS_PATH`，不在这里下载）；
它与 `make web-test` 共用测试构建目录 `apps/web/.next-e2e`，不能同时跑（开头原子占位，目录已存在时直接记 failed，且不删别人的目录）；
`apps/web` 下有任何 `.env*` 文件时拒绝运行（next 会自动加载它们；只看文件名不读内容）。前端与 BFF 进程按进程组清理。

## 组成（`e2e_cohort/`）

| 文件 | 作用 |
|---|---|
| `cohort.py` | 合成队列生成器：固定种子 `20260930`，20 名；年级七八九；选科三科（部分另选英语，适配器搁置，断言英语零事件）；每名学生判完道法那题后做一次道法过程诊断（`mode = process`，引用同一作答）；作答模式全对 / 系统性缺口 / 刷同题 / 提示依赖 / 中断各 4 名；4 户两个孩子 |
| `scripted.py` | test 环境模型路由的假供应商：认出已登记的合成作答，给出结构化判定（道法按采分点关键词族，语文按锚点片段）；判分仍由适配器后处理与 Rubric 决定 |
| `stack.py` | 一次性 Postgres 上的学习服务（进程内）+ 三科适配器（真实 HTTP 子进程，三科都按契约 1.0.0 启动）+ 内部模型路由接口；适配器进程拿不到数据库或供应商配置；学习服务到适配器的 HTTP 经 `RecordingTransport` 原样转发，grade 响应只留在内存里供断言；内容登记 SQL 以 `SET ROLE starbuddy_learning` 执行；开启临时实例的连接日志，核对连库角色 |
| `replay.py` | 建档（平台账号侧准备）→ `/internal/v1/diagnose` → `/internal/v1/grade` → 复测。复测由 KGE-04 第二步的真实调度驱动（`RetestTaskScheduler`）：以学习服务身份读该生开着的复测轮任务（`platform.retest_task`，reason = scheduled / early），把时钟推进到 `due_at` 确认到期，按任务节点选一道没做过的题，执行经同一 grade 接口（`ingest.purpose = retest`），每条标 `retest_task`；没有任务就不执行（不编造）；整轮重跑用同一幂等键 |
| `mastery.py` | 联调栈的合成掌握配置（只在一次性库）：合成数学地图（2 个节点）、队列用题的打标、阿鸦内容版本绑定地图；掌握配置取 `synthetic-test.json`（未签字）并把当日复测间隔设为 0；知行、文砺不配置。`explanation` 汇总重放里的不计入原因、记录与任务数（`retest_via_retest_task` 断言的说明） |
| `checks.py` | 断言（只读事务）：三科事件并存不覆盖；三科都有经诊断写入的观察（道法为过程诊断，观察引用的证据不悬空，`specs/zhixing-process-diagnose`）；私有副本扫描（个人层 = `platform.*` 与 `insight.*` 白名单；个人层以外无学生键列、列值里无本批学生相关 ID（学生、账号、家庭、家长、证据、作答）；个人层无学科名开头的表；带 `student_id` 的表都在个人表清单里，清单未建时标“待 0035”）；家长绑定有来历；grade 五个溯源字段（契约边界 + 落库）；重跑零新增（其中计量零新增是基线不经 BFF 的零）；经 BFF 的计量切片 `metering_via_bff`（每名切片学生恰 1 笔预留，完成的结算、放弃的释放，流水只有 reserve / settle / release，没有自练计次；结算数 = 完成会话数、释放数 = 放弃数；末尾同键重发那一轮零新增；额度桶 reserved 回 0；BFF 以 `bff_app` 连库）；复测切片 `retest_via_admitted_slice`（R01 / R02 各执行 1 次复测：rung0、scheduler = retest_task、purpose = retest、判定对 / 错、计入掌握重放、复测轮任务关闭为 passed / failed；R03 只有 hint_followup、R04 没有复测轮任务，都不执行；切片题全部 admitted、判分全部 `human_review_required = false`；同键重发零新增；连库角色、切片阿鸦进程环境与联调进程环境里没有候选版开关；基线 `retest_via_retest_task` 仍 0 次）；RLS 隔离（按个人表清单逐表比对，学生、家长、未绑定家长、两种未登录）；节点查询与事件计数 |
| `verify.py` | 真实内测只读核对：库名比对、拒绝超级用户与非只读会话、拒绝写进仓库、名单不全返回 1、只输出汇总 |
| `runner.py` | 串起一整轮，另加：全部调用成功、适配器无数据库驱动与连接信息、联调期间连库的只有学习服务登录角色与管理员；基线断言都算完之后串上经 BFF 的计量切片，再串上复测切片；返回只含 ID 与计数的 Report |
| `bff_slice.py` | 经 BFF 的计量切片（`specs/gate0-replay-via-bff`，w13 B06 ④）：基线回放不经 BFF（预留由 `learningtest.provision_meter` 代建），所以另在同一一次性库上补一段真走 BFF 的路径。学习服务另起一个实例经真实 HTTP 监听本机回环（会话令牌、合成题面）；BFF 进程做法同 `starmap.py`（`bff_app` 角色、+999 号码、短信写进本机捕获文件、限流放宽、进程组清理），`BFF_LEARNING_URL` 指向上面的学习服务。另建 5 名合成切片学生（每种作答模式 1 名，标签 B01–B05，九年级，试点订阅；不进 `students.csv` / `events.csv`），家长短信验证码登录 → 同意接口补合成同意 → 打开学生模式 → 开始数学诊断会话（预留 `diagnosis_full`）→ 探针与作答走完（答案取自阿鸦内容包，系统性缺口卡在顶点式）→ 结束结算；同键重发开始为重放；中断模式开始后不答题即放弃（预留释放），之后同键重发开始被拒（409 `KEY_FAILED_PREVIOUSLY`）。切片期间计量时钟 `platform.meter_now()` 固定在北京时间当天 12:00（避开宵禁），结束后按原定义恢复。缺 BFF 依赖时整段跳过，`metering_via_bff` 标 skipped（`CONTRACT_STRICT=1` 时失败） |
| `retest_slice.py` | 复测切片（`specs/e2e-retest-admitted-synthetic` 方案 B；KGE-04 第二步待人确认 S）：基线到不了复测（诊断无判分、联调的 6 道阿鸦题未准入 → 判分待复核，证据不计入），所以另在同一一次性库、同一学习服务连接池与掌握引擎上补一段已准入内容上的复测。8 道合成阿鸦填空题 `SYN-RT-*`（每个合成节点 4 道，自拟题干与答案，来源 `self_authored`、授权 `cleared`、Q2，每题自成一族）：运行时在临时目录生成阿鸦内容包副本（真实内容包原样 + 这些题，准入决定记录是全零占位摘要，**不是真实准入依据**，做法同 `tools/loadtest` 的 `synthetic_pack`）；起栈时（发布之前，`running_stack(before_publish=…)`）经 `node/aya-register.mts`（`tools/content-register/aya.ts` 的 `registrationSql`）登记到阿鸦草稿内容版本，切片开始时由合成审核员经发布闸门（`sign_admission` → `change_admission`）签到 `admitted`、签完停用，打标以 replica 模式写进合成地图。另起一个阿鸦进程，只在它自己的进程环境里加 `AYA_CONTENT_PACK` 与候选版开关（仅为读副本；不改 `os.environ`，基线阿鸦进程不变）；学习服务另建一个只指向它的进程内实例。4 名合成切片学生 R01–R04（九年级，只选数学；不进 `students.csv` / `events.csv`）：R01 / R02 同一节点两道不同的题独立做对 → rung0 → 复测做对 / 做错；R03 两道用 3 级提示做对 → 只有 `hint_followup`，不执行；R04 两道做错 → 没有复测轮任务。复测仍由 `RetestTaskScheduler` 驱动（传切片自己的题），复测怎么答由 `Student.retest_answers` 给出（R02 答错）。之后同键整轮重发 |
| `evidence.py` | 证据包渲染（纯函数、确定性）与写盘（含星图记录 `starmap/starmap.json`） |
| `starmap.py` | 星图截图（`GATE0_STARMAP=1`）：只在 `EphemeralPG` 一次性库上登记合成家长的 +999 号码与 `bff_app` 角色、起 BFF（短信捕获桩）与前端测试构建，调 `apps/web/scripts/gate0-starmap.ts`（本机 Chromium、真实会话登录）截壳内星图页，并用同一会话取 BFF 星图 JSON、试开另一户学生的页与接口（应 404）；学生按作答模式顺序取前 3 种各 1 名，家长视角另 1 张；节点身份取 JSON 的 `skill`，与库里 active 选科、已登记能力点、`nodes.csv` 对账。**v0 截图只证明真实会话 + RLS 能打开该学生页、星空等于在读科目；硬1 主要由 events / nodes / checks 证明**（纯函数 `reconcile`，单测与反例在 `tests/test_starmap.py`，`gate0-evidence` 带 `GATE0_STARMAP=1` 时先跑） |
| `__main__.py` | 命令行：`cohort` / `evidence` / `verify`（真实内测只读核对，见 `RUNBOOK.md`） |

## 证据包

`summary.md`、`students.csv`、`events.csv`（事件计数 × 科目 × 事件类型 = 来源方法/作答情境；复测 = grade/delayed_retest）、`nodes.csv`（节点 ID、证据数、观察计数、状态）、
`retests.csv`（每行一条 retest_task 驱动的复测；没有任务时只有表头）、`bff_slice.csv`（经 BFF 的计量切片：每名切片学生一行，只有标签、student_id、作答模式、
会话结局与调用 / 计量计数——作答数、重放数、预留按状态、流水按种类、自练计次、证据事件数；缺 BFF 依赖跳过时只有表头）、`retest_slice.csv`（复测切片：
每名切片学生一行，只有标签、student_id、用例编码、节点、练习与判分计数、复测任务按“原因 / 轮次 / 状态”计数、执行的复测（题号、轮次、原因、判定、是否计入重放）、
复测作答数与重发重放数；不含到期时间；跳过时只有表头）、`checks.json`、`run_metadata.json`（提交号、契约版本、适配器与内容包版本、队列种子与摘要、星图记录的位置），
以及 `GATE0_STARMAP=1` 时的 `starmap/`（截图、`starmap.json`：status = captured / failed、页面路径、选取规则、视口、截取提交号、星数统计与对账、截图哈希；
`provenance.md`：截图的页面版本与截取提交号，与本次提交不同标“截图沿用”）。失败时删掉本轮截图。不带 `GATE0_STARMAP=1` 时不截图也不删已有的 `starmap/`。
星图截图失败时 `run_metadata.json` 与 `summary.md` 另标 failed 与原因；成功时这两个文件与不截图时逐字节相同（样例比对不受截图影响）。
除 `run_metadata.json` 的提交号与工作区状态外，同一代码逐字节相同；`test_e2e_cohort.py` 与 `sample/` 逐字节比对。
节点状态在 KGE-04 第二步（掌握写库）前一律是 `evidence_only`，不是掌握结论。

## 边界

- 只用合成数据（规则 8），只连本机临时实例（规则 9）；学习数据只经契约接口写入（规则 1），不改契约、迁移、判分与掌握逻辑；
- 真实 20 名内部测试学生的联调不在本仓执行，见 `RUNBOOK.md`；
- 复测切片的阿鸦进程开候选版开关仅为读合成内容包副本，准入依据是占位（`run_metadata.json` 的 `retest_slice` 写明）；不升真实内容包里的任何题；
- 已知缺口与后续见 `specs/e2e-integration-sprint5/lessons.md`；复测切片见 `specs/e2e-retest-admitted-synthetic/lessons.md`。
