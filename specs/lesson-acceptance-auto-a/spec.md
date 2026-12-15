# 讲评课验收清单 A 节自动比对 · 规格草稿

- 状态：**已确认（2026-12-15，用户“五条按默认，先推 spec PR”）**：第五节五条都按默认；规格 PR 合并后再实现。
- 来源：`specs/lesson-acceptance-checklist/spec.md` 第二节第 4 条、第三节，以及该任务 lessons“讲评课上线后，A 节可以从 staging 合成账号的证据记录自动比对，另起任务”。用户 2026-12-15 选“起草 A 节自动比对 spec”。
- **依据**：
  - 清单 `evals/lesson-acceptance/checklist.yaml` A1–A7 的 `evidence_kind_expect`；
  - 证据情境 `evidence_kind`（迁移 0017；`services/learning/learning/attributes.py`，掌握侧 `services/learning/learning/mastery/evidence.py`）；
  - 讲评课会话（迁移 0064，`specs/stage-lesson-session`）；
  - CLAUDE.md 规则 6、8、9、13、14。
- **必停项判断**：
  - 本任务只扩展验收检查器，另加一份只读 SQL，不涉及必停项；
  - 不改证据情境的推导、权重、门槛（判分与掌握计算，必停），不改迁移、权限、契约、清单条目（清单归教研）；
  - 第一节第 3 条列出的“比对很可能报出的不一致”只如实记录。修法另起任务、由人定。

## 一、现状（2026-12-15 核对）
1. **人工验收已经有格式与检查器**：
   - 记录里 A 节每条要填 `evidence_kind_actual`（测试者从系统里看到的证据情境）；
   - `check.py` 只核对“填了没有、与期望不同时不能记 `pass`”。
   - 它无从知道测试者填的是不是系统真正记下的值：值靠人工抄写，可能抄错，也可能看错行。
2. **证据情境在库里有两处**：
   - `platform.attempt.evidence_kind` 与 `hint_level_used`；
   - 这次作答各条证据的 `platform.evidence_event.evidence_kind`。
   - 迁移 0017 的触发器只要求作答行与它的作答证据（`response_evidence_id`）一致，同一作答的其他证据库里不强制一致；
   - `attempt_hinted_kind` 约束：用过提示的作答只能记 `hinted` 或空。
3. **按现状推导，比对大概率报出三条必过项不一致**（只记录，不在本任务修）：
   - **A3（看过示范或解答后重做）、A4（同一节课前面讲过答案）**：
     - 平台只在两种情况下记 `hinted`：作答带 `hint_level_used > 0`，或适配器证据里有 `hint_opened` 信号（`attributes.py`、`store.py`）。
     - 讲评课会话（0064）只存会话本身，不存讲解内容，也不和之后的作答关联。
     - 学生看完讲评课再去再练或复测作答、没开提示，现在会记 `independent`，与期望 `hinted` 不符。
   - **A5（不同题目族的新题记为迁移）**：
     - 生产代码里没有调用方以 `purpose = transfer_check` 写入；`retest/tasks.py` 写明复测与验证任务一律记 `practice`。
     - 所以现在写不出 `transfer`，A5 期望 `transfer`、实际会是 `independent`。
   - A1、A2、A6 按现状应当一致；A7（一次作答不点亮星）看的是星图，不在本任务的比对范围（第二节第 6 条）。
   - 这三条的修法都属证据情境推导口径（必停：判分与掌握计算），列入第五节第 5 条由人定。自动比对的价值之一就是把它们挡在“通过”之外。

## 二、默认做法
1. **记录格式加一个可选字段**：A 节条目可写 `attempt_ref`，即这次作答的平台 `attempt_id`（UUID）。
   - 记录头加 `evidence_export`：导出文件的相对路径。不写这一项时，检查器行为与现在完全相同（向后兼容）。
   - 示例记录 `examples/sample-record.yaml` 补上合成的 `attempt_ref`，另附一份合成导出 `examples/sample-evidence-export.json`。
2. **只读导出 SQL** `evals/lesson-acceptance/sql/export-a.readonly.sql`：由人在本地或 staging 用只读身份执行。
   - 输入：一组 `attempt_id`（psql 变量）。
   - 只 `SELECT`；只读 `platform.attempt` 与 `platform.evidence_event` 两张表。
   - 每个作答输出一行：`attempt_id`、作答的 `evidence_kind` 与 `hint_level_used`、该作答各条证据的 `evidence_kind` 去重集合、`occurred_at`。
   - **不输出**：学生 ID、作答原文、判分、错因、载荷（规则 8、13）。
   - 结果按 JSON 写出，带导出头：环境（`local` / `staging`）、导出时间、SQL 文件的 SHA-256、行数。
   - 检查器不连库：本仓库与构建方都没有 staging 凭据（规则 9），连库只由人执行这份 SQL。
3. **检查器扩展**：`python check.py <记录.yaml>` 在记录头有 `evidence_export` 时多做以下核对。
   - **导出文件本身**：
     - 字段只许白名单。出现学生 ID、原文等其他键一律拒收。
     - SQL 指纹必须等于仓库里当前 SQL 文件的 SHA-256，证明用的是这份查询。
     - 环境只能是 `local` / `staging`。
     - 行里没有重复的 `attempt_id`。
   - **逐条比对**：对每条带 `evidence_kind_expect` 且已执行的条目（结论不是 `n_a` / `blocked`）：
     - 必须写 `attempt_ref`，且能在导出里找到；
     - 导出里作答与其证据的情境必须一致（多值或与作答不同 → 报“库内不一致”）；
     - 测试者手填的 `evidence_kind_actual` 必须等于导出值（防抄错）；
     - 与期望不同而记 `pass` 的规则沿用现有检查。
   - 同一个 `attempt_ref` 不能在两条里复用。
   - 导出值为空（0017 之前的旧行，或没报提示等级）时，按“没有记下情境”处理：不能当作任何期望值通过。
   - 结论规则不变：仍由程序按必过项算出。比对出的问题按现有方式进问题列表，记录不过检查。
4. **只用合成数据**：
   - 导出只按测试者列出的作答 ID 查，测试者只填合成账号的作答。
   - 导出文件与真实验收记录一样不进本仓库（原 spec 待人确认 #4），仓库只放合成示例。
   - 现有的疑似真实数据扫描（手机号、身份证号、邮箱、学校全名）同样扫导出文件。
5. **测试**：
   - **检查器单测**：
     - 正例：示例记录配合成导出通过；
     - 反例：缺 `attempt_ref`、作答不在导出里、手填与导出不同、库内不一致、导出出现白名单外的键、SQL 指纹不符、`attempt_ref` 复用、导出值为空却记 `pass`；
     - 不写 `evidence_export` 的旧记录照旧通过。
   - **SQL 的库测试**：放 `services/learning/tests/`，用现有一次性测试库与合成作答。
     - 键盘作答不开提示 → `independent`；
     - 带提示等级 → `hinted`；
     - 输出列正好是白名单；
     - 不在列表里的作答查不到。
   - **变异**：在 `mutations.py` 增加几条关键规则改坏的变异，测试要能发现。
   - `make lesson-acceptance-check` 与 `make check-fast` 通过；零新依赖。
6. **A7 不在本期**：星亮看的是掌握状态与星图，比对要读掌握结果，口径属 KGE。本期 A7 仍由人看星图判断，需要时另起。

## 三、不做
- 改证据情境的推导：讲评课之后的作答记 `hinted`、迁移题写 `transfer_check` 等，都属判分与掌握计算，必停，另起，由人定。
- 改清单条目或必过项（归教研）。
- 检查器直接连库、在 CI 里连 staging、给只读身份新增授权（权限变更，必停）。
- 验收记录的线上填写页面。

## 四、验收
- 记录格式、只读 SQL、检查器扩展、合成示例与导出齐备。旧格式记录不受影响。
- 检查器能挡住第二节第 3、5 条列的各类问题；SQL 库测试证明输出列与情境正确。
- `make lesson-acceptance-check`、相关学习服务库测试、变异测试、`make check-fast` 通过。
- lessons 记下第一节第 3 条的预期不一致，以及首次真实比对的结果由谁、在哪里跑。

## 五、待人确认（括号里是默认）
1. **SQL 由谁、用什么身份执行**：在 staging 由持有只读库身份的人执行，检查器只读导出文件（默认）。若 staging 没有合适的只读身份，新增授权属权限变更，另起 `[NEEDS-HUMAN]` 任务。
2. **手填与导出的关系**：测试者照旧手填 `evidence_kind_actual`，检查器核对它等于导出值（默认，保留人看过这一步）；或者有导出时不再手填、以导出为准。
3. **导出值为空怎么算**：视为“没有记下情境”，不能通过任何期望值（默认）。
4. **A7 是否纳入比对**：本期不纳入，仍看星图（默认）。
5. **第一节第 3 条的三处预期不一致**（A3、A4 看完讲评课后作答记成独立；A5 写不出迁移）：本任务只记录、让比对把它们挡在“通过”之外（默认）。修法是证据情境推导口径，需教研与掌握口径负责人另定：
   - 讲评课会话与之后作答怎么关联、关联多久；
   - 迁移题由谁、按什么题目族规则标 `transfer_check`。
   这两件定下后再另起必停任务。
