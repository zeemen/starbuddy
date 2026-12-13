# 考试安排录入后生成预测 · 实现记录

## 实现时的发现与取舍（2026-12-13）
- **预测的原因计数**：`Sie03Store.predict` 原来用同一个 `Conflict` 报“证据不足”和“已到冻结时间”。新增两个子类
  `InsufficientEvidence`、`WindowClosed`（`store_sie03.py`），仍然是 `Conflict`，契约工具照旧回 409，只为定时任务按原因计数，不靠比对报错文字。
- **可见范围为空在加载时就拒**：`sie03_policy._audiences` 要求 `exam.prediction_visibility` 非空，骨架原样（空列表）加载就报“SIE-03 配置不可用”，
  退出码 2。所以任务的预检只需核对“已审核模板存在、可见范围与模板上限有交集”，两种情况都报“预测不可用”、退出码 2、不写。
- **考试类型反查**：安排行存的是 0022 的类型（`mock1` / `mock2` 等），`Sie03Store.predict` 收契约类型，按 `predict.EXAM_TYPES` 反查（`mock1`、`mock2` 都是 `mock`）。
  同一天、同学科同时有一模和二模两份安排时，`predict` 会报“安排不唯一”，计入 `not_matching`（与契约工具同一行为）。
- **满分取整**：契约的满分是整数；安排行的满分若有小数，取整后与安排不符，计入 `not_matching`，不写。
- **调度器容器的变量**：时间表声明的附加变量要在调度器容器里设好（`deploy/tests/test_static.py` 核对），所以 compose 与 k8s 的调度器都加了
  `INSIGHT_SIE03=/run/config/sie03.signed.json`（与洞察服务同一份签字配置）。
- **合成时间表**：`services/scheduler/config/schedule.synthetic.yaml` 的 `predict` 填了合成默认 `daily 23:20`（考试当天零点之前，`freeze` 每小时 :01 跑）；
  签字骨架里频率为空，由人填。
- **不改迁移**：`starbuddy_insight` 已有 `insight.exam_record` 的 SELECT（0022）与 `insight.exam_prediction` 的读写（0034），`insight.exam_freeze_at` 已可调用。

## 待人确认
1. **签字时间表填 `predict` 的频率**：要在考试当天零点（上海）之前最后一次重算；合成默认每日 23:20。
2. **`sie03.signed.json` 的 `exam.prediction_visibility`**：至少要含 `agent`；含不含学生、家长属画像可见范围（必停），本任务不改。
3. **第④环（出成绩后对账）与第⑤环（学生、家长读取通道）**：另立任务包（规格第四节）。
