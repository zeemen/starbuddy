# 应用日志不记数据库错误文本

状态：2026-12-21 起草并确认——推荐方案：保留 detail，加 Python 与 BFF 静态检查。

## 背景
迁移 0061（plt-db-raise-redaction）把幂等键、usage_id 等标识从数据库报错的主消息移进了 DETAIL。那份 lessons 的待人确认 4 说：目前应用代码不读取、不记录数据库错误的 detail；但以后谁把错误对象或它的文字写进应用日志，标识就会经应用日志带出——日志脱敏只遮 UUID，不遮非 UUID 的幂等键。建议约定应用日志只记 SQLSTATE 与异常类名。

现状核对（2026-12-21）：
- Python 三个服务的 `obs.py` 与 BFF 的 `observability/log.ts`：异常只记类名（`exc_type`），不记消息与堆栈；字段白名单只留登记的键。
- 白名单里有 `detail`，但现在写进它的都是固定编码或类名（例如 `app.py:605` 的路由拒绝原因常量、`model_router/ledger.py:99` 的类名），不是数据库错误文本。学习服务把数据库错误转成 `IngestError` 时只写 `sqlstate … constraint …`（`store.py:42`）。
- 没有任何检查阻止以后有人写 `log.error(str(e))`、`{"detail": e.detail}` 或 BFF 里 `note({ detail: err.message })`。`msg` 字段也会原样收下非 JSON 的消息文字。

所以缺的不是“删掉一个字段”，而是“不准把异常文字写进日志”的自动检查。

## 方案（推荐）
保留白名单里的 `detail`（现有用途是固定编码，删掉会丢排障信息），加两道静态检查：
1. **Python**（扩 `tools/log-field-check/check.py`）：在 `log.<级别>(...)` 调用、以及经它写出的 `record` 字典里，若值来自捕获的异常对象就报错。异常对象指 `except … as e` 绑定的名字；“来自”指 `str(e)`、`repr(e)`、`f"{e}"`、`e.args`、`e.detail`、`e.message`、`e.hint`、`e.diag…` 等属性或格式化，以及直接把 `e` 放进去。只记 `type(e).__name__`、`e.sqlstate`（asyncpg 的 SQLSTATE）与 `IngestError` 等本仓自定义错误的 `code` 放行。正反例自检随之扩充。
2. **BFF**（扩 `services/bff/tests/gate-log-fields.test.ts` 或新建同类测试）：扫 `src/` 里 `catch (x)` 绑定的名字，禁止 `x.message`、`x.detail`、`x.stack`、`String(x)`、`` `${x}` `` 进入 `emit` / `note` / `log.*` 的参数；`x.code`（SQLSTATE）与 `x.name` / `constructor.name` 放行。
3. 约定写进 `services/learning/learning/obs.py` 与 `log.ts` 的文件头：应用日志只记 SQLSTATE 与异常类名，不记数据库错误的消息、DETAIL、HINT。
4. 现有代码若有违规就一并改掉（预计没有；有的话在 lessons 列出）。
5. 变异 2–4 条：去掉 Python 检查的异常文字规则、去掉 BFF 测试的同类断言、把 `e.detail` 放行，都要被发现。

## 备选
B. 从两边白名单删掉 `detail`，把现有用途改名（例如 `reason`）。改动面更大，而且挡不住 `msg` 字段与别的键名，不推荐。

## 不做
- 不改迁移、契约、计量逻辑；不改日志脱敏规则本身（UUID 遮盖等）。
- 不处理审核台把 23514 主消息透传给客户端（plt-db-raise-redaction 待人确认 5，是接口返回不是日志）。
- 不改 RDS 日志参数（plt-db-log-redaction 已做）。

## 验收
- `python3 tools/log-field-check/check.py` 与 `--self-test` 通过（新增正反例都覆盖）；BFF 新断言通过；变异全部被发现。
- `make check-fast`、`make bff-test` 通过；严格模式 `CONTRACT_STRICT=1` 跑 learning-test。
- plt-db-raise-redaction lessons 待人确认 4 补记已处理。
