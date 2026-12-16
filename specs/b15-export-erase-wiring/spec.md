# B15 · 导出与删除的接线二选一 · 规格

- 状态：**已确认（2026-12-16，用户“四条按默认，推 spec PR”）**：第五节四条都按默认；规格 PR 合并后做实现 PR（改 `packages/contracts`），首行 `[NEEDS-HUMAN]`。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` B15（硬 5；上线前；负责人：技术负责人）的剩余项；
  - `specs/sie-03-dispute-reconcile/lessons.md` 契约差异 7、偏离 1；
  - `docs/reviews/contract-v1.0-ballot.md` I-9；
  - 用户 2026-12-16 选“B15 导出删除接线”。
- **依据**：
  - 迁移 0035（导出与删除的库函数，只授 BFF）、0044（`insight.verify_actor`）、0079（删除确认查近期登录）、0081（导出包暂存）；
  - 契约草稿 `packages/contracts/openapi/insight-service.v0.9.yaml`；
  - CLAUDE.md 规则 1（契约是唯一硬接口）、规则 5（家长按档案授权）、规则 11（判断只由洞察服务写入）。
- **必停项判断**：
  - 改 `packages/contracts`，实现 PR 首行 `[NEEDS-HUMAN]`；
  - 不改迁移、权限与 RLS。

## 一、现状（2026-12-16 核对 main `d0f1598`）

### 1. B15 两部分
- **授权再核对**：已接线。洞察服务缺省用 `DbActorVerifier` 调 0044 草稿 `insight.verify_actor`，函数不可用时一律不通过。剩余只是“0044 由人执行”，不在本任务范围。
- **导出与删除**：没定。也就是本任务。

### 2. 两条路并存
| | 契约里的写法 | 实际在用的路径 |
|---|---|---|
| 入口 | 洞察服务工具 `insight.export`、`insight.erase`（只给家长） | BFF 路由直接调 0035 库函数（`services/bff/src/http/trust-routes.ts`） |
| 授权 | 洞察服务按 `actor` 再核对 | 库函数按 BFF 会话的当前账号核对有效绑定家长（规则 5） |
| 删除流程 | 一次调用 + 8 位一次性确认码（10 分钟、错 5 次锁定） | 发起 → 24 小时内确认（确认前查近期登录，0079）→ 冷静期 7 天可撤回 → 定时任务执行 |
| 撤回 | 没有工具 | BFF 调 `cancel_erasure` |
| 导出 | 异步任务（queued / running / ready） | 同步生成，整包暂存到 `platform.export_package`（0081），一次性下载凭据 |
| 现状 | 洞察服务回 501（`UnwiredGuardianRequests`，fail closed） | 前端信任界面、库测试 79p / 79q / 79zz、BFF 测试都走这条 |

- 洞察服务以 `starbuddy_insight` 连接，没有 0035 函数的执行权，也不能代表家长会话。
- 契约里这两个工具的写法与库里的流程有三处不一致：确认码、撤回、同步与异步。

### 3. 契约这两个工具牵动的地方
- 洞察服务：
  - `insight/guardian_requests.py`（整个模块）；
  - `service/tools.py` 的两个工具、调用方准入表与写入工具清单；
  - `service/contract.py` 的工具清单；
  - 相关测试：`test_sie03_units.py`、`test_sie03_db.py`、`test_service_unit.py`、`test_service_db.py`、`test_forbidden_inference_sie03.py`。
- 契约包：
  - `scripts/check_services.py` 的工具映射与写入工具集合；
  - `tests/test_mutations.py` 的 5 条变异；
  - `tests/service_counterexamples.py` 的 7 条反例。
- BFF：`tests/enum-drift.integration.test.ts` 的“删除范围（契约）”一行，以契约 `InsightEraseResponse.scopes` 为锚点。另有“删除范围”一行以库里清单的 `erase_scope` 为准，不受影响。
- 文档：
  - 洞察服务 README；
  - `docs/reviews/contract-v1.0-ballot.md` I-9；
  - w13 B15；
  - 0035 清单 `erase_scope` 列的注释（写着“契约 InsightEraseResponse.scopes”）。只改文档引用，不改迁移文件。

## 二、默认做法：两个工具移出洞察服务契约，数据权利只走 BFF 直连（方案 A）

1. **契约草稿**（`insight-service.v0.9.yaml`）：
   - 删掉 `/v0/insight.export`、`/v0/insight.erase` 两条路径，以及只被它们用到的 schema 和示例。实现时逐个核对，别的工具共用的不删。
   - 描述里“调用方、受众”“幂等与计量”两处去掉这两个工具。
   - 加一段“数据权利不经本接口”：导出、删除、撤回由 BFF 按家长会话直接调用 0035 库函数（规则 5，按档案授权）；删除由 `starbuddy_eraser` 执行，判断账本随个人层清单一起删。洞察服务不提供这两项入口。
   - 版本号**维持 0.9.0**：草稿未签字，之前在草稿内追加 `insight.report`、`insight.dispute_withdraw` 都没升版本。
2. **洞察服务**：
   - 删掉 `guardian_requests.py` 和两个工具的实现、准入与清单项；
   - 删掉对应的单元测试与库上测试，改测“这两个工具名现在是未知工具”，按现有未知工具的处理口径断言。
   - `sie03_policy.ERASE_SCOPES` 和配置里的删除范围：只有 `guardian_requests` 在用就一起删，还有别处用就留着。实现时核对。
3. **契约包**：`check_services.py`、变异与反例去掉这两个工具。另加一条断言：洞察服务契约里没有 `export` / `erase` 路径，防止以后加回来时没人注意。
4. **BFF**：
   - `enum-drift` 去掉“删除范围（契约）”一行，“删除范围”以库里清单为准的一行保留；
   - 不改一行业务代码。
5. **文档**：
   - 洞察服务 README 去掉两行；
   - ballot I-9 标为已定；
   - w13 B15 更新为“导出、删除定为 BFF 直连；剩余：0044 由人执行”；
   - sie-03 lessons 契约差异 7、偏离 1 加更新说明。

### 为什么不选另外两种
- **方案 B（给洞察服务授权，让它代表家长调库函数）**：
  - 要新迁移给 `starbuddy_insight` 开执行权，或者新写一组按 `actor` 核对的函数，扩大攻击面；
  - 契约的确认码与异步导出要么改库，要么改契约，两条路都比方案 A 大；
  - 洞察服务的职责是判断账本，导出与删除是账号与家庭层面的数据权利，不属于它。
- **方案 C（工具留在契约里，继续回 501）**：
  - 契约描述了一个不存在、也不打算实现的能力；
  - 签 v1.0 时还要再议一次；
  - 前端以契约为出处的“删除范围”锚点会一直指着一个不会被调用的响应。

## 三、不做
- 改 BFF 的导出、删除、撤回流程与接口（现有流程不动）。
- 0044 的执行（由人执行）。
- `insight.record` 回 501 的问题（另一条，sie-02b lessons 待人确认 B）。
- 给数据权利另写一份契约（BFF 的对外接口不在 `packages/contracts` 范围内，现状如此）。

## 四、验收
1. 契约校验（`make contract-test`，严格模式）通过；洞察服务契约里不再有 `insight.export`、`insight.erase`，新断言能发现有人加回来。
2. `make insight-test` 通过；两个工具名按未知工具处理。
3. `make bff-test`、BFF 的 `enum-drift` 通过；BFF 业务代码零改动。
4. 契约包变异测试通过：删掉的变异不再出现，新断言有对应变异。
5. `make check` 通过。

## 五、待人确认（括号里是默认；2026-12-16 全部按默认确认）
1. **方案**：（**选 A**，两个工具移出洞察服务契约，数据权利只走 BFF 直连）。另两种是上面的方案 B、C。
2. **契约版本号**：（**维持 0.9.0**）。另一种是升到 0.9.1，在描述里记一笔删除。草稿内的增删以前都没升版本。
3. **删除范围编码的出处**：（**只以库里清单的 `erase_scope` 为准**）。契约里不再有这组编码；前端白名单与库对齐（`enum-drift` 已有这一行）。
4. **洞察服务的未知工具口径**：（**沿用现有处理**，实现时按现有代码确认状态码，不新增口径）。
