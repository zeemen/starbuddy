# 道法简答题进再练与复测 · 实现记录

规格：`spec.md`（2026-12-04 用户“按默认，默认值都同意，开始实现”：第九节六条都按默认）。
必停项：计量与扣次规则；推翻“再练只出客观题”（#7）。各 PR 首行 `[NEEDS-HUMAN]`。

## 一、PR 1（学习服务）做了什么
1. **开关**：`practice/config.py` 新增可选键 `subjective_subjects`。
   - 缺省空；只允许 `zhixing`；不能重复；必须在 `subjects_enabled` 里。
   - 合成配置设 `["zhixing"]`；签字骨架写 `[]`（关），README 加了一行。
   - `PracticeConfig.subjective(subject)` 是唯一判断点。复测读同一个（`practice.cfg`）。
2. **选题**（`practice/service.py`、`practice/select.py`）：
   - 打开的学科，`objective` 收 `validator / deterministic_rubric / model_rubric`（`S.SUBJECTIVE_GRADING`）；判分方式未登记（`None`）的仍不出。
   - `filter_candidates` 新增参数 `no_objective`（缺省仍是 `no_objective_candidate`）。打开的学科传 `no_candidate`。
3. **题面**：
   - `PracticeService.formats(subject)`：打开的学科是 `CLASSIC | {text}`，其余 `CLASSIC`；
   - 用在出题（`pick`）、再练作答、复测作答三处 `present_view`；
   - 合成题面提供者（`practice/presenter.py`）带出 `max_length`，夹具加了 5 道道法简答（`SYNP-0101`–`0105`，`max_length` 300，`model_rubric`）。
4. **作答校验**（`practice/answer.py::validate_answer`）：
   - `format = text`：`{text}`，去掉首尾空白后非空，长度 ≤ 题面 `max_length`；
   - 不合格就 422 `INVALID_ANSWER`，不调适配器、不落库；
   - 作答原样送判分，不改写首尾空白（与诊断作答同口径）。复测复用同一个函数。
5. **等复核**（`practice/queue.py`、`retest/tasks.py`）：
   - 判定作答“仍待复核”（`awaiting_review`）：
     - 有判分且 `human_review_required`；
     - 通道是 keypad / canvas；
     - 有单元；
     - 诊断里的作答按 `include_diagnosis_attempts` 算。
   - 错题条目：本单元最近一次错题之后有这样的作答，条目就是 `waiting`、`next_round_at = null`、`waiting_reason = pending_review`。新的错题清掉这个标记。
   - hint_followup 条目：任务到期之后有这样的作答，同样处理。
   - 复测条目：任务到期之后本单元有这样的作答，`waiting / pending_review`。
     - 自述验证做满时 `done` 优先；
     - 列表（capped）现在保留 `due` 与 `waiting` 两种，原来只留 `due`。开关关着时不会有 `waiting`，所以列表不变。
   - `waiting_reason` 只在开关打开的学科给，包括 `round_delay`。开关关着时条目与原来逐字段相同。
6. **计量**：`PracticeService.meter_basis(subject, view)`。打开的学科里的 `text` 题按 `METER.DIRECT`（只认预留中），其余照旧 `METER.COUNTED`。
   用在再练与复测作答两处。
7. **内部 OpenAPI**（只增）：
   - `practice-internal.v0.yaml`：题面 `format` 加 `text` 与 `max_length`；条目与作答结果加可选 `waiting_reason`；
   - `retest-internal.v0.yaml`：题面同上；条目与作答结果的 `status` 加 `waiting`，加可选 `waiting_reason`。
8. **测试**：
   - 纯函数：`tests/test_practice_pure.py`、`tests/test_retest_pure.py` 各追加一节。
   - 库上端到端：新文件 `tests/test_practice_subjective.py`，一次性 Postgres，合成道法地图与题，经真实的复核结案函数与 `review_replace`，覆盖：
     - 错 → 简答 → 等复核 → 409 → upheld 替代判分 incorrect → 下一轮 → 做对 → upheld → 闭环；
     - 非 upheld 结案一直等，同票据换键再答 409；
     - 6 种不合格作答 422、不落库、不调判分，正好到上限的收；
     - real_meter：没有预留 409，只有自练计次 409，有预留 200；
     - 开关关着：`no_objective_candidate`，开着时签的简答票据到关着的服务上 501；
     - 复测：出简答、收文本、等复核、替代判分后回到 due。
     - 复测 real_meter：没有预留 409，只有自练计次 409，有预留 200（第一次跑变异时漏检“复测作答计量写死自练计次”，补的这一条）。
9. **变异**：
   - `scripts/practice_mutations.py` 纯函数组加 24 个、库上组加 6 个，库上组测试加 `test_practice_subjective.py`；
   - `scripts/retest_mutations.py` 纯函数组加 5 个、库上组加 7 个，同样加测试文件；
   - 9 个旧变异的原文随代码改动重新指向（计量核对改成按学科与题型选、题面取用加了题型参数、复测列表保留等复核）。

## 二、与规格的出入（都不涉及迁移、契约、授权）
1. **`waiting_reason` 只在开关打开的学科里给**，包括 `round_delay`。
   - 规格第三节第 5 条只说“新增可选字段”；
   - 这样做是为了满足第八节第 1 条“开关关着逐项不变”：开关关着时 `waiting` 只有轮次延迟一种，不给原因也不丢信息。
2. **复测条目也加了 `waiting` 状态**。
   - 规格第八节只写“复测同样能出简答、收文本、等复核”；
   - 复测原来只有 `due / done`、列表只留 `due`，所以复测接口的 `status` 枚举加了 `waiting`，列表也留下等复核的条目，不让它从学生的列表里消失。
   - 复测的“等复核”从任务到期时算起：任务到期后本单元有待复核的作答就等。开关关着时不出现。
3. **复测条目的判定看“本单元”的作答，不只看用这条任务票据答的题**：
   - 同单元在再练里的待复核作答，也会让复测条目等复核；
   - 这样复核结果出来之前，同一单元不会在两处各调一次模型。
4. **合成题面夹具加了道法题**（`SYNP-01xx`）。压测（`tools/loadtest`）只读阿鸦的题，不受影响。
5. **打开的学科里的客观题（如果有）照旧按计次**：计量按“学科 + 题型”选，不只看学科。道法现在没有客观题。

## 三、核对
- **开关关着不变**：
  - 原有的 `test_practice_service.py`、`test_retest_service.py`、`test_present_item.py`、`test_review_replace.py`、`test_practice_properties.py` 都没改，全部通过；
  - 阿鸦的选题、题面、计量、条目状态都走原路径。
- **规则 3、11**：作答返回仍只有判分结论、待复核标记与条目状态（库上测试逐字段断言）。`waiting_reason` 是条目状态，不是关于学生的陈述。
- **规则 12**：作答文本只进判分请求，日志字段没变（`practice_answer`、`retest_answer` 两条日志不含作答）。
- **检查结果**：见 PR 描述。

## 四、待人确认
1. 沿用规格第九节的默认，没有新增。
2. 给 PR 2（BFF）的提示：
   - 简答作答的 `ai_active_time` 预留量按规格第九节 #2 的默认，沿用 BFF 现有判分预留的取值；没有现成口径就停下问人。
   - 学习服务这边只认“预留中”，不看预留量。
