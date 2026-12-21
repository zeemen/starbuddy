# 应用日志不记数据库错误文本 · lessons

## 做了什么（2026-12-21，按 spec“方案（推荐）”1–5）
1. **Python 检查**（`tools/log-field-check/check.py` 第二条规则，扫描范围沿用 ROOTS：学习、洞察、知识服务，审核台，调度器）：
   在 `except … as e` 的处理块里，`log.<级别>(…)` 的全部参数（含 `json.dumps({...})` 字面量与 `%s` 参数）、经日志写出的
   `record` / `rec`（字面量初始化、`record["键"] = …`、`record.update(…)`）的取值里只要出现 `e` 就拦。放行写法只有：
   `type(e)`（含 `.__name__`）、`e.__class__…`、`e.sqlstate`、`e.code`、`e.status`、`isinstance` / `hasattr`、
   `getattr(e, "<上述属性>", …)`，以及日志调用的 `exc_info=`（JsonFormatter 只取类名）。
   嵌套 except 时外层名在内层照样算；处理块里 `x = <含异常文字的表达式>` 的别名 `x` 也算。
   本仓自定义错误里只收常量的属性登记在 `CONST_ATTRS`（目前只有 `RouteApiError.detail`，路由拒绝原因编码）：
   except 只捕这一个类时放行，同时核对全部构造处这个参数都是常量（字符串字面量、None 或大写常量名）。
   自检新增 23 个反例、15 个正例。
2. **BFF 检查**（新建 `services/bff/tests/log-no-error-text.test.ts`，随 `make bff-test` 跑）：扫 `src/**/*.ts` 里
   `catch (x) { … }` 与 `.catch((x) => …)` 绑定的名字；它出现在日志调用参数里时，只许 `x.code`、`x.name`、`x.constructor.name`、
   `x instanceof …`、`typeof x`（含 `(x as T).code` 这类类型断言写法）。日志调用：`emit`、`note`（`ctx.note` / `note?.`）、`observe`、
   `refuse`（main.ts 启动拒绝，经 emit）、`log`（server / trust-routes 的访问日志函数）、`warn` / `#warn`（staging OTP）、`console.*`。
   字符串字面量与注释先抹掉再扫。内联正反例自检（15 反例、11 正例）。
3. **约定写进文件头**：`services/learning/learning/obs.py` 模块说明（三份 obs.py 的“逐字相同”段之前，洞察、知识两份的说明本来就指向它）、
   `services/bff/src/observability/log.ts` 文件头。只加注释，白名单与脱敏没动（`deploy/tests/test_obs_shared.py` 通过）。
4. **现有代码的违规，已改**：
   - `services/knowledge/knowledge/service/hotswap.py`：快照热切换失败（`SnapshotLoadError`）的 `log.error(… %s, e)` 改成只记类名；
     原因说明仍写进 `stats.last_error`（测试照旧核对）。
   - `services/bff/src/main.ts` 启动连库核对（连接角色、迁移 0059 判据）：原来 `refuse((e as Error).message)` 会把库报错的消息写进日志。
     现在库与网络的错误只记 `constructor.name` 与错误码（SQLSTATE 或 Node 的 `E…` 系统码）；角色不合格、缺迁移 0059 不再经异常，
     照原样记本仓写的说明。为此 `src/star-map/query.ts` 拆出 `bffRoleRefusal(pool)`（返回拒绝说明或 null），`assertBffRole` 照旧抛错（测试在用）。
   - `learning/app.py` 的 `record["detail"] = e.detail`（`RouteApiError`）不是违规：取值只来自 `route_guard` 的两个常量，按 1 的 `CONST_ATTRS` 放行。
5. **变异**：
   - Python：新目标 `make log-field-check-mutation`（`tools/log-field-check/mutations.py`，放进 CHECK_GROUP_CONTRACTS），4 条：
     去掉日志调用的异常文字规则、放行 `e.detail`、嵌套 except 丢掉外层名、自定义错误的常量属性不核对构造处。全部被发现。
   - BFF：`services/bff/tests/mutations.sh` 新增“日志异常文字：”一组 3 条（放行 `x.message`、豁免不核对 try 块碰库、
     诊断探针关联失败改记库报错消息），跑 `tests/log-no-error-text.test.ts`。`BFFMUT_FILTER=日志异常文字` 只跑这组：3/3 被发现。

## 经验
- 规则写成“白名单放行、其余一律拦”比列禁用属性更稳：asyncpg 的 `diag`、pg 的 `where` / `internalQuery` 等属性一个个列不全。
- “同一个名字”不能按整个函数算：`e` 也常是循环变量（`for e in events`），异常名只在它的处理块里有效。
- 现有的 `record["detail"] = e.detail` 说明“detail 键”本身不是问题，问题是值的来源；所以放行要绑在“构造处只收常量”的核对上，
  而不是绑在键名或属性名上。

## 偏差
- spec 写“扩 gate-log-fields.test.ts 或新建同类测试”：选了新建（gate-log-fields 管键名，这里管取值，分开好读，变异分组也清楚）。
- spec 预计“现有代码没有违规”，实际有两处（见上 4），已改。
- 变异合计 7 条（Python 4、BFF 3），多于 spec 的 2–4 条；log-field-check 原来没有变异目标，新建了 `log-field-check-mutation`。
- BFF 加了豁免写法（catch 那一行注释 `log-text-ok: 理由`），只认对应 try 块不碰库（没有 `query(`、`pool`、`withAccount`、`withTx`、`connect(`）的，
  测试还要求豁免只出现在 `src/main.ts`。用在 main.ts 三处启动配置拒绝（环境变量、配置文件、指标端口、学习服务令牌）：
  消息是本仓写的配置说明，改成只记类名会让启动失败无从排查。
- “`json.dumps({...})` 字面量”按日志调用参数里的那种理解；单独的 `json.dumps` 多半是接口返回，不在本规则里。

## 待人确认
1. BFF 启动配置拒绝的三处豁免（见“偏差”）是否接受；不接受的话需要给配置错误定固定编码，改动面在各 parse* 函数。
2. 知识服务热切换失败的日志不再带原因说明，只有类名与失败计数；`stats.last_error` 目前没有对外出口（只有测试读）。
   要在日志里保留原因，可以给 `SnapshotLoadError` 加固定原因编码再记编码。
3. `print(…, file=sys.stderr)` 不在检查范围内。命令行任务（`learning/jobs.py`、`insight/jobs_cli.py`、`scheduled.py`、知识编译等）
   把本仓 `JobError` / 配置错误的 `{e}` 打到标准错误，库报错只打类名与 SQLSTATE（人写的约定）；调度器会把子进程标准错误的末尾
   写进运行记录的 reason（`scheduler/runner.py` 的 `stderr_tail`）。要不要把 print 也纳入检查（需要给本仓错误类开同样的常量核对）。
4. 两边都扫不到“先赋给别的变量、在处理块外再写日志”与“交给别的函数去记”的写法（Python 只追处理块内的别名；BFF 不追别名），靠评审。
