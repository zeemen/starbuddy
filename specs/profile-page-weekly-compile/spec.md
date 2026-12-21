# 学情档案页每周编译接回调度器 · 规格

状态：2026-12-21 起草并确认——方案 A；disputes 一起声明；地址放宽到与洞察服务同一口径；PR 前跑安全审查。

## 一、来源与问题

- 来源：
  - `specs/kge-04-mastery-step2/lessons.md` 待人确认 AA：“会话开始由谁调 ensure……编排层未实现，所以目前档案页只会在周报时编译，
    而周报的 `profile_pages` 参数也还没有调度入口传入（`jobs.weekly_reports`）。在两者接上之前，BFF 路由会一直返回 `page: null`。”
  - `specs/scheduler-plt13/lessons.md` 偏差 2 与待人确认 3：调度器的 weekly 不触发档案页编译（`profile_pages=None`），“是否另配学习服务令牌恢复”。
- 现状：
  - 洞察服务已有 `LearningProfilePages`（`services/insight/insight/profile_pages.py`）：调学习服务 `POST /internal/v1/profile-page/ensure`
    （`trigger = weekly`，洞察服务令牌；learning-internal 1.1.0 已签字范围内），失败不阻塞周报、只计数；`jobs.weekly_reports(..., profile_pages)` 已接受它。
  - 但命令行 `python -m insight.jobs weekly`（`jobs_cli._weekly`）不传 `profile_pages`；调度器 insight 身份的变量白名单
    （`services/scheduler/scheduler/config.py` 的 `extra_names`）不收 `INSIGHT_LEARNING_URL` / `INSIGHT_LEARNING_TOKEN`，weekly 任务也没声明它们。
  - 同一个缺口也让调度器起的 `disputes` 只结案、不撤“那次只是失误”的练习（`jobs_cli` 第 44 行说明）。
  - 档案页编译不调任何模型（`learning/mastery/profile.py` 文件头，第一步 #19），规则 13 不受影响。

## 二、关键约束

1. 不改迁移、契约（ensure 已在 1.1.0 签字范围）、学习服务的编译逻辑与配置、周报逻辑（`jobs.weekly_reports` / `store_weekly` 不改）。
2. 令牌只经调度器的显式白名单传给 insight 身份子进程；只给声明了它们的任务；不打印、不进日志与计数（调度器已有 stderr 清洗）。
3. 地址口径（第六节 3 已定）：与洞察服务 `INSIGHT_LEARNING_URL` 同一口径——https，或本机回环，staging 另收内网 IPv4 的 http
   （`service/config.py` 第 185–189 行）；两者同设同不设、令牌 ≥ 32 字符。抽成一个函数，服务配置与 `jobs_cli`（weekly 与 disputes）共用，
   不另写一套；`jobs_cli` 现有“只收本机回环”的 `_LOOPBACK_URL` 随之放宽（disputes 行为同步变化，测试一并改）。
4. 编译失败不阻塞周报（现有行为）；输出增加 `profile_pages_trigger: on / off`，让运行记录看得出这一轮有没有编译。
5. 测试只用合成数据与一次性库。

## 三、方案

- **A 命令行 + 调度器都接上（推荐）**：
  - `jobs_cli._weekly`：复用现有学习服务地址 / 令牌校验函数，设了就用 `learning_profile_pages(...)` 构造并传入，没设照旧；
    输出加 `profile_pages_trigger`。
  - 调度器：insight 身份 `extra_names` 加 `INSIGHT_LEARNING_URL`、`INSIGHT_LEARNING_TOKEN`；时间表里 weekly 任务声明这两个变量。
  - 文档：scheduler README / RUNBOOK、insight README、两处 lessons 更新。
- **B 只接命令行**：调度器不变（仍不编译），人工跑 `insight.jobs weekly` 时可编译。令牌不进调度器父进程。
- **C 维持现状**：只把缺口写进部署手册。

## 四、方案 A 的范围

1. `services/insight/insight/jobs_cli.py`：weekly 接 `profile_pages`；文件头说明改写（不再写“不触发学情档案页编译”）。
2. `services/scheduler/scheduler/config.py`：白名单加两个变量；`services/scheduler/config/schedule.synthetic.yaml`：weekly 声明它们
   （`disputes` 是否也声明见第六节 2）。
3. 测试：
   - insight：`weekly` 设了地址与令牌时对每个学生、每个可见学科调一次 ensure（用 httpx 接口桩或进程内学习服务），
     输出 `profile_pages` 计数与 `profile_pages_trigger = on`；只设一个、令牌过短、地址非回环时退出码 2；没设时 `off` 且不发请求。
   - scheduler：白名单与声明的单测；`tests/test_db_e2e.py` 第 359 行“周报不触发档案页编译”的断言改为：配了学习服务时编译计数非空，
     没配时为空（两种都测）；令牌不出现在调度器日志、运行记录与子进程以外的环境里（复用现有泄露检查）。
   - 端到端（可选，推荐）：一次性库 + 进程内学习服务，周报跑完后 `platform.profile_page` 有该生该科一行、BFF 档案页路由不再是 `page: null`。
4. 变异 3–4 条（不传 profile_pages、白名单漏变量、weekly 未声明、校验放宽），全部被发现。
5. 文档：`specs/kge-04-mastery-step2/lessons.md` AA、`specs/scheduler-plt13/lessons.md` 偏差 2 与待人确认 3 标为按本 spec 处理；本任务 lessons。

## 五、不做

- 不实现编排层“会话开始调 ensure”（AA 的另一半，编排层未实现）。
- 不改周报串行调 ensure 的方式（kge-04 待人确认 AD：分批或并发随调度器 ADR 定）。
- 不改学习服务令牌的分发与轮换（kge-04 待人确认 V，由人定）；不改 staging 部署配置（仓库外）。

## 六、待人确认（2026-12-21 已确认：1 选 A；2 一起声明；3 放宽到与洞察服务同一口径；4 跑安全审查并附结论）

1. **方案**：A 命令行 + 调度器（推荐）/ B 只接命令行 / C 维持现状。
2. **`disputes` 是否一起声明学习服务变量**：推荐一起声明——调度器起的异议清理也能撤“那次只是失误”的练习（T28 PR 2 的原意）；
   或只给 weekly，disputes 维持只结案。
3. **地址口径**：推荐沿用 `disputes` 的“只收本机回环”（定时任务只连本机）；staging 学习服务若不在同机，需要放宽到内网地址（与洞察服务 `INSIGHT_LEARNING_URL` 的 staging 口径一致），由人定。
4. **安全审查**：令牌进调度器父进程环境（父进程已持有四个身份的连接串，scheduler 待人确认 7）；推荐 PR 前跑一次 security-reviewer 并附结论。不改迁移与契约，按规则不需要 [NEEDS-HUMAN]。
