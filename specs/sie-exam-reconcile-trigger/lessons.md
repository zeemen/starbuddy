# 出成绩后自动对账 · 实现记录

## 实现时的发现与取舍（2026-12-13）
- **候选按预测找成绩**：预测挂在安排上（`exam_prediction.exam_record_id`），成绩按 `plan_record_id` 挂同一份安排（0034）。
  候选 SQL 从“已冻结、没有卡”的预测出发，连上该安排的当前成绩（`raw_score` 非空、`superseded_at` 为空），一份安排一行，
  带上按录入先后（`created_at, id`）排好的成绩 ID 和分数。不要求安排本身仍是当前版：对账只认预测与成绩，与 `reconcile_exam` 同一口径。
- **分数怎么比**：分数转成文本再比（`raw_score::text`）。列是 `numeric(5,1)`，同一个值的文本也相同，不受浮点误差影响。
  选哪条成绩写成纯函数 `jobs.pick_score`，单测覆盖了分数相同、不同和长度对不上三种情况。
- **`exists` 的含义**：候选本来就排除了已有卡的安排，所以“再跑一次”看到的是候选为 0，不会计成 `exists`。
  `exists` 只计一种情况：取出候选之后、调用之前，别的运行已经写了卡（`reconcile_one` 调用前查一次，查到就不再调用）。
  规格第五节第一条“再跑一次计 `exists`”按此落实为“再跑一次不再取，也不重复写”。还剩一个极小的窗口：查过之后、调用之前被写入，
  这时 `reconcile_exam` 返回原卡，会被计成 `written`。只影响计数，不会重复写，因为一条预测只有一张卡，由库的唯一约束保证。
- **阻断编码分两类**：
  - `not_a_current_planned_score`、`no_prediction`、`prediction_not_frozen` 说明成绩或安排在取出之后变了，计入 `not_matching`；
  - 成绩已删时 `reconcile_exam` 抛 `NotFound`，同样计入 `not_matching`；
  - 其余编码按名字分项计入 `blocked`，例如 `no_direction_for_above_interval`、`render_blocked`、`no_audience`。
  - 对账模板在跑的途中被撤销时会抛 `Unavailable`，不吞掉，整个任务退出码 2（与 predict 同一做法）。
- **预检读者为空怎么造**：`parse_sie03` 要求 `card_audience ⊆ reconcile_visibility`，所以配置本身造不出“读者为空”。
  能造出读者为空的只有模板：模板上限只到 `agent`，可见范围与上限一取交集就没有学生、家长。测试复用了合成模板 `syn.exam.prediction_agent`。
- **调度器**：`insight` 身份放行 `reconcile`，附加变量沿用 `INSIGHT_SIE03`。调度器容器在 #158 已设好这个变量，compose 和 k8s 都不用改。
  合成时间表默认 `hourly :31`，签字骨架里频率留空。
- **不改迁移**：`starbuddy_insight` 已经能读成绩与安排（0022），也能读写 `insight.exam_reconciliation` 和对账判断（0034）。

## 待人确认
1. **签字时间表 `reconcile` 的频率**：合成默认每小时 :31。不填就不跑，也就不生成对账卡。
2. **`sie03.signed.json` 的 `exam.reconcile_visibility` 与 `card_audience`**：这个任务会开始真实生成按它们对学生、家长可见的对账判断，
   属画像可见范围（必停）。本任务不改这两项，由 SIE 负责人在签字时确认。
3. **第⑤环（BFF 对账读取通道）**：没接上之前，生成的卡只有 Agent 能读，学生、家长在界面上看不到。这一环涉及契约或迁移，另立任务包。
4. **高于区间仍阻断**（SIE-03 原有的待人确认）：任务输出里 `blocked.no_direction_for_above_interval` 的数量，可以用来判断这个问题有多常见。
