"""再练、复测道法作答判分后接着跑过程诊断（specs/zhixing-process-diagnose-trigger）：信封派生、开关与学科、失败不外溢、计量放行口径
（放行口径跟着判分口径走：specs/zhixing-process-diagnose-subjective-meter）。

真实知行适配器上的端到端在 test_e2e_zhixing.py；再练、复测的接线在 test_practice_service.py、test_retest_service.py。全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
import re
import uuid
from types import SimpleNamespace

import pytest

from conftest import meter_row
from learning import meter as M
from learning import obs
from learning import process_after as PAF
from learning.errors import IngestError

V4 = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")


def grade_body(subject: str = "zhixing", purpose: str = "practice") -> dict:
    return {"request": {
        "context": {"request_id": str(uuid.uuid4()), "contract_version": "1.0.0", "subject": subject, "student_ref": str(uuid.uuid4()),
                    "data_class": "L2", "usage_id": str(uuid.uuid4()), "idempotency_key": str(uuid.uuid4()),
                    "content_version": {"region": "nanjing", "subject": subject}},
        "attempt": {"attempt_id": str(uuid.uuid4()), "item_ref": f"{subject}:SYN-1", "occurred_at": "2026-10-08T11:30:00+00:00",
                    "response": {"text": "合成作答"}, "hint_level_used": 0},
        "rubric_version": "syn@0.1.0"}, "ingest": {"channel": "keypad", "purpose": purpose}}


class Stub:
    """IngestService 的替身：记下调用，按 behave 回应"""

    def __init__(self, behave="ok", *, on=True, budget=3.0) -> None:
        self.settings = SimpleNamespace(process_diagnose_after_grade=on, process_diagnose_budget_seconds=budget)
        self.behave = behave
        self.calls: list[tuple] = []

    async def ingest(self, method, body, version, *, meter):
        self.calls.append((method, body, version, meter))
        if self.behave == "ok":
            return {"method": "diagnose"}, False
        if self.behave == "replayed":
            return {"method": "diagnose"}, True
        if self.behave == "slow":
            await asyncio.sleep(5)
        if isinstance(self.behave, Exception):
            raise self.behave
        raise AssertionError(self.behave)


def count(subject: str, outcome: str) -> float:
    return obs.REGISTRY.get_sample_value("starbuddy_learning_process_diagnose_total", {"subject": subject, "outcome": outcome}) or 0.0


def test_envelope_is_the_same_attempt_and_ingest_with_a_derived_key():
    g = grade_body(purpose="retest")
    e = PAF.envelope(g)
    ctx, gctx = e["request"]["context"], g["request"]["context"]
    assert e["request"]["mode"] == "process" and e["request"]["attempts"] == [g["request"]["attempt"]]
    assert e["ingest"] == g["ingest"] == {"channel": "keypad", "purpose": "retest"}
    assert ctx["idempotency_key"] == PAF.process_key(gctx["idempotency_key"]) != gctx["idempotency_key"]
    assert ctx["request_id"] != gctx["request_id"]
    assert {k: v for k, v in ctx.items() if k not in ("idempotency_key", "request_id")} == \
        {k: v for k, v in gctx.items() if k not in ("idempotency_key", "request_id")}
    assert "rubric_version" not in e["request"] and "prior_evidence" not in e["request"]
    # 派生不改原信封
    assert "mode" not in g["request"] and "attempts" not in g["request"] and g["request"]["context"]["idempotency_key"] == gctx["idempotency_key"]


def test_process_key_is_deterministic_v4_shaped_and_distinct():
    k = str(uuid.uuid4())
    assert PAF.process_key(k) == PAF.process_key(k) and V4.fullmatch(PAF.process_key(k))
    assert PAF.process_key(k) != PAF.process_key(str(uuid.uuid4()))


@pytest.mark.parametrize("case", ["off", "aya", "wenli", "level_c"])
async def test_skipped_without_calling_ingest(case):
    stub = Stub(on=case != "off")
    g = grade_body(subject=case if case in ("aya", "wenli") else "zhixing")
    summary = {"learner_model_updated": False} if case == "level_c" else {"learner_model_updated": True}
    assert await PAF.after_grade(stub, g, summary, grade_basis=M.COUNTED) is None
    assert stub.calls == []


@pytest.mark.parametrize("behave,outcome", [("ok", "ok"), ("replayed", "dedup"), ("slow", "timeout"),
                                            (IngestError(422, "UPSTREAM_REJECTED", "x"), "error"),
                                            (IngestError(502, "ADAPTER_RESULT_REJECTED", "x"), "error"),
                                            (IngestError(503, "ADAPTER_UNAVAILABLE", "x", retryable=True), "error"),
                                            (RuntimeError("boom"), "error")])
@pytest.mark.parametrize("basis", ["COUNTED", "SUBJECTIVE"])
async def test_outcomes_are_counted_and_never_raise(behave, outcome, basis):
    stub = Stub(behave, budget=0.05)
    g = grade_body()
    before = count("zhixing", outcome)
    grade_basis = getattr(M, basis)
    assert await PAF.after_grade(stub, g, {"learner_model_updated": True}, grade_basis=grade_basis) == outcome
    assert count("zhixing", outcome) == before + 1
    (method, body, version, meter), = stub.calls
    assert (method, version) == ("diagnose", "1.0.0")
    expected = PAF.envelope(g)
    expected["request"]["context"]["request_id"] = body["request"]["context"]["request_id"]
    assert body == expected
    gctx = g["request"]["context"]
    # 放行口径由调用方传入的判分口径派生（客观题只认 counted，简答认这道作答的预留）
    assert meter == M.follows_grade(gctx["usage_id"], gctx["idempotency_key"], grade_basis)


def test_follows_grade_follows_the_grade_basis_on_the_grade_record():
    c = M.follows_grade("u", "k", M.COUNTED)
    assert (c.allowed, c.usage_id, c.key, c.method, c.trusted_purpose) == (frozenset({"counted"}), "u", "k", "grade", True)
    s = M.follows_grade("u", "k", M.SUBJECTIVE)
    assert (s.allowed, s.usage_id, s.key, s.method, s.trusted_purpose) == (frozenset({"reserved", "settled"}), "u", "k", "grade", True)
    assert M.DIRECT.allowed == frozenset({"reserved"}), "直接经 HTTP 的诊断仍只认预留"
    assert M.SUBJECTIVE.allowed == frozenset({"reserved"}), "简答判分本身仍只认预留中"


@pytest.mark.parametrize("basis", [M.DIRECT, M.MeterBasis(frozenset({"counted"})), M.diagnosis_session("u", "k")])
def test_follows_grade_rejects_any_other_basis(basis):
    with pytest.raises(ValueError):
        M.follows_grade("u", "k", basis)


async def test_unknown_basis_is_an_error_outcome_not_a_raise():
    stub = Stub()
    assert await PAF.after_grade(stub, grade_body(), {"learner_model_updated": True}, grade_basis=M.DIRECT) == "error"
    assert stub.calls == []


@pytest.mark.real_meter
@pytest.mark.parametrize("basis,record,ok", [
    ("COUNTED", "counted", True), ("COUNTED", "reserved", False), ("COUNTED", "settled", False),
    ("COUNTED", "other_student", False), ("COUNTED", "none", False), ("COUNTED", "diagnose_key", False),
    ("SUBJECTIVE", "reserved", True), ("SUBJECTIVE", "settled", True), ("SUBJECTIVE", "lapsed", False),
    ("SUBJECTIVE", "expired", False), ("SUBJECTIVE", "released", False), ("SUBJECTIVE", "counted", False),
    ("SUBJECTIVE", "other_student", False), ("SUBJECTIVE", "none", False), ("SUBJECTIVE", "diagnose_key", False),
    ("SUBJECTIVE", "diagnose_method", False)])
async def test_meter_basis_checks_the_grade_record_not_the_request(pools, student, basis, record, ok):
    """核对用判分那次的 usage_id、幂等键与方法 grade：过程诊断请求自己的 usage_id 与键（这里是随机的）不参与。
    判分是自练计次的只认 counted；判分是简答 AI 预留的认 reserved 与 settled，过期、释放、别的记录都 409"""
    app_pool, admin = pools
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    ctx = {"student_ref": student, "usage_id": str(uuid.uuid4()), "idempotency_key": PAF.process_key(key)}
    grade_state = "reserved" if basis == "SUBJECTIVE" else "counted"
    if record in ("counted", "reserved", "settled", "lapsed", "expired", "released"):
        await meter_row(admin, usage_id=usage, key=key, student=student, state=record)
    elif record == "other_student":
        async with admin.acquire() as c:
            other = await c.fetchval("SELECT id::text FROM platform.student_profile WHERE id <> $1::uuid LIMIT 1", student)
        await meter_row(admin, usage_id=usage, key=key, student=other, state=grade_state)
    elif record == "diagnose_key":
        # 计量记在过程诊断自己的键上（而不是判分的键）：不放行
        await meter_row(admin, usage_id=ctx["usage_id"], key=ctx["idempotency_key"], student=student, state=grade_state)
    elif record == "diagnose_method":
        # 预留的方法是 diagnose（不是这道作答的判分）：不放行
        await meter_row(admin, usage_id=usage, key=key, student=student, method="diagnose", state="reserved")
    basis_obj = M.follows_grade(usage, key, getattr(M, basis))
    if ok:
        await M.require(app_pool, basis_obj, method="diagnose", ctx=ctx)
    else:
        with pytest.raises(IngestError) as e:
            await M.require(app_pool, basis_obj, method="diagnose", ctx=ctx)
        assert (e.value.status, e.value.code) == (409, "IDEMPOTENCY_KEY_SEALED")


def test_settings_switch_and_budget():
    from conftest import CREDENTIAL
    from learning.config import Settings
    base = {"LEARNING_ENV": "test", "LEARNING_SERVICE_TOKEN": CREDENTIAL, "LEARNING_DATABASE_URL": "postgresql://unused"}
    s = Settings.from_env(base)
    assert (s.process_diagnose_after_grade, s.process_diagnose_budget_seconds) == (False, 3.0), "缺省关、3 秒"
    assert Settings.from_env({**base, "LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE": "0"}).process_diagnose_after_grade is False
    assert Settings.from_env({**base, "LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE": "1"}).process_diagnose_after_grade is True
    for bad in ("true", "yes", "2", " 1"):
        with pytest.raises(RuntimeError, match="LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE"):
            Settings.from_env({**base, "LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE": bad})
    assert Settings.from_env({**base, "LEARNING_PROCESS_DIAGNOSE_BUDGET_SECONDS": "0.5"}).process_diagnose_budget_seconds == 0.5
    for bad in ("0", "-1", "10.5", "abc"):
        with pytest.raises(RuntimeError, match="LEARNING_PROCESS_DIAGNOSE_BUDGET_SECONDS"):
            Settings.from_env({**base, "LEARNING_PROCESS_DIAGNOSE_BUDGET_SECONDS": bad})
    # 同步重算的预算报错仍点它自己的名字（_budget 改成按名字报错后）
    with pytest.raises(RuntimeError, match="LEARNING_MASTERY_SYNC_BUDGET_SECONDS"):
        Settings.from_env({**base, "LEARNING_MASTERY_SYNC_BUDGET_SECONDS": "0"})
