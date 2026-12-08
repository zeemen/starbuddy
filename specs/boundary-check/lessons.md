# 架构边界检查 · lessons

## 实现记录（2026-12-08）

### 做了什么

1. `tools/boundary-check/check.py`：只用标准库；剥注释后按 `rules.json` 的四条规则匹配，已有违例与 `baseline.json` 比对。
   - 注释剥离按语言做：TS / JS 识别字符串、模板串与正则字面量（正则里的 `\/\/` 不会被当成注释）；
     Python 把语句开头的三引号串当文档串；SQL 剥 `--` 与 `/* */`。
   - 只走规则范围的顶层目录并剪掉 `node_modules` 等，640 个文件约 0.7 秒。
2. `make boundary-check`：先 `--self-test`（22 个反例、17 个正例，外加基线的新增、过期、计次三项），再扫全仓；
   并入 `make check-fast` 与 CI 的 `check-group-contracts`。
3. 基线为空：今天没有违例。

### 实现时扫出的命中与处理（没有改任何运行时代码）

第一次全仓扫描有 5 条命中，逐条看过都不是越界，按规格第六节“误报改规则、写理由”收窄了两个模式：

1. `adapters/{wenli,zhixing}/src/route-client.ts` 的 `/internal/v1/model/route`：
   - 这是学习服务的模型路由接口。ADR 04 第 1 条规定适配器不持有模型供应商的地址与 Key，经学习服务调模型，只回模型文本，不碰数据。
   - 处理：B2 的内部接口模式排除 `model/route` 这一条路径，其余 `/internal/v1/` 仍拦。自测里加了 `/internal/v1/model/routes/all` 仍被拦的反例。
2. `adapters/wenli/src/content.ts`、`adapters/zhixing/src/{content,plan-weights}.ts` 的错误提示“不符合 kge.node_id 格式”：
   - 说的是编号格式，不是访问表。
   - 处理：B1 的表名模式改成只按 SQL 上下文匹配：`FROM / INTO / UPDATE / JOIN / TABLE / TRUNCATE / COPY` 之后的表名，
     或 `schema.函数(` 的调用。自测里加了这句错误提示放行、`SELECT platform.meter_reserve(...)` 与小写 `update kge.…` 仍被拦。

### 验收

- 把 `import { Pool } from 'pg'` 加进 `adapters/aya/src/content.ts`：检查失败，指出 `B1/db-driver`、文件与行号；删掉后通过。
- 在基线里加一条不存在的违例：检查失败，提示从基线删掉。
- `make check-fast` 通过。

### 已知局限

- 是关键字匹配，不是调用图：拼接出来的路径（如 `'/inter' + 'nal/v1/'`）拦不住。真正的保障仍是数据库角色权限与服务间令牌，这里只是提前报警。
- 只拦 `fetch(`；`navigator.sendBeacon`、`EventSource`、`WebSocket` 不在规格范围里；今天前端三者都没有用到。

## 待人确认

（无新增。第七节四条已于 2026-12-08 按默认确认。）
