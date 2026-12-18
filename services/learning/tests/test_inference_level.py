"""能力观察与错因带证据等级（specs/b18-observation-evidence-level/spec.md 验收；迁移 0087）。全部合成数据（规则 8）。

学习服务启动时核对一次两列是否都在（store.inference_level_available）：在就把本次请求推导出的等级（A/B）写进
platform.skill_observation、platform.error_attribution 的 evidence_level；不在（0087 没执行）照旧写、不带等级。
C 级（申诉）照旧不写这两张表，见 test_evidence_attributes.py。
"""
from __future__ import annotations

import dataclasses

import httpx
import pytest

from conftest import at, diagnose_body, env, grade_body, settings, to_v1_body
from learning import service as service_mod
from learning import store
from learning.service import IngestService


@pytest.fixture(autouse=True)
def no_candidate_switch(monkeypatch):
    monkeypatch.delenv("STARBUDDY_ALLOW_CANDIDATE_CONTRACT", raising=False)


async def levels(admin, student: str) -> tuple[list, list]:
    async with admin.acquire() as c:
        obs = [r["evidence_level"] for r in await c.fetch(
            "SELECT evidence_level FROM platform.skill_observation WHERE student_id = $1::uuid", student)]
        att = [r["evidence_level"] for r in await c.fetch(
            "SELECT evidence_level FROM platform.error_attribution WHERE student_id = $1::uuid", student)]
    return obs, att


async def test_columns_are_detected_on_migrated_db(pools):
    app_pool, _ = pools
    assert await store.inference_level_available(app_pool) is True


def bodies(student: str) -> list[tuple[str, dict]]:
    """答案 41 的判分写错因；诊断写能力观察（合成题号与答案）。"""
    return [("grade", to_v1_body(grade_body(student))),
            ("diagnose", to_v1_body(diagnose_body(student, [at("SYN-UNV", "42", 1), at("SYN-UNV", "41", 2)])))]


async def test_keypad_writes_level_a_on_observation_and_attribution(api, pools, student):
    _, admin = pools
    for method, body in bodies(student):
        r = await api.post(f"/internal/v1/{method}", json=env(body))
        assert r.status_code == 200, r.text
        assert r.json()["evidence_level"] == "A" and r.json()["learner_model_updated"] is True
    obs, att = await levels(admin, student)
    assert obs and set(obs) == {"A"}, "能力观察带本次请求的等级"
    assert att and set(att) == {"A"}, "错因带本次请求的等级"


async def test_level_b_request_writes_level_b(pools, fake_adapter, student, monkeypatch):
    """B 级请求写出 B（与同一请求的证据等级相同，不写死 A）。HTTP 上现在只有 A 与 C，这里把推导结果换成 B 模拟降级通道。"""
    app_pool, admin = pools
    real = service_mod.derive
    monkeypatch.setattr(service_mod, "derive", lambda *a, **k: dataclasses.replace(real(*a, **k), evidence_level="B"))
    async with httpx.AsyncClient(transport=httpx.MockTransport(fake_adapter.handler), trust_env=False) as client:
        svc = IngestService(settings(), app_pool, client, inference_level=True)
        for method, body in bodies(student):
            summary, _ = await svc.ingest(method, env(body), "1.0.0")
            assert summary["evidence_level"] == "B" and summary["learner_model_updated"] is True
    obs, att = await levels(admin, student)
    assert obs and set(obs) == {"B"}
    assert att and set(att) == {"B"}
    async with admin.acquire() as c:
        assert {r[0] for r in await c.fetch("SELECT evidence_level FROM platform.evidence_event WHERE student_id = $1::uuid", student)} == {"B"}


async def test_without_column_mode_still_writes_with_null_level(pools, fake_adapter, student):
    """0087 没执行时启动的学习服务（inference_level=False）照旧写两张表，等级列留空（读作未知、按 B 看待）。"""
    app_pool, admin = pools
    async with httpx.AsyncClient(transport=httpx.MockTransport(fake_adapter.handler), trust_env=False) as client:
        svc = IngestService(settings(), app_pool, client, inference_level=False)
        for method, body in bodies(student):
            summary, _ = await svc.ingest(method, env(body), "1.0.0")
            assert summary["learner_model_updated"] is True
    obs, att = await levels(admin, student)
    assert obs and set(obs) == {None}
    assert att and set(att) == {None}


async def test_missing_column_is_detected(pools):
    """任一张表缺列都按“没执行 0087”处理（两列都在才写）。"""
    app_pool, admin = pools
    async with admin.acquire() as c:
        await c.execute("ALTER TABLE platform.error_attribution RENAME COLUMN evidence_level TO evidence_level_b18_hidden")
    try:
        assert await store.inference_level_available(app_pool) is False
    finally:
        async with admin.acquire() as c:
            await c.execute("ALTER TABLE platform.error_attribution RENAME COLUMN evidence_level_b18_hidden TO evidence_level")
    assert await store.inference_level_available(app_pool) is True
