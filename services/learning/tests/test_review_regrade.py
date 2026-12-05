"""审核台改判（specs/review-regrade/spec.md 第三节第 6 条，PR 3）：
- POST /review/v0/queue/{id}/regrade：请求体严格校验；本人领取、看过原文、原判分仍待复核、不含申诉、总分与结论一致、
  原因码在白名单由库函数核对，规则不符 409 带库里的说明、参数不合 422；成功后以 regrade_required 结案、写改判记录；
- 普通结案接口收到 regrade_required 回 409；
- GET /review/v0/queue/regrade-reasons 给白名单；任务详情带改判记录（结论、总分、原因码、是否已写出），不给改判人账号与学生 ID；
- 迁移 0066 未执行时改判与原因码回 503 REGRADE_UNAVAILABLE，详情照常、改判记录为 null。
全部合成数据（规则 8）。"""
from __future__ import annotations

import uuid

from conftest import env, grade_body, to_v1_body
from review_loop import NON_STAFF, STAFF_A, STAFF_B, as_staff, console, find_task

from learning import review_replace as RR

REASONS = {"rubric_misapplied", "answer_misread", "score_miscalculated", "verifier_undecidable"}


async def _graded_task(api, client, student: str, text: str = "合成作答-改判") -> tuple[str, str]:
    r = await api.post("/internal/v1/grade", json=env(to_v1_body(grade_body(student, text=text))))
    assert r.status_code == 200, r.text
    g = r.json()
    assert g["human_review_required"]
    task = await find_task(client, g["grade_result_id"], status="open")
    return task["id"], g["grade_result_id"]


async def _regrades(admin, task_id: str) -> list[dict]:
    async with admin.acquire() as c:
        rows = await c.fetch("SELECT staff_account::text AS staff, verdict, score_total, reason_code FROM platform.review_regrade "
                             "WHERE review_task_id = $1::uuid", task_id)
    return [dict(r) for r in rows]


async def test_regrade_endpoint(api, pools, pg, student):
    app_pool, admin = pools
    async with console(pg) as client:
        tid, gid = await _graded_task(api, client, student)
        url = f"/review/v0/queue/{tid}/regrade"
        detail = (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))).json()
        assert detail["regrade"] is None
        top = detail["source"]["max_total"]
        good = {"verdict": "correct", "score_total": top, "reason_code": "answer_misread"}

        assert (await client.post(url, json=good)).status_code == 401                              # 没有会话
        r = await client.post(url, json=good, headers=as_staff(NON_STAFF))                         # 不是教研
        assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN"
        r = await client.post(url, json=good, headers=as_staff(STAFF_A))                           # 没领取
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION" and "自己领取" in r.json()["detail"], r.text
        r = await client.post(f"/review/v0/queue/{uuid.uuid4()}/regrade", json=good, headers=as_staff(STAFF_A))
        assert r.status_code == 404 and r.json()["code"] == "NOT_FOUND"

        # 请求体严格：多键、缺键、结论不在三值、分数为负或不是数、原因码不合格式，一律 422 且不进库
        for bad in ({**good, "note": "自由文本"}, {"verdict": "correct", "score_total": top},
                    {**good, "verdict": "needs_review"}, {**good, "score_total": -1}, {**good, "score_total": "NaN"},
                    {**good, "reason_code": "Bad Code"}, {**good, "score_total": 10001}):
            r = await client.post(url, json=bad, headers=as_staff(STAFF_A))
            assert r.status_code == 422, (bad, r.text)

        assert (await client.post(f"/review/v0/queue/{tid}/take", headers=as_staff(STAFF_A))).status_code == 200
        r = await client.post(url, json=good, headers=as_staff(STAFF_B))                           # 别人领取的
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION"
        r = await client.post(url, json=good, headers=as_staff(STAFF_A))                           # 没看原文
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION" and "作答原文" in r.json()["detail"], r.text
        assert await _regrades(admin, tid) == []

        assert (await client.get(f"/review/v0/queue/{tid}/answer", headers=as_staff(STAFF_A))).status_code == 200
        # 库函数核对：结论与总分不一致、总分超过满分、原因码不在白名单 → 422，不写、不结案
        for bad in ({**good, "score_total": top / 2}, {**good, "verdict": "incorrect"}, {**good, "verdict": "partial", "score_total": top},
                    {**good, "verdict": "partial", "score_total": top + 1}, {**good, "reason_code": "not_in_whitelist"}):
            r = await client.post(url, json=bad, headers=as_staff(STAFF_A))
            assert r.status_code == 422 and r.json()["code"] == "INVALID_PARAMETER", (bad, r.text)
        assert await _regrades(admin, tid) == []

        # 普通结案不收“需要改判”
        r = await client.post(f"/review/v0/queue/{tid}/resolve", json={"resolution_code": "regrade_required"}, headers=as_staff(STAFF_A))
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION" and "改判" in r.json()["detail"], r.text

        t0 = await admin.fetchval("SELECT now()")
        r = await client.post(url, json={"verdict": "partial", "score_total": top / 2, "reason_code": "rubric_misapplied"},
                              headers=as_staff(STAFF_A))
        assert r.status_code == 200 and r.json() == {"status": "resolved"}, r.text
        rows = await _regrades(admin, tid)
        assert len(rows) == 1 and rows[0]["staff"] == str(STAFF_A) and rows[0]["verdict"] == "partial"
        assert float(rows[0]["score_total"]) == top / 2 and rows[0]["reason_code"] == "rubric_misapplied"
        assert (await client.post(url, json=good, headers=as_staff(STAFF_A))).status_code == 409   # 已结案不能再改

        # 详情：已结案、结案码 regrade_required、带改判记录；不给改判人账号与学生 ID
        r = await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))
        d = r.json()
        assert d["status"] == "resolved" and d["resolution_code"] == "regrade_required" and d["resolved_by_me"]
        assert d["regrade"] == {"verdict": "partial", "score_total": top / 2, "max_total": top, "reason_code": "rubric_misapplied",
                                "created_at": d["regrade"]["created_at"], "by_me": True, "applied": False}
        assert str(STAFF_A) not in r.text and student not in r.text
        other = (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_B))).json()["regrade"]
        assert other["by_me"] is False

        # 学习服务写出改判后的判分之后，详情显示已写出
        out = await RR.review_replace(app_pool, since=t0, subjects=["aya"])
        assert out["written"] >= 1, out
        assert (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))).json()["regrade"]["applied"] is True
        async with admin.acquire() as c:
            new = await c.fetchrow("SELECT n.verdict, n.score_total FROM platform.grade_result o JOIN platform.grade_result n "
                                   "ON n.id = o.superseded_by WHERE o.id = $1::uuid", gid)
        assert new["verdict"] == "partial" and float(new["score_total"]) == top / 2


async def test_regrade_reasons(api, pools, pg, student):
    """白名单与结案码一样经审核台会话读（库里对 starbuddy_review 全开读，码与标签不涉及学生）"""
    async with console(pg) as client:
        r = await client.get("/review/v0/queue/regrade-reasons", headers=as_staff(STAFF_A))
        assert r.status_code == 200, r.text
        assert {x["code"] for x in r.json()["items"]} == REASONS and all(x["label"] for x in r.json()["items"])
        assert (await client.get("/review/v0/queue/regrade-reasons")).status_code == 401


async def test_regrade_unavailable_without_migration_0066(api, pools, pg, student):
    """数据库没执行 0066（函数与原因码表不存在）：改判与原因码 503 REGRADE_UNAVAILABLE，详情照常、改判记录为 null。"""
    _, admin = pools
    async with console(pg) as client:
        tid, _ = await _graded_task(api, client, student, "合成作答-改判-503")
        assert (await client.post(f"/review/v0/queue/{tid}/take", headers=as_staff(STAFF_A))).status_code == 200
        assert (await client.get(f"/review/v0/queue/{tid}/answer", headers=as_staff(STAFF_A))).status_code == 200
        top = (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))).json()["source"]["max_total"]
        hide = ("ALTER FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text) RENAME TO resolve_review_task_regrade_hidden",
                "ALTER FUNCTION platform.review_task_regrade(uuid) RENAME TO review_task_regrade_hidden",
                "ALTER TABLE platform.review_regrade_reason RENAME TO review_regrade_reason_hidden")
        show = ("ALTER FUNCTION platform.resolve_review_task_regrade_hidden(uuid, text, numeric, text) RENAME TO resolve_review_task_regrade",
                "ALTER FUNCTION platform.review_task_regrade_hidden(uuid) RENAME TO review_task_regrade",
                "ALTER TABLE platform.review_regrade_reason_hidden RENAME TO review_regrade_reason")
        async with admin.acquire() as c:
            for q in hide:
                await c.execute(q)
        try:
            r = await client.post(f"/review/v0/queue/{tid}/regrade", json={"verdict": "correct", "score_total": top,
                                                                          "reason_code": "answer_misread"}, headers=as_staff(STAFF_A))
            assert r.status_code == 503 and r.json()["code"] == "REGRADE_UNAVAILABLE", r.text
            r = await client.get("/review/v0/queue/regrade-reasons", headers=as_staff(STAFF_A))
            assert r.status_code == 503 and r.json()["code"] == "REGRADE_UNAVAILABLE", r.text
            r = await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))
            assert r.status_code == 200 and r.json()["regrade"] is None, r.text
        finally:
            async with admin.acquire() as c:
                for q in show:
                    await c.execute(q)
        r = await client.post(f"/review/v0/queue/{tid}/regrade", json={"verdict": "correct", "score_total": top,
                                                                      "reason_code": "answer_misread"}, headers=as_staff(STAFF_A))
        assert r.status_code == 200, r.text
