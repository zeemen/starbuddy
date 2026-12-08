# 架构边界检查与冻结基线 · 规格草稿

- 状态：**已确认**（2026-12-08，用户经菜单选项确认第七节四条均按默认）。只加静态检查，不改权限、契约、迁移与任何运行时代码，不是必停项。
- 来源：`docs/reviews/oss-review-ai-shifu-2026-12-06.md` 第三节第 7 条、第六节第 3 条（ai-shifu 的 `scripts/check_architecture_boundaries.py` 与冻结基线，只借设计）。
  用户 2026-12-08 经菜单选项确认：接着做 ai-shifu 评审第 3–6 条，先做第 3 条。
- 依据：CLAUDE.md 规则 1（适配器不得绕过契约读写平台表或两个核心的表）、规则 11（判断只由洞察服务写入；学科 Agent、点点、适配器只能经契约提交证据、经洞察服务读画像）、规则 13。

## 一、现状（2026-12-08 核对）

1. **数据库一层已经把关**：
   - 每个服务一个数据库角色，表级与列级权限有快照 `db/tests/expected/privileges.txt`（1780 行），由 `make db-test` 逐行比对；
   - 例：`insight.claim` 的写只授 `starbuddy_insight`；`platform.evidence_event` 的 INSERT 只授 `starbuddy_learning`；
   - 个人层表清单 `platform.personal_table_registry`（迁移 0035）由 `db/tests/79p` 扫全库核对。
   - 所以“谁能写哪张表”已经有运行时保障，本规格**不重复**这一层。
2. **代码一层没有检查**：
   - `make attack-surface-check` 只核对渗透测试清单与测试的对应（`docs/security/check_attack_surface.py`），不看导入与调用关系；
   - 适配器没有数据库凭据，所以今天碰不到表；但如果有人在适配器里加数据库驱动或直连学习服务、洞察服务的内部接口，要到部署或评审时才发现；
   - 前端（`apps/web`）不直连学习服务、洞察服务，这一条散在各功能的单测里（如 `tests/entry.test.ts` 的静态检查），没有统一的规则。
3. **今天的实际情况**（按关键字检索，逐个看过命中）：
   - `adapters/*` 里出现的 `kge.node_id`、`kge.scoring_point`、`platform.versioned_name`、`insight.predict` 全在注释里，是说明口径，不是访问；
   - 没有任何适配器导入数据库驱动或读数据库连接串；
   - 调洞察服务接口（`/v0/insight.*`）的只有 `services/bff/src/shell/insight-client.ts`、`services/bff/src/trust/{report,clients}.ts`；
   - 前端调 `fetch(` 的有 14 个文件：`src/lib/` 下 8 个传输文件，另有 `internal-test/api.ts`、`family-goals/api.ts`、`monthly-plan/api.ts`、
     `trust/DataPanels.tsx`、`behavior/SessionBeacon.tsx`、`pwa/sw-source.ts`。

## 二、要做什么

新增 `tools/boundary-check/check.py`（只用标准库）、`make boundary-check`，并入 `make check-fast`。规则写在 `tools/boundary-check/rules.json`，
已有违例冻结在 `tools/boundary-check/baseline.json`。

### 规则

| 编号 | 范围 | 不许出现 | 对应规则 |
|---|---|---|---|
| B1 | `adapters/*/src`、`adapters/*/scripts` | 数据库驱动导入（`pg`、`postgres`、`asyncpg`、`psycopg`、`sqlalchemy` 等）；读 `*_DATABASE_URL` 一类连接串；字符串里的 SQL 写语句或个人层表名（`platform.`、`insight.`、`kge.`、`policy.` 加表名） | 1 |
| B2 | `adapters/*`、`packages/personas`、`packages/stage` | 学习服务、洞察服务、知识服务的内部接口路径（`/internal/v1/`、`/v0/insight.`、知识服务路径）与这些服务的地址、令牌环境变量 | 1、11 |
| B3 | `services/*` | 洞察服务接口路径只许出现在 BFF 的洞察客户端（今天的三个文件）与洞察服务自己；新增调用方要在规则文件里登记，登记即评审点 | 11 |
| B4 | `apps/web/src` | 学习服务、洞察服务、知识服务的地址、令牌环境变量与内部接口路径；`fetch(` 只许出现在登记的传输文件里（今天的 14 个） | 1、11 |

- **注释不算**：按语言剥掉注释再匹配（TS / JS、Python、SQL）。说明口径的注释（如“与 `kge.node_id` 同一正则”）不受影响。
- **测试不算**：`tests/`、`e2e/`、`*.test.ts`、`test_*.py` 与合成桩（`apps/web/scripts/fake-*.ts`）不在范围里；它们本来就要模拟这些服务。
- **只看本仓代码**：`node_modules`、`.venv`、构建产物一律跳过。

### 冻结基线

- `baseline.json` 逐条记已有违例：规则编号、文件、匹配到的文字（不记行号，改行不失效）；
- 新增违例：失败，并打印规则编号、文件、行号与对应的 CLAUDE.md 规则；
- 基线里的违例已经消失：也失败，提示从基线删掉。基线只减不增；
- 今天按第一节第 3 条的核对，预计基线为空；如果实现时扫出真实违例，记进基线并写进 lessons，不在本任务里顺手改。

### 自测

和 `tools/path-url-check`、`tools/log-field-check` 同一做法：`--self-test` 先跑内置正例、反例，自测不过检查就失败。反例至少覆盖：

- 适配器导入 `pg`、读 `BFF_DATABASE_URL`、字符串里写 `INSERT INTO platform.evidence_event`；
- 点点或舞台包里写 `/internal/v1/practice/answer`；
- BFF 新文件里调 `/v0/insight.record`；
- 前端组件里直接 `fetch(` 或读 `LEARNING_URL`；
- 同样的文字只出现在注释里：放行。

## 三、不做什么

- 不改数据库权限、契约、迁移与任何运行时代码；
- 不检查服务之间“谁能写哪张表”（第一节第 1 条，数据库已经把关）；
- 不检查讲解、提示的内容（那是 `specs/feedback-evidence-binding` 与人设回归）。

## 四、验收标准

1. `make boundary-check` 通过，并入 `make check-fast`；CI 在 `check-group-*` 的某一组里跑（按 Makefile 的约定，新检查必须放进某一组）；
2. 自测覆盖第二节列的全部反例，正例放行；
3. 把任一反例放进真实文件，检查失败并指出规则编号与文件；删掉后通过；
4. 基线只减不增：人为在基线里加一条不存在的违例，检查失败；
5. 运行时间 1 秒以内（与 `path-url-check` 同量级）。

## 五、步骤

一个 PR：检查脚本、规则文件、基线、自测、Makefile、lessons。

## 六、风险

- 关键字匹配会误报（如说明文档字符串里提到表名）：自测与第一节的逐个核对先过一遍；误报按“改写成注释”或在规则文件里登记例外处理，例外要写理由；
- 规则写死文件名，重构移动文件要同步改规则文件：这是有意的，移动边界上的文件本来就该有人看一眼。

## 七、待人确认（括号里是默认）

1. **范围**：先只做 B1–B4 四条？（默认：是。服务之间按表写权限的代码级检查不做，数据库权限快照已覆盖。）
2. **B3 的登记**：洞察服务接口的调用方只许 BFF 现在的三个文件，新增调用方须改规则文件？（默认：是。编排层上线时在它的任务里登记。）
3. **B4 的传输文件**：前端 `fetch(` 只许出现在今天的 14 个文件里？（默认：是。其中 `trust/DataPanels.tsx`、`behavior/SessionBeacon.tsx` 不在 `src/lib/`，先原样登记，不搬。）
4. **放进哪一组**：并入 `check-fast` 与 CI 的 `check-group-contracts`（同组已有 `attack-surface-check`）？（默认：是。）
