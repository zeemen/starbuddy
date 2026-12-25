"""再练提示（specs/t5-tutoring 第二节；迁移 0094）：库上端到端，一次性 Postgres。

沿用 test_practice_service 的合成地图、题目与假适配器（teach 照真实阿鸦的形状应答）。覆盖：
- 看到第几级，作答就报第几级；第 0 级与没给出的级别不算；高级提示后做对不闭环，KGE-04 排出 hint_followup；
- 少记不了：前端自报、跳级、换票据、换幂等键、落库失败、作答之后再要提示；同键重放等级不变；
- 只有数学再练能要；别的学生、别的学科、过期与伪造票据、复测票据一律拒绝；
- 适配器结果逐种不合格：不外露、不记等级；
- 复测不选看过提示的题，取题之后才看的如实上报；迁移 0094 没执行时要提示 501、作答照旧。
全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
import json
import uuid
from datetime import timedelta

import httpx
import pytest

from conftest import SESSION_CREDENTIAL
from learning.practice import store as P
from test_practice_service import (N1, OFFSET, Api, _validator, api, candidate_contract, capture_practice_service, due_entry,  # noqa: F401
                                   engine, make_api, new_student, no_forbidden, plock, ppg, ppools, reset_clock, student)
from test_retest_service import capture_retest, one_entry, open_api, reach_execute, RApi  # noqa: F401
from test_retest_service import engine as retest_engine

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")


async def ticket_of(api: Api, student: str) -> str:
    await api.grade(student, "SYNP-0001", "41")
    e = await due_entry(api, student)
    n = (await api.next(student, e["entry_id"])).json()
    assert n["item_ref"] == "aya:SYNP-0003" and n.get("hints", False) is api.svc.hints_ready
    _validator("NextReady").validate(n)
    return n["ticket"]


async def rows(admin, student) -> list[tuple]:
    async with admin.acquire() as c:
        return [tuple(r) for r in await c.fetch("""SELECT item_id::text, hint_level, shown FROM platform.practice_hint
                                                     WHERE student_id = $1::uuid ORDER BY created_at, id""", student)]


async def last_attempt(admin, student) -> tuple:
    async with admin.acquire() as c:
        return tuple(await c.fetchrow("""SELECT item_id::text, hint_level_used, evidence_kind FROM platform.attempt
                                          WHERE student_id = $1::uuid ORDER BY recorded_at DESC, attempt_id LIMIT 1""", student))


def code(r: httpx.Response, status: int) -> str:
    assert r.status_code == status, r.text
    return r.json()["code"]


# ---------- 逐级给、如实上报 ----------
@pytest.mark.parametrize("top,kind,closed", [(None, "independent", True), (0, "independent", True), (1, "hinted", False), (3, "hinted", False)])
async def test_answer_reports_highest_level_seen(api, ppools, student, top, kind, closed):
    _, admin = ppools
    tok, key, usage = await ticket_of(api, student), str(uuid.uuid4()), str(uuid.uuid4())
    for level in range(0 if top is None else top + 1):
        r = await api.hint(student, tok, level, key=key, usage=usage)
        assert r.status_code == 200, r.text
        assert r.json() == {"status": "given", "level": level, "next_level": level + 1 if level < 3 else None, "text": f"（合成）第 {level} 级提示"}
        _validator("HintResult").validate(r.json())
        no_forbidden(r.json())
    if top is not None:
        req = api.fakes.teach_requests[-1]
        assert (req["item_ref"], req["skill_node"], req["allowed_hint_level"]) == ("aya:SYNP-0003", "aya:K-SYNP-01", top)
        assert req["context"]["usage_id"] == usage and req["context"]["data_class"] == "L2" and "conversation" not in req
        keys = [q["context"]["idempotency_key"] for q in api.fakes.teach_requests]
        assert len(set(keys)) == len(keys) and key not in keys
    a = await api.answer(student, tok, "42", key=key, usage=usage)
    assert a.status_code == 200 and a.json()["verdict"] == "correct", a.text
    assert await last_attempt(admin, student) == ("SYNP-0003", top or 0, kind)
    assert (a.json()["entry"]["status"] == "closed") is closed
    # 同键重放：原结果，等级不变（指纹没变）
    again = await api.answer(student, tok, "42", key=key, usage=usage)
    assert again.status_code == 200 and again.headers["idempotent-replayed"] == "true" and again.json()["verdict"] == "correct"
    if top == 3:   # 高于 low_hint_max_level：不计入掌握，KGE-04 排 hint_followup
        async with admin.acquire() as c:
            assert await c.fetchval("""SELECT count(*) FROM platform.retest_task WHERE student_id = $1::uuid AND reason = 'hint_followup'
                                         AND status = 'open'""", student) == 1


async def test_review_seen_level_and_no_skipping(api, ppools, student):
    _, admin = ppools
    tok = await ticket_of(api, student)
    assert code(await api.hint(student, tok, 1), 409) == "HINT_SKIPPED"
    assert code(await api.hint(student, tok, 3), 409) == "HINT_SKIPPED"
    assert await rows(admin, student) == [] and "teach" not in api.fakes.calls
    for level in (0, 1, 1, 0):                                          # 重看不加行、不降级
        assert (await api.hint(student, tok, level)).json()["level"] == level
    assert await rows(admin, student) == [("SYNP-0003", 0, True), ("SYNP-0003", 1, True)]
    await api.answer(student, tok, "42")
    assert (await last_attempt(admin, student))[1] == 1


async def test_withheld_level_is_not_counted_but_next_is_open(api, ppools, student):
    _, admin = ppools
    api.fakes.hint_mode = "withheld_1"
    tok = await ticket_of(api, student)
    await api.hint(student, tok, 0)
    r = (await api.hint(student, tok, 1)).json()
    assert r == {"status": "withheld", "level": 1, "next_level": 2}
    _validator("HintResult").validate(r)
    a_key = str(uuid.uuid4())
    assert (await api.hint(student, tok, 2, key=a_key)).json()["status"] == "given"
    assert await rows(admin, student) == [("SYNP-0003", 0, True), ("SYNP-0003", 1, False), ("SYNP-0003", 2, True)]
    await api.answer(student, tok, "42", key=a_key)
    assert (await last_attempt(admin, student))[1] == 2


async def test_only_withheld_counts_as_independent(api, ppools, student):
    _, admin = ppools
    api.fakes.hint_mode = "withheld_1"
    tok = await ticket_of(api, student)
    for level in (0, 1):
        await api.hint(student, tok, level)
    await api.answer(student, tok, "42")
    assert await last_attempt(admin, student) == ("SYNP-0003", 0, "independent")


@pytest.mark.parametrize("mode,first", [("short", 2), ("not_found", 0)])
async def test_no_such_level(api, ppools, student, mode, first):
    """这道题没有更高一级（给回来的等级比要的低），或适配器确定地拒绝：none，不记等级，也不重复给低一级的原文。"""
    _, admin = ppools
    api.fakes.hint_mode = mode
    tok = await ticket_of(api, student)
    for level in range(first):
        await api.hint(student, tok, level)
    r = (await api.hint(student, tok, first)).json()
    assert r == {"status": "none", "level": first, "next_level": None}
    _validator("HintResult").validate(r)
    assert len(await rows(admin, student)) == first


@pytest.mark.parametrize("mode", ["over", "other_item", "blank", "two", "ref_with_level"])
async def test_bad_adapter_result_is_not_shown_and_not_recorded(api, ppools, student, mode):
    _, admin = ppools
    tok = await ticket_of(api, student)
    await api.hint(student, tok, 0)
    api.fakes.hint_mode = mode
    r = await api.hint(student, tok, 1)
    assert code(r, 502) == "ADAPTER_RESULT_REJECTED" and "合成" not in r.text
    assert await rows(admin, student) == [("SYNP-0003", 0, True)]


async def test_transient_failure_is_retryable_and_not_recorded(api, ppools, student):
    _, admin = ppools
    api.fakes.hint_mode = "busy"
    tok = await ticket_of(api, student)
    r = await api.hint(student, tok, 0)
    assert code(r, 503) == "UPSTREAM_UNAVAILABLE" and r.json()["retryable"] is True
    assert await rows(admin, student) == []


# ---------- 等级少记不了 ----------
async def test_write_failure_shows_nothing(api, monkeypatch, student):
    tok = await ticket_of(api, student)

    async def broken(*a, **kw):
        raise RuntimeError("synthetic write failure")
    monkeypatch.setattr(P, "insert_hint", broken)
    r = await api.hint(student, tok, 0)
    assert code(r, 500) == "INTERNAL" and "提示" not in r.text


async def test_new_ticket_or_key_does_not_reset_level(api, ppools, student):
    _, admin = ppools
    tok = await ticket_of(api, student)
    for level in (0, 1, 2):
        await api.hint(student, tok, level)
    e = await due_entry(api, student)
    OFFSET[0] = timedelta(minutes=30)
    n = (await api.next(student, e["entry_id"])).json()                  # 换一张票据：还是这道题
    assert n["item_ref"] == "aya:SYNP-0003" and n["ticket"] != tok
    assert (await api.hint(student, n["ticket"], 3)).json()["status"] == "given"      # 接着上次的等级往下给
    await api.answer(student, n["ticket"], "42")
    assert (await last_attempt(admin, student))[1] == 3


async def test_hints_on_other_items_do_not_count(api, ppools, student):
    _, admin = ppools
    tok = await ticket_of(api, student)
    await _see(admin, student, "SYNP-0011", 3)
    assert code(await api.hint(student, tok, 1), 409) == "HINT_SKIPPED"   # 别的题看到第几级，不影响这道题从头给
    await api.answer(student, tok, "42")
    assert await last_attempt(admin, student) == ("SYNP-0003", 0, "independent")


async def test_client_cannot_report_level(api, student):
    tok = await ticket_of(api, student)
    await api.hint(student, tok, 0)
    assert code(await api.answer(student, tok, "42", extra={"hint_level_used": 0}), 400) == "INVALID_REQUEST"


async def test_no_hint_after_answer_and_levels_restart(api, ppools, student):
    """作答之后：这张票据不再给提示；以后再出到同一道题，从第 0 级重新开始，旧提示不算进下一次作答。"""
    app_pool, admin = ppools
    tok, key = await ticket_of(api, student), str(uuid.uuid4())
    for level in (0, 1):
        await api.hint(student, tok, level, key=key)
    a = await api.answer(student, tok, "review", key=key)                 # 待复核：条目仍是 due
    assert a.json()["pending_review"] is True
    calls = api.fakes.calls["teach"]
    assert code(await api.hint(student, tok, 2, key=key), 409) == "TICKET_USED"
    assert code(await api.hint(student, tok, 2), 409) == "TICKET_USED"     # 换一个键也不行
    assert api.fakes.calls["teach"] == calls
    async with P.tx(app_pool) as conn:
        assert await P.hint_levels(conn, student, "aya", "SYNP-0003") == (-1, 0)
        assert await P.hinted_items(conn, student, "aya") == frozenset()


async def test_failed_answer_key_blocks_more_hints(api, ppools, student):
    """判分失败（键已用、没有作答）：不再给提示，同键重试时等级与第一次相同，拿得到结果。"""
    _, admin = ppools
    tok, key, usage = await ticket_of(api, student), str(uuid.uuid4()), str(uuid.uuid4())
    for level in (0, 1):
        await api.hint(student, tok, level, key=key, usage=usage)
    api.fakes.grade_mode = "bad"
    assert (await api.answer(student, tok, "42", key=key, usage=usage)).status_code >= 500
    assert code(await api.hint(student, tok, 2, key=key, usage=usage), 409) == "TICKET_USED"
    api.fakes.grade_mode = "ok"
    a = await api.answer(student, tok, "42", key=key, usage=usage)
    assert a.status_code == 200, a.text
    assert (await last_attempt(admin, student))[1] == 1


async def test_hint_and_answer_share_the_unit_lock(api, ppools, student):
    """判分进行中要提示：拿不到锁，503，不给原文。"""
    _, admin = ppools
    tok = await ticket_of(api, student)
    api.fakes.grade_delay = 0.6
    task = asyncio.create_task(api.answer(student, tok, "42"))
    for _ in range(100):
        await asyncio.sleep(0.02)
        if api.fakes.calls["grade"] >= 2:                                  # 第 1 次是 ticket_of 里做错的那道
            break
    assert code(await api.hint(student, tok, 0), 503) == "BUSY"
    assert (await task).status_code == 200 and await rows(admin, student) == []


# ---------- 谁能要 ----------
async def test_ticket_and_request_checks(api, ppools, student):
    _, admin = ppools
    tok = await ticket_of(api, student)
    other = await new_student(admin)
    assert code(await api.hint(other, tok, 0), 403) == "TICKET_INVALID"
    assert code(await api.hint(student, tok[:-2] + "xx", 0), 403) == "TICKET_INVALID"
    assert code(await api.hint(student, "rt1" + tok[3:], 0), 403) == "TICKET_INVALID"        # 复测票据的前缀
    for subject in ("zhixing", "wenli", "echo"):
        assert code(await api.hint(student, tok, 0, subject=subject), 400) == "SUBJECT_NOT_SUPPORTED"
    for level in (-1, 4, 1.0, "1", True, None):
        assert code(await api.hint(student, tok, level), 400) == "INVALID_REQUEST"
    for extra in ({"idempotency_key": "x"}, {"usage_id": "x"}, {"student_ref": "x"}, {"purpose": "retest"}):
        assert code(await api.hint(student, tok, 0, extra=extra), 400) == "INVALID_REQUEST"
    r = await api.c.post("/internal/v1/practice/hint", json={}, headers={"authorization": "Bearer synthetic-wrong"})
    assert code(r, 401) == "UNAUTHENTICATED"
    OFFSET[0] = timedelta(minutes=61)
    assert code(await api.hint(student, tok, 0), 410) == "TICKET_EXPIRED"
    assert await rows(admin, student) == [] and "teach" not in api.fakes.calls


async def test_round_must_be_open(api, ppools, student):
    tok = await ticket_of(api, student)
    await api.grade(student, "SYNP-0004", "42")                           # 别的入口独立做对：条目已闭环
    assert code(await api.hint(student, tok, 0), 409) == "PRACTICE_NOT_DUE"
    assert "teach" not in api.fakes.calls


async def test_item_without_skill_node(api, ppools, student):
    _, admin = ppools
    tok = await ticket_of(api, student)
    async with admin.acquire() as c:
        await c.execute("UPDATE platform.item SET skill_local_id = NULL WHERE item_id = 'SYNP-0003'")
    try:
        e = await due_entry(api, student)
        assert "hints" not in (await api.next(student, e["entry_id"])).json()
        assert code(await api.hint(student, tok, 0), 422) == "CONTENT_NOT_REGISTERED"
    finally:
        async with admin.acquire() as c:
            await c.execute("UPDATE platform.item SET skill_local_id = 'K-SYNP-01' WHERE item_id = 'SYNP-0003'")


async def test_only_math_is_hintable(api, monkeypatch, student):
    assert await api.svc.hintable("aya", "SYNP-0003") is True

    async def registered(*a, **kw):
        return "K-SYNP-01"
    monkeypatch.setattr(P, "item_skill", registered)
    assert await api.svc.hintable("zhixing", "SYNP-0003") is False


async def test_migration_missing_keeps_practice_working(ppools, plock, monkeypatch, student):
    """迁移 0094 没执行（表不在）：要提示 501，再练照旧，作答报 0，一次也不查这张表。"""
    import learning.app as app_module
    app_pool, admin = ppools
    monkeypatch.setattr(app_module, "HINTS_TABLE_SQL", "SELECT false")
    app, fakes = await make_api(app_pool, plock, mastery=engine(app_pool))
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
            c.headers["authorization"] = f"Bearer {SESSION_CREDENTIAL}"
            a = Api(c, fakes, app)
            tok = await ticket_of(a, student)
            assert code(await a.hint(student, tok, 0), 501) == "HINT_UNAVAILABLE"

            async def boom(*args, **kw):
                raise AssertionError("must not read platform.practice_hint")
            monkeypatch.setattr(P, "hint_levels", boom)
            monkeypatch.setattr(P, "hinted_items", boom)
            assert (await a.answer(student, tok, "42")).json()["verdict"] == "correct"
    assert (await last_attempt(admin, student))[1] == 0


async def test_log_has_no_student_or_text(api, caplog, student):
    tok = await ticket_of(api, student)
    with caplog.at_level("INFO", logger="starbuddy.learning.practice"):
        await api.hint(student, tok, 0)
    lines = [r.getMessage() for r in caplog.records]
    assert any(json.loads(x).get("event") == "practice_hint" for x in lines)
    assert not any(student in x or "合成" in x or "SYNP" in x for x in lines)


# ---------- 复测 ----------
@pytest.fixture
async def rapi(ppools, plock):
    app_pool, _ = ppools
    app, fakes = await open_api(app_pool, plock, eng=retest_engine(app_pool))
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
            c.headers["authorization"] = f"Bearer {SESSION_CREDENTIAL}"
            yield RApi(c, fakes, None)


async def _see(admin, student: str, item: str, level: int, shown: bool = True) -> None:
    async with admin.acquire() as c:
        await c.execute("INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, shown) VALUES ($1::uuid, 'aya', $2, $3, $4)",
                        student, item, level, shown)


async def test_retest_skips_hinted_items(rapi, ppools, student):
    _, admin = ppools
    await reach_execute(rapi, student)
    e = await one_entry(rapi, student)
    first = (await rapi.next(student, e["entry_id"])).json()["item_ref"].split(":")[1]
    await _see(admin, student, first, 1, shown=False)                     # 没给出原文的不算看过
    assert (await rapi.next(student, e["entry_id"])).json()["item_ref"] == f"aya:{first}"
    await _see(admin, student, first, 2)
    second = (await rapi.next(student, e["entry_id"])).json()["item_ref"]
    assert second != f"aya:{first}"
    # 列表页的可用性用同一套排除：全部候选都看过提示时这一条不可用
    for item in ("SYNP-0001", "SYNP-0002", "SYNP-0005", "SYNP-0011"):
        await _see(admin, student, item, 1)
    assert (await one_entry(rapi, student))["status"] == "unavailable"


async def test_retest_reports_hint_seen_after_ticket(rapi, ppools, student):
    _, admin = ppools
    await reach_execute(rapi, student)
    e = await one_entry(rapi, student)
    n = (await rapi.next(student, e["entry_id"])).json()
    item = n["item_ref"].split(":")[1]
    await _see(admin, student, item, 2)
    key, usage = str(uuid.uuid4()), str(uuid.uuid4())
    a = await rapi.answer(student, n["ticket"], "42", key=key, usage=usage)
    assert a.status_code == 200, a.text
    assert (await last_attempt(admin, student))[:2] == (item, 2)
    again = await rapi.answer(student, n["ticket"], "42", key=key, usage=usage)
    assert again.status_code == 200 and again.headers["idempotent-replayed"] == "true"
