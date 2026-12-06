"""变式题草稿流水线 PR 2：任务 Prompt 经模型路由（test 环境假供应商），T8 × L0、key 即 usage_id 与 idempotency_key、
请求只含公共字段、计划里的个人信息不带进逐题请求、命令行只检查源题。"""
from __future__ import annotations

import asyncio
import json

import pytest

from knowledge.compiler import full
from knowledge.variants import __main__ as cli
from knowledge.variants import pipeline, prompt
from knowledge.variants.explore import VariantError, load_source, public_payload
from test_variants import FIX, GOOD_FILL, OPEN_FILL, SOURCE, WRONG_FILL, plan

mr = full._router_module()
PERSONAL_MARKERS = ("student", "attempt", "evidence", "mastery", "guardian", "household", "answer_raw", "claim", "account",
                    "phone", "learner", "error_attribution", "license_status")


def make_behavior(seen: list, plans: list[str], items: dict[int, list[str]]):
    async def behavior(target, messages, key):
        seen.append({"api_name": target.api_name, "messages": [dict(m) for m in messages], "key": key})
        system = messages[0]["content"]
        if system == prompt.PLAN_SYSTEM_PROMPT:
            out = plans.pop(0)
        else:
            body = json.loads(messages[1]["content"].split("（JSON）：", 1)[1])
            out = items[int(body["plan"]["change"].split()[-1])].pop(0)
        return mr.ProviderReply(output=out, usage=mr.Usage(10, 20), reported_model=target.api_name)
    return behavior


def run(plans, items, count=3, item_ref="Q-SYN-FILL-01"):
    seen: list = []
    sink = mr.MemorySink()
    router = full.fake_router(make_behavior(seen, list(plans), {k: list(v) for k, v in items.items()}), sink)
    batch = asyncio.run(pipeline.run(SOURCE, item_ref, prompt.RouterGenerator(router), count))
    return batch, seen, sink


def test_both_stages_go_through_router_as_t8_l0_with_pipeline_keys():
    batch, seen, sink = run([plan(3)], {1: [GOOD_FILL], 2: [WRONG_FILL], 3: [OPEN_FILL]})
    assert len(seen) == 4 and len(sink.records) == 4
    sv = f"prompt:{prompt.PROMPT_TEMPLATE}@{prompt.PROMPT_VERSION}"
    for rec in sink.records:
        assert (rec.task, rec.data_class, rec.outcome, rec.subject) == ("T8", "L0", "ok", "aya")
        assert rec.source_version == sv
    keys = [s["key"] for s in seen]
    assert keys[0] == pipeline.request_key("Q-SYN-FILL-01", sv, "plan", 0, 0)
    assert keys[1:] == [pipeline.request_key("Q-SYN-FILL-01", sv, "item", i, 0) for i in (1, 2, 3)]
    assert [d["draft_id"][-2:] for d in batch.drafts] == ["01", "03"] and batch.source_version == sv


def test_usage_id_equals_idempotency_key():
    captured = []

    class Spy:
        async def route(self, req):
            captured.append(req)
            return type("R", (), {"output": plan(1) if req.messages[0]["content"] == prompt.PLAN_SYSTEM_PROMPT else GOOD_FILL})()

    asyncio.run(pipeline.run(SOURCE, "Q-SYN-FILL-01", prompt.RouterGenerator(Spy()), 1))
    assert len(captured) == 2
    for req in captured:
        assert req.usage_id == req.idempotency_key and req.usage_id.startswith("variant-")
        assert (req.task, req.data_class) == (mr.Task.T8, mr.DataClass.L0)
        assert (req.prompt_template, req.prompt_version) == (prompt.PROMPT_TEMPLATE, prompt.PROMPT_VERSION)


def test_requests_carry_only_public_fields_and_no_model_identity_in_outputs():
    batch, seen, _ = run([plan(3)], {1: [GOOD_FILL], 2: [WRONG_FILL], 3: [OPEN_FILL]})
    for s in seen:
        body = s["messages"][1]["content"].lower()
        for marker in PERSONAL_MARKERS:
            assert marker not in body, marker
    first = json.loads(seen[0]["messages"][1]["content"].split("（JSON）：", 1)[1])
    assert first == {"source": public_payload(SOURCE, "Q-SYN-FILL-01"), "count": 3}
    text = pipeline.draft_file(batch) + pipeline.review_table(batch)
    for name in {s["api_name"] for s in seen}:
        assert name not in text


def test_repair_request_carries_errors_and_new_key():
    batch, seen, _ = run(["不是 JSON", plan(1)], {1: [GOOD_FILL]}, count=1)
    assert len(batch.drafts) == 1
    assert len(seen[0]["messages"]) == 2
    assert len(seen[1]["messages"]) == 3 and "$: 不是 JSON" in seen[1]["messages"][2]["content"]
    assert seen[1]["key"] == seen[0]["key"] + "-r1"


def test_plan_with_personal_info_never_reaches_item_request():
    leaky = json.dumps({"variants": [{"change": "换数值 1，联系 13812345678", "keep": "考点", "target_difficulty": "same"}]},
                       ensure_ascii=False)
    batch, seen, _ = run([leaky, leaky], {}, count=1)
    assert batch.plan_failed and "疑似个人信息" in batch.plan_failed
    assert len(seen) == 2 and all(s["messages"][0]["content"] == prompt.PLAN_SYSTEM_PROMPT for s in seen)
    assert "13812345678" not in pipeline.draft_file(batch) + pipeline.review_table(batch)


def test_build_item_messages_rechecks_variant():
    with pytest.raises(VariantError):
        prompt.build_item_messages(public_payload(SOURCE, "Q-SYN-FILL-01"), {"change": "13812345678"}, [])


def test_prompts_are_neutral_task_instructions():
    for text in (prompt.PLAN_SYSTEM_PROMPT, prompt.ITEM_SYSTEM_PROMPT):
        assert "交教研审核" in text and "不直接给学生" in text
        for name in ("点点", "阿鸦", "妙笔", "老师"):
            assert name not in text


def test_cli_check_source(capsys, tmp_path):
    assert cli.main(["check-source", str(FIX / "source-synthetic.json")]) == 0
    assert "2 道，其中来源待核或受限 1 道" in capsys.readouterr().out
    bad = json.loads((FIX / "source-synthetic.json").read_text(encoding="utf-8"))
    bad["items"][0]["stem"] = "【合成】联系 13812345678"
    p = tmp_path / "bad.json"
    p.write_text(json.dumps(bad, ensure_ascii=False), encoding="utf-8")
    assert cli.main(["check-source", str(p)]) == 2
    out = capsys.readouterr().out
    assert "手机号" in out and "13812345678" not in out
    assert load_source(FIX / "source-synthetic.json")["synthetic"] is True
