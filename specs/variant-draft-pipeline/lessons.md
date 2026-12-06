# 变式题草稿流水线 · 实现记录

规格：`spec.md`（2026-12-06 用户经菜单选项确认：#1–#4 按默认；#5 选“现在就允许用未核实来源的题做源题，草稿只在本机”）。

## 一、PR 1 实现要点

1. **模块** `services/knowledge/knowledge/variants/`：
   - `schema.py`：源题文件 `variant-source/1`、计划、逐题输出的 JSON Schema（jsonschema 已是知识服务依赖，不新增依赖）。
     结构错误只给位置与规则名；缺字段时写出缺的键名，修复请求才有用。三份 Schema 都 `additionalProperties: false`：
     模型输出多带 `admission` 之类字段会被拒收，源题文件多一个键（包括个人层字段）也拒收。
   - `explore.py`：第一段。整份源题文件先扫个人层字段名（与全量重编同一份 `PERSONAL_FIELDS`）与个人信息模式（`pii_hits`），
     再按 Schema 校验，再逐字段白名单挑出发给模型的内容。来源状态不发给模型，只记进草稿。
   - `resolve.py`：复用 `lint/mathcheck.verify_chain`（受限子进程、解析白名单、资源上限），不另写 SymPy 解析。
   - `pipeline.py`：三段编排、修复一次、确定性体检、草稿文件与审核表；模型两段经 `Generator` 接口，PR 1 只有测试里的假实现。
2. **请求的 key**：`variant-` + sha256(源题 | Prompt 版本 | 段 | 序号) 前 16 位；修复请求加 `-r1`。PR 2 把它同时当 `usage_id` 与 `idempotency_key`。
3. **体检**：题面含标准答案（与阿鸦 `hintRevealsAnswer` 同一规则）、与源题或同批题面相同、陷阱码不在陷阱表、生成内容命中个人信息模式，都丢弃。
4. **合成样例** `services/knowledge/tests/fixtures/variants/`：源题两道（填空、单选，题面带“【合成】”），样例草稿文件与审核表由测试逐字节核对。

## 二、与规格的差异

- **没有命令行入口**：规格第三节写了 `python -m knowledge.variants draft`。PR 1 没有模型，命令行只能喂假数据，意义不大；
  命令行随 PR 2 加（从阿鸦内容包与题面叠加文件生成源题文件、接路由）。
- **变异 6 条**（规格写 5 条）：“漏掉 PII 扫描”拆成“放过个人层字段”与“不扫个人信息模式”两条。逐条单独跑过，全部被发现。
- **`substitution` 只验证“是解”，不验证“解唯一”**：一元二次方程漏根这类问题，复解看不出来，由教研审。
  要验唯一，得在子进程里调 `solve`，资源上限要另定；先不做。

## 三、测试与结果

- `tests/test_variants.py`（20 项）：
  - 三段与产物：答错的丢弃、不能复解的保留并置顶、样例逐字节固定、产物不含模型标识、key 幂等且修复 key 不同；
  - 修复一次：计划修复成功、计划两次失败整批放弃且不发逐题请求、逐题修复成功与两次失败丢弃；
  - 复解：恒等（全部写法都要成立）、代入（恒等式方程判不一致、多等号算不了）、单选（正确项、一题多解、文字选项算不了）；
  - 体检：泄露答案、与源题相同、同批重复、未知陷阱码、个人信息；
  - 第一段：个人层字段与手机号样式的值在任何请求之前被拒；未知键、未知陷阱码被拒；发给模型的字段是白名单。
- 6 条变异：逐条在副本里单独跑 `tests/test_variants.py`，对照通过，变异全部失败（被发现）。

## 四、PR 2 实现要点（[NEEDS-HUMAN]：新任务 Prompt）

1. **任务 Prompt** `services/knowledge/knowledge/variants/prompt.py`：`PLAN_SYSTEM_PROMPT`、`ITEM_SYSTEM_PROMPT`，模板 `kge-variant-aya`，版本 `0.1.0`。
   - 中性的出题指令：写明“产出交教研审核，不直接给学生”，不用任何角色名、称呼、口头禅，不写个人信息与群体统计；
   - 写明答案依据的三种写法，以及式子只用 mathcheck 认得的子集。
   - 登记在 `packages/personas/registry.yaml` 的 tasks（`kge-variant`），`prompts.lock` 由 `make persona-lock` 重算。
2. **路由接入** `RouterGenerator`：两段都是 T8 × L0；`usage_id` 与 `idempotency_key` 都用流水线派生的 key；修复请求把结构错误（只有位置与规则）作为追加的一条用户消息。
   - 学习服务 `RECORDED_PROMPT_TEMPLATES` 加 `kge-variant-aya`（调用记录的模板白名单与登记表一致，`test_model_call_log.py` 核对），否则调用记录里的 source_version 记 invalid。
3. **计划里的个人信息**：计划会原样带进逐题请求。流水线把命中个人信息模式的计划当作不合格（修复一次，仍有就整批放弃）；`build_item_messages` 再扫一遍兜底。
4. **命令行**：只有 `check-source`，不调模型（见第五节差异 1）。
5. **测试**：`tests/test_variants_router.py` 8 项（假供应商）。另有 4 条变异：数据级别不是 L0、usage_id 不用流水线 key、计划里的个人信息不拦、逐题请求不再扫计划。逐条单独跑过，全部被发现。
6. **人设回归**：`make eval-persona` 前后各跑一次，都通过。报告只有“人设变更：否 → 是、受影响的 Prompt：无 → kge-variant-aya、受影响的角色”三行不同。登记表改了，工具就把全部角色算作受影响；各检查项结果不变。

## 五、PR 2 与规格的差异

1. **命令行不调用模型**：规格第三节写了 `python -m knowledge.variants draft`。生成草稿要经模型路由，要用部署方配好的供应商、凭据与调用记录去处。
   与全量重编（`compiler/__main__.py` 同样只给 Python 接口）一致，命令行只提供 `check-source`。真实运行由人在部署环境里调 `pipeline.run(..., RouterGenerator(router), ...)`。
2. **真实源题拿不到题面**：阿鸦内容包 721 道题都没有题面（`stem` 为空），题面只在合成的题面叠加文件里（`aya-stem-overlay/1`，只给测试与演练）。
   所以即使第八节 #5 允许用来源待核的题，也没法从内容包直接生成源题文件。见“待人确认” #4。

## 待人确认

1. **从来源待核的题派生**（第八节 #5 已选允许）：草稿与审核表都标出源题来源状态，审核表写明“来源记录补齐前不得申请准入”。
   来源核实后能否把派生草稿算作原创（`license_status: original`），由人定。
2. **审核表的两人签名是线下的**：没有入库、没有审计。要进审核台得新建表（迁移，必停，第八节 #2 已选不做）。
3. **答案依据的写法**（`identity` / `substitution` / `none`）会写进 PR 2 的任务 Prompt，教研审 Prompt 时一并确认。
4. **真实源题的题面从哪里来**：阿鸦内容包没有题面。要用真实题做源题，需要人从旧仓的题库导出题面（本机生成源题文件，不提交），或等内容包补题面。在这之前只能用合成源题。
5. **出题 Prompt 的措辞**由教研审（PR 2 首行 `[NEEDS-HUMAN]`）：保留考点与陷阱、只改数值与情境的口径，单选固定 4 个选项，填空最多 4 种等价写法。
