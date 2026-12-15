# 讲评课验收清单 A 节自动比对 · lessons

## 实现记录（2026-12-15）
- `evals/lesson-acceptance/sql/export-a.readonly.sql`：只读导出。
  - `BEGIN TRANSACTION READ ONLY` … `ROLLBACK`；三个 psql 变量：`ids`、`env`、`sql_sha256`。
  - 证据表没有 `attempt_id` 列。“这次作答的证据”取两部分：作答证据（`response_evidence_id`），加同一学生、同一请求幂等键、同一道题的其他证据。
  - 交互信号、语音特征不属于某次作答，不计（迁移 0017 `evidence_event_kind_applies`）。
- `check.py`：
  - 记录头可选 `evidence_export`、条目可选 `attempt_ref`；不写导出时行为不变。
  - 新增 `check_export`（字段白名单、SQL 指纹、环境、时间格式、行内取值、`attempt_id` 去重、真实数据扫描）与 `recorded_kind`（作答与证据必须同一取值）。
  - 导出没有记下情境（空值）时，不能记 `pass`，也不许填 `evidence_kind_actual`，避免逼测试者填一个不存在的值。
- 合成示例：
  - `examples/sample-record.yaml` 加了 `evidence_export` 与 A1–A6 的占位 `attempt_ref`；
  - `examples/sample-evidence-export.json` 的 `sql_sha256` 跟着 SQL 文件走，有单测把关。
- 测试：
  - 检查器单测 22 → 33 条。原有用例改在不带导出的旧格式记录上跑，同时证明向后兼容。
  - 变异 20 → 31 个，全部被发现。
  - 库测试 `services/learning/tests/test_lesson_acceptance_export.py` 2 条：在一次性测试库上跑同一份 SQL，核对独立 / 提示两种情境、输出白名单、只查列出的作答、只读。

## 待人确认
- 首次真实比对由谁、何时在 staging 跑（spec 待人确认 #1：需要持有只读库身份的人；若没有合适的只读身份，新增授权另起 `[NEEDS-HUMAN]`）。
- spec 第一节第 3 条的三处预期不一致（A3、A4 看完讲评课后作答记成独立；A5 写不出迁移）：修法属证据情境推导口径，必停，等教研与掌握口径负责人定。
