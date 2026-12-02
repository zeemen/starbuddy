"""过程诊断（mode = process，specs/zhixing-process-diagnose）的平台侧规则，用假适配器测（真实知行适配器的端到端在 test_e2e_zhixing.py）。

- 学习服务转给适配器的既往证据逐字段取自库（作答证据 + 指向它的片段），与调用方无关；
- 适配器回的证据只能是库里那次作答的作答证据本身：多一条、换一个 ID 都 502，一行不写；
- 引用已有作答：不新建作答行，只写观察。
全部合成数据（规则 8）。
"""
from __future__ import annotations

import json
import uuid

import pytest

from conftest import counts, diagnose_body, env, grade_body, to_v1_body


@pytest.fixture(autouse=True)
def no_candidate_switch(monkeypatch):
    monkeypatch.delenv("STARBUDDY_ALLOW_CANDIDATE_CONTRACT", raising=False)


@pytest.fixture
def seen(fake_adapter):
    """记下学习服务转给适配器的请求体（要排在 api 之前：api 建应用时绑定 handler）"""
    bodies: list[dict] = []
    inner = fake_adapter.handler

    async def handler(request):
        bodies.append(json.loads(request.content))
        return await inner(request)
    fake_adapter.handler = handler
    return bodies


async def graded(api, student: str) -> dict:
    g = to_v1_body(grade_body(student))
    r = await api.post("/internal/v1/grade", json=env(g))
    assert r.status_code == 200, r.text
    return g["attempt"]


def process_body(student: str, attempt: dict) -> dict:
    b = to_v1_body(diagnose_body(student, [dict(attempt)]))
    b["attempts"][0]["attempt_id"] = attempt["attempt_id"]  # to_v1_body 给了新 ID：过程诊断要引用原来那次
    b["mode"] = "process"
    return b


async def recorded(admin, student: str, attempt_id: str) -> dict:
    async with admin.acquire() as c:
        row = await c.fetchrow(
            """SELECT e.evidence_id::text, e.kind, e.occurred_at, e.item_id, e.payload, e.admission::text
                 FROM platform.attempt a JOIN platform.evidence_event e ON e.evidence_id = a.response_evidence_id
                WHERE a.attempt_id = $1::uuid AND a.student_id = $2::uuid""", attempt_id, student)
    return {"evidence_id": row["evidence_id"], "attempt_id": attempt_id, "kind": row["kind"], "occurred_at": row["occurred_at"].isoformat(),
            "item_ref": f"aya:{row['item_id']}", "admission": row["admission"], "payload": json.loads(row["payload"])}


def keep_only_recorded(ev_id: str):
    """把假适配器的回应改成“只引用库里那条作答证据”：作答证据换成原 ID，去掉新的判分痕迹"""
    def mutate(out: dict) -> dict:
        resp = next(e for e in out["evidence"] if e["kind"] == "response_text")
        resp["evidence_id"] = ev_id
        out["evidence"] = [resp]
        out["evidence_ids"] = [ev_id]
        for o in out["result"]["observations"]:
            o["evidence_ids"] = [ev_id]
        return out
    return mutate


async def test_prior_evidence_comes_from_the_database_and_only_observations_are_written(seen, api, pools, student, fake_adapter):
    _, admin = pools
    attempt = await graded(api, student)
    rec = await recorded(admin, student, attempt["attempt_id"])
    fake_adapter.mutate = keep_only_recorded(rec["evidence_id"])
    before = await counts(admin, student)
    r = await api.post("/internal/v1/diagnose", json=env(process_body(student, attempt)))
    assert r.status_code == 200, r.text
    forwarded = seen[-1]
    assert forwarded["mode"] == "process" and forwarded["prior_evidence"] == [rec], "既往证据逐字段取自库，调用方没给"
    after = await counts(admin, student)
    assert after["attempt"] == before["attempt"] and after["evidence_event"] == before["evidence_event"]
    assert after["skill_observation"] == before["skill_observation"] + 1
    assert r.json()["attempt_ids"] == [attempt["attempt_id"]] and r.json()["evidence_ids"] == [rec["evidence_id"]]


@pytest.mark.parametrize("case", ["new_response_id", "extra_evidence"])
async def test_adapter_evidence_must_be_the_recorded_attempt_evidence(api, pools, student, fake_adapter, case):
    _, admin = pools
    attempt = await graded(api, student)
    rec = await recorded(admin, student, attempt["attempt_id"])
    if case == "extra_evidence":
        # 作答证据是原来那条，但多带了一条新的判分痕迹：过程诊断不产生新证据
        keep = keep_only_recorded(rec["evidence_id"])

        def mutate(out: dict) -> dict:
            trace = next(e for e in out["evidence"] if e["kind"] == "verifier_trace")
            out = keep(out)
            out["evidence"].append({**trace, "evidence_id": str(uuid.uuid4())})
            return out
        fake_adapter.mutate = mutate
    # new_response_id：假适配器按新幂等键派生作答证据 ID，与判分时那条不同
    before = await counts(admin, student)
    body = process_body(student, attempt)
    r = await api.post("/internal/v1/diagnose", json=env(body))
    assert r.status_code == 502 and r.json()["code"] == "ADAPTER_RESULT_REJECTED", r.text
    assert await counts(admin, student) == before
    async with admin.acquire() as c:
        assert await c.fetchval("SELECT status FROM platform.ingest_request WHERE idempotency_key = $1",
                                body["context"]["idempotency_key"]) == "failed"


async def test_intake_still_creates_new_attempts(api, pools, student):
    """其他模式照旧：作答是新的，引用已有 attempt_id 仍是 409 ATTEMPT_ID_CONFLICT"""
    _, admin = pools
    attempt = await graded(api, student)
    body = process_body(student, attempt)
    body["mode"] = "intake"
    r = await api.post("/internal/v1/diagnose", json=env(body))
    assert r.status_code == 409 and r.json()["code"] == "ATTEMPT_ID_CONFLICT", r.text


async def test_process_needs_contract_1_0(v0, student):
    """0.9.0 的证据记录不带 attempt_id，过程诊断无从配对：只在 1.0.0 及以后放行"""
    b = diagnose_body(student, [{"item_ref": "aya:SYN-UNV", "occurred_at": "2026-10-08T19:30:00+08:00", "response": {"text": "41"}}])
    b["mode"] = "process"
    r = await v0("diagnose", b)
    assert r.status_code == 422 and r.json()["title"] == "process diagnose needs plugin contract 1.0.0 or later", r.text
