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
6. **标准错误也纳入（用户 2026-12-21 定：本 PR 一起做，待人确认 3）**：
   - 范围：`print(…, file=sys.stderr)`（含 `from sys import stderr` 后的 `file=stderr`、`X = sys.stderr` 后的 `file=X`）、
     `sys.stderr.write` / `writelines`、`SystemExit(…)` / `sys.exit(…)` / `exit(…)` 的消息。仓库里实际用到的只有 `file=sys.stderr`
     与 `raise SystemExit(f"…")`；别的写法没有用到，规则照样覆盖。写到标准输出的 print 不管。
   - 口径同日志：只放行类名、`sqlstate`、`code`、`status`。唯一多放行的：except **只**捕本仓错误类（`STDERR_OWN_ERRORS`，按类名认，
     元组里每个都得是）时，说明可以写标准错误；日志照样不行。混了 `Exception`、`OSError`、`ValueError`、`RuntimeError`、asyncpg / httpx
     等就不放行。为了让放行站得住，处理块里构造这些类时也不许把别的异常文字包进去（`except OSError as e: raise JobError(f"…{e}")` 拦）。
   - 扫描范围：日志键规则仍是 ROOTS；异常文字规则改扫 `EXC_ROOTS` = ROOTS + `services/learning/scripts` + `tools/`
     （各服务的 `__main__.py`、`jobs_cli.py`、`scheduled.py`、`jobs.py` 原来就在 ROOTS 里；`tools/` 与学习服务 `scripts/` 原来不在）。共 336 个文件。
   - 自检新增标准错误 12 个反例、9 个正例；变异加 2 条（去掉 print 规则、放行集合扩到 `Exception`），`log-field-check-mutation` 现 6/6 被发现。
7. **放行集合 `STDERR_OWN_ERRORS` 与理由**（都是本仓定义、说明由本仓写的类；每个都核对过构造处，处理块里包进去的只有同集合里的类）：
   - `SystemExit`：退出码，或本仓写的拒绝说明（如 `REVIEW_CONSOLE_ENV 必须是 … 之一`）；argparse 只给退出码。
   - `JobError`（学习 `jobs.py`、洞察 `jobs_cli.py`）、`CliError`（洞察 `scheduled.py`）：任务命令行的参数与前置条件拒绝，调度器跑的就是这些，
     拒绝原因要能在运行记录里看懂。
   - `LearningEndpointError`、`PolicyError`（洞察）：学习服务地址与令牌、判断策略的配置说明，包进 `JobError`。
   - `ConfigError`（学习服务掌握配置——洞察的一致性词表经 shared 复用它——与模型路由配置、调度器配置）、`TodayConfigError`、`ScheduleError`：配置文件校验说明。
   - `RoleRefused`（新加，审核台 `store.expect_role`）：只写“应该只继承哪个角色”。
   - `ReconcileInputError`、`InputError`、`ExportError`、`NotLocalError`：审核台编译页面对账与准入导出、洞察判断输入、知识语义体检、
     快照导出、节点表导出的输入说明（`InputError` / `ExportError` 在多处同名，都是本仓类）。
   - `SnapshotError`、`LexiconError`、`EventError`、`LevelsError`、`M1InputError`、`M2InputError`、`SnapshotLoadError`、`PersonaConfigError`、
     `CompilerInputError`（新加）：知识服务各命令行的输入说明（快照、词表、编入清单、分级、报表输入、页面快照固定说明、人设组件配置、对账报告与输出目录）。
   - `PlaceError`（新加，学习服务 `scripts/place_contract_yaml.py`）、`ConfigInputError`（新加，`tools/loadtest`）、`InputRefused` / `OutputRefused`
     （loadtest 成本看板）、`StepFailed`（新加，`tools/release-walkthrough`）：工具命令行的参数、配置与步骤说明。
8. **标准错误的现有违规，已改**（其余命中的处理块本来就只捕本仓错误类，放行）：
   - 知识服务 `compiler/__main__.py`、`compiler/events.py`、`export/node_table.py`、`lint/__main__.py`、`m1.py`、`semantic/__main__.py`：
     原来 `except (本仓类…, OSError, ValueError) as e: print(f"…{e}")`。拆成两段：本仓类照写说明；`OSError` / `ValueError` 只写类名。
     为了不丢说明：编译的对账报告与输出目录（`compiler/window.py` 8 处、`output.py` 3 处）改抛 `CompilerInputError(ValueError)`；
     语义体检命令行自己的 5 处 `ValueError` 改抛已有的 `InputError(ValueError)`；`--hold-max-age-hours` 改用 `ap.error`。
     `lint/lexicon.py` 的 `config_error` 变量改名 `PersonaConfigError`（就是人设组件的那个类，规则按类名认）。
   - 审核台 `admission_export.py`：`except RuntimeError` 原样打印。`expect_role` 改抛 `RoleRefused(RuntimeError)`，单独一段照写说明；
     其余 `RuntimeError` 只写类名。
   - 学习服务 `scripts/place_contract_yaml.py`：7 处 `RuntimeError` 改成 `PlaceError(RuntimeError)`，只放行它。
   - `tools/loadtest`：`build_profile` 与 SLO / peak2x 配置里的 29 处 `ValueError` 改抛 `ConfigInputError(ValueError)`（`loadtest/errors.py`），
     命令行只放行它，其余 `ValueError` / `OSError` 只写类名。
   - `tools/release-walkthrough`：原来 `except Exception: print(str(e)[:600])`（会回显库、驱动的错误文字）。5 处步骤失败改抛
     `StepFailed(RuntimeError)` 照写说明，其余异常只写类名；接口不符时原来带响应正文前 300 字，改成只带问题码（`code`）。
   - 以上都是 `ValueError` / `RuntimeError` 的子类，已有的 `except` 与 `pytest.raises` 不受影响。

## 经验
- 标准错误的放行按“except 只捕本仓错误类”判，比按处理块里写了什么判简单；但光放行不够，还得拦“把别的异常文字包进本仓错误类”，
  不然 `raise JobError(str(e))` 一行就把放行变成漏洞。
- 内置 `ValueError` / `RuntimeError` 被本仓和标准库共用，规则分不出来源；要保留说明就得给本仓的抛出处换成子类。
- 规则写成“白名单放行、其余一律拦”比列禁用属性更稳：asyncpg 的 `diag`、pg 的 `where` / `internalQuery` 等属性一个个列不全。
- “同一个名字”不能按整个函数算：`e` 也常是循环变量（`for e in events`），异常名只在它的处理块里有效。
- 现有的 `record["detail"] = e.detail` 说明“detail 键”本身不是问题，问题是值的来源；所以放行要绑在“构造处只收常量”的核对上，
  而不是绑在键名或属性名上。

## 偏差
- spec 写“扩 gate-log-fields.test.ts 或新建同类测试”：选了新建（gate-log-fields 管键名，这里管取值，分开好读，变异分组也清楚）。
- spec 预计“现有代码没有违规”，实际有两处（见上 4），已改。
- 变异合计 9 条（Python 6、BFF 3），多于 spec 的 2–4 条；log-field-check 原来没有变异目标，新建了 `log-field-check-mutation`。
- 标准错误（上 6–8）超出 spec 原范围，用户 2026-12-21 决定在本 PR 一起做；为此改了知识服务 6 个命令行、审核台、学习服务脚本与两个 tools。
- BFF 加了豁免写法（catch 那一行注释 `log-text-ok: 理由`），只认对应 try 块不碰库（没有 `query(`、`pool`、`withAccount`、`withTx`、`connect(`）的，
  测试还要求豁免只出现在 `src/main.ts`。用在 main.ts 三处启动配置拒绝（环境变量、配置文件、指标端口、学习服务令牌）：
  消息是本仓写的配置说明，改成只记类名会让启动失败无从排查。
- “`json.dumps({...})` 字面量”按日志调用参数里的那种理解；单独的 `json.dumps` 多半是接口返回，不在本规则里。

## 待人确认
1. BFF 启动配置拒绝的三处豁免（见“偏差”）是否接受；不接受的话需要给配置错误定固定编码，改动面在各 parse* 函数。
   **已确认（2026-12-21，用户接受豁免）**。
2. 知识服务热切换失败的日志不再带原因说明，只有类名与失败计数；`stats.last_error` 目前没有对外出口（只有测试读）。
   要在日志里保留原因，可以给 `SnapshotLoadError` 加固定原因编码再记编码。
3. `print(…, file=sys.stderr)` 不在检查范围内。命令行任务（`learning/jobs.py`、`insight/jobs_cli.py`、`scheduled.py`、知识编译等）
   把本仓 `JobError` / 配置错误的 `{e}` 打到标准错误，库报错只打类名与 SQLSTATE（人写的约定）；调度器会把子进程标准错误的末尾
   写进运行记录的 reason（`scheduler/runner.py` 的 `stderr_tail`）。要不要把 print 也纳入检查（需要给本仓错误类开同样的常量核对）。
   **已处理（2026-12-21，本 PR）**：用户决定本 PR 一起做，见“做了什么”6–8。
4. 两边都扫不到“先赋给别的变量、在处理块外再写日志”与“交给别的函数去记”的写法（Python 只追处理块内的别名；BFF 不追别名），靠评审。
   标准错误同样：调度器 `__main__._refuse(f"…{e}")`、`runner.done(reason=str(e))` 是经别的函数写出（目前 e 都是本仓的
   `ConfigError` / `HealthConfigError` / `PreflightError`），检查看不到。
5. 放行集合按类名认，不认模块：以后有人在别处定义同名类（例如 `InputError`）并把库的文字放进说明，检查分不出来。
   新增同名类或往集合里加类时，评审要核对构造处。
6. 知识服务、loadtest、release-walkthrough 的命令行遇到标准库错误（文件读不了、JSON 解析失败等）现在只写类名，排障要靠类名与参数自查；
   release-walkthrough 接口不符时只带问题码，不再带响应正文。是否可以接受。
7. 写到标准输出的 `print(f"…{e}")` 不在范围内（例如知识服务 `compiler/snapshot.py` 导出快照的两处）；要不要一并管。
