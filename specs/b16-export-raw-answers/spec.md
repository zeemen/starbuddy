# B16 导出包加入原始作答 · spec

- 状态：**已确认（2026-12-18，用户“七条按默认，推 spec PR”）**。规格 PR 合并后做一个实现 PR（迁移草稿 0089），首行 `[NEEDS-HUMAN]`。
- 来源：
  - `docs/gates/w13-debt-and-decisions.md` B16 剩余“导出不含原始作答”；
  - `specs/b17-guardian-evidence-scope/spec.md` 第五节第 4 条（维持现状，记进 B16）；
  - `specs/b16-erasure-coverage-gaps/spec.md` 第三节（“导出包加入原始作答：可携带权的范围另议”）；
  - 用户 2026-12-18 选“B16 导出加原始作答”。
- 依据：
  - SIE V1.1 第十章：家长可查看、导出、更正、删除全部个人数据；上线前以专业法律意见为准；
  - 迁移 0004（证据、作答）、0035（个人层表清单与导出）、0081（导出包暂存，单包 ≤ 8 MB）、0082（BFF 不读证据表）、0088（导出受众、本人导出）；
  - CLAUDE.md 规则 6（原始证据、模型推断、自述分开存）、规则 11（关于学生的陈述引用判断）、规则 12（不推断）、规则 13（个人层不进公共层）。
- 本 spec 只定做法，不替代法律意见。“可携带权要不要含作答原文”请合规确认（第六节 #1）。

## 一、问题
家长导出孩子的数据、满 14 周岁的学生导出自己的数据（0088），导出包里都没有作答：做过哪些题、写了什么、选了什么、用了多久。
清单（`platform.personal_table_registry`）里 `platform.attempt`、`platform.evidence_event` 两行的导出主题与列都是空（0035），所以导出构建直接跳过它们。

## 二、现状核对（2026-12-18，main `2dfb871`）
1. **导出怎么构建**（0088 `platform.export_build`）：
   - 按清单逐行读 `export_topic IS NOT NULL` 且受众匹配的表，只取 `export_columns` 里的列，套 `student_predicate` 与 `export_filter`；
   - 每个主题一个 JSON 数组，整包是 `starbuddy-export@1`；
   - 函数是 SECURITY DEFINER，由迁移属主执行。0082 收回 BFF 对证据表的读权限，不影响导出。
2. **作答怎么存**（0004）：
   - `platform.attempt`：一次作答一行。列有题目（`subject`、`item_id`）、时间、用时 `elapsed_sec`、提示级别 `hint_level_used`、
     学生自评 `self_report`（有把握 / 不确定 / 猜的）、指向作答证据的 `response_evidence_id`，另有幂等键与入库时间；
   - `platform.evidence_event`：作答原文与系统处理记录混在一张表，按 `kind` 区分：
     - 学生写的、选的：`response_text`（`payload.text`，≤ 2 万字）、`response_choice`（`payload.choice`）；
     - 学生输入的转写：`ocr_transcription`、`asr_transcription`（非键盘通道现在一律 400，库里没有这两类）；
     - 系统处理：`scoring_point_span`（判分点片段位置）、`verifier_trace`（验证器抽样点与原因码）；
     - 交互信号：`interaction_signal`、`speech_features`（信号编码与数值）；
   - 诊断里过程题、讲解题的书写原文也在 `evidence_event`（`diagnosis_step.work_evidence_id` 指过去）。
3. **题面不在个人层**：`item_id` 指向题库（公共层），题面、答案、解析不在这两张表里。
4. **包的大小**：导出包暂存单包 ≤ 8 MB（0081），超了 BFF 回 503，不截断。现有主题都很小；加入作答后，大小随作答量增长。

## 三、做什么（一个实现 PR，迁移草稿 0089）
### 1. 清单加两个导出主题
只改清单两行，导出构建函数不动：

| 表 | 主题 | 列 | 行过滤 | 受众 |
|---|---|---|---|---|
| `platform.attempt` | `attempts` | `subject`、`item_id`、`occurred_at`、`elapsed_sec`、`hint_level_used`、`self_report`、`response_evidence_id` | 无 | `both` |
| `platform.evidence_event` | `responses` | `evidence_id`、`occurred_at`、`subject`、`item_id`、`kind`、`payload` | `kind IN ('response_text', 'response_choice', 'ocr_transcription', 'asr_transcription')` | `both` |

- 两个主题靠 `response_evidence_id` = `evidence_id` 对上；诊断书写原文没有对应的 `attempt` 行，单独出现在 `responses` 里。
- **不导出**的列：幂等键、请求 ID、入库时间、准入状态 `admission`、`skill_local_id`、`media_ref`、`source_method`。
  它们是系统处理记录，不是学生提供或产生的内容（第六节 #3）。
- **不导出**的 `kind`：判分点片段、验证器轨迹、交互信号与语音特征（第六节 #3）。

### 2. 库测试
- 79p 等清单测试：两行有主题、列都是表里存在的列、主题键不重复。
- 新测试（或扩 79zze）：
  - 合成学生有作答与书写原文时，家长导出、本人导出都含两个主题，行数与内容对得上；
  - 判分点片段、验证器轨迹、交互信号不出现在包里；
  - 别的学生的作答不出现；
  - 列白名单之外的列（幂等键、请求 ID、准入状态）不出现在包里。
- 授权快照不变（构建函数不变，不新增授权）。

### 3. 库变异
- 行过滤去掉 `kind` 限制（验证器轨迹进包）→ 新测试发现；
- 列白名单加上 `request_idempotency_key` → 新测试发现；
- 受众改成只给家长（本人导出没有作答）→ 新测试发现。

### 4. BFF 与前端
- 不改代码。导出包格式不变（`starbuddy-export@1`，多两个主题键），BFF 原样转交。
- BFF 集成测试加一条：家长导出、本人导出的包里有 `attempts`、`responses`，没有验证器轨迹。

### 5. 文档
- 部署手册与核对清单：0089 排在 0088 之后；执行后核对清单两行。
- w13 B16 行：“导出不含原始作答”改为已做（待人执行 0089）。
- `specs/b17-guardian-evidence-scope/spec.md` 第五节第 4 条加后续说明。

## 四、不做
- **判分结果**（`grade_result`、`grade_dimension`）、**模型推断**（`skill_observation`、`error_attribution`）：
  推断属于“关于学生的陈述”，按规则 11 只经判断账本给出，不直接导出。判分结果是否导出见第六节 #2。
- 题面、答案、解析（公共层与版权内容，不是个人数据）。
- 对话记录（点点、老师的逐句对话）：不在这两张表里，另行登记。
- 库外存储（对象存储里的图片、录音；现在没有）。
- 分批导出、按时间段导出（第六节 #5 若改默认，另起任务）。
- 页面上展示作答（B17 已收回 BFF 读权限，展示要另起只读函数）。

## 五、验收
- 迁移 0089 草稿 up / down / up 通过 `make db-test`；新测试与变异全部通过、被发现。
- 家长导出、满 14 周岁本人导出都含 `attempts`、`responses`；只有学生写的、选的与转写，没有系统处理记录与内部键。
- `make bff-test` 通过，不改 BFF 代码。
- `make check` 通过。

## 六、待人确认（每条都有默认）
1. **可携带权的范围**：
   - 默认导出包含作答原文（学生写的、选的、转写）与作答记录（用时、提示级别、自评）；
   - 另一种：维持现状，由合规认定“可携带”不含作答原文。
2. **判分结果要不要导出**：
   - 默认不导出（对错与得分来自验证器或 Rubric，单独拿出来容易被读成对学生的评价，而且有改判、复核等状态，需要另想口径）；
   - 另一种：只导出最终判分的对错与得分（`grade_result` 的少数列）。
3. **哪些 `kind` 算“学生的作答”**：
   - 默认四类：`response_text`、`response_choice`、`ocr_transcription`、`asr_transcription`；
   - 判分点片段、验证器轨迹是系统对作答的处理；交互信号、语音特征是行为数据，规则 12 不许据此推断，默认都不导出。
4. **受众**：
   - 默认家长与本人都给（`both`）：未满 14 周岁由家长行使权利；满 14 周岁本人也能拿到；
   - 总纲写“家长端看证据和建议，不看孩子逐句对话”，作答原文不是对话，但家长导出能看到孩子写的每一道题。
     另一种：满 14 周岁后家长导出不含作答原文（需要在 `export_filter` 里按年龄判断，要多一个函数）。
5. **包的大小**：
   - 默认不另设上限，超过 8 MB 时导出失败（现有行为，BFF 回 503）。按每道题几百字节估算，试点期远到不了上限；
   - 另一种：只导出最近一年，或分批导出（另起任务）。
6. **内部 ID**：默认导出 `evidence_id`、`response_evidence_id`，用来把作答记录和原文对上；它们是随机 UUID，不含个人信息。
   另一种：导出时换成包内序号（要改构建函数）。
7. **执行位置**：0089 排在 0088 之后，跟着 0085 排队（与 B06、B18、0088 同一个问题），默认照顺序写手册。
