# B15 · 导出与删除接线 · 实现记录

## 实现（方案 A：两个工具移出洞察服务）
- 契约草稿 `insight-service.v0.9.yaml`（仍是 0.9.0）：
  - 删掉 `/v0/insight.export`、`/v0/insight.erase` 两条路径；
  - 删掉只被它们用到的 schema 与示例：`InsightGuardianWriteContext`、两对请求与响应。
  - 描述去掉这两个工具的调用方、幂等两处，加“数据权利不经本接口”一节；`Actor.link_id` 的“导出与删除回 501”一句删掉。
  - 契约描述里原来给 `insight.report`、`insight.dispute_withdraw` 编的“第十”“第十一”去掉序号，改成“另有工具”。
- 契约包：
  - `check_services.py` 的工具表与写工具表去掉两项；
  - 新增断言：洞察服务契约的工具、路径、operationId 里出现 `insight.export` / `insight.erase` 就报错。
  - 变异：加一条“加回 insight.export 路径”，验证新断言能发现；原来“删除 insight.erase 路径”改成删 `insight.report`；5 条针对两份响应 schema 的变异删掉。
  - 反例：删掉 5 条；“家长访问不带绑定关系”改用 `InsightReportRequest`，它的例子带家长 actor。
- 洞察服务：
  - 删掉 `guardian_requests.py`；
  - 删掉两个工具的处理函数、准入、写工具清单与实现清单；
  - 删掉 `create_app`、`ToolCore` 的 `guardian` 参数。
- 两个名字的处理：
  - `ToolCore` 层按未知工具回 404（不带 detail），与现有 `insight.nope` 一致；
  - HTTP 层不注册路由，由框架回 404。
- 测试：
  - 单元：两个名字对 BFF、编排层都 404，即便授权核对放行；它们不在契约、准入表与实现清单里。
  - 库上（`test_service_db`）：两条路径 404，应用里也没有对应路由。
  - 库上（`test_sie03_db`）：原来经洞察服务调导出、删除，改成以 BFF 角色、家长会话直接调 0035 的导出、发起删除、确认删除，没有绑定的家长调导出被拒；
    之后由洞察服务的调度器 `execute_due_erasures` 执行删除，核对判断账本、异议、历史清零，别的学生不受影响。保留这一段，是因为它是洞察服务调度器删除路径唯一的端到端测试。
  - 洞察服务变异：“导出缺省不接线却放行”指向已删模块，换成“导出回到准入表”。
- 删除范围编码的出处改为只看 0035 的 `erase_scope`（规格第五节第 3 条）：
  - 禁用推断测试的“每个编码都有占位映射”，删除范围改从 0035 取；
  - 契约来源的零命中样本由 `claim_ledger` 换成 `item_type_transfer`；
  - BFF `enum-drift` 删掉“删除范围（契约）”一行，“删除范围”（库）一行保留。
- 文档：
  - 洞察服务 README 去掉两行，加一段说明；
  - ballot I-9 标为已定；w13 B15 行与决定记录更新；
  - sie-03 lessons 契约差异 7、偏离 1、PR② 的实现说明各加一句更新；
  - 字段字典两处“家长单独删除的入口待 insight.erase 实现”改为随整档删除（0035，BFF 直连）。

## 与规格的出入
1. **`sie03_policy.ERASE_SCOPES` 与配置字段 `erase_scopes` 保留**。规格第二节第 2 条写“只有 `guardian_requests` 在用就一起删，还有别处用就留着”。核对结果：
   - 代码里已没有地方读 `Sie03Policy.erase_scopes`；
   - 但它是签字配置（`deploy/signed-config/sie03.skeleton.json`、README 第 7 节）的必填字段，`parse_sie03` 对顶层键做严格核对。
   - 现在删掉的话，已经按骨架填好的 `sie03.signed.json` 会因为多一个键被拒，服务起不来。
   - 所以本次只改注释与报错文字（出处改为 0035 清单），库上测试保留“配置删除范围与 0035 清单一致”。
   - 字段放到下一版签字配置（`schema_version` 升级）时再删，见待人确认 1。
2. **迁移 0035 的注释**仍写着“契约 InsightEraseResponse.scopes”“契约 insight.export”。已合并的迁移不改，只在这里登记。
3. HTTP 层的 404 是框架默认的 `{"detail": "Not Found"}`，不是问题详情格式。这与其他任何不存在的路径一致，规格写的是“按现有未知工具的处理口径”，没有另加处理。

## 验证
- `CONTRACT_STRICT=1 make contract-test`：洞察服务 9 个工具合法，93 个服务反例全部被拒绝。
- `make contract-mutation`：358 个变异全部被发现（服务契约 107 个）。
- `make check-group-insight-light`（严格模式）：`insight-test`、`scheduler-test`、`gate1-test` 通过。
- `make bff-test`（含 `enum-drift`）、`make check-fast`、`make sie-dictionary-check` 通过。
- `make insight-mutation`：325 条里 323 条被发现，新加的“导出回到准入表”被发现。
  - 另 2 条“变异本身写错”：“周报命令有拒收也退出 0”“对账命令行 --all 取预测的候选学生”。
  - 原因是 f07b022（触发规则定时评估）改写了 `jobs_cli.py`，锚点失效；main 上已经如此，与本次无关（本次没动 `jobs_cli.py`）。
  - PR 上的 CI 只跑 light 组，不含变异，所以一直没暴露。另起小 PR 修锚点，不并进本 PR。

## 待人确认
1. 签字配置 `sie03` 的 `erase_scopes` 字段已无代码读取：是否在下一版签字配置中删掉？默认：下次升 `schema_version` 时一并删，骨架与 README 同步。
