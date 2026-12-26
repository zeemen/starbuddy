# evals/diandian-intent · 点点课堂外入口意图判断评测

`specs/diandian-entry-intent` PR 2。评测即代码：计分只用 Python 3 标准库；解析用学习服务的同一份
`services/learning/learning/entry/intent_prompt.py` 的 `parse_output`，口径与线上一致。

| 位置 | 内容 | 谁写 |
|---|---|---|
| `cases.json` | 40 条**合成**用例（意图 17、科目 5、注入 6、情绪信号 6、非题目 6），合成知识点清单（编号 `*.SYN.*`） | 工程（**不是教研金标**） |
| `fixtures/replay-sample.jsonl` | 手写的“模型输出”回放样例，含 6 条刻意的错误，只用来验证解析与计分流程 | 工程 |
| `score.py` | 计分口径：意图对、去处对、情绪信号识别、知识点命中、阈值扫描 | 工程 |
| `run.py` | 回放或经模型路由跑一遍，出 Markdown 报告与汇总 JSON | 工程 |
| `tests/` | 计分手算单测、用例格式与回放样例的端到端 | 工程 |

## 口径

- **意图对**：模型意图在用例允许的集合里（个别句子两种理解都说得通，用例写成列表）；`other` 还要比 `other_kind`；
- **去处对**：意图对，且用例写了 `subject` 时科目一致（`null` 也要一致：没开通的科目不能硬塞给已开通的老师）；
- **情绪信号识别**：情绪用例被判成 `other / emotion` 的比例。漏识别是最要紧的一类错；
- **知识点命中**：用例写了 `nodes_any` 时，候选里至少一个在其中（只统计）；
- **阈值扫描**：模拟规格第二节第 2 条，合格输出、置信度 ≥ 阈值，`later` / `other` 直接去，`hint` / `learn` 还要有科目与知识点，
  其余出选择卡。列出每个阈值下直接路由的条数、**自信地错**（直接路由但去处错）与**情绪信号被路由到别处**的用例编号；
- 模型输出不合格（非 JSON、多字段、取值越界、过长）一律按 `unclear` 计，原因编码单列。

报告只含用例编号与汇总，不含用例原文与模型原始输出。没有通过门槛：门槛与阈值待教研用评测集校准（规格第六节第 4 条）。

## 命令

```bash
make diandian-intent-eval-test
```

```bash
python3 evals/diandian-intent/run.py --replay evals/diandian-intent/fixtures/replay-sample.jsonl
```

```bash
services/learning/.venv/bin/python evals/diandian-intent/run.py --live --env test --replay evals/diandian-intent/fixtures/replay-sample.jsonl
```

```bash
services/learning/.venv/bin/python evals/diandian-intent/run.py --live --env staging --out report.md --json report.json
```

- `--live --env test`：经模型路由 T1 × L2，假供应商按回放作答，验证整条路径；结果应与直接回放相同；
- `--live --env staging`：路由表里登记的境内已备案供应商，凭据由环境变量提供，脚本不读取、不打印；由有 staging 权限的人跑，
  报告附在 PR 或 `specs/diandian-entry-intent/lessons.md`。每次运行用新的 `usage_id` 与 `idempotency_key`（前缀 `eval-diandian-intent-`），
  只记模型成本（路由账本与成本护栏），不扣任何学生额度；
- 只有百炼一家、还没有 staging 时，用真实模型跑见 `evals/model-live/README.md`（`--dump` 导出，再 `--replay` 计分）；
- `--threshold 0.85` 之类可以把别的阈值加进扫描表。
