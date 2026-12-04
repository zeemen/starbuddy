# 判断陈述里显示节点名（sie-node-name-render）

> 状态：**已确认**（2026-12-04 用户选定：新增 `{node_name}`、名字上限 64 字、实现后开 `[NEEDS-HUMAN]` PR，由用户看过再合并）。按 CLAUDE.md，渲染规则属于模板与禁用推断相关的必停项，PR 首行写 `[NEEDS-HUMAN]`。
> 来源：staging 首次部署核对表 3-14。起草判断模板时发现，`{node_id}` 渲染出来是节点编码，学生和家长看到的是编码，
> 所以首次部署两个节点模板只给 agent。详见 `specs/staging-first-deploy-checklist/lessons.md` 的“3-14 判断模板文案草稿”一节。

## 一、问题
- 判断陈述文字的唯一实现是 `services/learning/learning/mastery/render.py` 的 `render_text`。它只把 `{node_id}` / `{target_id}` 和判断 value 里的编码替换进模板。
- 用合成值实际渲染，`「{node_id}」：…` 得到的是 `「syn.math.node_a」：…`。
- 首份报告、周报、学情档案页和前端（`apps/web/src/trust/view.ts`）都把句子原样显示，不会再换成节点名。

## 二、目标
- 模板能写出节点名，例如“「一元一次方程」：…”。
- 节点名取不到时，这一句**不显示**。不退回编码，也不显示空引号。
- 规则仍然只有一份，学情档案页和洞察服务两边一致（KGE-04 spec 第 14 节）。
- 不改契约，不改迁移，不改判断账本。

## 三、做法（建议）
1. **新增模板变量 `{node_name}`**：`{node_id}` 的含义不变，仍是编码，供只给 agent 的文本用。
   - 模板要显示节点名，就改写成 `{node_name}`。已登记的模板版本不改，按手册“以后改模板”新增一个版本。
2. **`render_text` 增加关键字参数 `node_names: Mapping[str, str] | None = None`**：
   - 模板里出现 `{node_name}` 时，取 `node_names[target_id]`。
   - 取不到、为空、含控制字符或换行、超过 64 字，都按缺变量处理，返回 None，这一句不渲染。
   - 名字只从 `node_names` 取；判断 value 里的同名键 `node_name` 不算（名字只来自公共知识层）。
   - 名称是自由文字，不受 `CODE` 正则限制；替换后照旧做三项检查：花括号、长度上限 300、禁用推断词表。名称命中禁用词，这一句也不渲染。
   - 不传 `node_names` 的调用方行为完全不变。
3. **节点名只有一个口径**：在 `render.py` 里放一条只读 SQL 常量，由各服务用自己的连接执行。
   - 口径与 BFF 的 `services/bff/src/node-names.ts` 一致：只取已发布地图里状态为 active 的节点。
   - `render.py` 仍是纯标准库、不建连接：提供 SQL 常量 `NODE_NAMES_SQL` 和 `fetch_node_names(conn, ids)`（用调用方的连接执行）。
   - 权限现成：0011 已授 `starbuddy_insight`、`starbuddy_learning` 读 `kge.map_version` 和 `kge.knowledge_node`，RLS 的读策略也覆盖这两个角色。
4. **调用点**：每处取到判断后，按节点判断的 `target_id` 批量取一次名，再传给 `render_text`。
   - `services/insight/insight/report.py`：首份报告；
   - `services/insight/insight/weekly.py`：周报；
   - `services/insight/insight/monthly.py`：只核对能否渲染、不输出文字；`{node_name}` 用中性替身“知识点”判断，不查库（月度计划要按快照重放，查名会让重放结果随节点改名而变；见第七节第 4 条）；
   - `services/insight/insight/render.py` 的 `render_statement`，被 `service/tools.py` 的 explain / statements 调用；
   - `services/learning/learning/mastery/profile.py`：学情档案页，两处；
   - `services/insight/insight/store_sie03.py`：对象是考试，不是节点，不传名字。考试模板里写 `{node_name}` 会因取不到而不渲染，有测试核对。

## 四、不做
- 不改 `{node_id}` 的含义，不把编码自动换成名字。
- 不在 BFF 或前端对已渲染的文字做二次替换：这会让一致性检查看到的文字与对外文字不一样。
- 不登记、不改任何真实模板（另走手册 3.3 第 4 步，必停）。
- 不改 `shell.json` 白名单。

## 五、验收
- `render_text` 单测覆盖以下情形：
  - 有名字：正常替换；
  - 缺名字、空名字、名字含换行或控制字符、超长：都不渲染；
  - 名字含花括号：不渲染；
  - 名字命中禁用词：不渲染；
  - 不传 `node_names`：结果与改动前逐字一致（回归）。
- 库上测试用一次性 Postgres 和合成地图核对：
  - 节点名 SQL 只返回已发布、active 的节点；草稿版本和已停用的节点取不到；
  - 以 `starbuddy_insight`、`starbuddy_learning` 角色执行都能读到。
- 首份报告、周报、学情档案页、`render_statement` 各有一条合成用例：模板用 `{node_name}` 时渲染出名字；名字缺失时该句不出现，其余照常。
- 陈述—判断一致性检查（`learning.mastery.consistency.check_page`）和禁用推断检查都通过；`make check` 通过。
- 测试和夹具只用合成数据（规则 8）。

## 六、已核实
- **一致性检查不受节点名影响**：`check_page` 只对衔接短语扫程度词、结论词、数字和人设词（`consistency.py` 第 265–281 行）。
  句子正文只并进全文，过一次禁用推断词表，而 `render_text` 本身已经查过。所以节点名里出现“掌握”之类的词，不会让整份报告被拦。
  本任务不改一致性检查。

## 七、已确认（2026-12-04）
1. 新增 `{node_name}`，`{node_id}` 含义不变。
2. 名字长度上限 64 字，超过的整句不显示。
3. 实现后开 `[NEEDS-HUMAN]` PR，用户看过再决定合并。
4. **缺名时首份报告与周报只去掉这一句**（实现时发现：现有规则是任何一句渲染失败整份不出；用户选定缺名这一种情况只去掉这一句）。
   实现为分组之前用 `node_name_missing` 排除这些判断：不算 `render_failed`；一节全缺名则该节不出，全部缺名等同 `no_visible_claims`；
   其他渲染失败（缺别的变量、命中禁用词等）照旧整份阻断。学情档案页本来就只去掉这一句；explain 等 RenderedStatement 缺名时不出陈述（404）。
