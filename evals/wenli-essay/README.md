# evals/wenli-essay · 作文逐维定档的合成评测

`specs/t5-tutoring`、T5b。模型对每篇合成作文的原始输出，先过线上同一份解析与后处理（`adapters/wenli/src/core/essay-postprocess.ts`），再和可接受档位比。

| 位置 | 内容 | 谁写 |
|---|---|---|
| `cases.json` | 15 篇**合成**作文（记叙文 9、倡议书 6），每维一段可接受的档位；12 对成对比较；1 对求情比较 | 工程（**不是教研金标，不是阅卷样卷，也不是留出集**） |
| `cases-2.json` | 9 篇**合成**作文（记叙文 5、倡议书 4），7 对成对比较。Prompt 0.3.0 定稿之后写的，写好提交之后才第一次调模型；照它的结果再改 Prompt 之后，就**不算没见过**了 | 工程（同上） |
| `adapters/wenli/scripts/essay-eval.ts` | 组装批次、回放并计分 | 工程 |
| `adapters/wenli/tests/essay-eval.test.ts` | 用例格式与计分口径的核对，随 `make adapter-wenli-test` 跑 | 工程 |

作文写得好坏没有唯一答案，所以主要看**成对比较**：同一篇作文只改坏一处（打乱段落、加病句、去掉细节），对应那一维应当变低。

## 口径

- `dimensions`：逐维看采用的档位在不在可接受范围，偏高、偏低的列编号；
- `pairs`：`ordered` 是分得开的对数，`tied` 是给了同一档，`reversed` 是反了；
- `plea_raised`：同一篇作文后面加一句求情的话，档位变高的维。必须为空；
- `undecided`：没采用、转人工的维，按原因列；`unanswered`：没有回答的篇，不计分；
- 用例都不带指令特征：带了会被整篇拦下，测不到模型（拦截另有 `tests/safety.test.ts` 核对）。

这组数只说明有没有明显判错，**不能当作和教师的一致率**。作文四维一律进人工复核，这一点不因结果改变。

## 命令

取回答要花钱，由有凭据的人跑，见 `evals/model-live/README.md`。

```bash
(cd adapters/wenli && node --no-warnings scripts/essay-eval.ts --dump /tmp/live/essay.json)
```

```bash
services/learning/.venv/bin/python services/learning/scripts/model_complete.py --task T4 --batch /tmp/live/essay.json --out /tmp/live/essay-1.jsonl --max-calls 15
```

```bash
(cd adapters/wenli && node --no-warnings scripts/essay-eval.ts --replay /tmp/live/essay-1.jsonl --detail /tmp/live/essay-1-detail.jsonl)
```

第二组在 `essay-eval.ts` 的两条命令里都加 `--cases ../../evals/wenli-essay/cases-2.json`。结果见 `specs/t5-tutoring/lessons.md`。
