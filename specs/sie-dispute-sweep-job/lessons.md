# 异议定时清理接入命令行与调度器 · lessons

## 实现（2026-12-20）

做了什么（只给已有的 `Sie03Store.sweep_disputes` 接上调用方，不改结案规则、观察天数、结论码、迁移、契约、模板与可见范围）：
- **命令行** `python -m insight.jobs disputes [--limit N]`（`services/insight/insight/jobs_cli.py`）：
  - 读 `INSIGHT_SIE03`（test 以外必须设，同 predict / reconcile / triggers）；`--limit` 1–100000，传到 `jobs.sweep_disputes`
    （包装函数原来不收 `limit`，这次补上）。
  - 撤练习的调度器 `_practice_scheduler`：
    - test 用接口桩；
    - dev 同时设 `INSIGHT_LEARNING_URL` 与 `INSIGHT_LEARNING_TOKEN` 时用真实学习服务（令牌至少 32 字符，地址只收本机回环，规则 9）；
    - 都不设时返回 None，只结案不撤；只设一个、令牌过短、地址不是本机，连库之前退出码 2。
  - 输出一行 JSON：五项结案计数、`slip_practice_cancelled`、`slip_practice_cancel_failed`、`practice_cancel`（on / off）；
    不含任何 ID。stuck 与撤销失败不改退出码。
- **调度器**：insight 身份放行 `disputes`，合成时间表每日 02:40（排在 `sweep` 02:30 之后），签字骨架频率留空；只带 `INSIGHT_SIE03`。
  学习服务的地址与令牌按白名单规则本来就进不来（`FORBIDDEN_ENV_WORDS` / `URL_SUFFIXES`），这一轮只结案、不撤练习。
- 文档：命令行头注释、洞察服务 README、签字配置 README、staging 部署手册与核对清单的调度器一行、w13 4.6、T28 lessons 待人确认 6。

## 待人确认（2026-12-20 已按默认确认，见 spec 第七节）

1. 调度器这一轮不撤“那次只是失误”的练习（练习留在复测列表直到做完）。签字 learning-internal 1.2.0、staging 真的建出练习之后，
   如果要撤，再在“洞察服务进程内定时清理”和“调度器的密钥传递方式”之间选（后者需安全评审）。
2. 按提出时间取前 `limit` 条不改；试点规模远低于 1000 条。
3. 不过处理判据 `processing.keep_allowed`。
4. `i_know_stuck` 与撤销失败只计数、不改退出码。
5. 实现 PR 不标 `[NEEDS-HUMAN]`。

## 备注

- 调度器变异里没有加“insight 身份收学习服务令牌”：附加变量白名单之外还有一道禁用词检查（含 TOKEN 的名字一律拒），
  只改白名单时测试照样拒收，是等价变异。
- 命令行库上测试不造“数据有误”的事实更正数据：它的结案规则没变，`test_sie03_db.py` 已覆盖。

## 校验

- `make check-fast`：通过。
- `make insight-test`（严格模式）：通过；`tests/test_jobs_cli.py` 21 项（新增 3 项）。
- `make scheduler-test`：285 项通过。
- `deploy/tests`：343 项通过。
- 变异：
  - 洞察服务：`INSIGHTMUT_FILTER=清理` 13 条、`INSIGHTMUT_FILTER="命令行 --limit"` 3 条，全部被发现（新增 10 条，改了 2 条锚点）；
  - `make scheduler-mutation`：纯函数与运行器 126 个、库上 13 个，全部被发现。
- 洞察服务变异全量交给 CI；本地核对过 `jobs_cli.py`、`jobs.py` 上的全部变异锚点都唯一匹配。
