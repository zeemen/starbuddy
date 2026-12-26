"""真实模型评测取数脚本（scripts/model_complete.py）：用本地桩代替供应商，不联网。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import model_complete as mc  # noqa: E402

from learning.model_router import DEFAULT_PATH, load  # noqa: E402

ENV = {"MODEL_BAILIAN_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1", "MODEL_BAILIAN_API_KEY": "syn-key"}


def batch(tmp_path: Path, n: int = 3, **over) -> Path:
    doc = {"format": "model-batch/1", "synthetic": True, "prompt_template": "aya-chat", "prompt_version": "0.1.0", "subject": "aya",
           "items": [{"id": f"SYN-{i}", "messages": [{"role": "user", "content": f"合成 {i}"}]} for i in range(n)], **over}
    p = tmp_path / "batch.json"
    p.write_text(json.dumps(doc), encoding="utf-8")
    return p


def stub(seen: list, status: int = 200):
    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        seen.append((req, body))
        if status != 200:
            return httpx.Response(status, json={"error": "合成错误正文"})
        return httpx.Response(200, json={"model": body["model"], "usage": {"prompt_tokens": 1000, "completion_tokens": 100},
                                         "choices": [{"message": {"content": "回答：" + body["messages"][0]["content"]}}]})
    return lambda: httpx.MockTransport(handler)


def test_writes_replay_with_thinking_off(tmp_path, capsys):
    seen: list = []
    out = tmp_path / "out.jsonl"
    assert mc.run(batch(tmp_path), out, 5, ENV, stub(seen)) == 0
    assert [json.loads(x) for x in out.read_text(encoding="utf-8").splitlines()] == [{"id": f"SYN-{i}", "output": f"回答：合成 {i}"} for i in range(3)]
    assert out.stat().st_mode & 0o777 == 0o600
    for req, body in seen:
        assert body["enable_thinking"] is False and body["model"] == "qwen3.8-flash"
        assert str(req.url) == ENV["MODEL_BAILIAN_URL"] + "/chat/completions"
    text = capsys.readouterr().out
    assert "3/3" in text and "0.0032 元" in text  # 3 ×（1000 × 0.8 + 100 × 2.7）/ 百万
    assert "syn-key" not in text and "合成 0" not in text


def test_max_calls_is_a_hard_cap_including_retries(tmp_path, monkeypatch):
    async def no_wait(_s):
        return None
    monkeypatch.setattr("learning.model_router.router._default_sleep", no_wait)
    seen: list = []
    assert mc.run(batch(tmp_path), tmp_path / "o.jsonl", 4, ENV, stub(seen, 500)) == 1
    assert 3 <= len(seen) <= 4


def test_auth_failure_is_reported_without_body(tmp_path, capsys):
    assert mc.run(batch(tmp_path, 1), tmp_path / "o.jsonl", 3, ENV, stub([], 401)) == 1
    text = capsys.readouterr().out
    assert "SYN-0 失败：auth" in text and "合成错误正文" not in text


@pytest.mark.parametrize("url", ["https://dashscope-intl.aliyuncs.com/v1", "http://dashscope.aliyuncs.com/v1", ""])
def test_refuses_foreign_or_plain_endpoint(tmp_path, url):
    seen: list = []
    with pytest.raises(SystemExit, match="未就绪"):
        mc.run(batch(tmp_path), tmp_path / "o.jsonl", 5, {**ENV, "MODEL_BAILIAN_URL": url}, stub(seen))
    assert seen == [] and not (tmp_path / "o.jsonl").exists()


def test_refuses_unmarked_batch_small_cap_and_repo_output(tmp_path):
    with pytest.raises(SystemExit, match="合成"):
        mc.run(batch(tmp_path, synthetic=False), tmp_path / "o.jsonl", 5, ENV, stub([]))
    with pytest.raises(SystemExit, match="max-calls"):
        mc.run(batch(tmp_path), tmp_path / "o.jsonl", 2, ENV, stub([]))
    with pytest.raises(SystemExit, match="仓库外"):
        mc.run(batch(tmp_path), mc.REPO / "o.jsonl", 5, ENV, stub([]))
    (tmp_path / "old.jsonl").write_text("x")
    with pytest.raises(SystemExit, match="新文件"):
        mc.run(batch(tmp_path), tmp_path / "old.jsonl", 5, ENV, stub([]))


@pytest.mark.parametrize("task", [mc.Task.T2, mc.Task.T4])
@pytest.mark.parametrize("thinking", [None, True, False])
def test_grading_task_uses_max_without_retries(tmp_path, capsys, thinking, task):
    """缺省关闭思考（和路由表一致）；--thinking on 只在比较时打开"""
    seen: list = []
    assert mc.run(batch(tmp_path), tmp_path / "o.jsonl", 3, ENV, stub(seen), task=task, thinking=thinking) == 0
    for _, body in seen:
        assert (body["model"], body["temperature"], body.get("enable_thinking")) == ("qwen3.8-max", 0, thinking is True)
    assert "0.0468 元" in capsys.readouterr().out  # 3 ×（1000 × 12 + 100 × 36）/ 百万
    failed: list = []
    assert mc.run(batch(tmp_path), tmp_path / "f.jsonl", 9, ENV, stub(failed, 500), task=task) == 1
    assert len(failed) == 3


@pytest.mark.parametrize("task", ["T1", "T2", "T4"])
def test_eval_route_matches_staging_primary(task):
    live = yaml.safe_load(mc.ROUTES.read_text(encoding="utf-8"))["environments"]
    staging = yaml.safe_load(DEFAULT_PATH.read_text(encoding="utf-8"))["environments"]["staging"]["routes"][task]["primary"]
    ours = live["dev"]["routes"][task]["primary"]
    assert set(live) == {"dev"}, "评测路由只能有合成数据环境"
    assert {k: ours[k] for k in ("vendor", "model", "params")} == {k: staging[k] for k in ("vendor", "model", "params")}
    assert load(mc.ROUTES, "dev")
