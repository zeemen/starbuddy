"""复核确认的判分推动掌握（specs/review-confirmed-mastery）的库上部分：
- 读取层认出“复核确认的判分”：不需复核、来源是以 upheld / regrade_required 结案的判分复核任务、取代的正是那条任务指向的判分；
- 合成配置 review_confirmed_confidence 0.8：维持原判（原置信度 0.4，因低置信度进队）与改判（needs_review 0.4 → 正确）写出的判分
  计入并推动 understand，解释带 review_confirmed 注记；判分记录的置信度照抄不变；
- 伪造来源（指向别的任务、任务结案码不对、没有取代原判分）不被认出，仍按低置信度排除。
全部合成数据（规则 8）；夹具与结案、改判函数复用 tests/test_review_replace.py。"""
from __future__ import annotations

import pytest

from learning.mastery import store as S
from learning.store import learning_tx
from test_mastery_db import MIN, T0, current, engine, explain, invariants, mpg, mpools, rc, student  # noqa: F401
from test_review_replace import accounts, pending, regrade, resolve, run, since, zero  # noqa: F401

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")


async def confirmed_flags(app_pool, student: str) -> dict[str, bool]:
    """以学习服务身份读证据：evidence_id → review_confirmed。"""
    async with learning_tx(app_pool) as conn:
        rows = await S.load_rows(conn, student, "aya")
    return {r.evidence_id: r.review_confirmed for r in rows}


async def grade_conf(admin, grade_id: str) -> float:
    return float(await admin.fetchval(
        "SELECT n.confidence FROM platform.grade_result o JOIN platform.grade_result n ON n.id = o.superseded_by WHERE o.id = $1::uuid",
        grade_id))


async def assert_counted(app_pool, admin, student: str, g: dict) -> None:
    await rc(engine(app_pool), student, now=T0 + MIN)
    assert (await current(admin, student))["state"] == "understand"
    ex = await explain(app_pool, student, now=T0 + MIN)
    assert ex["excluded"] == []
    assert {"evidence_id": g["evidence"], "code": "review_confirmed"} in ex["annotations"]


async def assert_low_confidence(app_pool, admin, student: str, g: dict) -> None:
    await rc(engine(app_pool), student, now=T0 + MIN)
    assert await current(admin, student) is None
    ex = await explain(app_pool, student, now=T0 + MIN)
    assert ex["excluded"] == [{"evidence_id": g["evidence"], "reasons": ["low_confidence"]}]
    assert not any(a["code"] == "review_confirmed" for a in ex["annotations"])


async def test_upheld_low_confidence_counts(mpools, student):
    """因低置信度进队的判分（0.4）经维持原判写出：判分记录仍是 0.4，掌握按 max(0.4, 0.8) 计入。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False      # 待复核：不是
    await resolve(admin, g["task"])
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False      # 只结案、还没写出：当前判分仍是待复核的那条
    zero(await run(app_pool, t0), written=1)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is True
    assert await grade_conf(admin, g["grade"]) == 0.4                              # 判分记录不改
    await assert_counted(app_pool, admin, student, g)


async def test_regrade_needs_review_counts(mpools, student):
    """数学 needs_review（库要求置信度不超过 0.5，这里 0.4）经改判为“正确”：计入并推动 understand。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="needs_review", confidence=0.4, reasons=("verifier_boundary_case",), dims=False)
    await regrade(admin, g["task"], "correct", 3, "verifier_undecidable")
    zero(await run(app_pool, t0), written=1)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is True
    assert await grade_conf(admin, g["grade"]) == 0.4
    await assert_counted(app_pool, admin, student, g)


async def test_regrade_partial_still_not_scored(mpools, student):
    """改判为“部分正确”：认作复核确认，但掌握只认对错，照旧不计入（not_scored），也不注记。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="needs_review", confidence=0.4, reasons=("verifier_boundary_case",), dims=False)
    await regrade(admin, g["task"], "partial", 1.5, "rubric_misapplied")
    zero(await run(app_pool, t0), written=1)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is True
    await rc(engine(app_pool), student, now=T0 + MIN)
    assert await current(admin, student) is None
    ex = await explain(app_pool, student, now=T0 + MIN)
    assert ex["excluded"] == [{"evidence_id": g["evidence"], "reasons": ["not_scored"]}] and ex["annotations"] == []


async def forge(admin, g: dict, source_task: str | None, *, supersede: bool = True) -> str:
    """绕过触发器（replica）写一条不需复核、结论“正确”、置信度照抄的判分，来源指向 source_task；默认取代原判分。
    只用来验证读取层不靠库的绑定也认不出伪造来源。"""
    async with admin.acquire() as c:
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            nid = await c.fetchval(
                """INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total,
                       max_total, calibrated, confidence, source_version, model_version, verifier_id, verifier_version, verifier_reason_codes,
                       human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
                   SELECT student_id, subject, attempt_id, attempt_occurred_at, 'correct', rubric_version, max_total, max_total, calibrated,
                          confidence, source_version, model_version, verifier_id, verifier_version, '{}', false, '{}', semantics, evidence_ids,
                          COALESCE($2::uuid, gen_random_uuid())
                     FROM platform.grade_result WHERE id = $1::uuid
                   RETURNING id::text""", g["grade"], source_task)
            if supersede:
                await c.execute("UPDATE platform.grade_result SET superseded_by = $2::uuid, superseded_at = now() WHERE id = $1::uuid",
                                g["grade"], nid)
    return nid


async def test_forged_source_other_task_not_recognised(mpools, student):
    """来源指向另一条以 upheld 结案的任务（不是这条判分的任务）：认不出；即使这条判分自己的任务也以 upheld 结案。"""
    app_pool, admin = mpools
    other = await pending(admin, student, verdict="correct", confidence=0.9, reasons=("spot_check",), dims=False)
    await resolve(admin, other["task"])
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])
    await forge(admin, g, other["task"])
    flags = await confirmed_flags(app_pool, student)
    assert flags[g["evidence"]] is False
    await rc(engine(app_pool), student, now=T0 + MIN)
    ex = await explain(app_pool, student, now=T0 + MIN)
    assert {"evidence_id": g["evidence"], "reasons": ["low_confidence"]} in ex["excluded"]
    assert not any(a["code"] == "review_confirmed" for a in ex["annotations"])


@pytest.mark.parametrize("code", ["content_issue", "not_actionable"])
async def test_forged_source_wrong_resolution_code_not_recognised(mpools, student, code):
    """来源是这条判分自己的任务，但结案码不是 upheld / regrade_required：认不出。"""
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"], code)
    await forge(admin, g, g["task"])
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False
    await assert_low_confidence(app_pool, admin, student, g)


async def test_forged_source_unresolved_task_not_recognised(mpools, student):
    """来源是这条判分自己的任务，但任务还没结案：认不出。"""
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await forge(admin, g, g["task"])
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False
    await assert_low_confidence(app_pool, admin, student, g)


async def test_forged_source_without_supersede_not_recognised(mpools, student):
    """来源是这条判分以 upheld 结案的任务，但新判分没有取代原判分（另写一条）：认不出。"""
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])
    await forge(admin, g, g["task"], supersede=False)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False
    await assert_low_confidence(app_pool, admin, student, g)


async def test_random_source_not_recognised(mpools, student):
    """来源是随机 ID（不是任何复核任务）：认不出。"""
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await forge(admin, g, None)
    assert (await confirmed_flags(app_pool, student))[g["evidence"]] is False
    await assert_low_confidence(app_pool, admin, student, g)
