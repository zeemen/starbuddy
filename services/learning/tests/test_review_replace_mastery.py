"""复核写出判分后立即重算掌握（specs/review-replace-mastery）的库上测试：
- 传入掌握引擎时，每写出一条替代判分就对那次作答调用已有的 after_ingest：当轮即有掌握记录，之后对账为 unchanged（与次日对账结果一致）；
- 跳过、失败、第二轮（没有新写出）不重算；没传引擎时只写判分，与以前一样；
- 没配该科掌握配置时计 skipped_no_config；重算失败不回滚判分，计入 mastery_failed_units，退出码 1；
- 命令行：LEARNING_MASTERY_CONFIG_<SUBJECT> 可选，读取与校验同 mastery-sweep；输出只有计数。
全部合成数据（规则 8）；夹具、结案与改判函数复用 tests/test_review_replace.py 与 tests/test_mastery_db.py。"""
from __future__ import annotations

import json
import uuid

import pytest

from learning import jobs as jobs_cli
from learning import review_replace as RR
from learning.mastery import recompute as R
from learning.mastery.config import CONFIG_DIR
from test_mastery_db import ITEM_TYPES, MIN, SIGNED, T0, current, explain, history, mpg, mpools, rc, student  # noqa: F401
from test_review_replace import (ENV, NOT_STAFF, ZNODE, accounts, grades_of, pending, regrade, resolve, run, since,  # noqa: F401
                                 zero)

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")
NOW = T0 + MIN


def eng_of(app_pool, configs=None, **kw) -> R.MasteryEngine:
    """固定时钟的掌握引擎（与 test_mastery_db.engine 相同的题型注入；时钟不随别的模块改动）。"""
    return R.MasteryEngine(app_pool, SIGNED if configs is None else configs, clock=lambda: NOW,
                           item_type_of=lambda s, i: ITEM_TYPES.get(i), **kw)


async def replace(app_pool, t0, eng=None, **kw) -> dict:
    return await RR.review_replace(app_pool, since=t0, engine=eng, **kw)


async def test_upheld_recomputed_in_same_run(mpools, student):
    """维持原判（0.4，因低置信度进队）写出后当轮即推动 understand（合成配置 review_confirmed_confidence 0.8），带注记；
    之后同一单元再算为 unchanged：与“不重算、次日对账”得到的当前记录一致。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])
    eng = eng_of(app_pool)
    out = await replace(app_pool, t0, eng)
    zero(out, written=1)
    assert out["mastery"]["aya"]["written"] == 1 and out["mastery"]["aya"]["units"] == 1
    assert out["mastery_failed_units"] == 0 and jobs_cli.exit_code({"job": "review-replace", **out}) == 0
    cur = await current(admin, student)
    assert cur["state"] == "understand" and g["evidence"] in cur["evidence_ids"]
    ex = await explain(app_pool, student, now=NOW)
    assert {"evidence_id": g["evidence"], "code": "review_confirmed"} in ex["annotations"]
    again = await rc(eng, student, now=NOW)
    assert again.status == "unchanged" and (await current(admin, student))["id"] == cur["id"]
    # 第二轮：没有新写出，不重算
    out2 = await replace(app_pool, t0, eng)
    zero(out2)
    assert out2["mastery"] == {} and out2["mastery_failed_units"] == 0
    assert len(await history(admin, student)) == 1


async def test_same_result_as_next_day_sweep(mpools, student):
    """两个合成学生做同样的事：一个当轮重算，一个不重算、之后由对账（recompute_student）补上；两边当前记录逐项一致。"""
    app_pool, admin = mpools
    other = await _new_student(admin)
    t0 = await since(admin)
    a = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    b = await pending(admin, other, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    eng = eng_of(app_pool)
    await resolve(admin, a["task"])
    zero(await replace(app_pool, t0, eng), written=1)                   # a：写出后当轮重算
    await resolve(admin, b["task"])
    out = await replace(app_pool, t0)                                   # b：不传引擎，只写判分
    zero(out, written=1)
    assert out["mastery"] == {} and await current(admin, other) is None
    await R.recompute_student(eng, other, "aya")                        # b：对账补上
    ca, cb = await current(admin, student), await current(admin, other)
    keys = ("state", "p", "conf", "next_retest_at", "algorithm_version", "mv")
    assert ca["state"] == "understand"
    assert {k: ca[k] for k in keys} == {k: cb[k] for k in keys}
    assert ca["evidence_ids"] == [a["evidence"]] and cb["evidence_ids"] == [b["evidence"]]


async def _new_student(admin) -> str:
    acct, guardian, household, sid = (str(uuid.uuid4()) for _ in range(4))
    async with admin.acquire() as c:
        await c.execute("INSERT INTO platform.account (id, kind) VALUES ($1::uuid, 'guardian'), ($2::uuid, 'student')", guardian, acct)
        await c.execute("INSERT INTO platform.household (id, created_by_account) VALUES ($1::uuid, $2::uuid)", household, guardian)
        await c.execute(
            """INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month)
               VALUES ($1::uuid, $2::uuid, $3::uuid, 9, 'nanjing', 'suke-2024', '2012-03-01')""", sid, acct, household)
    return sid


async def test_regrade_recomputed_in_same_run(mpools, student):
    """数学 needs_review（0.4）经改判为“正确”：当轮推动 understand。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="needs_review", confidence=0.4, reasons=("verifier_boundary_case",), dims=False)
    await regrade(admin, g["task"], "correct", 3, "verifier_undecidable")
    out = await replace(app_pool, t0, eng_of(app_pool))
    zero(out, written=1)
    assert out["mastery"]["aya"]["written"] == 1 and out["mastery_failed_units"] == 0
    assert (await current(admin, student))["state"] == "understand"


async def test_without_engine_only_writes_grade(mpools, student):
    """不传引擎（没配任何学科）：只写判分，与 PR 108 一致；掌握等对账。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])
    out = await replace(app_pool, t0)
    zero(out, written=1)
    assert out["mastery"] == {} and out["mastery_failed_units"] == 0
    assert await current(admin, student) is None


async def test_skips_and_failures_not_recomputed(mpools, student):
    """跳过（维持原判的 needs_review）与失败（结案人不是教研人员，库拒绝）都不触发重算。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    s = await pending(admin, student, verdict="needs_review", confidence=0.4, reasons=("verifier_boundary_case",), dims=False)
    await resolve(admin, s["task"])
    f = await pending(admin, student, verdict="correct", confidence=0.9, reasons=("spot_check",), dims=False)
    async with admin.acquire() as c:   # 只在测试库：伪造一条非教研人员结案的任务
        async with c.transaction():
            await c.execute("SET LOCAL session_replication_role = replica")
            await c.execute("""UPDATE platform.review_task SET status = 'resolved', resolved_at = now(), resolution_code = 'upheld',
                                      resolved_by_account = $2::uuid WHERE id = $1::uuid""", f["task"], NOT_STAFF)
    eng = eng_of(app_pool)
    out = await replace(app_pool, t0, eng)
    zero(out, skipped_needs_review=1, failed=1)
    assert out["mastery"] == {} and out["mastery_failed_units"] == 0
    assert eng.stats["triggered"] == 0
    assert await current(admin, student) is None


async def test_subject_without_config_is_counted(mpools, student):
    """引擎只配了数学：道法写出后计 skipped_no_config，不算失败。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, subject="zhixing", verdict="partial")
    await resolve(admin, g["task"])
    out = await replace(app_pool, t0, eng_of(app_pool, {"aya": SIGNED["aya"]}))
    zero(out, written=1)
    assert out["mastery"] == {"zhixing": {"skipped_no_config": 1}} and out["mastery_failed_units"] == 0


async def test_recompute_failure_keeps_grade_and_alerts(mpools, student):
    """重算失败（注入：读完当前记录后抛错）：判分仍写出并取代原判分；mastery_failed_units 计 1，退出码 1；之后对账补上。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])

    async def boom():
        raise RuntimeError("synthetic")

    eng = eng_of(app_pool, after_read=boom)
    out = await replace(app_pool, t0, eng)
    zero(out, written=1)
    assert out["mastery"]["aya"]["failed"] == 1 and out["mastery_failed_units"] == 1
    assert jobs_cli.exit_code({"job": "review-replace", **out}) == 1
    assert [r["superseded_by"] is not None for r in await grades_of(admin, g["attempt"])] == [True, False]
    assert await current(admin, student) is None
    eng.after_read = None
    assert (await rc(eng, student, now=NOW)).status == "written"
    assert (await current(admin, student))["state"] == "understand"


async def test_entry_error_counted_as_failure(mpools, student, monkeypatch):
    """after_ingest 入口本身出错（读证据失败等）：记一个失败，判分照旧写出。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])

    async def broken(*a, **kw):
        raise LookupError("synthetic")

    monkeypatch.setattr(RR, "after_ingest", broken)
    out = await replace(app_pool, t0, eng_of(app_pool))
    zero(out, written=1)
    assert out["mastery"] == {"aya": {"failed": 1}} and out["mastery_failed_units"] == 1


# ---------- 命令行 ----------
async def test_cli_with_mastery_config(mpools, student):
    """设了 LEARNING_MASTERY_CONFIG_AYA：写出后重算（命令行引擎用真实时钟，只断言计数）；输出只有计数，不含学生与作答 ID。"""
    app_pool, admin = mpools
    t0 = await since(admin)
    g = await pending(admin, student, verdict="correct", confidence=0.4, reasons=("low_confidence",), dims=False)
    await resolve(admin, g["task"])
    environ = {**ENV, "LEARNING_MASTERY_CONFIG_AYA": str(CONFIG_DIR / "synthetic-test.json")}
    out = await jobs_cli.run(["review-replace", "--since", t0.isoformat()], environ, pool=app_pool)
    zero(out, written=1)
    assert out["job"] == "review-replace" and out["mastery"]["aya"]["units"] == 1 and out["mastery_failed_units"] == 0
    assert jobs_cli.exit_code(out) == 0
    assert await current(admin, student) is not None
    text = json.dumps(out, ensure_ascii=False)
    for secret in (student, g["attempt"], g["grade"], g["evidence"], g["task"]):
        assert secret not in text


async def test_cli_config_errors(mpools):
    app_pool, _ = mpools
    since_ = ["review-replace", "--since", "2099-01-01T00:00:00+00:00"]
    with pytest.raises(jobs_cli.JobError):                              # 配置文件的学科与变量名不符：同 mastery-sweep
        await jobs_cli.run(since_, {**ENV, "LEARNING_MASTERY_CONFIG_ZHIXING": str(CONFIG_DIR / "synthetic-test.json")}, pool=app_pool)
    with pytest.raises(Exception):                                      # 合成配置只在 test 可加载
        await jobs_cli.run(since_, {"LEARNING_ENV": "dev", "LEARNING_MASTERY_CONFIG_AYA": str(CONFIG_DIR / "synthetic-test.json")},
                           pool=app_pool)
    out = await jobs_cli.run(since_, ENV, pool=app_pool)                # 一科都没配：只写判分，不报错
    assert out["candidates"] == 0 and out["mastery"] == {} and jobs_cli.exit_code(out) == 0
    assert jobs_cli.exit_code({"failed": 0, "mastery_failed_units": 1}) == 1
    assert jobs_cli.exit_code({"failed": 0, "mastery_failed_units": 0}) == 0
