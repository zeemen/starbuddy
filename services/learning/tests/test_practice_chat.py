"""讲题对话（specs/t5-tutoring 第三节）：库上端到端，一次性 Postgres；适配器是假的，不调任何模型。

覆盖：什么时候能聊（提示要到头、提交后没做对）、发给适配器的请求、五种结果、等级先记后给、同键重试请求不变、
开关与各种拒绝、日志不带原文。全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import uuid
from datetime import timedelta

import httpx
import pytest

from conftest import SESSION_CREDENTIAL
from learning.config import Settings
from learning.practice import chat as C
from learning.practice import store as P
from test_practice_hint import code, last_attempt, rows, ticket_of
from test_route_listener import _staging_env
from test_practice_service import (OFFSET, Api, _validator, candidate_contract, capture_practice_service, due_entry, engine,  # noqa: F401
                                   make_api, new_student, plock, ppg, ppools, reset_clock, student)

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")
SAID, SAYS = "（合成）我不知道第一步做什么", "（合成）先把已知条件圈出来。哪一个还没用到？"
MODEL = "model:synthetic-stub/fake-tutor@2026-12-01"


class Teach:
    """照真实阿鸦应答：不带 conversation 是提示阶梯（这道题只有 0、1 两级），带了就是对话。"""
    def __init__(self, fakes) -> None:
        self.fakes, self.chats, self.probes = fakes, [], []
        self.version, self.text, self.referral, self.levels, self.http, self.seg = MODEL, SAYS, False, 2, None, None
        fakes.teach = self

    def __call__(self, body: dict) -> httpx.Response:
        base = {"contract_version": "1.1.0", "evidence_ids": [], "confidence": 1, "semantics": "formal",
                "source_version": "algo:aya-hint-ladder@0.1.0;items:syn-practice@0.0.1", "human_review_required": False}
        if "conversation" not in body:
            self.probes.append(body)
            used = min(body["allowed_hint_level"], self.levels - 1)
            return self._ok(base, "algo:aya-hint-ladder@0.1.0", {"type": "text", "text": f"（合成）第 {used} 级提示"}, used, False)
        self.chats.append(body)
        if self.http is not None:
            return self.http
        return self._ok(base, self.version, self.seg or {"type": "text", "text": self.text}, body["allowed_hint_level"], self.referral)

    @staticmethod
    def _ok(base, version, seg, used, referral):
        return httpx.Response(200, json={**base, "model_version": version, "result": {
            "segments": [seg], "hint_level_used": used, "referral_triggered": referral, "ai_disclosure_shown": False}})


class Chat(Api):
    async def chat(self, student, ticket, message=SAID, *, answer_key=None, history=(), key=None, usage=None, subject="aya", extra=None):
        body = {"student_ref": student, "subject": subject, "ticket": ticket, "answer_key": answer_key or str(uuid.uuid4()),
                "message": message, "history": list(history), "idempotency_key": key or str(uuid.uuid4()), "usage_id": usage or str(uuid.uuid4())}
        return await self.c.post("/internal/v1/practice/chat", json={**body, **(extra or {})})


@pytest.fixture
async def api(ppools, plock):
    app, fakes = await make_api(ppools[0], plock, mastery=engine(ppools[0]), practice_chat=True)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
            c.headers["authorization"] = f"Bearer {SESSION_CREDENTIAL}"
            yield Chat(c, fakes, app)


async def exhausted(api, student) -> tuple[str, str, Teach]:
    """看完这道题的全部提示（0、1 两级），还没作答"""
    tok, akey, t = await ticket_of(api, student), str(uuid.uuid4()), Teach(api.fakes)
    for level in (0, 1):
        assert (await api.hint(student, tok, level, key=akey)).json()["status"] == "given"
    t.probes.clear()
    return tok, akey, t


async def test_after_all_hints_then_solo_correct_is_not_independent(api, ppools, student):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    history = [{"role": "student", "text": "（合成）这题怎么下手"}, {"role": "tutor", "text": "（合成）先读题。"}]
    r = await api.chat(student, tok, answer_key=akey, history=history, key=key, usage=usage)
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "reply", "text": SAYS}
    _validator("ChatResult").validate(r.json())
    q = t.chats[0]
    assert (q["mode"], q["item_ref"], q["skill_node"], q["allowed_hint_level"], q["answer_submitted"]) == ("hint", "aya:SYNP-0003", "aya:K-SYNP-01", 3, False)
    assert (q["context"]["usage_id"], q["context"]["idempotency_key"], q["context"]["data_class"]) == (usage, key, "L2")
    assert q["persona"] == {"persona_id": "aya", "prompt_version": "1.1.0"}
    assert [(x["role"], x["content"]) for x in q["conversation"]] == [*((h["role"], h["text"]) for h in history), ("student", SAID)]
    assert await rows(admin, student) == [("SYNP-0003", 0, True), ("SYNP-0003", 1, True), ("SYNP-0003", 3, True)]
    assert (await api.answer(student, tok, "42", key=akey)).json()["verdict"] == "correct"
    assert await last_attempt(admin, student) == ("SYNP-0003", 3, "hinted")


async def test_retry_with_same_key_sends_identical_request_and_level_is_written_once(api, ppools, student):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    key, usage = str(uuid.uuid4()), str(uuid.uuid4())
    for _ in range(2):
        assert (await api.chat(student, tok, answer_key=akey, key=key, usage=usage)).status_code == 200
    a, b = ({**q, "context": {k: v for k, v in q["context"].items() if k != "request_id"}} for q in t.chats)
    assert a == b
    assert [r[1] for r in await rows(admin, student)] == [0, 1, 3]
    # 第一轮之前探一次还有没有下一级；探测用的键与学生真要那一级时的键不同
    assert len(t.probes) == 1
    from learning.practice import answer as A
    assert t.probes[0]["context"]["idempotency_key"] not in {A.v4_shaped(f"{akey}|hint|SYNP-0003|{n}") for n in range(4)}


async def test_hints_first(api, ppools, student):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    t.levels = 4                                                      # 其实还有第 2 级
    assert code(await api.chat(student, tok, answer_key=akey), 409) == "HINT_FIRST"
    assert t.chats == [] and [r[1] for r in await rows(admin, student)] == [0, 1]
    other = await new_student(admin)
    tok2 = await ticket_of_with(api, other, t)
    assert code(await api.chat(other, tok2), 409) == "HINT_FIRST"      # 一级都没看


async def ticket_of_with(api, student, t) -> str:
    tok = await ticket_of(api, student)
    api.fakes.teach = t
    return tok


@pytest.mark.parametrize("answer,ok", [("41", True), ("42", False), ("review", False)])
async def test_after_submission_only_when_not_correct(api, ppools, student, answer, ok):
    """提交后：判错能聊、告诉适配器已提交；判对、待复核都不能聊"""
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    assert (await api.answer(student, tok, answer, key=akey)).status_code == 200
    r = await api.chat(student, tok, answer_key=akey)
    if not ok:
        assert code(r, 409) == "CHAT_NOT_ALLOWED" and t.chats == []
        return
    assert r.json()["status"] == "reply"
    assert (t.chats[0]["answer_submitted"], t.chats[0]["allowed_hint_level"]) == (True, 1)   # 作答时看过第 1 级
    assert len(t.probes) == 0
    async with admin.acquire() as c:                                                        # 已写的作答不改
        assert await c.fetchval("SELECT hint_level_used FROM platform.attempt WHERE student_id = $1::uuid AND item_id = 'SYNP-0003'", student) == 1
    # 换一个作答键：不能装成没提交过
    assert code(await api.chat(student, tok), 409) in ("TICKET_USED", "PRACTICE_NOT_DUE")


async def test_failed_or_foreign_answer_key(api, ppools, student):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    api.fakes.grade_mode = "bad"
    assert (await api.answer(student, tok, "41", key=akey)).status_code >= 500
    assert code(await api.chat(student, tok, answer_key=akey), 409) == "CHAT_NOT_ALLOWED"      # 判分没成：没有结论
    api.fakes.grade_mode = "ok"
    other = await new_student(admin)
    tok2, key2 = await ticket_of_with(api, other, t), str(uuid.uuid4())
    assert (await api.answer(other, tok2, "41", key=key2)).json()["verdict"] == "incorrect"
    assert code(await api.chat(student, tok, answer_key=key2), 409) == "CHAT_NOT_ALLOWED"      # 别的学生的键
    assert t.chats == []


@pytest.mark.parametrize("version,referral,status", [
    ("algo:aya-chat-blocked@0.1.0", False, "blocked"), ("algo:aya-chat-unavailable@0.1.0", False, "unavailable"),
    ("algo:aya-chat-referral@0.1.0", True, "referral")])
async def test_fixed_lines_do_not_count_as_hint(api, ppools, student, version, referral, status):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    t.version, t.referral = version, referral
    r = (await api.chat(student, tok, answer_key=akey)).json()
    assert r == {"status": status, "text": SAYS}
    _validator("ChatResult").validate(r)
    assert [x[1] for x in await rows(admin, student)] == [0, 1]
    want = [("practice_chat", 1, None)] if status == "referral" else []   # 只有转介留记录（迁移 0095）
    assert [tuple(x) for x in await admin.fetch("SELECT source, times, taken_by FROM platform.referral_notice WHERE student_id = $1", student)] == want


async def test_referral_line_is_shown_even_when_record_fails(api, student, monkeypatch, caplog):
    """库慢或迁移没执行：学生得到的一字不变，日志只有入口与错误类别"""
    from learning import referral
    tok, akey, t = await exhausted(api, student)
    t.version, t.referral = "algo:aya-chat-referral@0.1.0", True

    @contextlib.asynccontextmanager
    async def slow(pool):
        await asyncio.sleep(5)
        yield

    @contextlib.asynccontextmanager
    async def broken(pool):
        raise RuntimeError(f"function does not exist for {student}")
        yield

    monkeypatch.setattr(referral, "TIMEOUT", 0.05)
    for fake, kind in ((slow, "timeout"), (broken, "RuntimeError")):
        caplog.clear()
        monkeypatch.setattr(referral, "learning_tx", fake)
        r = await api.chat(student, tok, answer_key=akey)
        assert (r.status_code, r.json()) == (200, {"status": "referral", "text": SAYS})
        got = [json.loads(x.getMessage()) for x in caplog.records if x.name == "starbuddy.learning.referral"]
        assert got == [{"event": "referral_record_failed", "method": "practice_chat", "error_class": kind}]
        assert str(student) not in caplog.text and SAID not in caplog.text


@pytest.mark.parametrize("over,status,want", [
    ({"version": "algo:aya-hint-ladder@0.1.0"}, 501, "CHAT_UNAVAILABLE"),                 # 适配器没配模型路由
    ({"version": "algo:something-else@0.1.0"}, 502, "ADAPTER_RESULT_REJECTED"),
    ({"referral": True}, 502, "ADAPTER_RESULT_REJECTED"),                                 # 标了转介却是模型的话
    ({"version": "algo:aya-chat-referral@0.1.0"}, 502, "ADAPTER_RESULT_REJECTED"),        # 转介却没标
    ({"text": "  "}, 502, "ADAPTER_RESULT_REJECTED"),
    ({"seg": {"type": "item_ref", "item_ref": "aya:SYNP-0003"}}, 502, "ADAPTER_RESULT_REJECTED"),
    ({"http": httpx.Response(422, json={"code": "MODE_NOT_SUPPORTED", "retryable": False})}, 422, "CHAT_NOT_SUPPORTED"),
    ({"http": httpx.Response(503, json={"code": "BUSY", "retryable": True})}, 503, "UPSTREAM_UNAVAILABLE"),
    ({"http": httpx.Response(200, content=b"not json")}, 503, "UPSTREAM_UNAVAILABLE")])
async def test_bad_results_are_not_shown_and_not_recorded(api, ppools, student, over, status, want):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    for k, v in over.items():
        setattr(t, k, v)
    r = await api.chat(student, tok, answer_key=akey)
    assert code(r, status) == want and SAYS not in r.text and "合成" not in r.text
    assert [x[1] for x in await rows(admin, student)] == [0, 1]


async def test_level_write_failure_shows_nothing(api, monkeypatch, student):
    tok, akey, _ = await exhausted(api, student)

    async def broken(*a, **kw):
        raise RuntimeError("synthetic write failure")
    monkeypatch.setattr(P, "insert_hint", broken)
    r = await api.chat(student, tok, answer_key=akey)
    assert code(r, 500) == "INTERNAL" and SAYS not in r.text


async def test_request_checks(api, ppools, student):
    _, admin = ppools
    tok, akey, t = await exhausted(api, student)
    s, u = {"role": "student", "text": "问"}, {"role": "tutor", "text": "答"}
    assert (await api.chat(student, tok, "😀" * 200, answer_key=akey, history=[s, u] * 3)).status_code == 200    # 按字符计
    n = len(t.chats)
    for message in ("", "  ", "字" * 201):
        assert code(await api.chat(student, tok, message, answer_key=akey), 400) == "INVALID_REQUEST"
    for history in ([s], [u, s], [s, s], [s, u] * 4, [{**s, "x": 1}, u], [{"role": "student", "text": " "}, u], [s, {"role": "tutor", "text": "字" * 401}],
                    [{"role": "student", "text": "字" * 201}, u], [s, {"role": "tutor", "text": 1}], ["x", "y"]):
        assert code(await api.chat(student, tok, answer_key=akey, history=history), 400) == "INVALID_REQUEST"
    for extra in ({"history": None}, {"message": 1}, {"idempotency_key": "x"}, {"answer_key": "x"}, {"usage_id": "x"}, {"idempotency_key": akey}, {"verdict": "incorrect"}):
        assert code(await api.chat(student, tok, answer_key=akey, extra=extra), 400) == "INVALID_REQUEST"
    for subject in ("zhixing", "wenli", "echo"):
        assert code(await api.chat(student, tok, answer_key=akey, subject=subject), 400) == "SUBJECT_NOT_SUPPORTED"
    assert code(await api.chat(await new_student(admin), tok, answer_key=akey), 403) == "TICKET_INVALID"
    assert code(await api.chat(student, "rt1" + tok[3:], answer_key=akey), 403) == "TICKET_INVALID"
    r = await api.c.post("/internal/v1/practice/chat", json={}, headers={"authorization": "Bearer synthetic-wrong"})
    assert code(r, 401) == "UNAUTHENTICATED"
    OFFSET[0] = timedelta(minutes=61)
    assert code(await api.chat(student, tok, answer_key=akey), 410) == "TICKET_EXPIRED"
    assert len(t.chats) == n


async def test_next_says_chat_only_when_enabled(api, student):
    await api.grade(student, "SYNP-0001", "41")
    e = await due_entry(api, student)
    n = (await api.next(student, e["entry_id"])).json()
    assert n["chat"] is True and n["hints"] is True
    _validator("NextReady").validate(n)
    api.svc.chat_enabled = False
    n = (await api.next(student, e["entry_id"])).json()
    assert "chat" not in n and n["hints"] is True
    assert code(await api.chat(student, n["ticket"]), 501) == "CHAT_UNAVAILABLE"
    api.svc.chat_enabled, api.svc.hints_ready = True, False           # 没有提示表就没法记等级：不能聊
    assert "chat" not in (await api.next(student, e["entry_id"])).json()
    assert code(await api.chat(student, n["ticket"]), 501) == "CHAT_UNAVAILABLE"


async def test_log_has_no_student_or_text(api, caplog, student):
    tok, akey, _ = await exhausted(api, student)
    with caplog.at_level("INFO", logger="starbuddy.learning.practice"):
        await api.chat(student, tok, answer_key=akey)
    lines = [r.getMessage() for r in caplog.records]
    assert any(json.loads(x).get("event") == "practice_chat" and json.loads(x)["status"] == "reply" for x in lines)
    assert not any(student in x or "合成" in x or "SYNP" in x for x in lines)


def test_switch_is_dev_test_only():
    base = {"LEARNING_ENV": "test", "LEARNING_DATABASE_URL": "postgresql://synthetic.invalid/x", "LEARNING_SERVICE_TOKEN": "s" * 40}
    assert Settings.from_env(base).practice_chat is False
    assert Settings.from_env({**base, "LEARNING_PRACTICE_CHAT": "0"}).practice_chat is False
    assert Settings.from_env({**base, "LEARNING_PRACTICE_CHAT": "1"}).practice_chat is True
    with pytest.raises(RuntimeError, match="LEARNING_PRACTICE_CHAT"):
        Settings.from_env({**base, "LEARNING_PRACTICE_CHAT": "true"})
    # 对话 Prompt 还是草稿：staging 设了就拒绝启动（改成 active 时连同这条一起改）
    assert Settings.from_env(_staging_env()).practice_chat is False
    with pytest.raises(RuntimeError, match="LEARNING_PRACTICE_CHAT=1 只收 dev / test"):
        Settings.from_env(_staging_env(LEARNING_PRACTICE_CHAT="1"))


def test_timeout_leaves_room_for_the_adapter():
    """适配器等模型 9.5 秒后自己应答“暂时用不了”；这里的上限必须更大，否则先超时"""
    import re
    from pathlib import Path
    src = (Path(__file__).resolve().parents[3] / "adapters/aya/src/route-client.ts").read_text(encoding="utf-8")
    assert int(re.search(r"DEFAULT_CLIENT_TIMEOUT_MS = ([\d_]+)", src).group(1).replace("_", "")) / 1000 + 1 < C.TIMEOUT
