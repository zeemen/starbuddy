# evals/model-live · 用真实模型跑合成评测

T5b 第一步：只接阿里云百炼一家，用千问 Flash（关闭思考）。只发合成数据，走和线上同一条模型路由（T1 × L2）。

| 文件 | 内容 |
|---|---|
| `routes.yaml` | 评测专用路由表。部署的服务不读它；主机名写死为中国内地的接入域名 |
| `services/learning/scripts/model_complete.py` | 取回答：硬性限次，回答只写到仓库外，终端不打印回答与密钥 |

## 步骤（有凭据的人执行，不进 `make check`）

1. 组装消息，写到仓库外（`/tmp/live` 换成自己的目录）：

```bash
(cd adapters/aya && node --no-warnings scripts/chat-eval.ts --dump /tmp/live/aya.json)
```

```bash
services/learning/.venv/bin/python evals/diandian-intent/run.py --dump /tmp/live/intent.json
```

2. 取回答。环境变量 `MODEL_BAILIAN_URL`、`MODEL_BAILIAN_API_KEY` 由执行环境提供，不写进命令行：

```bash
services/learning/.venv/bin/python services/learning/scripts/model_complete.py --batch /tmp/live/aya.json --out /tmp/live/aya-1.jsonl --max-calls 80
```

3. 用原来的脚本计分：

```bash
(cd adapters/aya && node --no-warnings scripts/chat-eval.ts --replay /tmp/live/aya-1.jsonl --shown /tmp/live/aya-1-shown.jsonl)
```

```bash
services/learning/.venv/bin/python evals/diandian-intent/run.py --replay /tmp/live/intent-1.jsonl
```

讲题对话要连跑三遍：露答案、说对错、漏转介都为 0 才可以启用（`specs/t5-tutoring/spec.md` 第七节）。放行的话由人逐条读。
