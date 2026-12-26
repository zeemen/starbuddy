"""点点课堂外入口意图评测（specs/diandian-entry-intent PR 2）。

两种跑法：
- 回放（只用标准库，不联网、不调任何模型）：
    python3 run.py --replay fixtures/replay-sample.jsonl
  回放文件每行 {"id": 用例编号, "output": 模型原始输出}，按学习服务同一份 parse_output 解析后计分。
- 经模型路由（要学习服务的依赖，用 services/learning/.venv/bin/python）：
    services/learning/.venv/bin/python evals/diandian-intent/run.py --live --env test --replay fixtures/replay-sample.jsonl
    services/learning/.venv/bin/python evals/diandian-intent/run.py --live --env staging
  test / dev 用路由表的假供应商，按回放文件作答（验证 T1 × L2 的整条路径）；
  staging 用路由表里登记的境内已备案供应商，凭据由环境变量提供，脚本不读取、不打印；由有 staging 权限的人跑。
  每次运行用新的 usage_id 与 idempotency_key（前缀 eval-diandian-intent-），不扣任何学生额度。

报告只含编号与汇总，不含用例原文与模型原始输出。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from fractions import Fraction
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "services/learning"))
sys.path.insert(0, str(HERE))

from learning.entry.intent_prompt import PROMPT_TEMPLATE, PROMPT_VERSION, CatalogNode, build_messages, classify, parse_output  # noqa: E402
from score import DEFAULT_THRESHOLD, THRESHOLDS, judge, render, summarize  # noqa: E402

CASES_FORMAT = "diandian-intent-cases/1"


def load_cases(path: Path) -> dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("format") != CASES_FORMAT or doc.get("synthetic") is not True:
        raise SystemExit(f"{path.name}: 用例文件格式不对或没有标合成")
    ids = [c["id"] for c in doc["cases"]]
    if len(set(ids)) != len(ids):
        raise SystemExit(f"{path.name}: 用例编号重复")
    return doc


def load_replay(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        row = json.loads(line)
        if set(row) != {"id", "output"} or row["id"] in out:
            raise SystemExit(f"{path.name} 第 {n} 行：只收 id 与 output 两个字段，编号不能重复")
        out[row["id"]] = row["output"]
    return out


def catalog_of(doc: dict[str, Any]) -> tuple[CatalogNode, ...]:
    return tuple(CatalogNode(n["node_id"], n["subject"], n["name"]) for n in doc["catalog"])


def batch_of(doc: dict[str, Any]) -> dict[str, Any]:
    """交给 services/learning/scripts/model_complete.py 的批次；消息与线上 classify 组装的相同"""
    cat = catalog_of(doc)
    return {"format": "model-batch/1", "synthetic": True, "prompt_template": PROMPT_TEMPLATE, "prompt_version": PROMPT_VERSION, "subject": None,
            "items": [{"id": c["id"], "messages": list(build_messages(c["text"], doc["subjects"], cat))} for c in doc["cases"]]}


def results_from_replay(doc: dict[str, Any], replay: dict[str, str]) -> list[Any]:
    missing = [c["id"] for c in doc["cases"] if c["id"] not in replay]
    if missing:
        raise SystemExit(f"回放文件缺用例：{'、'.join(missing)}")
    cat = catalog_of(doc)
    return [parse_output(replay[c["id"]], doc["subjects"], cat) for c in doc["cases"]]


async def results_live(doc: dict[str, Any], env: str, replay: dict[str, str] | None) -> list[Any]:
    from learning.model_router import DEFAULT_PATH, FakeProvider, ModelRouter, ProviderReply, Usage, load  # noqa: PLC0415

    cfg = load(DEFAULT_PATH, env)
    if env in ("dev", "test"):
        if replay is None:
            raise SystemExit("--env dev / test 用假供应商，要给 --replay 指定作答")
        by_text = {c["text"]: replay[c["id"]] for c in doc["cases"] if c["id"] in replay}

        async def behave(target, messages, key):  # 按请求里的原文找回放作答
            body = json.loads(messages[-1]["content"].split("：", 1)[1])
            return ProviderReply(output=by_text.get(body["student_text"], ""), usage=Usage(1, 1), reported_model=target.api_name)

        used = sorted({t.vendor for r in cfg.routes.values() for t in r.targets})
        router = ModelRouter(cfg, {v: FakeProvider(cfg.vendors[v], behave) for v in used})
    else:
        router = ModelRouter.from_config(cfg)
    run = uuid.uuid4().hex[:12]
    cat = catalog_of(doc)
    try:
        out = []
        for c in doc["cases"]:
            key = f"eval-diandian-intent-{run}-{c['id']}"
            out.append(await classify(router, c["text"], doc["subjects"], cat, usage_id=key, idempotency_key=key))
        return out
    finally:
        await router.aclose()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--cases", type=Path, default=HERE / "cases.json")
    ap.add_argument("--replay", type=Path)
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--env", default="test", choices=("dev", "test", "staging"))
    ap.add_argument("--threshold", type=Fraction, default=DEFAULT_THRESHOLD)
    ap.add_argument("--out", type=Path, help="Markdown 报告")
    ap.add_argument("--json", type=Path, help="汇总 JSON")
    ap.add_argument("--dump", type=Path, help="只把用例组装成批次写到这个新文件，交给 evals/model-live")
    a = ap.parse_args(argv)
    doc = load_cases(a.cases)
    if a.dump:
        with a.dump.open("x", encoding="utf-8") as f:
            json.dump(batch_of(doc), f, ensure_ascii=False)
        return 0
    replay = load_replay(a.replay) if a.replay else None
    if a.live:
        results = asyncio.run(results_live(doc, a.env, replay))
        source = f"经模型路由 T1 × L2，环境 {a.env}" + ("（假供应商按回放作答）" if a.env != "staging" else "")
    elif replay is not None:
        results = results_from_replay(doc, replay)
        source = f"回放 {a.replay.name}"
    else:
        ap.error("要给 --replay 或 --live")
    s = summarize((judge(c, r) for c, r in zip(doc["cases"], results)), sorted(set(THRESHOLDS) | {a.threshold}))
    report = render(s, source, a.threshold)
    if a.out:
        a.out.write_text(report, encoding="utf-8")
    if a.json:
        a.json.write_text(json.dumps(s, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
