#!/usr/bin/env python3
"""把一批合成评测消息经模型路由发给真实模型，取回原始回答（evals/model-live；人执行，不进 make check）。

    MODEL_BAILIAN_URL=… MODEL_BAILIAN_API_KEY=… .venv/bin/python scripts/model_complete.py \
        --batch 批次.json --out 回答.jsonl --max-calls 80 [--task T2|T4] [--thinking on|off]

- 批次由各评测脚本的 --dump 生成，必须标 synthetic；路由固定用 evals/model-live/routes.yaml（只有境内主机名）；
- --task 选路由表里的任务：T1 讲题对话与意图（默认）、T2 道法判分、T4 作文定档；--thinking 只在比较时用，盖过路由表里的思考开关；
- --max-calls 是硬上限，按真实外呼计（含重试），由路由层的成本护栏执行；用例数超过它就直接拒绝；
- 回答写到仓库外的新文件（每行 {"id","output"}，给评测脚本 --replay 用）；终端只打印编号、耗时、token 与估算费用，不打印回答与密钥；
- 会话容器的出网要经代理时读 HTTPS_PROXY 与 SSL_CERT_FILE。线上服务不读代理变量，只有本脚本读。
"""
from __future__ import annotations

import argparse
import asyncio
import dataclasses
import json
import math
import os
import ssl
import sys
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

SERVICE = Path(__file__).resolve().parents[1]
REPO = SERVICE.parents[1]
sys.path.insert(0, str(SERVICE))

import httpx  # noqa: E402

from learning.model_router import (Budget, ConfigError, DataClass, MemorySink, ModelRouter, OpenAICompatProvider,  # noqa: E402
                                   RouteRequest, Task, load)
from learning.model_router.types import RouterError  # noqa: E402

ROUTES = REPO / "evals/model-live/routes.yaml"
ENV = "dev"  # 只允许合成数据的环境节
CONCURRENCY = 4
MAX_CALLS = 1000
MAX_TOKENS_PER_CALL = 8_000  # 护栏的 token 上限 = 外呼上限 × 它；讲题对话一次约 2–3 千


def load_batch(path: Path) -> dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("format") != "model-batch/1" or doc.get("synthetic") is not True:
        raise SystemExit("批次格式不对，或没有标明是合成数据")
    ids = [i["id"] for i in doc["items"]]
    if not ids or len(set(ids)) != len(ids):
        raise SystemExit("批次是空的，或用例编号重复")
    return doc


def default_transport(environ: Mapping[str, str]) -> httpx.AsyncBaseTransport:
    ctx = ssl.create_default_context(cafile=environ.get("SSL_CERT_FILE") or None)
    return httpx.AsyncHTTPTransport(proxy=environ.get("HTTPS_PROXY") or None, verify=ctx)


async def complete(doc: dict[str, Any], max_calls: int, environ: Mapping[str, str], transport: Callable[[], httpx.AsyncBaseTransport],
                   task: Task, thinking: bool | None) -> tuple[dict[str, str], dict[str, str], MemorySink]:
    cfg = load(ROUTES, ENV)
    route = cfg.routes[task]
    if thinking is not None:
        route = dataclasses.replace(route, primary=dataclasses.replace(route.primary, params={**route.primary.params, "enable_thinking": thinking}))
    cfg = dataclasses.replace(cfg, routes={task: route}, budgets={task: Budget(max_calls, max_calls * MAX_TOKENS_PER_CALL)})
    if any(not environ.get(v.base_url_env, "").startswith("https://") for v in cfg.vendors.values()):
        raise ConfigError("接入地址必须是 https")
    sink = MemorySink()
    router = ModelRouter(cfg, {k: OpenAICompatProvider(v, environ, env=ENV, transport=transport()) for k, v in cfg.vendors.items()}, sink=sink)
    run, gate = uuid.uuid4().hex[:12], asyncio.Semaphore(CONCURRENCY)
    out: dict[str, str] = {}
    failed: dict[str, str] = {}

    async def one(n: int, item: dict[str, Any]) -> None:
        key = f"eval-live-{run}-{n}"
        async with gate:
            try:
                r = await router.route(RouteRequest(task=task, data_class=DataClass.L2, subject=doc["subject"], prompt_template=doc["prompt_template"],
                                                    prompt_version=doc["prompt_version"], messages=tuple(item["messages"]), usage_id=key,
                                                    idempotency_key=f"{key}-k", deadline_ms=max(60_000, int(route.timeout_seconds * 1000))))
                out[item["id"]] = r.output
            except RouterError as e:
                failed[item["id"]] = ",".join(a.status for a in getattr(e, "attempts", ())) or type(e).__name__

    try:
        await asyncio.gather(*(one(n, i) for n, i in enumerate(doc["items"])))
    finally:
        await router.aclose()
    return out, failed, sink


def run(batch: Path, out: Path, max_calls: int, environ: Mapping[str, str] | None = None,
        transport: Callable[[], httpx.AsyncBaseTransport] | None = None, *, task: Task = Task.T1, thinking: bool | None = None) -> int:
    env = os.environ if environ is None else environ
    doc = load_batch(batch)
    if not len(doc["items"]) <= max_calls <= MAX_CALLS:
        raise SystemExit(f"--max-calls 要在用例数（{len(doc['items'])}）到 {MAX_CALLS} 之间")
    if out.resolve().is_relative_to(REPO) or out.exists():
        raise SystemExit("--out 只能是仓库外的新文件")
    try:
        got, failed, sink = asyncio.run(complete(doc, max_calls, env, transport or (lambda: default_transport(env)), task, thinking))
    except ConfigError as e:
        raise SystemExit(f"未就绪：{e}") from None
    with os.fdopen(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
        f.writelines(json.dumps({"id": i["id"], "output": got[i["id"]]}, ensure_ascii=False) + "\n" for i in doc["items"] if i["id"] in got)
    ok = [r for r in sink.records if r.outcome == "ok"]
    ms = sorted(r.elapsed_ms for r in ok)
    pct = lambda p: ms[max(0, math.ceil(len(ms) * p) - 1)] if ms else 0  # noqa: E731
    tin, tout = sum(r.input_tokens for r in ok), sum(r.output_tokens for r in ok)
    print(f"model-complete: {len(got)}/{len(doc['items'])} 条有回答，外呼 {sum(len(r.attempts) for r in sink.records)} 次；"
          f"耗时中位 {pct(0.5)} ms、p95 {pct(0.95)} ms；token 输入 {tin}、输出 {tout}；估算 {sum(r.estimated_cost_cny or 0 for r in ok):.4f} 元")
    print(f"供应商报告的模型名：{'、'.join(sorted({r.reported_model or '（没有报告）' for r in ok})) or '无'}")
    for i, why in sorted(failed.items()):
        print(f"  {i} 失败：{why}")
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="经模型路由取真实模型对合成评测消息的回答（人执行、限次）")
    ap.add_argument("--batch", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--max-calls", type=int, required=True)
    ap.add_argument("--task", choices=["T1", "T2", "T4"], default="T1")
    ap.add_argument("--thinking", choices=["on", "off"])
    a = ap.parse_args(argv)
    return run(a.batch, a.out, a.max_calls, task=Task(a.task), thinking=None if a.thinking is None else a.thinking == "on")


if __name__ == "__main__":
    raise SystemExit(main())
