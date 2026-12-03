"""道法诊断会话（specs/zhixing-diagnosis-session PR 1）：库上端到端与服务层校验。

学习服务（合成题面 + 道法合成夹具）→ 知行适配器（真实 HTTP 进程）→ 学习服务内部模型路由接口（假供应商）→ 平台库。
- 开始 → 作答到结束：覆盖式选题、每步判分带规则 3 的五个字段、会话记下道法的算法版本与参数；
- 作答只收 {text}：空白、超长、选择题形状、带 work 一律 422，不调适配器、不落库；
- 其他学科 400 SUBJECT_NOT_SUPPORTED；阿鸦的路径不受影响（tests/test_diagnosis_session.py 不改，照跑）。
没有 node 或没装知行依赖时跳过（LEARNING_TEST_STRICT=1 时失败）。全部合成数据（规则 8）。
"""
from __future__ import annotations

import dataclasses
import uuid
from datetime import datetime, timezone

import httpx
import pytest

from conftest import SESSION_CREDENTIAL
from conftest import settings as make_settings
from learning.app import create_app
from learning.config import AdapterTarget
from learning.diagnosis.engine import COVER_ALGORITHM_VERSION, Done, outcome_of, trace_cover
from learning.diagnosis.profiles import ZHIXING
from learning.diagnosis.source import DAOFA_FIXTURE, FixtureSource, load_fixture
from learning.practice import config as practice_config
from learning.practice import queue as Q
from learning.practice import store as practice_store
from test_e2e_zhixing import ANSWER, ZX_ADAPTER, route_endpoint, zhixing_adapter  # noqa: F401  （模块级夹具）

SRC = FixtureSource("test", load_fixture(str(DAOFA_FIXTURE)))
NODE_OF = {it["item_id"]: it["node_id"] for it in SRC.doc["items"]}


@pytest.fixture(autouse=True)
def _no_candidate_switch(monkeypatch):
    monkeypatch.delenv("STARBUDDY_ALLOW_CANDIDATE_CONTRACT", raising=False)


@pytest.fixture
async def zapi(pools, zhixing_adapter):  # noqa: F811
    app_pool, _ = pools
    s = make_settings(adapters={"zhixing": AdapterTarget(zhixing_adapter[0], ZX_ADAPTER)}, diagnosis_presenter="synthetic")
    app = create_app(s, pool=app_pool)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test", timeout=60) as c:
            c.headers["authorization"] = f"Bearer {SESSION_CREDENTIAL}"
            yield c


async def start(api, student: str, subject: str = "zhixing") -> httpx.Response:
    return await api.post("/internal/v1/diagnosis/sessions", json={
        "student_ref": student, "subject": subject, "usage_id": str(uuid.uuid4()), "idempotency_key": str(uuid.uuid4())})


async def view(api, sid: str, student: str) -> dict:
    r = await api.get(f"/internal/v1/diagnosis/sessions/{sid}", headers={"x-student-ref": student})
    assert r.status_code == 200, r.text
    return r.json()


async def answer(api, sid: str, student: str, seq: int, ans: object, **extra) -> httpx.Response:
    return await api.post(f"/internal/v1/diagnosis/sessions/{sid}/answer", json={
        "student_ref": student, "seq": seq, "answer": ans, "elapsed_sec": 60, "idempotency_key": str(uuid.uuid4()), **extra})


async def counts(admin, student: str) -> dict:
    async with admin.acquire() as c:
        return dict(await c.fetchrow(
            """SELECT (SELECT count(*) FROM platform.evidence_event WHERE student_id = $1::uuid) AS evidence,
                      (SELECT count(*) FROM platform.attempt WHERE student_id = $1::uuid) AS attempts,
                      (SELECT count(*) FROM platform.grade_result WHERE student_id = $1::uuid) AS grades""", student))


async def test_zhixing_session_start_to_finish(zapi, pools, student, route_endpoint):  # noqa: F811
    _, admin = pools
    r = await start(zapi, student)
    assert r.status_code == 201, r.text
    sid = r.json()["session_id"]
    seen = []
    for _ in range(20):
        v = await view(zapi, sid, student)
        if v["status"] == "finished":
            break
        step = v["step"]
        assert step["kind"] == "adaptive" and step["subject"] == "zhixing"
        assert step["item"]["format"] == "text" and step["item"]["max_length"] == 4000 and "options" not in step["item"]
        seen.append(step["item_id"])
        a = await answer(zapi, sid, student, step["seq"], {"text": ANSWER})
        assert a.status_code == 200, a.text
    else:
        raise AssertionError("did not finish")
    # 视图：没有对错、断点、节点（规则 11）；道法会话不出过程题
    assert v["step"] is None and v["process_tasks"] is False and v["item_limit"] == 8 and v["time_budget_sec"] == 2100
    async with admin.acquire() as c:
        s = await c.fetchrow("""SELECT algorithm_version::text, item_count, item_limit, time_budget_sec, subject::text
                                  FROM platform.diagnosis_session WHERE id = $1::uuid""", sid)
        rows = await c.fetch("""SELECT st.kind, st.node_id, st.item_id, st.reason_code AS reason, st.status, g.verdict, g.evidence_ids::text[] AS ev,
                                       g.confidence, g.source_version, g.model_version::text, g.human_review_required,
                                       g.rubric_version::text, a.channel, e.evidence_level
                                  FROM platform.diagnosis_step st
                                  LEFT JOIN platform.grade_result g ON g.id = st.grade_result_id
                                  LEFT JOIN platform.attempt a ON a.attempt_id = g.attempt_id
                                  LEFT JOIN platform.evidence_event e ON e.evidence_id = a.response_evidence_id
                                 WHERE st.session_id = $1::uuid ORDER BY st.seq""", sid)
    assert s["subject"] == "zhixing" and s["algorithm_version"] == COVER_ALGORITHM_VERSION == ZHIXING.algorithm_version
    assert (s["item_limit"], s["time_budget_sec"]) == (8, 2100)
    # 选题与纯函数一致（同一规则、同一判分结果）
    done = [Done(x["kind"], x["node_id"], x["item_id"], x["reason"], x["status"],
                 outcome_of(x["verdict"]) if x["status"] == "answered" else None, 60 if x["status"] == "answered" else 0) for x in rows]
    t = trace_cover(SRC, 9, done, ZHIXING.params)
    assert t.finished and t.break_points == []
    assert {x["node_id"] for x in rows} <= set(SRC.targets(9))
    assert [x["item_id"] for x in rows if x["status"] == "answered"] == seen
    assert any(x["reason"] == "no_item" and x["item_id"] is None for x in rows)
    answered = [x for x in rows if x["status"] == "answered"]
    assert s["item_count"] == len(answered)
    # 规则 3：每步判分带 evidence_ids、confidence、source_version、model_version、human_review_required；Rubric 是知行合成包
    for x in answered:
        assert x["ev"] and x["confidence"] is not None and x["source_version"] and x["model_version"]
        assert x["human_review_required"] is True and x["rubric_version"] == ZHIXING.rubric_version
        assert x["channel"] == "keypad" and x["evidence_level"] in ("A", "B")
    # 模型调用经学习服务的路由接口，作答原文在 Prompt 里
    assert route_endpoint[1] and ANSWER in route_endpoint[1][-1]["user"]
    # 错题能不能进再练（lessons 第二节第 1 条，待人确认）：按再练的真实取数与判定，这次诊断的错题满足通道、证据等级、
    # 诊断开关（include_diagnosis_attempts 缺省为真）；挡住它们的第一条是“待人工复核”——道法主观判分一律 human_review_required，
    # 仓库里没有复核结案后清掉它的路径。这里把现状钉住：规则改了（或接上复核改判），这条断言会提醒同步规格与 lessons。
    wrong = [x for x in answered if x["verdict"] in Q.WRONG_VERDICTS]
    assert wrong, "合成作答应有判为部分正确或错误的题"
    cfg = practice_config.parse(practice_config.SYNTHETIC, env="test")
    async with admin.acquire() as c:
        snap = await practice_store.load(c, student, "zhixing", cfg, datetime.now(timezone.utc))
    facts = [f for f in snap.attempts if f.verdict in Q.WRONG_VERDICTS]
    assert len(facts) == len(wrong) and all(f.in_diagnosis for f in facts)
    assert {Q.wrong_reason(f, cfg, datetime.now(timezone.utc)) for f in facts} == {Q.PENDING_REVIEW}
    reviewed = {Q.wrong_reason(dataclasses.replace(f, human_review_required=False), cfg, datetime.now(timezone.utc)) for f in facts}
    assert reviewed <= {None, Q.UNTAGGED}, reviewed   # 复核放行后只差知识打标（测试库没有道法的已发布打标）


async def test_text_answer_validation_rejects_without_calling_adapter(zapi, pools, student, route_endpoint):  # noqa: F811
    _, admin = pools
    sid = (await start(zapi, student)).json()["session_id"]
    step = (await view(zapi, sid, student))["step"]
    before, calls = await counts(admin, student), len(route_endpoint[1])
    for bad, extra in [({"text": "   "}, {}), ({"text": "字" * 4001}, {}), ({"choice": ["A"]}, {}), ({"text": 3}, {}),
                       ({"text": ANSWER, "choice": ["A"]}, {}), ("文本", {}), ({"text": ANSWER}, {"work": "过程"})]:
        r = await answer(zapi, sid, student, step["seq"], bad, **extra)
        assert r.status_code == 422 and r.json()["code"] == "INVALID_ANSWER", (bad, r.text)
    assert await counts(admin, student) == before and len(route_endpoint[1]) == calls
    # 恰好 4000 字收下（上限含）
    r = await answer(zapi, sid, student, step["seq"], {"text": "字" * 4000})
    assert r.status_code == 200, r.text


async def test_other_subjects_still_400(zapi, student):
    for subject in ("wenli", "echo", "chinese", "english"):
        r = await start(zapi, student, subject)
        assert r.status_code == 400, (subject, r.text)


async def test_open_aya_and_zhixing_sessions_coexist(zapi, student):
    """未结束会话按（学生、学科）唯一（迁移 0027）：同一学生阿鸦、道法各一个，互不续做、互不干扰。"""
    a, z = await start(zapi, student, "aya"), await start(zapi, student, "zhixing")
    assert a.status_code == 201 and z.status_code == 201 and a.json()["session_id"] != z.json()["session_id"]
    again = await start(zapi, student, "zhixing")
    assert again.status_code == 200 and again.json()["session_id"] == z.json()["session_id"] and again.json()["created"] is False
    va, vz = await view(zapi, a.json()["session_id"], student), await view(zapi, z.json()["session_id"], student)
    assert va["step"]["subject"] == "aya" and va["item_limit"] == 20
    assert vz["step"]["subject"] == "zhixing" and vz["item_limit"] == 8
