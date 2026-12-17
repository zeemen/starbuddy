"""模型路由接口调模型前的计量核对（specs/b06-route-meter-check 第三节第 2 条；迁移 0086 platform.route_meter_check），用真实测试库。

计量记录由超级用户池代建（conftest 的 meter_row，BFF 的那一步）；核对本身是学习服务角色调真实函数。全部合成数据（规则 8）。
"""
from __future__ import annotations

import uuid

import httpx
import pytest

from learning import obs, route_guard
from learning.app import create_app
from learning.model_router import DEFAULT_PATH, FakeProvider, MemorySink, ModelRouter, ProviderReply, Usage, load

from conftest import meter_row, settings

ZX = "synthetic-zhixing-route-client-token-0001"
pytestmark = pytest.mark.real_meter


def body(usage_id: str) -> dict:
    return {"task": "T2", "data_class": "L2", "subject": "zhixing", "prompt_template": "zhixing-m3-grade", "prompt_version": "0.1.0",
            "messages": [{"role": "user", "content": "合成作答"}], "usage_id": usage_id, "idempotency_key": str(uuid.uuid4())}


def meter_value(outcome: str) -> float:
    return obs.REGISTRY.get_sample_value("starbuddy_model_route_meter_check_total", {"outcome": outcome}) or 0.0


@pytest.fixture
async def route(pools):
    app_pool, _ = pools
    calls = [0]

    async def ok(t, m, k):
        calls[0] += 1
        return ProviderReply(output='{"points": []}', usage=Usage(3, 4), reported_model=t.api_name)

    cfg = load(DEFAULT_PATH, "test")
    router = ModelRouter(cfg, {v: FakeProvider(cfg.vendors[v], ok) for v in cfg.vendors}, sink=MemorySink())
    app = create_app(settings(route_clients={"zhixing": ZX}), pool=app_pool, model_router=router)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
            async def post(usage_id: str) -> httpx.Response:
                return await c.post("/internal/v1/model/route", json=body(usage_id),
                                    headers={"authorization": f"Bearer {ZX}", "content-type": "application/json"})
            post.calls = calls  # type: ignore[attr-defined]
            yield post


async def test_function_is_available_to_the_learning_role(pools):
    app_pool, _ = pools
    assert await route_guard.available(app_pool) is True
    assert await route_guard.available(None) is False


@pytest.mark.parametrize("state", ["reserved", "settled", "expired", "counted"])
async def test_live_records_are_allowed(route, pools, student, state):
    _, admin = pools
    u = str(uuid.uuid4())
    await meter_row(admin, usage_id=u, key=str(uuid.uuid4()), student=student, state=state)
    a0 = meter_value("allowed")
    r = await route(u)
    assert r.status_code == 200, r.text
    assert route.calls[0] == 1 and meter_value("allowed") == a0 + 1


async def test_released_and_missing_records_are_rejected_without_calling_the_provider(route, pools, student):
    _, admin = pools
    released = str(uuid.uuid4())
    await meter_row(admin, usage_id=released, key=str(uuid.uuid4()), student=student, state="released")
    r0 = meter_value("refused")
    for u in (released, str(uuid.uuid4())):
        r = await route(u)
        assert r.status_code == 400, r.text
        p = r.json()
        assert p["code"] == "ROUTE_REJECTED" and p["detail"] == "ROUTE_METER_NOT_LIVE" and p["retryable"] is False
    assert route.calls[0] == 0 and meter_value("refused") == r0 + 2


async def test_records_older_than_the_window_are_rejected(route, pools, student):
    _, admin = pools
    u = str(uuid.uuid4())
    async with admin.acquire() as c:
        await c.execute("INSERT INTO platform.practice_log (usage_id, idempotency_key, student_id, occurred_at)"
                        " VALUES ($1::uuid, $2, $3::uuid, platform.meter_now() - interval '61 minutes')", u, str(uuid.uuid4()), student)
    r = await route(u)
    assert r.status_code == 400 and r.json()["detail"] == "ROUTE_METER_NOT_LIVE"
    assert route.calls[0] == 0


async def test_missing_function_falls_back_to_unchecked_without_restart(route, pools, student):
    """0086 未执行或已回滚：照旧放行、记 unavailable；函数回来后不用重启就恢复核对（spec 第五节 #5）"""
    _, admin = pools
    u0 = meter_value("unavailable")
    async with admin.acquire() as c:
        await c.execute("ALTER FUNCTION platform.route_meter_check(uuid) RENAME TO route_meter_check_off")
    try:
        r = await route(str(uuid.uuid4()))
        assert r.status_code == 200, r.text
        assert meter_value("unavailable") == u0 + 1 and route.calls[0] == 1
    finally:
        async with admin.acquire() as c:
            await c.execute("ALTER FUNCTION platform.route_meter_check_off(uuid) RENAME TO route_meter_check")
    r = await route(str(uuid.uuid4()))
    assert r.status_code == 400 and r.json()["detail"] == "ROUTE_METER_NOT_LIVE" and route.calls[0] == 1
