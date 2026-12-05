"""复核结案后写替代判分的库上测试：“维持原判”（specs/review-upheld-replacement-grade 第六节第 3 条）与
“需要改判”（specs/review-regrade 第三节第 4 条与第八节；结论与总分取自改判记录）。

一次性 Postgres、合成地图（数学 V1、道法 Z1）、合成题目与证据写入沿用 test_mastery_db（本模块独占一个实例）；
待复核的原判分、复核任务以超级用户直接写（只在一次性测试库），领取与结案经真实的 platform.take_review_task / resolve_review_task，
改判经 platform.review_task_answer / resolve_review_task_regrade（迁移 0065、0066；starbuddy_review 身份 + 合成 staff）；任务本身只以学习服务身份（learning_app，只继承 starbuddy_learning）运行。
每个用例都带 --since（用例开始前的库时间），前面用例留下的任务不进本用例的计数。全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
import uuid

import pytest

from learning import jobs as jobs_cli
from learning import review_replace as RR
from learning.practice import config as PC
from learning.practice import queue as Q
from learning.practice import store as PS
from learning.store import learning_tx
from learning.mastery import parse_config
from test_mastery_db import (MIN, N1, T0, V1, Z1, _doc, answer, current, engine, explain, invariants, item, mpg, mpools,  # noqa: F401
                             rc, student)

STAFF = "5f7e0000-0000-4000-8000-0000000000a1"
NOT_STAFF = "5f7e0000-0000-4000-8000-0000000000a2"
ZNODE = "MORAL.SYN.T1.N3"
ENV = {"LEARNING_ENV": "test"}
# 照抄的列（spec 第三节第 2 条）
COPIED = ("student_id", "subject", "attempt_id", "attempt_occurred_at", "verdict", "rubric_version", "score_total", "max_total",
          "calibrated", "confidence", "source_version", "model_version", "verifier_id", "verifier_version", "verifier_reason_codes",
          "semantics", "evidence_ids")
ROW_SQL = f"""SELECT id::text, {', '.join(c + '::text' for c in COPIED)}, human_review_required, review_reasons::text[] AS review_reasons,
                     source_request_id::text, created_at, superseded_by::text, superseded_at
                FROM platform.grade_result WHERE id = $1::uuid"""


@pytest.fixture(scope="module", autouse=True)
async def accounts(mpools):
    _, admin = mpools
    await admin.execute("INSERT INTO platform.account (id, kind) VALUES ($1::uuid, 'staff'), ($2::uuid, 'guardian') ON CONFLICT (id) DO NOTHING",
                        STAFF, NOT_STAFF)


async def pending(admin, student: str, *, subject: str = "aya", verdict: str = "incorrect", confidence: float = 0.4,
                  reasons: tuple[str, ...] = ("subjective_dimension",), review: bool = True, dims: bool = True,
                  boundary: bool = False, task: bool = True) -> dict:
    """一次合成作答 + 一条判分（默认待复核、带一条主观维度）+ 一条复核任务（open）。"""
    version, node = (V1, N1) if subject == "aya" else (Z1, ZNODE)
    iid = await item(admin, subject, version, node, family=f"{student[:8]}-{uuid.uuid4().hex[:6]}")
    att, ev = await answer(admin, student, subject, iid, T0, grade=False, version=version)
    if boundary:
        reasons = tuple(dict.fromkeys((*reasons, "verifier_boundary_case")))
    async with admin.acquire() as c:
        async with c.transaction():
            occ = await c.fetchval("SELECT occurred_at FROM platform.attempt WHERE attempt_id = $1::uuid", att)
            gid = await c.fetchval(
                """INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version,
                     score_total, max_total, calibrated, confidence, source_version, model_version, verifier_id, verifier_version,
                     verifier_reason_codes, human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
                   VALUES ($1::uuid, $2::platform.subject, $3::uuid, $4, $5, 'syn-rubric@0.1.0', $6, 3, true, $7,
                           'rubric:syn-rubric@0.1.0;items:syn-pack@0.0.1', 'model:syn-a/syn-reasoner@2026-09-01', 'syn-verifier', '0.1.0',
                           $8::text[], $9, $10::text[]::platform.review_reason[], $11::platform.semantics, ARRAY[$12::uuid],
                           gen_random_uuid())
                   RETURNING id::text""",
                student, subject, att, occ, verdict, 1.5 if verdict != "correct" else 3, confidence,
                ["sampling_insufficient"] if boundary else [], review, list(reasons) if review else [],
                "practice" if subject == "zhixing" else "formal", ev)
            if dims:
                await c.execute(
                    """INSERT INTO platform.grade_dimension (grade_result_id, dimension_id, score, max_score, judged_by, subjective, rule_ref,
                                                             confidence, evidence_ids)
                       VALUES ($1::uuid, 'p1', 1.5, 3, 'rubric_model', true, NULL, 0.4, ARRAY[$2::uuid])""", gid, ev)
            tid = None
            if task:
                tid = await c.fetchval(
                    """INSERT INTO platform.review_task (subject, student_id, source_kind, source_id, reasons)
                       VALUES ($1::platform.subject, $2::uuid, 'grade_result', $3::uuid, $4::text[]::platform.review_reason[])
                       RETURNING id::text""", subject, student, gid, list(reasons) or ["spot_check"])
    return {"grade": gid, "task": tid, "attempt": att, "evidence": ev, "item": iid}


async def take(admin, task: str, staff: str = STAFF) -> None:
    async with admin.acquire() as c:
        async with c.transaction():
            await c.execute("SET LOCAL ROLE starbuddy_review")
            await c.execute("SELECT set_config('app.account_id', $1, true)", staff)
            await c.execute("SELECT platform.take_review_task($1::uuid)", task)


async def resolve(admin, task: str, code: str = "upheld", staff: str = STAFF) -> None:
    """教研人员领取并结案（真实结案函数：先领取、只有领取人能结案、结案码在白名单里）。"""
    await take(admin, task, staff)
    async with admin.acquire() as c:
        async with c.transaction():
            await c.execute("SET LOCAL ROLE starbuddy_review")
            await c.execute("SELECT set_config('app.account_id', $1, true)", staff)
            await c.execute("SELECT platform.resolve_review_task($1::uuid, $2)", task, code)


async def regrade(admin, task: str, verdict: str = "correct", score: int = 3, reason: str = "answer_misread", staff: str = STAFF) -> None:
    """教研人员领取、查看原文后改判结案（0066 真实改判函数：结论、分数、原因码；写改判记录并以 regrade_required 结案）。"""
    await take(admin, task, staff)
    async with admin.acquire() as c:
        async with c.transaction():
            await c.execute("SET LOCAL ROLE starbuddy_review")
            await c.execute("SELECT set_config('app.account_id', $1, true)", staff)
            await c.execute("SELECT platform.review_task_answer($1::uuid)", task)
            await c.execute("SELECT platform.resolve_review_task_regrade($1::uuid, $2, $3, $4)", task, verdict, score, reason)


async def since(admin):
    return await admin.fetchval("SELECT now()")


async def run(app_pool, t0, *extra: str) -> dict:
    return await jobs_cli.run(["review-replace", "--since", t0.isoformat(), *extra], ENV, pool=app_pool)


async def grades_of(admin, attempt: str) -> list[dict]:
    rows = await admin.fetch("SELECT id::text, superseded_by::text FROM platform.grade_result WHERE attempt_id = $1::uuid ORDER BY created_at, id",
                             attempt)
    return [dict(r) for r in rows]


def zero(out: dict, **expect: int) -> None:
    keys = ("written", "failed", *RR.SKIPS)
    assert {k: out[k] for k in keys} == {k: expect.get(k, 0) for k in keys}, out


# ---------- 写出替代判分 ----------
async def test_upheld_writes_verbatim_copy_and_supersedes(mpools, student):
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="partial")
    t0 = await since(admin)
    out = await run(app_pool, t0)
    zero(out)                                             # 未结案：不写
    await resolve(admin, g["task"])
    out = await run(app_pool, t0)
    assert out["job"] == "review-replace" and out["candidates"] == 1
    zero(out, written=1)
    assert jobs_cli.exit_code(out) == 0
    old = await admin.fetchrow(ROW_SQL, g["grade"])
    assert old["superseded_by"] and old["superseded_at"] is not None
    new = await admin.fetchrow(ROW_SQL, old["superseded_by"])
    assert {c: new[c] for c in COPIED} == {c: old[c] for c in COPIED}, "逐列照抄（含置信度，不提升）"
    assert float(new["confidence"]) == float(old["confidence"]) == 0.4
    assert new["human_review_required"] is False and new["review_reasons"] == []
    assert new["source_request_id"] == g["task"], "source_request_id 记复核任务 ID"
    assert new["superseded_by"] is None and new["created_at"] >= old["created_at"]
    # 规则 3 的五个字段齐全
    assert new["evidence_ids"] and new["confidence"] and new["source_version"] and new["model_version"]
    assert await admin.fetchval("SELECT count(*) FROM platform.grade_dimension WHERE grade_result_id = $1::uuid", new["id"]) == 0
    assert await admin.fetchval("SELECT count(*) FROM platform.grade_dimension WHERE grade_result_id = $1::uuid", g["grade"]) == 1
    # 复核任务本身不动
    task = await admin.fetchrow("SELECT status, resolution_code FROM platform.review_task WHERE id = $1::uuid", g["task"])
    assert (task["status"], task["resolution_code"]) == ("resolved", "upheld")
    # 再跑一次：原判分已被取代，不再命中，不重复写
    again = await run(app_pool, t0)
    assert again["candidates"] == 0
    zero(again)
    assert len(await grades_of(admin, g["attempt"])) == 2
    # 输出只有计数
    assert all(isinstance(v, int) for k, v in out.items() if k not in ("job", "mastery")) and student not in str(out)
    assert out["mastery"] == {}                                    # 没配掌握配置：不重算（见 test_review_replace_mastery.py）


async def test_concurrent_runs_write_once(mpools, student):
    app_pool, admin = mpools
    g = await pending(admin, student)
    t0 = await since(admin)
    await resolve(admin, g["task"])
    a, b = await asyncio.gather(RR.review_replace(app_pool, since=t0), RR.review_replace(app_pool, since=t0))
    assert a["written"] + b["written"] == 1 and a["failed"] + b["failed"] == 0
    assert a["written"] + b["written"] + a["skipped_superseded"] + b["skipped_superseded"] == a["candidates"] + b["candidates"]
    rows = await grades_of(admin, g["attempt"])
    assert len(rows) == 2 and sum(r["superseded_by"] is None for r in rows) == 1


async def test_subject_filter(mpools, student):
    app_pool, admin = mpools
    g = await pending(admin, student)
    t0 = await since(admin)
    await resolve(admin, g["task"])
    zero(await run(app_pool, t0, "--subject", "zhixing"))
    zero(await run(app_pool, t0, "--subject", "aya"), written=1)


# ---------- 需要改判：结论与总分取自改判记录 ----------
REGRADE_FROM_OLD = ("student_id", "subject", "attempt_id", "attempt_occurred_at", "rubric_version", "max_total", "calibrated", "confidence",
                    "source_version", "semantics", "evidence_ids")


async def test_regrade_writes_record_values_and_supersedes(mpools, student):
    app_pool, admin = mpools
    g = await pending(admin, student, verdict="partial")
    t0 = await since(admin)
    await regrade(admin, g["task"], "correct", 3, "rubric_misapplied")
    out = await run(app_pool, t0)
    assert out["candidates"] == 1
    zero(out, written=1)
    assert jobs_cli.exit_code(out) == 0
    old = await admin.fetchrow(ROW_SQL, g["grade"])
    assert old["superseded_by"] and old["superseded_at"] is not None
    new = await admin.fetchrow(ROW_SQL, old["superseded_by"])
    assert {c: new[c] for c in REGRADE_FROM_OLD} == {c: old[c] for c in REGRADE_FROM_OLD}, "同一份 Rubric：其余列照抄（置信度不提升）"
    assert (new["verdict"], float(new["score_total"])) == ("correct", 3.0), "结论与总分取自改判记录"
    assert (old["verdict"], float(old["score_total"])) == ("partial", 1.5), "原判分不动"
    assert new["model_version"] == "algo:review-regrade@1.0.0" and old["model_version"].startswith("model:")
    assert (new["verifier_id"], new["verifier_version"], new["verifier_reason_codes"]) == (None, None, "{}"), "验证器三列清空"
    assert old["verifier_id"] == "syn-verifier"
    assert new["human_review_required"] is False and new["review_reasons"] == []
    assert new["source_request_id"] == g["task"] and new["superseded_by"] is None
    assert new["evidence_ids"] and new["confidence"] and new["source_version"] and new["model_version"]   # 规则 3 的字段齐全
    assert await admin.fetchval("SELECT count(*) FROM platform.grade_dimension WHERE grade_result_id = $1::uuid", new["id"]) == 0
    task = await admin.fetchrow("SELECT status, resolution_code FROM platform.review_task WHERE id = $1::uuid", g["task"])
    assert (task["status"], task["resolution_code"]) == ("resolved", "regrade_required")
    # 改判记录读得到“已写出”
    applied = await admin.fetchval(
        """SELECT EXISTS (SELECT 1 FROM platform.grade_result o JOIN platform.grade_result n ON n.id = o.superseded_by
                           WHERE o.id = $1::uuid AND n.source_request_id = $2::uuid)""", g["grade"], g["task"])
    assert applied
    # 再跑不重复写
    again = await run(app_pool, t0)
    assert again["candidates"] == 0
    zero(again)
    assert len(await grades_of(admin, g["attempt"])) == 2
    assert all(isinstance(v, int) for k, v in out.items() if k not in ("job", "mastery")) and student not in str(out)
    assert out["mastery"] == {}                                    # 没配掌握配置：不重算（见 test_review_replace_mastery.py）


async def test_regrade_takes_needs_review_and_verifier_boundary_out_of_review(mpools, student):
    """维持原判写不出的两类（needs_review、验证器边界）经改判出队：新结论、验证器列清空。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    nr = await pending(admin, student, verdict="needs_review", reasons=("verifier_boundary_case",), dims=False)
    boundary = await pending(admin, student, boundary=True, dims=False)
    await regrade(admin, nr["task"], "incorrect", 0, "verifier_undecidable")
    await regrade(admin, boundary["task"], "partial", 1, "verifier_undecidable")
    out = await run(app_pool, t0)
    assert out["candidates"] == 2
    zero(out, written=2)
    for g, verdict, score in ((nr, "incorrect", 0.0), (boundary, "partial", 1.0)):
        old = await admin.fetchrow(ROW_SQL, g["grade"])
        new = await admin.fetchrow(ROW_SQL, old["superseded_by"])
        assert (new["verdict"], float(new["score_total"])) == (verdict, score)
        assert new["verifier_reason_codes"] == "{}" and new["verifier_id"] is None and not new["human_review_required"]
        assert float(new["confidence"]) == float(old["confidence"])


async def test_regrade_without_record_is_skipped(mpools, student):
    """0066 之前留下的 regrade_required 结案没有改判记录：跳过计数，不写，退出码 0；下次再看。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student)
    await take(admin, g["task"])
    async with admin.acquire() as c:   # 只在测试库：绕开改判函数，伪造一条没有改判记录的 regrade_required 结案
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            await c.execute("""UPDATE platform.review_task SET status = 'resolved', resolved_at = now(), resolution_code = 'regrade_required',
                                      resolved_by_account = $2::uuid WHERE id = $1::uuid""", g["task"], STAFF)
    out = await run(app_pool, t0)
    assert out["candidates"] == 1
    zero(out, skipped_no_regrade=1)
    assert jobs_cli.exit_code(out) == 0
    assert await grades_of(admin, g["attempt"]) == [{"id": g["grade"], "superseded_by": None}]
    zero(await run(app_pool, t0), skipped_no_regrade=1)


async def test_regrade_appeal_on_grade_is_skipped(mpools, student):
    """判分的复核原因含学生申诉（任务原因里没有，改判函数放行）：改判也跳过申诉（归 ADR 15）。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, reasons=("subjective_dimension", "student_appeal"))
    async with admin.acquire() as c:   # 只在测试库：任务原因去掉申诉
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            await c.execute("UPDATE platform.review_task SET reasons = '{subjective_dimension}' WHERE id = $1::uuid", g["task"])
    await regrade(admin, g["task"], "correct", 3)
    zero(await run(app_pool, t0), skipped_appeal=1)
    assert await grades_of(admin, g["attempt"]) == [{"id": g["grade"], "superseded_by": None}]


async def test_regrade_and_upheld_in_one_run(mpools, student):
    app_pool, admin = mpools
    t0 = await since(admin)
    up = await pending(admin, student, verdict="partial")
    rg = await pending(admin, student, verdict="partial")
    await resolve(admin, up["task"])
    await regrade(admin, rg["task"], "incorrect", 0)
    out = await run(app_pool, t0)
    assert out["candidates"] == 2
    zero(out, written=2)
    new_up = await admin.fetchrow(ROW_SQL, (await admin.fetchrow(ROW_SQL, up["grade"]))["superseded_by"])
    new_rg = await admin.fetchrow(ROW_SQL, (await admin.fetchrow(ROW_SQL, rg["grade"]))["superseded_by"])
    assert (new_up["verdict"], new_up["model_version"]) == ("partial", "model:syn-a/syn-reasoner@2026-09-01")
    assert (new_rg["verdict"], new_rg["model_version"]) == ("incorrect", "algo:review-regrade@1.0.0")


def test_skip_reason_by_code():
    row = {"superseded": False, "human_review_required": True, "verdict": "needs_review", "review_reasons": [], "verifier_boundary": True}
    assert RR.skip_reason(row, [], RR.UPHELD) == "skipped_needs_review"
    assert RR.skip_reason(row, [], RR.REGRADE, None) == "skipped_no_regrade"
    assert RR.skip_reason(row, [], RR.REGRADE, {"verdict": "correct", "score_total": 1}) is None
    assert RR.skip_reason({**row, "verdict": "partial"}, [], RR.UPHELD) == "skipped_verifier_boundary"
    assert RR.skip_reason({**row, "human_review_required": False}, [], RR.REGRADE, {"verdict": "correct"}) == "skipped_not_pending"


# ---------- 跳过 ----------
async def test_other_codes_and_states_are_not_written(mpools, student):
    app_pool, admin = mpools
    t0 = await since(admin)
    other = await pending(admin, student)
    await resolve(admin, other["task"], "content_issue")
    still_open = await pending(admin, student)
    taken = await pending(admin, student)
    await take(admin, taken["task"])
    out = await run(app_pool, t0)
    assert out["candidates"] == 0
    zero(out)
    for g in (other, still_open, taken):
        assert len(await grades_of(admin, g["attempt"])) == 1


async def test_skips_are_counted_and_nothing_written(mpools, student):
    app_pool, admin = mpools
    t0 = await since(admin)
    nr = await pending(admin, student, verdict="needs_review", reasons=("verifier_boundary_case",), dims=False)
    appeal = await pending(admin, student, reasons=("subjective_dimension", "student_appeal"))
    boundary = await pending(admin, student, boundary=True, dims=False)
    not_pending = await pending(admin, student, review=False, dims=False)
    for g in (nr, appeal, boundary, not_pending):
        await resolve(admin, g["task"])
    out = await run(app_pool, t0)
    assert out["candidates"] == 4
    zero(out, skipped_needs_review=1, skipped_appeal=1, skipped_verifier_boundary=1, skipped_not_pending=1)
    assert jobs_cli.exit_code(out) == 0
    for g in (nr, appeal, boundary, not_pending):
        assert await grades_of(admin, g["attempt"]) == [{"id": g["grade"], "superseded_by": None}]
    # 下次跑还会再看，计数不变、仍不写
    zero(await run(app_pool, t0), skipped_needs_review=1, skipped_appeal=1, skipped_verifier_boundary=1, skipped_not_pending=1)


async def test_appeal_reason_only_on_task_is_skipped(mpools, student):
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student)
    async with admin.acquire() as c:   # 只在测试库：任务原因里有申诉、判分的复核原因里没有
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            await c.execute("UPDATE platform.review_task SET reasons = '{subjective_dimension,student_appeal}' WHERE id = $1::uuid", g["task"])
    await resolve(admin, g["task"])
    zero(await run(app_pool, t0), skipped_appeal=1)


async def test_already_superseded_is_left_alone(mpools, student):
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student)
    await resolve(admin, g["task"])
    # 学习服务另有更正：先写一条仍待复核的判分取代原判分（库允许；0066 起不需复核的判分取代待复核判分须与那次结案绑定，
    # 来源不是结案的更正被库拒绝，见 db/tests/79zm）
    async with admin.acquire() as c:
        async with c.transaction():
            await c.execute("SET LOCAL ROLE starbuddy_learning")
            fix = await c.fetchval(
                """INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total,
                     max_total, calibrated, confidence, source_version, model_version, human_review_required, review_reasons, semantics,
                     evidence_ids, source_request_id)
                   SELECT student_id, subject, attempt_id, attempt_occurred_at, 'correct', rubric_version, 3, max_total, calibrated, 0.9,
                          source_version, model_version, true, '{subjective_dimension}', semantics, evidence_ids, gen_random_uuid()
                     FROM platform.grade_result WHERE id = $1::uuid RETURNING id::text""", g["grade"])
            await c.execute("UPDATE platform.grade_result SET superseded_by = $2::uuid WHERE id = $1::uuid", g["grade"], fix)
    out = await run(app_pool, t0)
    assert out["candidates"] == 0
    zero(out)
    assert {r["id"] for r in await grades_of(admin, g["attempt"])} == {g["grade"], fix}
    # 锁行后再判：查询之后、写之前被取代的，计 skipped_superseded
    async with learning_tx(app_pool) as conn:
        row = await conn.fetchrow(RR._LOCK_SQL, g["grade"])
    assert RR.skip_reason(row, []) == "skipped_superseded"
    assert RR.skip_reason(None, []) == "skipped_superseded"


async def test_db_rejects_non_staff_resolver_rolls_back(mpools, student):
    """结案人不是教研人员：学习服务读不到账号表，库的 check_supersede_target 拒绝；整条回滚，计为失败，退出码 1。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student)
    async with admin.acquire() as c:   # 只在测试库：绕开结案函数，伪造一条非教研人员结案的任务
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            await c.execute("""UPDATE platform.review_task SET status = 'resolved', resolved_at = now(), resolution_code = 'upheld',
                                      resolved_by_account = $2::uuid WHERE id = $1::uuid""", g["task"], NOT_STAFF)
    out = await run(app_pool, t0)
    zero(out, failed=1)
    assert jobs_cli.exit_code(out) == 1
    assert await grades_of(admin, g["attempt"]) == [{"id": g["grade"], "superseded_by": None}], "不留半条"


async def test_cli_usage_errors(mpools):
    app_pool, _ = mpools
    for argv in (["review-replace", "--since", "2026-12-01T00:00:00"], ["review-replace", "--since", "yesterday"]):
        with pytest.raises(jobs_cli.JobError):
            await jobs_cli.run(argv, ENV, pool=app_pool)
    with pytest.raises(jobs_cli.JobError):
        await jobs_cli.run(["review-replace"], {"LEARNING_ENV": "prod"}, pool=app_pool)
    with pytest.raises(SystemExit):                                     # --now 只属于掌握对账
        await jobs_cli.run(["review-replace", "--now", T0.isoformat()], ENV, pool=app_pool)
    # 掌握配置可选（mastery-sweep 没配学科会报错，这里不会；配了时写出后重算，见 test_review_replace_mastery.py）
    out = await jobs_cli.run(["review-replace", "--since", "2099-01-01T00:00:00+00:00"], ENV, pool=app_pool)
    assert out["candidates"] == 0 and jobs_cli.exit_code(out) == 0


def test_main_prefixes_job_name(monkeypatch, capsys):
    async def bad(argv, environ=None, *, pool=None):
        raise jobs_cli.JobError("--since 必须带时区")

    monkeypatch.setattr(jobs_cli, "run", bad)
    assert jobs_cli.main(["review-replace"]) == 2
    assert capsys.readouterr().err.startswith("review-replace: ")
    assert jobs_cli.main(["mastery-sweep"]) == 2
    assert capsys.readouterr().err.startswith("mastery-sweep: ")


# ---------- 端到端：道法错题进再练 ----------
async def test_zhixing_upheld_then_job_enters_practice(mpools, student):
    """道法作答（知行判分形状：主观维、置信度 0.4、恒待复核、practice 语义）→ 不在再练错题里 → 教研人员 upheld 结案 → 跑任务 → 出现在再练错题里。"""
    app_pool, admin = mpools
    cfg = PC.parse(PC.SYNTHETIC, env="test")
    now = T0 + MIN
    t0 = await since(admin)
    g = await pending(admin, student, subject="zhixing", verdict="partial")

    async def entries():
        async with learning_tx(app_pool) as conn:
            snap = await PS.load(conn, student, "zhixing", cfg, now)
        facts = [a for a in snap.attempts if a.attempt_id == g["attempt"]]
        assert len(facts) == 1 and facts[0].unit == Q.Unit(ZNODE, "apply"), "合成打标归属到道法单元"
        return facts[0], Q.build(snap.attempts, snap.hint_tasks, snap.retest_due, cfg, now)

    fact, es = await entries()
    assert Q.wrong_reason(fact, cfg, now) == Q.PENDING_REVIEW and es == []
    await resolve(admin, g["task"])
    fact, es = await entries()
    assert Q.wrong_reason(fact, cfg, now) == Q.PENDING_REVIEW and es == [], "只结案不改分：仍待复核"
    zero(await run(app_pool, t0, "--subject", "zhixing"), written=1)
    fact, es = await entries()
    assert Q.wrong_reason(fact, cfg, now) is None
    assert [(e.source, e.status, e.unit, e.source_item_id, e.anchor) for e in es] == [
        ("wrong", "due", Q.Unit(ZNODE, "apply"), g["item"], g["attempt"])]
    # 道法 partial 不计分（掌握只认对错）：即使是复核确认的判分（合成配置 review_confirmed_confidence 0.8）也不推动掌握
    eng = engine(app_pool)
    await rc(eng, student, unit=Q.Unit(ZNODE, "apply"), subject="zhixing", now=now)
    assert await current(admin, student, unit=Q.Unit(ZNODE, "apply"), subject="zhixing") is None


# ---------- 掌握：配置位 review_confirmed_confidence 留空时，按现有阈值处理替代判分（有值时见 test_mastery_review_confirmed_db.py） ----------
def null_rc_engine(app_pool):
    d = _doc("aya")
    d["review_confirmed_confidence"] = None
    return engine(app_pool, {"aya": parse_config(d, env="test")}), parse_config(d, env="test")


@pytest.mark.parametrize("confidence,counted", [(0.9, True), (0.4, False)])
async def test_mastery_threshold_applies_to_replacement(mpools, student, confidence, counted):
    app_pool, admin = mpools
    eng, cfg = null_rc_engine(app_pool)
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=confidence, reasons=("low_confidence",), dims=False)
    await rc(eng, student, now=T0 + MIN)
    assert await current(admin, student) is None
    ex = await explain(app_pool, student, cfg=cfg, now=T0 + MIN)
    assert ex["excluded"] == [{"evidence_id": g["evidence"], "reasons": ["pending_review"]}]
    await resolve(admin, g["task"])
    zero(await run(app_pool, t0), written=1)
    await rc(eng, student, now=T0 + MIN)
    ex = await explain(app_pool, student, cfg=cfg, now=T0 + MIN)
    if counted:
        assert (await current(admin, student))["state"] == "understand"
        assert ex["excluded"] == []
    else:
        assert await current(admin, student) is None
        assert ex["excluded"] == [{"evidence_id": g["evidence"], "reasons": ["low_confidence"]}]


# ---------- 需要改判：道法进再练、掌握按阈值 ----------
async def test_zhixing_regrade_incorrect_enters_practice(mpools, student):
    """道法简答待复核 → 复核人看原文后改判“错误” → 跑任务 → 作为错题进再练（结论来自改判记录）。"""
    app_pool, admin = mpools
    cfg = PC.parse(PC.SYNTHETIC, env="test")
    now = T0 + MIN
    t0 = await since(admin)
    g = await pending(admin, student, subject="zhixing", verdict="partial")

    async def fact_and_entries():
        async with learning_tx(app_pool) as conn:
            snap = await PS.load(conn, student, "zhixing", cfg, now)
        facts = [a for a in snap.attempts if a.attempt_id == g["attempt"]]
        assert len(facts) == 1
        return facts[0], Q.build(snap.attempts, snap.hint_tasks, snap.retest_due, cfg, now)

    fact, es = await fact_and_entries()
    assert Q.wrong_reason(fact, cfg, now) == Q.PENDING_REVIEW and es == []
    await regrade(admin, g["task"], "incorrect", 0, "rubric_misapplied")
    fact, es = await fact_and_entries()
    assert Q.wrong_reason(fact, cfg, now) == Q.PENDING_REVIEW and es == [], "只结案不写判分：仍待复核"
    zero(await run(app_pool, t0, "--subject", "zhixing"), written=1)
    fact, es = await fact_and_entries()
    assert Q.wrong_reason(fact, cfg, now) is None
    assert [(e.source, e.status, e.unit, e.source_item_id, e.anchor) for e in es] == [
        ("wrong", "due", Q.Unit(ZNODE, "apply"), g["item"], g["attempt"])]


@pytest.mark.parametrize("kind,confidence,counted", [("verifier_boundary", 0.9, True), ("needs_review", 0.4, False)])
async def test_mastery_threshold_applies_to_regrade(mpools, student, kind, confidence, counted):
    """数学：验证器边界（置信度 0.9）与 needs_review（0.4）经改判为“正确”；置信度照抄，配置位留空时掌握按现有阈值（合成配置 0.6）处理。"""
    app_pool, admin = mpools
    eng, cfg = null_rc_engine(app_pool)
    t0 = await since(admin)
    if kind == "needs_review":
        g = await pending(admin, student, verdict="needs_review", confidence=confidence, reasons=("verifier_boundary_case",), dims=False)
    else:
        g = await pending(admin, student, verdict="incorrect", confidence=confidence, boundary=True, reasons=(), dims=False)
    await rc(eng, student, now=T0 + MIN)
    assert await current(admin, student) is None
    await regrade(admin, g["task"], "correct", 3, "verifier_undecidable")
    zero(await run(app_pool, t0), written=1)
    await rc(eng, student, now=T0 + MIN)
    ex = await explain(app_pool, student, cfg=cfg, now=T0 + MIN)
    if counted:
        assert (await current(admin, student))["state"] == "understand"
        assert ex["excluded"] == []
    else:
        assert await current(admin, student) is None
        assert ex["excluded"] == [{"evidence_id": g["evidence"], "reasons": ["low_confidence"]}]
