"""学习服务内部模型路由接口（specs/adapter-zhixing-sprint2 设计要点 5）：鉴权绑定学科、严格校验、错误映射、日志不含内容、契约一致。

不需要数据库：模型路由注入 test 环境的假供应商，不进入 lifespan。全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid

import httpx
import pytest

from learning import obs, route_guard
from learning.app import create_app
from learning.config import Settings
from learning.contract import internal_contract
from learning.route_api import parse_request
from learning.model_router import DEFAULT_PATH, FakeProvider, MemorySink, ModelRouter, ProviderError, ProviderReply, Usage, load

from conftest import ADAPTER_CREDENTIAL, CREDENTIAL, settings

ZX = "synthetic-zhixing-route-client-token-0001"
AYA = "synthetic-aya-route-client-token-00000001"
SECRET = "合成作答-不应进日志-5d2c"


def body(**over) -> dict:
    b = {"task": "T2", "data_class": "L2", "subject": "zhixing", "prompt_template": "zhixing-m3-grade", "prompt_version": "0.1.0",
         "messages": [{"role": "system", "content": "合成系统提示"}, {"role": "user", "content": SECRET}],
         "usage_id": str(uuid.uuid4()), "idempotency_key": str(uuid.uuid4())}
    b.update(over)
    return b


def make_router(behavior=None) -> ModelRouter:
    cfg = load(DEFAULT_PATH, "test")

    async def ok(t, m, k):
        return ProviderReply(output='{"points": []}', usage=Usage(3, 4), reported_model=t.api_name)

    return ModelRouter(cfg, {v: FakeProvider(cfg.vendors[v], behavior or ok) for v in cfg.vendors}, sink=MemorySink())


@pytest.fixture
async def client():
    app = create_app(settings(route_clients={"zhixing": ZX, "aya": AYA}), model_router=make_router())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
        yield c


def auth(tok: str) -> dict:
    return {"authorization": f"Bearer {tok}", "content-type": "application/json"}


async def test_route_returns_output_and_versions(client):
    r = await client.post("/internal/v1/model/route", json=body(), headers=auth(ZX))
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["model_version"] == "model:fake-a/fake-reasoner@2026-09-01" and out["source_version"] == "prompt:zhixing-m3-grade@0.1.0"
    assert out["model_mismatch"] is False
    c = internal_contract("1.0.0")
    assert c.validate("ModelRouteRequest", body()) == [] and c.validate("ModelRouteResponse", out) == []


@pytest.mark.parametrize("header", [None, "Bearer wrong", f"Bearer {CREDENTIAL}", f"Bearer {ADAPTER_CREDENTIAL}", f"bearer {ZX}", f"Bearer {ZX}x"])
async def test_only_route_client_tokens_are_accepted(client, header):
    h = {"content-type": "application/json"} | ({"authorization": header} if header else {})
    r = await client.post("/internal/v1/model/route", json=body(), headers=h)
    assert r.status_code == 401 and r.json()["code"] == "UNAUTHENTICATED"
    assert internal_contract("1.0.0").validate("Problem", r.json()) == []


async def test_uppercase_usage_id_is_accepted(client):
    r = await client.post("/internal/v1/model/route", json=body(usage_id=str(uuid.uuid4()).upper()), headers=auth(ZX))
    assert r.status_code == 200, r.text


async def test_token_is_bound_to_subject(client):
    r = await client.post("/internal/v1/model/route", json=body(), headers=auth(AYA))
    assert r.status_code == 403 and r.json()["code"] == "SUBJECT_MISMATCH"


@pytest.mark.parametrize("over", [
    {"task": "T10"}, {"data_class": "L4"}, {"messages": []}, {"messages": [{"role": "tool", "content": "x"}]},
    {"messages": [{"role": "user", "content": "x" * 20001}]}, {"idempotency_key": "not-a-uuid"},
    {"idempotency_key": str(uuid.uuid1())}, {"usage_id": 7}, {"deadline_ms": 0}, {"deadline_ms": True}, {"extra": 1},
])
async def test_invalid_requests_are_rejected(client, over):
    r = await client.post("/internal/v1/model/route", json=body(**over), headers=auth(ZX))
    assert r.status_code == 400 and r.json()["code"] == "INVALID_REQUEST", over


async def test_router_rejection_and_unavailable_map_to_problems():
    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=make_router())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        # T5 在骨架里没有适配器 → 路由拒绝
        r = await c.post("/internal/v1/model/route", json=body(task="T5"), headers=auth(ZX))
        assert r.status_code == 400 and r.json()["code"] == "ROUTE_REJECTED"
        # 不合契约的 prompt 名 → 路由拒绝
        r = await c.post("/internal/v1/model/route", json=body(prompt_template="Bad/Name"), headers=auth(ZX))
        assert r.status_code == 400 and r.json()["code"] == "ROUTE_REJECTED"

    async def down(t, m, k):
        raise ProviderError("server")

    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=make_router(down))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        r = await c.post("/internal/v1/model/route", json=body(), headers=auth(ZX))
        assert r.status_code == 503 and r.json()["code"] == "ROUTE_UNAVAILABLE" and r.json()["retryable"] is True


async def test_no_router_configured_is_unavailable():
    app = create_app(settings(route_clients={"zhixing": ZX}))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        r = await c.post("/internal/v1/model/route", json=body(), headers=auth(ZX))
        assert r.status_code == 503 and r.json()["code"] == "ROUTE_UNAVAILABLE"


async def test_body_limit(client):
    r = await client.post("/internal/v1/model/route", content=b"{" + b" " * (1024 * 1024 + 10) + b"}", headers=auth(ZX))
    assert r.status_code == 413


async def test_logs_do_not_contain_messages_or_output(client, caplog):
    with caplog.at_level(logging.INFO, logger="starbuddy.learning"):
        r = await client.post("/internal/v1/model/route", json=body(), headers=auth(ZX))
    assert r.status_code == 200
    assert SECRET not in caplog.text and '{"points": []}' not in caplog.text and ZX not in caplog.text
    rec = json.loads(next(line for line in caplog.messages if '"model_route"' in line))
    assert rec["subject"] == "zhixing" and rec["task"] == "T2" and rec["status"] == 200


def test_settings_read_route_clients_and_require_distinct_tokens():
    base = {"LEARNING_ENV": "test", "LEARNING_SERVICE_TOKEN": CREDENTIAL, "LEARNING_DATABASE_URL": "postgresql://x"}
    s = Settings.from_env(base | {"LEARNING_ROUTE_CLIENT_ZHIXING_TOKEN": ZX})
    assert s.route_clients == {"zhixing": ZX}
    with pytest.raises(RuntimeError):
        Settings.from_env(base | {"LEARNING_ROUTE_CLIENT_ZHIXING_TOKEN": "short"})
    with pytest.raises(RuntimeError):
        Settings.from_env(base | {"LEARNING_ROUTE_CLIENT_ZHIXING_TOKEN": CREDENTIAL})


# ---------------------------------------------------------------- B06①：去重与“未核对”（specs/b06-route-meter-check 第三节第 3、4 条）
def counting_router() -> tuple[ModelRouter, list[int]]:
    calls = [0]

    async def ok(t, m, k):
        calls[0] += 1
        return ProviderReply(output=f'{{"n": {calls[0]}}}', usage=Usage(3, 4), reported_model=t.api_name)

    return make_router(ok), calls


def meter_value(outcome: str) -> float:
    return obs.REGISTRY.get_sample_value("starbuddy_model_route_meter_check_total", {"outcome": outcome}) or 0.0


def dedup_value(outcome: str) -> float:
    return obs.REGISTRY.get_sample_value("starbuddy_model_route_dedup_total", {"outcome": outcome}) or 0.0


async def test_same_key_same_content_is_replayed_without_calling_the_provider(caplog):
    router, calls = counting_router()
    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=router)
    b = body()
    d0 = dedup_value("dedup")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        first = await c.post("/internal/v1/model/route", json=b, headers=auth(ZX))
        # deadline_ms 不算请求内容：换了也是同一个请求
        with caplog.at_level(logging.INFO, logger="starbuddy.learning"):
            again = await c.post("/internal/v1/model/route", json=b | {"deadline_ms": 5000}, headers=auth(ZX))
    assert first.status_code == 200 and again.status_code == 200
    assert again.json() == first.json() and calls[0] == 1
    assert dedup_value("dedup") == d0 + 1
    rec = json.loads(next(line for line in caplog.messages if '"model_route"' in line))
    assert rec["replayed"] is True and b["usage_id"] not in caplog.text and b["idempotency_key"] not in caplog.text


async def test_same_key_different_content_is_rejected():
    router, calls = counting_router()
    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=router)
    b = body()
    c0 = dedup_value("conflict")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        assert (await c.post("/internal/v1/model/route", json=b, headers=auth(ZX))).status_code == 200
        for over in ({"messages": [{"role": "user", "content": "另一份合成作答"}]}, {"prompt_version": "0.1.1"}, {"data_class": "L1"}):
            r = await c.post("/internal/v1/model/route", json=b | over, headers=auth(ZX))
            assert r.status_code == 400, over
            p = r.json()
            assert p["code"] == "ROUTE_REJECTED" and p["detail"] == "ROUTE_IDEMPOTENCY_CONFLICT" and p["retryable"] is False
            assert internal_contract("1.0.0").validate("Problem", p) == []
    assert calls[0] == 1 and dedup_value("conflict") == c0 + 3


async def test_dedup_key_includes_subject_usage_and_key():
    router, calls = counting_router()
    app = create_app(settings(route_clients={"zhixing": ZX, "aya": AYA}), model_router=router)
    b = body()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        assert (await c.post("/internal/v1/model/route", json=b, headers=auth(ZX))).status_code == 200
        # 同一个 usage_id、另一个路由幂等键；同一个幂等键、另一个 usage_id；另一科（令牌绑定学科）：都是新请求
        for extra, tok in (({"idempotency_key": str(uuid.uuid4())}, ZX), ({"usage_id": str(uuid.uuid4())}, ZX),
                           ({"subject": "aya", "prompt_template": "aya-grade"}, AYA)):
            r = await c.post("/internal/v1/model/route", json=b | extra, headers=auth(tok))
            assert r.status_code == 200, (extra, r.text)
    assert calls[0] == 4


async def test_failures_are_not_cached():
    state = {"fail": True, "calls": 0}

    async def flaky(t, m, k):
        state["calls"] += 1
        if state["fail"]:
            raise ProviderError("server")
        return ProviderReply(output='{"points": []}', usage=Usage(3, 4), reported_model=t.api_name)

    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=make_router(flaky))
    b = body()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        assert (await c.post("/internal/v1/model/route", json=b, headers=auth(ZX))).status_code == 503
        state["fail"] = False
        n = state["calls"]
        r = await c.post("/internal/v1/model/route", json=b, headers=auth(ZX))
        assert r.status_code == 200 and state["calls"] > n


async def test_without_migration_0086_the_route_is_unchecked_and_allowed(caplog):
    # 测试不跑 lifespan、没有连接池：与 0086 未执行同一路径（照旧放行，指标记 unavailable，日志 note 写明）
    router, calls = counting_router()
    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=router)
    u0 = meter_value("unavailable")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        with caplog.at_level(logging.INFO, logger="starbuddy.learning"):
            r = await c.post("/internal/v1/model/route", json=body(), headers=auth(ZX))
    assert r.status_code == 200 and calls[0] == 1
    assert meter_value("unavailable") == u0 + 1
    rec = json.loads(next(line for line in caplog.messages if '"model_route"' in line))
    assert rec["note"] == "meter_unchecked"


async def test_concurrent_same_key_calls_the_provider_once():
    gate = asyncio.Event()
    calls = [0]

    async def slow(t, m, k):
        calls[0] += 1
        await gate.wait()
        return ProviderReply(output='{"points": []}', usage=Usage(3, 4), reported_model=t.api_name)

    app = create_app(settings(route_clients={"zhixing": ZX}), model_router=make_router(slow))
    b = body()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        tasks = [asyncio.create_task(c.post("/internal/v1/model/route", json=b, headers=auth(ZX))) for _ in range(3)]
        await asyncio.sleep(0.05)
        gate.set()
        rs = await asyncio.gather(*tasks)
    assert [r.status_code for r in rs] == [200, 200, 200] and calls[0] == 1


def test_dedup_cache_is_bounded_and_expires():
    now = [0.0]
    d = route_guard.RouteDedup(ttl=10, max_entries=3, clock=lambda: now[0])

    async def go():
        reqs = [parse_request(body(), "zhixing") for _ in range(4)]
        for r in reqs:
            await d.run(r, lambda: _ok())
        assert len(d) == 3  # 最旧的一条被淘汰
        out, replayed = await d.run(reqs[0], lambda: _ok({"fresh": True}))
        assert replayed is False and out == {"fresh": True}
        now[0] = 11.0
        out, replayed = await d.run(reqs[3], lambda: _ok({"after_ttl": True}))
        assert replayed is False and out == {"after_ttl": True}

    async def _ok(v=None):
        return v or {"output": "x"}

    asyncio.run(go())
