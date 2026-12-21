# 学情档案页每周编译接回调度器 · lessons

## 做了什么（方案 A，2026-12-21）
- 共用校验函数：`services/insight/insight/service/config.py` 的 `learning_endpoint(url, token, env)`（报错类 `LearningEndpointError`，
  是 `RuntimeError` 的子类，服务启动失败的行为不变）。口径：两个变量同设同不设（都不设返回 None）；令牌 ≥ 32 字符；地址是 https，
  或本机回环的 http（127.0.0.1、localhost、[::1]，可带端口与末尾 /），staging 另收 RFC 1918 内网 IPv4 字面量的 http；都不许带路径。
  `Settings.from_env` 调它，另外保留“不能与调用方令牌相同”；`insight.jobs` 的 weekly 与 disputes 都经 `jobs_cli._learning` 调它。
  `jobs_cli` 原来的 `_LOOPBACK_URL`（只收本机回环）删掉。
- `jobs_cli._weekly`：设了学习服务就 `profile_pages.learning_profile_pages(...)` 构造并传给 `jobs.weekly_reports`；没设传 None。
  输出加 `profile_pages_trigger`（on / off）。变量在连库之前核对。文件头说明改写。`jobs.weekly_reports` / `store_weekly` 未改。
- 调度器：insight 身份 `extra_names` 加 `INSIGHT_LEARNING_URL`、`INSIGHT_LEARNING_TOKEN`；时间表的 weekly 与 disputes 声明它们；
  `config.py` 文件头的身份表与 disputes 一段改写。
- 测试：insight `tests/test_weekly_profile_cli.py`（口径矩阵、退出码 2、MockTransport 计每生每科一次、失败不阻塞、没设不发请求、真实子进程）；
  `tests/test_kge04_db.py` 加命令行入口（`jobs_cli._run`）+ 进程内真实学习服务的端到端（周报后 `platform.profile_page` 有该生该科一行）；
  `tests/test_jobs_cli.py` 的 disputes 用例改成新口径。scheduler `tests/test_db_e2e.py` 起一个本机回环上的进程内真实学习服务（uvicorn 线程 +
  ASGI 记录器），weekly 配了时编译计数非空、有档案页、再跑不重编，没配时为空；第 359 行附近的退出学生用例两种都跑（退出的学生没有请求、没有档案页）；
  地址不合规时 weekly、disputes 都是 refused，没声明的 sweep 拿不到；`once()` 的泄露检查覆盖令牌与地址。`test_config.py`、`test_runner.py` 的白名单与声明用例。
- 安全审查后补的变异：insight 6 条（地址不查空白与控制字符、端口不核对 1–65535、scheme 不限小写、放宽到任意 http 与允许带路径按新写法改写、两个客户端 repr 带令牌），scheduler 7 条（不按子命令限定、限定形同虚设、sweep 也可声明令牌、限定不核对白名单与子命令、服务地址不做启动核对、粗核对不查连接串、粗核对不查 scheme）。
- 变异：insight 新增或改写 12 条（不传 / 不构造 profile_pages、没编译也报 on、test 环境总连、weekly / disputes 不经共用函数核对、
  disputes test 环境跳过核对、只设一个、令牌长度、地址放宽到任意 http、允许带路径、不查与调用方令牌相同，另把原 staging 那条的缩进对上）；
  scheduler 新增 9 条（白名单漏令牌、漏登记服务地址、服务地址可以是连接串名、服务地址不必在白名单里、weekly / disputes 未声明、令牌也传给 metrics、
  库上 weekly 未声明、运行时不传精确名附加变量），改写 2 条原文（白名单函数与 insight 白名单那一行变了）。

## 安全审查（2026-12-21）
无阻断项，提了 7 条建议。按用户选择在本次修了 S1、S2、S3、S5、S7：
- S1（中）、S5（低）：`learning_endpoint` 的地址改由 `learning_url_ok`（urlsplit）严格核对，见偏差 3；
- S2（中）：`Identity.command_extras` 按子命令限定附加变量，insight 身份的 `INSIGHT_LEARNING_URL` / `INSIGHT_LEARNING_TOKEN` 只许 weekly、
  disputes 声明，`parse_job` 遇到别的子命令声明即 ConfigError（签字时间表同样经此解析）；
- S3（低）：调度器启动核对对 `service_urls` 里的变量，值设了就必须以 http:// 或 https:// 开头、不能含 postgres 连接串，不合规记 refused，
  原因只写变量名；
- S7（低）：`LearningProfilePages.token`、`LearningVerificationScheduler.token` 改为 `field(repr=False)`。
S4、S6 与 https 主机白名单没修，记在“待人确认”2、6、7。

## 经验
- 调度器白名单原规则“名字以 `_URL` 结尾的一律只认本身份的连接串”，会直接拒掉 `INSIGHT_LEARNING_URL`。没有放宽后缀规则，而是给 `Identity` 加
  `service_urls`：显式登记的 HTTP 服务地址（精确名、必须也在 `extra_names` 里、不能以 `_DATABASE_URL` / `_DSN` 结尾，构造时校验）。
- `deploy/tests/test_static.py::test_scheduler_sets_job_env` 要求时间表声明的每个变量都在 staging 清单里指向 `/run/config/` 下的签字文件；
  学习服务的两个变量不是配置文件、是可选连接，加了 `OPTIONAL_JOB_ENV` 豁免（不要求 staging 设）。不豁免的话 `make deploy-check` 失败。
- `learning_profile_pages` 在 `_profile_pages` 里按调用时导入，测试换掉模块属性就能把命令行自己构造出来的触发器接到 MockTransport / ASGI 传输上，
  地址与令牌仍来自环境变量与共用核对，所以“不传 profile_pages”“不构造”这类变异都能被发现。
- 本仓库的保护钩子会拦下同一行里同时有 `cat` / `head` 等与 `TOKEN` 字样的命令；查这类名字用 Grep 工具。

## 与 spec 的偏差
1. **disputes 在 test 环境也先核对学习服务变量**：原先 test 环境直接用接口桩、不看变量；现在只设一个、令牌过短、地址不合规在 test 环境也退出码 2
   （与服务配置一致：服务在 test 环境同样会拒绝启动）。核对通过后 test 照旧用接口桩。
2. **weekly 在 test 环境不用桩**：ensure 没有接口桩（服务里 `learning_profile_pages(settings.learning)` 在 test 环境也是按配置决定），所以命令行
   沿用服务口径——设了就连所设地址，没设就不发任何请求（不会去连默认地址）。disputes 则沿用服务 `default_scheduler` 的口径（test 用桩）。
   两个子命令在 test 环境的处理不同，是因为服务里两者本来就不同。
3. **口径收紧（服务启动也走同一个函数，所以服务口径同样收紧）**：安全审查 S1、S5 之后，地址改由 `learning_url_ok` 用 `urllib.parse.urlsplit`
   严格核对，https 与 http 走同一套：整串不许空白、控制字符、`?`、`#`、`@`、反斜杠；scheme 只能是小写 https，或小写 http 且主机是本机回环
   （staging 另收内网 IPv4 字面量）；不许 userinfo；path 只能为空或 `/`，query、fragment 为空；主机不能为空；端口 1–5 位且在 1–65535
   （原服务的回环端口是任意位数）。原服务对 https 只看前缀，`https://127.0.0.1@evil.com`、`https://user:pass@evil.com`、`https://evil.com/path?q#f`、
   带换行或空格的值、`https://` 都能通过，现在一律拒绝启动。服务配置的核对顺序变为地址先于“与调用方令牌相同”。正常取值
   （`https://host`、`https://host:8443/`、回环、staging 内网）的结果不变。`?`、`#`、`@` 的字符级拒绝与 query / fragment / userinfo 的结构核对、
   netloc 形状核对是叠加的多层，单独去掉其中一层是等价变异，变异里只改坏不重叠的几层。
4. **disputes 的地址放宽**：原来只收本机回环，现在与服务同口径（https、staging 内网 IPv4 的 http）——第六节 3 已确认。
5. **规格没写到的改动**：`scheduler/config.py` 的 `Identity.service_urls` 与 `Identity.command_extras` 字段（后者是安全审查 S2）；
   `scheduler/runner.py` 启动核对对服务地址变量的粗核对（S3）；两个学习服务客户端的令牌字段 `field(repr=False)`（S7）；`deploy/tests/test_static.py` 的可选变量豁免；
   `deploy/config/env-inventory.yaml` 两个变量的用途说明；`deploy/runbooks/staging-first-deploy.md` 调度器那一格补一句。
   没改 k8s / compose 清单、`deploy/signed-config/schedule.skeleton.yaml`、迁移、契约、学习服务、周报逻辑、adapters、evals。

## 待人确认
1. **staging 是否接上**：签字时间表骨架 `deploy/signed-config/schedule.skeleton.yaml` 的 weekly / disputes 是否也声明这两个变量，调度器容器
   是否注入 `INSIGHT_LEARNING_TOKEN`（经密钥，k8s 与 compose 两处）与 `INSIGHT_LEARNING_URL`——本任务没改（规格第五节“不改 staging 部署配置”）。
   在这之前 staging 的周报不编译档案页、异议清理不撤练习，BFF 档案页在 staging 仍会是 `page: null`（会话开始那一半也还没有）。
2. **https 主机白名单**：形状已严格核对（S1），但主机不设白名单，任何 https 主机都收（169.254.x 等也不特判），所以调度器起的定时任务
   可以连非本机的 https 学习服务（原 disputes 只连本机）。是否只收内网或登记的主机，用户选择暂不加，由人定。
3. **调度器父进程多持有一个服务间令牌**（scheduler 待人确认 7 的延伸）：只传给声明了它的 weekly、disputes 子进程；日志、计数、`--dry-run`
   只出现变量名。安全审查已跑（见上“安全审查（2026-12-21）”），令牌进父进程本身仍需人知悉。
4. **周报串行调 ensure 的耗时**：每生每科一次、单次最长约 5 秒（`LearningProfilePages.total_timeout`），学生多时 weekly 的任务级超时
   （默认 10 分钟）可能不够；分批或并发随调度器 ADR 定（kge-04 待人确认 AD，本任务不改）。
5. **端到端用的档案页配置是合成的**：归节换成洞察服务合成策略的模板键、衔接短语取周报一致性检查的占位短语（与 kge-04 的库上测试同一做法），
   不代表签字配置。
6. **S4 令牌只核对长度**：不核对字符集；密钥末尾带换行等时长度照样过，请求头不合法，ensure 静默计为 failed（周报照常），
   撤练习同理只计失败。是否加字符集核对由人定。
7. **S6 学习服务变量配错时整轮失败**：weekly 整轮退出码 2、周报不生成；disputes 同理不结案。是否改成“只关编译 / 只关撤练习，其余照常”由人定。
